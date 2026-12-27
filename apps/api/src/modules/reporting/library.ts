import type { COLUMN_KINDS, Permission, REPORT_COLUMNS, ReportKey, ReportList, reportQuerySchema, ReportResult } from '@erp/shared';
import { REPORTS, todayInIndia } from '@erp/shared';
import type { z } from 'zod';
import { type Ctx, invalid, need } from '../../kernel/context.ts';
import { Prisma } from '../../kernel/db.ts';
import { writeSheet } from '../masters/index.ts';
import { TAKEN } from '../sales/index.ts';

/**
 * The report library. A report is one query that names its columns, so search, totals, limits and
 * Excel work the same way for all of them. Reports read tables of other modules and never write.
 */

type Kind = (typeof COLUMN_KINDS)[number];
type Key = (typeof REPORT_COLUMNS)[number];
interface Column {
  key: Key;
  kind: Kind;
  title: string;
  sum?: true;
  /** Hidden from people without this right. */
  permission?: Permission;
}
interface Report {
  permission: Permission;
  dates: ReportList[number]['dates'];
  columns: Column[];
  /** May also select `open_page` and `open_id`: the document behind the row. */
  query: (tenantId: string, from: string, to: string) => Prisma.Sql;
  order: string;
}

const text = (key: Key, title: string): Column => ({ key, title, kind: 'text' });
const money = (key: Key, title: string, permission?: Permission): Column => ({
  key, title, kind: 'money', sum: true, ...(permission ? { permission } : {}),
});
const profitColumns: Column[] = [
  money('cost', 'Cost', 'costs.view'),
  money('profit', 'Profit', 'costs.view'),
  { key: 'margin', title: 'Profit %', kind: 'percent', permission: 'costs.view' },
];

/** Every line sold, less what came back or was taken off. Values are before GST and include freight. */
const sold = (tenantId: string, from: string, to: string) => Prisma.sql`sold AS (
  SELECT i.id AS invoice_id, i.invoice_date AS date, i.party_id, i.salesperson_id, l.item_id, l.quantity, l.amount + l.charge AS amount, l.cost
  FROM sales_invoice i JOIN sales_invoice_line l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
  WHERE i.tenant_id = ${tenantId}::uuid AND NOT i.is_cancelled AND i.invoice_date BETWEEN ${from}::date AND ${to}::date
  UNION ALL
  SELECT NULL, n.note_date, n.party_id, o.salesperson_id, l.item_id, s.sign * coalesce(l.quantity, 0), s.sign * l.amount, s.sign * l.cost
  FROM sales_note n JOIN sales_note_line l ON l.tenant_id = n.tenant_id AND l.note_id = n.id
  LEFT JOIN sales_invoice o ON o.tenant_id = n.tenant_id AND o.id = n.invoice_id
  CROSS JOIN LATERAL (SELECT CASE n.kind WHEN 'credit' THEN -1 ELSE 1 END AS sign) s
  WHERE n.tenant_id = ${tenantId}::uuid AND NOT n.is_cancelled AND n.note_date BETWEEN ${from}::date AND ${to}::date)`;
const profit = Prisma.sql`sum(amount) AS taxable, sum(cost) AS cost, sum(amount) - sum(cost) AS profit,
  CASE WHEN sum(amount) > 0 THEN 100 * (sum(amount) - sum(cost)) / sum(amount) END AS margin`;

