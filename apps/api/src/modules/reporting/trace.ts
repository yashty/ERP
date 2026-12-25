import { type BatchFound, decimal, todayInIndia, type Trace } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { likeText } from '../../kernel/documents.ts';
import { notFound } from '../../kernel/errors.ts';
import { writeSheets } from '../masters/index.ts';

/**
 * Where a batch came from and who got it.
 * An order that was filled from several batches counts as made from all of them: nobody can tell the packs apart, and a
 * recall must not miss one. Goods without batches are named, but cannot be followed further.
 */

export async function searchBatches({ tx, tenantId }: Ctx, q: string): Promise<BatchFound> {
  if (q === '') return [];
  return tx.$queryRaw<BatchFound>`
    SELECT b.item_id AS "itemId", i.name AS item, u.code AS unit, b.id AS "batchId", b.batch_number AS number, b.expiry_date::text AS "expiryDate"
    FROM batch b JOIN item i ON i.tenant_id = b.tenant_id AND i.id = b.item_id JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    WHERE b.tenant_id = ${tenantId}::uuid AND (b.batch_number ILIKE ${likeText(q)} OR i.name ILIKE ${likeText(q)})
    ORDER BY lower(b.batch_number) = lower(${q}) DESC, b.id DESC LIMIT 30`;
}

interface Goods {
  itemId: string;
  item: string;
  unit: string;
  batchId: string | null;
  number: string | null;
  quantity: string;
}
const keyOf = (goods: Pick<Goods, 'itemId' | 'batchId'>) => `${goods.itemId}|${goods.batchId}`;

/** Follows a batch through production, step by step: `back` to its materials, or `on` to what was made with it. */
async function follow({ tx, tenantId }: Ctx, start: string, way: 'back' | 'on'): Promise<Goods[]> {
  const seen = new Map<string, Goods>();
  const [from, to] = way === 'on' ? [['material', 'returned'], ['product', 'byproduct']] : [['product', 'byproduct'], ['material', 'returned']];
  const jobs = new Set<string>();
  let batches = [start];
  while (batches.length > 0) {
    // One order is one piece of work, however many entries it has. What came back unused was not in it.
    const found = await tx.$queryRaw<{ id: string }[]>`
      SELECT coalesce(e.order_id, e.id) AS id FROM production_entry_line l
      JOIN production_entry e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id AND NOT e.is_cancelled
      WHERE l.tenant_id = ${tenantId}::uuid AND l.batch_id = ANY (${batches}::uuid[]) AND l.role = ANY (${from})
      GROUP BY 1, l.batch_id HAVING sum(CASE l.role WHEN 'returned' THEN -l.quantity ELSE l.quantity END) > 0`;
    const next = [...new Set(found.map((row) => row.id))].filter((id) => !jobs.has(id));
    for (const id of next) jobs.add(id);
    if (next.length === 0) break;
    const goods = await tx.$queryRaw<Goods[]>`
      SELECT l.item_id AS "itemId", i.name AS item, u.code AS unit, l.batch_id AS "batchId", b.batch_number AS number,
        trim_scale(sum(CASE l.role WHEN 'returned' THEN -l.quantity ELSE l.quantity END))::text AS quantity
      FROM production_entry_line l
      JOIN production_entry e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id AND NOT e.is_cancelled
      JOIN item i ON i.tenant_id = l.tenant_id AND i.id = l.item_id JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
      LEFT JOIN batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id
      WHERE l.tenant_id = ${tenantId}::uuid AND l.role = ANY (${to})
        AND (e.order_id = ANY (${next}::uuid[]) OR (e.order_id IS NULL AND e.id = ANY (${next}::uuid[])))
      GROUP BY 1, 2, 3, 4, 5 HAVING sum(CASE l.role WHEN 'returned' THEN -l.quantity ELSE l.quantity END) > 0
      ORDER BY i.name, b.batch_number`;
    batches = [];
    for (const row of goods) {
      const before = seen.get(keyOf(row));
      if (!before && row.batchId && row.batchId !== start) batches.push(row.batchId);
      seen.set(keyOf(row), before ? { ...before, quantity: decimal(before.quantity).plus(row.quantity).toFixed() } : row);
    }
  }
  return [...seen.values()];
}

interface Moved extends Omit<Goods, 'quantity'> {
  sourceType: string;
  number: string | null;
  document: string | null;
  date: string;
  partyId: string;
  name: string;
  phone: string | null;
  quantity: string;
}
/** Goods of these batches that went to customers or came from suppliers. Cancelled documents cancel themselves out. */
async function moved({ tx, tenantId }: Ctx, batchIds: string[], sources: string[]): Promise<Moved[]> {
  return tx.$queryRaw<Moved[]>`
    WITH went AS (
      SELECT m.source_type, m.source_id, m.item_id, m.batch_id, sum(m.quantity) AS quantity FROM stock_movement m
      WHERE m.tenant_id = ${tenantId}::uuid AND m.batch_id = ANY (${batchIds}::uuid[]) AND m.source_type = ANY (${sources})
        AND m.item_id IN (SELECT item_id FROM batch WHERE tenant_id = ${tenantId}::uuid AND id = ANY (${batchIds}::uuid[]))
      GROUP BY 1, 2, 3, 4 HAVING sum(m.quantity) <> 0
    ), documents AS (
      SELECT id, party_id, delivery_date AS date FROM delivery WHERE tenant_id = ${tenantId}::uuid AND id IN (SELECT source_id FROM went)
      UNION ALL SELECT id, party_id, invoice_date FROM sales_invoice WHERE tenant_id = ${tenantId}::uuid AND id IN (SELECT source_id FROM went)
      UNION ALL SELECT id, party_id, note_date FROM sales_note WHERE tenant_id = ${tenantId}::uuid AND id IN (SELECT source_id FROM went)
      UNION ALL SELECT id, party_id, receipt_date FROM goods_receipt WHERE tenant_id = ${tenantId}::uuid AND id IN (SELECT source_id FROM went)
      UNION ALL SELECT id, party_id, bill_date FROM supplier_bill WHERE tenant_id = ${tenantId}::uuid AND id IN (SELECT source_id FROM went)
      UNION ALL SELECT id, party_id, return_date FROM purchase_return WHERE tenant_id = ${tenantId}::uuid AND id IN (SELECT source_id FROM went)
    )
    SELECT w.source_type AS "sourceType", w.item_id AS "itemId", i.name AS item, u.code AS unit, w.batch_id AS "batchId", b.batch_number AS number,
      n.formatted AS document, d.date::text AS date, p.id AS "partyId", p.name, p.phone, trim_scale(w.quantity)::text AS quantity
    FROM went w JOIN documents d ON d.id = w.source_id
    JOIN party p ON p.tenant_id = ${tenantId}::uuid AND p.id = d.party_id
    JOIN item i ON i.tenant_id = p.tenant_id AND i.id = w.item_id JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    JOIN batch b ON b.tenant_id = p.tenant_id AND b.id = w.batch_id
    LEFT JOIN document_number n ON n.tenant_id = p.tenant_id AND n.document_id = w.source_id
    ORDER BY lower(p.name), p.id, i.name, d.date, w.source_id`;
}