/** Every bill line for goods, less returns of billed goods and credits. */
const bought = (tenantId: string, from: string, to: string) => Prisma.sql`bought AS (
  -- What a job worker charges is work and no goods.
  SELECT b.party_id, CASE WHEN l.kind <> 'work' THEN l.item_id END AS item_id, CASE WHEN l.kind <> 'work' THEN l.quantity END AS quantity, l.amount
  FROM supplier_bill b JOIN supplier_bill_line l ON l.tenant_id = b.tenant_id AND l.bill_id = b.id
  WHERE b.tenant_id = ${tenantId}::uuid AND NOT b.is_cancelled AND b.posting_date BETWEEN ${from}::date AND ${to}::date
  UNION ALL
  SELECT r.party_id, l.item_id, -l.quantity, -l.amount
  FROM purchase_return r JOIN purchase_return_line l ON l.tenant_id = r.tenant_id AND l.return_id = r.id
  WHERE r.tenant_id = ${tenantId}::uuid AND NOT r.is_cancelled AND l.bill_line_id IS NOT NULL
    AND r.return_date BETWEEN ${from}::date AND ${to}::date
  UNION ALL
  -- A price difference belongs to the item. A discount or scheme belongs to the supplier only.
  SELECT c.party_id, CASE WHEN b.kind <> 'work' THEN b.item_id END, NULL, -coalesce(l.amount, c.goods_total)
  FROM supplier_credit c LEFT JOIN supplier_credit_line l ON l.tenant_id = c.tenant_id AND l.credit_id = c.id
  LEFT JOIN supplier_bill_line b ON b.tenant_id = l.tenant_id AND b.id = l.bill_line_id
  WHERE c.tenant_id = ${tenantId}::uuid AND NOT c.is_cancelled AND c.credit_date BETWEEN ${from}::date AND ${to}::date)`;

/** Order lines that are not all there although their day has passed. Closed and cancelled orders wait for nothing. */
const lateColumns: Column[] = [
  { key: 'expected', title: 'Was due', kind: 'date' }, { key: 'daysLate', title: 'Days late', kind: 'count' }, text('number', 'Order'),
  text('party', 'Name'), text('item', 'Item'), { key: 'quantity', title: 'Still to come', kind: 'quantity' }, text('unit', 'Unit'),
];

const library: Record<ReportKey, Report> = {
  sales_register: {
    permission: 'invoices.view',
    dates: 'range',
    columns: [
      { key: 'date', title: 'Date', kind: 'date' }, text('number', 'Number'), text('party', 'Customer'), text('gstin', 'GSTIN'),
      money('taxable', 'Value before GST'), money('gst', 'GST'), money('total', 'Total'),
    ],
    query: (tenantId, from, to) => Prisma.sql`
      SELECT d.date, n.issued_at AS seq, n.formatted AS number, d.party, d.gstin, d.taxable, d.gst, d.total, d.open_page, d.id AS open_id FROM (
        SELECT id, invoice_date AS date, bill_to ->> 'name' AS party, bill_to ->> 'gstin' AS gstin, goods_total + charges AS taxable,
          cgst + sgst + igst + cess AS gst, total, 'invoices' AS open_page
        FROM sales_invoice WHERE tenant_id = ${tenantId}::uuid AND NOT is_cancelled AND invoice_date BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT s.id, s.note_date, coalesce(i.bill_to, s.bill_to) ->> 'name', coalesce(i.bill_to, s.bill_to) ->> 'gstin', x.sign * s.goods_total,
          x.sign * (s.cgst + s.sgst + s.igst + s.cess), x.sign * s.total, 'sales-notes'
        FROM sales_note s LEFT JOIN sales_invoice i ON i.tenant_id = s.tenant_id AND i.id = s.invoice_id
        CROSS JOIN LATERAL (SELECT CASE s.kind WHEN 'credit' THEN -1 ELSE 1 END AS sign) x
        WHERE s.tenant_id = ${tenantId}::uuid AND NOT s.is_cancelled AND s.note_date BETWEEN ${from}::date AND ${to}::date) d
      LEFT JOIN document_number n ON n.tenant_id = ${tenantId}::uuid AND n.document_id = d.id`,
    order: 'date, seq',
  },
  sales_by_customer: {
    permission: 'invoices.view',
    dates: 'range',
    columns: [text('party', 'Customer'), { key: 'invoices', title: 'Invoices', kind: 'count', sum: true }, money('taxable', 'Value before GST'), ...profitColumns],
    query: (tenantId, from, to) => Prisma.sql`WITH ${sold(tenantId, from, to)}
      SELECT p.name AS party, count(DISTINCT invoice_id) AS invoices, ${profit}, 'customers' AS open_page, p.id AS open_id
      FROM sold JOIN party p ON p.tenant_id = ${tenantId}::uuid AND p.id = sold.party_id GROUP BY p.id, p.name`,
    order: 'taxable DESC, party',
  },
  sales_by_item: {
    permission: 'invoices.view',
    dates: 'range',
    columns: [text('item', 'Item'), { key: 'quantity', title: 'Quantity', kind: 'quantity' }, text('unit', 'Unit'), money('taxable', 'Value before GST'), ...profitColumns],
    query: (tenantId, from, to) => Prisma.sql`WITH ${sold(tenantId, from, to)}
      SELECT i.name AS item, u.code AS unit, sum(quantity) AS quantity, ${profit}, 'items' AS open_page, i.id AS open_id
      FROM sold JOIN item i ON i.tenant_id = ${tenantId}::uuid AND i.id = sold.item_id
      JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id GROUP BY i.id, i.name, u.code`,
    order: 'taxable DESC, item',
  },
  sales_by_month: {
    permission: 'invoices.view',
    dates: 'range',
    columns: [
      { key: 'month', title: 'Month', kind: 'month' }, { key: 'invoices', title: 'Invoices', kind: 'count', sum: true },
      money('taxable', 'Value before GST'), ...profitColumns,
    ],
    query: (tenantId, from, to) => Prisma.sql`WITH ${sold(tenantId, from, to)}
      SELECT date_trunc('month', date)::date AS month, count(DISTINCT invoice_id) AS invoices, ${profit} FROM sold GROUP BY 1`,
    order: 'month',
  },
  sales_by_salesperson: {
    permission: 'invoices.view',
    dates: 'range',
    columns: [
      text('salesperson', 'Salesperson'), { key: 'invoices', title: 'Invoices', kind: 'count', sum: true }, money('taxable', 'Value before GST'),
      money('collected', 'Money received'), money('commission', 'Commission', 'salespeople.manage'), ...profitColumns,
    ],
    // Money received counts on the day it was set against one of their invoices, whenever that was made.
    query: (tenantId, from, to) => Prisma.sql`WITH ${sold(tenantId, from, to)}, sums AS (
        SELECT salesperson_id, count(DISTINCT invoice_id) AS invoices, ${profit} FROM sold GROUP BY 1),
      paid AS (
        SELECT i.salesperson_id, sum(s.amount) AS collected FROM settlement s
        JOIN journal r ON r.tenant_id = s.tenant_id AND r.id = s.journal_id AND r.source_type IN ('receipt', 'allocation')
        JOIN open_item o ON o.tenant_id = s.tenant_id AND o.id = s.open_item_id AND o.side = 'receivable'
        JOIN journal j ON j.tenant_id = o.tenant_id AND j.id = o.journal_id AND j.source_type = 'sales_invoice'
        JOIN sales_invoice i ON i.tenant_id = j.tenant_id AND i.id = j.source_id
        WHERE s.tenant_id = ${tenantId}::uuid AND r.posting_date BETWEEN ${from}::date AND ${to}::date GROUP BY 1)
      SELECT p.name AS salesperson, coalesce(sums.invoices, 0) AS invoices, coalesce(taxable, 0) AS taxable, coalesce(collected, 0) AS collected,
        round(coalesce(taxable, 0) * coalesce(p.commission, 0) / 100, 2) AS commission, coalesce(cost, 0) AS cost, coalesce(profit, 0) AS profit, margin
      FROM sums FULL JOIN paid ON coalesce(paid.salesperson_id::text, '') = coalesce(sums.salesperson_id::text, '')
      LEFT JOIN salesperson p ON p.tenant_id = ${tenantId}::uuid AND p.id = coalesce(sums.salesperson_id, paid.salesperson_id)`,
    order: 'taxable DESC, salesperson',
  },
  sales_by_route: {
    permission: 'invoices.view',
    dates: 'range',
    columns: [
      text('route', 'Route'), { key: 'customers', title: 'Customers', kind: 'count', sum: true },
      { key: 'invoices', title: 'Invoices', kind: 'count', sum: true }, money('taxable', 'Value before GST'), ...profitColumns,
    ],
    query: (tenantId, from, to) => Prisma.sql`WITH ${sold(tenantId, from, to)}
      SELECT r.name AS route, count(DISTINCT p.id) AS customers, count(DISTINCT invoice_id) AS invoices, ${profit}
      FROM sold JOIN party p ON p.tenant_id = ${tenantId}::uuid AND p.id = sold.party_id
      LEFT JOIN route r ON r.tenant_id = p.tenant_id AND r.id = p.route_id GROUP BY r.id, r.name`,
    order: 'taxable DESC, route',
  },
  purchase_register: {
    permission: 'bills.view',
    dates: 'range',
    columns: [
      { key: 'date', title: 'Date', kind: 'date' }, text('number', 'Number'), text('supplierNumber', 'Supplier bill'), text('party', 'Supplier'),
      text('gstin', 'GSTIN'), money('taxable', 'Value before GST'), money('gst', 'GST'), money('total', 'Total'),
    ],
    query: (tenantId, from, to) => Prisma.sql`
      SELECT d.date, n.issued_at AS seq, n.formatted AS number, d."supplierNumber", p.name AS party, p.gstin, d.taxable, d.gst, d.total, d.open_page, d.id AS open_id
      FROM (
        SELECT id, party_id, posting_date AS date, supplier_number AS "supplierNumber", goods_total + charges AS taxable,
          cgst + sgst + igst + cess AS gst, total, 'bills' AS open_page
        FROM supplier_bill WHERE tenant_id = ${tenantId}::uuid AND NOT is_cancelled AND posting_date BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT id, party_id, return_date, NULL, -goods_total, -(cgst + sgst + igst + cess), -total, 'purchase-returns'
        FROM purchase_return WHERE tenant_id = ${tenantId}::uuid AND NOT is_cancelled AND bill_id IS NOT NULL
          AND return_date BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT id, party_id, credit_date, supplier_number, -goods_total, -(cgst + sgst + igst + cess), -total, 'supplier-credits'
        FROM supplier_credit WHERE tenant_id = ${tenantId}::uuid AND NOT is_cancelled AND credit_date BETWEEN ${from}::date AND ${to}::date) d
      JOIN party p ON p.tenant_id = ${tenantId}::uuid AND p.id = d.party_id
      LEFT JOIN document_number n ON n.tenant_id = ${tenantId}::uuid AND n.document_id = d.id`,
    order: 'date, seq',
  },
  purchases_by_supplier: {
    permission: 'bills.view',
    dates: 'range',
    columns: [text('party', 'Supplier'), money('taxable', 'Value before GST')],
    query: (tenantId, from, to) => Prisma.sql`WITH ${bought(tenantId, from, to)}
      SELECT p.name AS party, sum(amount) AS taxable, 'suppliers' AS open_page, p.id AS open_id
      FROM bought JOIN party p ON p.tenant_id = ${tenantId}::uuid AND p.id = bought.party_id GROUP BY p.id, p.name`,
    order: 'taxable DESC, party',
  },
  purchases_by_item: {
    permission: 'bills.view',
    dates: 'range',
    columns: [text('item', 'Item'), { key: 'quantity', title: 'Quantity', kind: 'quantity' }, text('unit', 'Unit'), money('taxable', 'Value before GST')],
    query: (tenantId, from, to) => Prisma.sql`WITH ${bought(tenantId, from, to)}
      SELECT i.name AS item, u.code AS unit, sum(quantity) AS quantity, sum(amount) AS taxable, 'items' AS open_page, i.id AS open_id
      FROM bought JOIN item i ON i.tenant_id = ${tenantId}::uuid AND i.id = bought.item_id
      JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id GROUP BY i.id, i.name, u.code`,
    order: 'taxable DESC, item',
  },
  money_register: {
    permission: 'accounts.view',
    dates: 'range',
    columns: [
      { key: 'date', title: 'Date', kind: 'date' }, text('number', 'Number'), text('party', 'Name'), text('mode', 'How'), text('reference', 'Reference'),
      money('received', 'Received'), money('paid', 'Paid'),
    ],
    query: (tenantId, from, to) => Prisma.sql`
      SELECT v.voucher_date AS date, n.issued_at AS seq, n.formatted AS number, coalesce(p.name, a.name) AS party, v.mode, v.reference,
        CASE v.kind WHEN 'receipt' THEN v.amount ELSE 0 END AS received, CASE v.kind WHEN 'payment' THEN v.amount ELSE 0 END AS paid
      FROM money_voucher v
      LEFT JOIN party p ON p.tenant_id = v.tenant_id AND p.id = v.party_id
      LEFT JOIN account a ON a.tenant_id = v.tenant_id AND a.id = v.other_account_id
      LEFT JOIN document_number n ON n.tenant_id = v.tenant_id AND n.document_id = v.id
      WHERE v.tenant_id = ${tenantId}::uuid AND v.kind IN ('receipt', 'payment') AND v.voucher_date BETWEEN ${from}::date AND ${to}::date
        AND NOT EXISTS (SELECT 1 FROM journal j JOIN journal r ON r.tenant_id = j.tenant_id AND r.reverses_id = j.id
          WHERE j.tenant_id = v.tenant_id AND j.source_id = v.id)`,
    order: 'date, seq',
  },
  stock_value: {
    permission: 'costs.view',
    dates: 'day',
    columns: [
      text('item', 'Item'), { key: 'quantity', title: 'Quantity', kind: 'quantity' }, text('unit', 'Unit'),
      { key: 'rate', title: 'Average cost', kind: 'money' }, money('value', 'Value'),
    ],
    query: (tenantId, _from, to) => Prisma.sql`
      SELECT i.name AS item, u.code AS unit, sum(m.quantity) AS quantity, sum(m.value) AS value,
        CASE WHEN sum(m.quantity) > 0 THEN sum(m.value) / sum(m.quantity) END AS rate, 'items' AS open_page, i.id AS open_id
      FROM stock_movement m JOIN item i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
      JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
      WHERE m.tenant_id = ${tenantId}::uuid AND m.effective_date <= ${to}::date
      GROUP BY i.id, i.name, u.code HAVING sum(m.quantity) <> 0 OR sum(m.value) <> 0`,
    order: 'value DESC, item',
  },
  stock_summary: {
    permission: 'stock.view',
    dates: 'range',
    columns: [
      text('item', 'Item'), text('unit', 'Unit'), { key: 'opening', title: 'Opening', kind: 'quantity' }, { key: 'in', title: 'In', kind: 'quantity' },
      { key: 'out', title: 'Out', kind: 'quantity' }, { key: 'closing', title: 'Closing', kind: 'quantity' },
    ],
    // Moving goods between warehouses changes nothing for the company.
    query: (tenantId, from, to) => Prisma.sql`
      SELECT i.name AS item, u.code AS unit, 'items' AS open_page, i.id AS open_id,
        coalesce(sum(m.quantity) FILTER (WHERE m.effective_date < ${from}::date), 0) AS opening,
        coalesce(sum(m.quantity) FILTER (WHERE m.effective_date >= ${from}::date AND m.quantity > 0), 0) AS "in",
        coalesce(-sum(m.quantity) FILTER (WHERE m.effective_date >= ${from}::date AND m.quantity < 0), 0) AS "out",
        sum(m.quantity) AS closing
      FROM stock_movement m JOIN item i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
      JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
      WHERE m.tenant_id = ${tenantId}::uuid AND m.effective_date <= ${to}::date AND m.source_type NOT IN ('stock_transfer', 'job_work_challan', 'job_work_return') AND m.quantity <> 0
      GROUP BY i.id, i.name, u.code`,
    order: 'item',
  },
  slow_items: {
    permission: 'stock.view',
    dates: 'none',
    columns: [
      text('item', 'Item'), { key: 'quantity', title: 'In stock', kind: 'quantity' }, text('unit', 'Unit'),
      { ...money('value', 'Value'), permission: 'costs.view' }, { key: 'lastSold', title: 'Last sold', kind: 'date' },
      { key: 'days', title: 'Days since', kind: 'count' },
    ],
    query: (tenantId, _from, to) => Prisma.sql`
      SELECT i.name AS item, u.code AS unit, c.quantity, c.value, s.last AS "lastSold",
        ${to}::date - coalesce(s.last, s.first) AS days, 'items' AS open_page, i.id AS open_id
      FROM item_cost c JOIN item i ON i.tenant_id = c.tenant_id AND i.id = c.item_id
      JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
      CROSS JOIN LATERAL (SELECT max(m.effective_date) FILTER (WHERE m.source_type IN ('sales_invoice', 'delivery') AND m.quantity < 0
          AND m.reverses_id IS NULL) AS last, min(m.effective_date) AS first
        FROM stock_movement m WHERE m.tenant_id = c.tenant_id AND m.item_id = c.item_id) s
      WHERE c.tenant_id = ${tenantId}::uuid AND c.quantity > 0`,
    order: 'days DESC, item',
  },
  late_from_suppliers: {
    permission: 'purchase_orders.view',
    dates: 'day',
    columns: lateColumns,
    query: (tenantId, _from, to) => Prisma.sql`
      SELECT o.expected_date AS expected, ${to}::date - o.expected_date AS "daysLate", n.formatted AS number, p.name AS party,
        i.name AS item, l.quantity - got.quantity AS quantity, u.code AS unit, 'purchase-orders' AS open_page, o.id AS open_id
      FROM purchase_order o
      JOIN purchase_order_line l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
      JOIN item i ON i.tenant_id = l.tenant_id AND i.id = l.item_id AND i.kind = 'stocked'
      JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
      JOIN party p ON p.tenant_id = o.tenant_id AND p.id = o.party_id
      LEFT JOIN document_number n ON n.tenant_id = o.tenant_id AND n.document_id = o.id
      CROSS JOIN LATERAL (SELECT coalesce(sum(g.quantity), 0) AS quantity FROM goods_receipt_line g
        JOIN goods_receipt h ON h.tenant_id = g.tenant_id AND h.id = g.receipt_id AND NOT h.is_cancelled
        WHERE g.tenant_id = l.tenant_id AND g.order_line_id = l.id) got
      WHERE o.tenant_id = ${tenantId}::uuid AND NOT o.is_cancelled AND NOT o.is_closed
        AND o.expected_date < ${to}::date AND l.quantity > got.quantity`,
    order: 'expected, number, item',
  },
  late_to_customers: {
    permission: 'sales_orders.view',
    dates: 'day',
    columns: lateColumns,
    query: (tenantId, _from, to) => Prisma.sql`
      SELECT o.due_date AS expected, ${to}::date - o.due_date AS "daysLate", n.formatted AS number, p.name AS party,
        i.name AS item, l.quantity - ${TAKEN} AS quantity, u.code AS unit, 'sales-orders' AS open_page, o.id AS open_id
      FROM sales_order o
      JOIN sales_order_line l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
      JOIN item i ON i.tenant_id = l.tenant_id AND i.id = l.item_id AND i.kind = 'stocked'
      JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
      JOIN party p ON p.tenant_id = o.tenant_id AND p.id = o.party_id
      LEFT JOIN document_number n ON n.tenant_id = o.tenant_id AND n.document_id = o.id
      WHERE o.tenant_id = ${tenantId}::uuid AND o.kind = 'order' AND NOT o.is_cancelled AND NOT o.is_closed
        AND o.due_date < ${to}::date AND l.quantity > ${TAKEN}`,
    order: 'expected, number, item',
  },
};