/** One line for each party and batch. `back`: the document type that brings goods back. */
function byParty(rows: readonly Moved[], back: string): NonNullable<Trace['customers']> {
  const lines = new Map<string, NonNullable<Trace['customers']>[number]>();
  for (const { sourceType, document, date, quantity, ...row } of rows) {
    const key = `${row.partyId}|${row.batchId}`;
    const line = lines.get(key) ?? { ...row, quantity: '0', returned: '0', documents: [] };
    const amount = decimal(quantity).abs();
    const isBack = sourceType === back;
    lines.set(key, {
      ...line,
      quantity: (isBack ? decimal(line.quantity).minus(amount) : decimal(line.quantity).plus(amount)).toFixed(),
      returned: isBack ? decimal(line.returned).plus(amount).toFixed() : line.returned,
      documents: isBack ? line.documents : [...line.documents, { number: document, date }],
    });
  }
  return [...lines.values()];
}

export async function trace(ctx: Ctx, batchId: string): Promise<Trace> {
  const { tx, tenantId, permissions } = ctx;
  const batch = await tx.batch.findUnique({ where: { tenantId_id: { tenantId, id: batchId } }, include: { item: { include: { unit: true } } } });
  if (!batch) throw notFound();
  const madeFrom = await follow(ctx, batchId, 'back');
  const wentInto = await follow(ctx, batchId, 'on');
  const idsOf = (goods: Goods[]) => [batchId, ...goods.flatMap((row) => row.batchId ?? [])];
  const customers = permissions.has('customers.view')
    ? byParty(await moved(ctx, idsOf(wentInto), ['delivery', 'sales_invoice', 'credit_note']), 'credit_note')
    : null;
  const suppliers = permissions.has('suppliers.view')
    ? byParty(await moved(ctx, idsOf(madeFrom), ['goods_receipt', 'supplier_bill', 'purchase_return']), 'purchase_return')
    : null;
  const places = await tx.stockPosition.findMany({
    where: { tenantId, batchId: { in: idsOf(wentInto) }, quantity: { not: 0 } },
    include: { warehouse: true, batch: true, item: { include: { unit: true } } },
    orderBy: [{ item: { name: 'asc' } }, { warehouse: { name: 'asc' } }],
  });
  return {
    batch: {
      itemId: batch.itemId, item: batch.item.name, unit: batch.item.unit.code, batchId, number: batch.batchNumber,
      expiryDate: batch.expiryDate?.toISOString().slice(0, 10) ?? null,
    },
    madeFrom,
    wentInto,
    customers,
    suppliers,
    inStock: places.map((place) => ({
      itemId: place.itemId, item: place.item.name, unit: place.item.unit.code, batchId: place.batchId, number: place.batch?.batchNumber ?? null,
      warehouse: place.warehouse.name, quantity: decimal(place.quantity.toFixed()).toFixed(),
    })),
  };
}

export async function exportTrace(ctx: Ctx, batchId: string) {
  const { batch, customers, suppliers, madeFrom, wentInto, inStock } = await trace(ctx, batchId);
  const goods = (row: { item: string; number: string | null; quantity: string; unit: string }) => [row.item, row.number ?? '', Number(row.quantity), row.unit];
  const parties = (name: string, rows: NonNullable<Trace['customers']>) => ({
    name,
    headers: [name.slice(0, -1), 'Phone', 'Item', 'Batch', 'Quantity', 'Unit', 'Returned', 'Documents'],
    rows: rows.map((row) => [
      row.name, row.phone ?? '', ...goods(row), Number(row.returned), row.documents.map((d) => `${d.number ?? ''} (${d.date})`).join(', '),
    ]),
  });
  const headers = ['Item', 'Batch', 'Quantity', 'Unit'];
  return {
    fileName: `batch-${batch.number.replace(/[^\w-]+/g, '-')}-${todayInIndia()}.xlsx`,
    data: await writeSheets([
      ...(customers ? [parties('Customers', customers)] : []),
      { name: 'In stock', headers: [...headers, 'Warehouse'], rows: inStock.map((row) => [...goods(row), row.warehouse]) },
      { name: 'Went into', headers, rows: wentInto.map(goods) },
      { name: 'Made from', headers, rows: madeFrom.map(goods) },
      ...(suppliers ? [parties('Suppliers', suppliers)] : []),
    ]),
  };
}