export const listReports = ({ permissions }: Ctx): ReportList =>
  REPORTS.filter((key) => permissions.has(library[key].permission)).map((key) => ({ key, dates: library[key].dates }));

/** Names below come from this file and never from a request. */
const shown = ({ key, kind }: Column, name = `"${key}"`) => {
  switch (kind) {
    case 'money':
      return `${name}::numeric(18,2)::text`;
    case 'quantity':
      return `trim_scale(${name})::text`;
    case 'percent':
      return `round(${name}, 1)::text`;
    default:
      return `${name}::text`;
  }
};

type Query = z.output<typeof reportQuerySchema>;
const SCREEN_ROWS = 500;
/** An Excel file holds this many rows at most; choose shorter dates for more. */
const FILE_ROWS = 50_000;

/** What each salesperson earned on what they sold, as in the report by salesperson. */
export async function commissionOf({ tx, tenantId }: Ctx, from: string, to: string): Promise<Map<string, string>> {
  const rows = await tx.$queryRaw<{ id: string; amount: string }[]>`
    WITH ${sold(tenantId, from, to)}
    SELECT p.id, round(sum(sold.amount) * p.commission / 100, 2)::text AS amount
    FROM sold JOIN salesperson p ON p.tenant_id = ${tenantId}::uuid AND p.id = sold.salesperson_id GROUP BY p.id, p.commission`;
  return new Map(rows.map((row) => [row.id, row.amount]));
}

export async function runReport(ctx: Ctx, key: ReportKey, query: Query, limit = SCREEN_ROWS): Promise<ReportResult> {
  const { tx, tenantId, permissions } = ctx;
  const report = library[key];
  need(ctx, report.permission);
  const today = todayInIndia();
  if (report.dates === 'range' && !query.from) throw invalid('query.from', 'Choose the dates');
  if (report.dates !== 'none' && !query.to) throw invalid('query.to', 'Choose the date');
  const columns = report.columns.filter((column) => !column.permission || permissions.has(column.permission));
  const inner = report.query(tenantId, query.from ?? today, query.to ?? today);
  const words = columns.filter((column) => column.kind === 'text').map((column) => `"${column.key}"`);
  const wanted = query.q
    ? Prisma.sql`WHERE position(lower(${query.q}) IN lower(concat_ws(' ', ${Prisma.raw(words.join(', ') || "''")}))) > 0`
    : Prisma.empty;
  // One query for rows and one for totals, both over the same filtered set.
  const rows = await tx.$queryRaw<(Record<string, string | null> & { open_page?: string | null; open_id?: string | null })[]>`
    SELECT ${Prisma.raw(columns.map((column) => `${shown(column)} AS "${column.key}"`).join(', '))}
      ${hasLink(inner) ? Prisma.raw(', open_page, open_id::text') : Prisma.empty}
    FROM (${inner}) r ${wanted} ORDER BY ${Prisma.raw(orderOf(report.order))} LIMIT ${limit}`;
  const sums = columns.map((column) => (column.sum ? shown(column, `coalesce(sum("${column.key}"), 0)`) : 'NULL::text'));
  const [total] = await tx.$queryRaw<{ count: number; totals: (string | null)[] }[]>`
    SELECT count(*)::int AS count, ARRAY[${Prisma.raw(sums.join(', '))}] AS totals FROM (${inner}) r ${wanted}`;
  return {
    columns: columns.map(({ key: name, kind }) => ({ key: name, kind })),
    rows: rows.map((row) => ({
      cells: columns.map((column) => row[column.key] ?? null),
      open: row.open_page && row.open_id ? { page: row.open_page, id: row.open_id } : null,
    })),
    totals: total?.totals ?? [],
    count: total?.count ?? 0,
  };
}

const hasLink = (query: Prisma.Sql) => query.sql.includes('open_id');
/** Sorts by the real values and not by the text that is sent, where "10" comes before "9". */
const orderOf = (order: string) => order.split(', ').map((part) => part.replace(/^(\w+)/, 'r."$1"')).join(', ');

export async function exportReport(ctx: Ctx, key: ReportKey, query: Query) {
  const { columns, rows, totals, count } = await runReport(ctx, key, query, FILE_ROWS);
  const kinds = columns.map((column) => column.kind);
  const cell = (value: string | null, index: number) =>
    value === null ? null : ['money', 'quantity', 'count', 'percent'].includes(kinds[index] ?? '') ? Number(value) : value;
  const name = key.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
  return {
    fileName: `${[key.replaceAll('_', '-'), query.from, query.to].filter(Boolean).join('-')}.xlsx`,
    data: await writeSheet(name, columns.map((column) => library[key].columns.find((c) => c.key === column.key)?.title ?? column.key), [
      ...rows.map((row) => row.cells.map(cell)),
      ...(count > rows.length ? [[`Only the first ${rows.length} of ${count} rows are here. Choose shorter dates.`]] : []),
      ...(totals.some((value) => value !== null) ? [totals.map((value, i) => (i === 0 ? 'Total' : cell(value, i)))] : []),
    ]),
  };
}
