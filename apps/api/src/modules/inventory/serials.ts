import {
  decimal,
  type DocumentSerials,
  type MissingSerials,
  type Permission,
  type SerialList,
  type SerialRecord,
  todayInIndia,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { type Ctx, fromDate, invalid, need, toDate } from '../../kernel/context.ts';
import { likeText, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';

/**
 * Serial numbers. A person writes them against a document; the history of each piece must stay possible:
 * nothing is sold that is not here. See docs/adr/0041-serial-numbers.md.
 */

const RIGHTS: Record<SerialRecord, { view: Permission; change: Permission }> = {
  goods_receipt: { view: 'goods_receipts.view', change: 'goods_receipts.post' },
  supplier_bill: { view: 'bills.view', change: 'bills.post' },
  sales_invoice: { view: 'invoices.view', change: 'invoices.create' },
  delivery: { view: 'deliveries.view', change: 'deliveries.post' },
  sales_note: { view: 'credit_notes.view', change: 'credit_notes.create' },
  purchase_return: { view: 'purchase_returns.view', change: 'purchase_returns.post' },
};

/**
 * Lines that move pieces, of this company's documents that stand. An invoice for delivered goods and a
 * bill for received goods move nothing.
 */
const movingLines = (tenantId: string) => sql`(
  SELECT 'goods_receipt' AS record_type, h.id AS record_id, l.item_id, l.quantity, h.receipt_date AS date, h.created_at, h.party_id
    FROM goods_receipt h JOIN goods_receipt_line l ON l.tenant_id = h.tenant_id AND l.receipt_id = h.id
    WHERE h.tenant_id = ${tenantId}::uuid AND NOT h.is_cancelled
  UNION ALL SELECT 'supplier_bill', h.id, l.item_id, l.quantity, h.posting_date, h.created_at, h.party_id
    FROM supplier_bill h JOIN supplier_bill_line l ON l.tenant_id = h.tenant_id AND l.bill_id = h.id
    WHERE h.tenant_id = ${tenantId}::uuid AND NOT h.is_cancelled AND l.kind = 'goods' AND l.receipt_line_id IS NULL
  UNION ALL SELECT 'sales_invoice', h.id, l.item_id, l.quantity, h.invoice_date, h.created_at, h.party_id
    FROM sales_invoice h JOIN sales_invoice_line l ON l.tenant_id = h.tenant_id AND l.invoice_id = h.id
    WHERE h.tenant_id = ${tenantId}::uuid AND NOT h.is_cancelled AND l.delivery_line_id IS NULL
  UNION ALL SELECT 'delivery', h.id, l.item_id, l.quantity, h.delivery_date, h.created_at, h.party_id
    FROM delivery h JOIN delivery_line l ON l.tenant_id = h.tenant_id AND l.delivery_id = h.id
    WHERE h.tenant_id = ${tenantId}::uuid AND NOT h.is_cancelled
  UNION ALL SELECT 'sales_note', h.id, l.item_id, l.quantity, h.note_date, h.created_at, h.party_id
    FROM sales_note h JOIN sales_note_line l ON l.tenant_id = h.tenant_id AND l.note_id = h.id
    WHERE h.tenant_id = ${tenantId}::uuid AND NOT h.is_cancelled AND h.reason = 'return' AND l.quantity IS NOT NULL
  UNION ALL SELECT 'purchase_return', h.id, l.item_id, l.quantity, h.return_date, h.created_at, h.party_id
    FROM purchase_return h JOIN purchase_return_line l ON l.tenant_id = h.tenant_id AND l.return_id = h.id
    WHERE h.tenant_id = ${tenantId}::uuid AND NOT h.is_cancelled)`;

/** Events of documents that still stand. */
const standing = (tenantId: string) => sql`(
  SELECT e.* FROM serial_event e WHERE e.tenant_id = ${tenantId}::uuid AND (e.record_type = 'opening' OR EXISTS (
    SELECT 1 FROM ${movingLines(tenantId)} m WHERE m.record_type = e.record_type AND m.record_id = e.record_id AND m.item_id = e.item_id)))`;

interface DocumentLine {
  itemId: string;
  item: string;
  quantity: string;
  date: Date;
  createdAt: Date;
  months: number | null;
}

/** The tracked items of one document. Not found: no such document that stands. */
async function linesOf(ctx: Ctx, type: SerialRecord, id: string): Promise<DocumentLine[]> {
  const { tx, tenantId } = ctx;
  const rows = await tx.$queryRaw<(DocumentLine & { tracked: boolean })[]>`
    SELECT i.id AS "itemId", i.name AS item, sum(m.quantity)::text AS quantity, min(m.date) AS date,
      min(m.created_at) AS "createdAt", i.warranty_months AS months, i.track_serial AS tracked
    FROM ${movingLines(tenantId)} m JOIN item i ON i.tenant_id = ${tenantId}::uuid AND i.id = m.item_id
    WHERE m.record_type = ${type} AND m.record_id = ${id}::uuid
    GROUP BY i.id ORDER BY i.name`;
  if (rows.length === 0) {
    // A document that moves nothing, such as an invoice for delivered goods, is still a document.
    const [made] = await tx.$queryRaw<unknown[]>`SELECT 1 FROM document_number WHERE tenant_id = ${tenantId}::uuid AND document_id = ${id}::uuid`;
    if (!made) throw notFound();
  }
  return rows.filter((row) => row.tracked);
}

export async function documentSerials(ctx: Ctx, type: SerialRecord, id: string): Promise<DocumentSerials> {
  need(ctx, RIGHTS[type].view);
  const lines = await linesOf(ctx, type, id);
  const saved = await ctx.tx.serialEvent.findMany({ where: { tenantId: ctx.tenantId, recordType: type, recordId: id }, orderBy: { serial: 'asc' } });
  return lines.map((line) => ({
    itemId: line.itemId,
    item: line.item,
    expected: decimal(line.quantity).floor().toNumber(),
    serials: saved.filter((event) => event.itemId === line.itemId).map((event) => event.serial),
  }));
}

const IN = new Set(['opening', 'goods_receipt', 'supplier_bill']);

/** Where a piece is after its events in order, or what is wrong with them. */
function stateAfter(events: readonly { recordType: string }[]): 'none' | 'here' | 'sold' | 'sent_back' | null {
  let state: 'none' | 'here' | 'sold' | 'sent_back' = 'none';
  for (const { recordType } of events) {
    if (IN.has(recordType)) {
      if (state !== 'none' && state !== 'sent_back') return null;
      state = 'here';
    } else if (recordType === 'sales_note') {
      if (state !== 'sold') return null;
      state = 'here';
    } else {
      if (state !== 'here') return null;
      state = recordType === 'purchase_return' ? 'sent_back' : 'sold';
    }
  }
  return state;
}

/** The history of these pieces must still make sense. */
async function checkHistory({ tx, tenantId }: Ctx, itemId: string, serials: readonly string[]): Promise<void> {
  const events = await tx.$queryRaw<{ serial: string; recordType: string }[]>`
    SELECT serial, record_type AS "recordType" FROM ${standing(tenantId)} e
    WHERE item_id = ${itemId}::uuid AND serial = ANY (${serials}::text[])
    ORDER BY event_date, happened_at, id`;
  const wrong = serials.filter((serial) => stateAfter(events.filter((event) => event.serial === serial)) === null);
  if (wrong.length > 0) {
    throw new AppError('serial_wrong', 'These numbers do not fit what happened to the piece', wrong.slice(0, 20).map((serial) => ({ path: serial, message: serial })));
  }
}

const later = (date: Date, months: number) => {
  const day = date.getUTCDate();
  const until = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  // The same day, or the last one of a shorter month.
  until.setUTCDate(Math.min(day, new Date(Date.UTC(until.getUTCFullYear(), until.getUTCMonth() + 1, 0)).getUTCDate()));
  return until;
};

/** One company writes serials one at a time, so two documents cannot take the same piece. */
const lock = ({ tx, tenantId }: Ctx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`serials:${tenantId}`}, 0))`;

export async function saveSerials(ctx: Ctx, type: SerialRecord, id: string, input: { itemId: string; serials: string[] }): Promise<void> {
  need(ctx, RIGHTS[type].change);
  const { tx, tenantId, actor } = ctx;
  await lock(ctx);
  const line = (await linesOf(ctx, type, id)).find((l) => l.itemId === input.itemId);
  if (!line) throw invalid('itemId', 'No item of this document with serial numbers');
  if (input.serials.length > decimal(line.quantity).floor().toNumber()) throw invalid('serials', 'More numbers than pieces');
  const where = { tenantId, recordType: type, recordId: id, itemId: input.itemId };
  const before = (await tx.serialEvent.findMany({ where })).map((event) => event.serial);
  await tx.serialEvent.deleteMany({ where });
  const sold = type === 'sales_invoice' || type === 'delivery';
  await tx.serialEvent.createMany({
    data: input.serials.map((serial) => ({
      id: uuidv7(), tenantId, itemId: input.itemId, serial, recordType: type, recordId: id,
      eventDate: line.date, happenedAt: line.createdAt,
      warrantyUntil: sold && line.months ? later(line.date, line.months) : null,
      createdBy: actor.userId,
    })),
  });
  await checkHistory(ctx, input.itemId, [...new Set([...before, ...input.serials])]);
}

export async function saveOpeningSerials(ctx: Ctx, input: { itemId: string; serials: string[] }): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  await lock(ctx);
  const item = await tx.item.findUnique({ where: { tenantId_id: { tenantId, id: input.itemId } } });
  if (!item) throw notFound();
  if (!item.trackSerial) throw invalid('itemId', 'This item has no serial numbers');
  const stock = await tx.stockPosition.aggregate({ where: { tenantId, itemId: input.itemId }, _sum: { quantity: true } });
  const [known] = await tx.$queryRaw<{ here: number }[]>`
    SELECT count(*)::int AS here FROM (SELECT DISTINCT ON (serial) record_type FROM ${standing(tenantId)} e
      WHERE item_id = ${input.itemId}::uuid ORDER BY serial, event_date DESC, happened_at DESC, id DESC) last
    WHERE record_type IN ('opening', 'goods_receipt', 'supplier_bill', 'sales_note')`;
  const room = decimal(stock._sum.quantity?.toFixed() ?? '0').floor().minus(known?.here ?? 0);
  if (room.lessThan(input.serials.length)) throw invalid('serials', 'More numbers than pieces in stock without one');
  // Before everything else that happened to them.
  const long = toDate('2000-01-01');
  await tx.serialEvent.createMany({
    data: input.serials.map((serial) => ({
      id: uuidv7(), tenantId, itemId: input.itemId, serial, recordType: 'opening', eventDate: long, happenedAt: long, createdBy: actor.userId,
    })),
  });
  await checkHistory(ctx, input.itemId, input.serials);
}

/** Pieces whose number holds the text, with where each came from and went. */
export async function findSerials({ tx, tenantId }: Ctx, q: string): Promise<SerialList> {
  if (q === '') return [];
  return tx.$queryRaw<SerialList>`
    WITH e AS (SELECT * FROM ${standing(tenantId)} s WHERE serial ILIKE ${likeText(q)}),
    told AS (
      SELECT e.*, m.party_id, n.formatted AS number FROM e
      LEFT JOIN LATERAL (SELECT party_id FROM ${movingLines(tenantId)} m
        WHERE m.record_type = e.record_type AND m.record_id = e.record_id LIMIT 1) m ON true
      LEFT JOIN document_number n ON n.tenant_id = ${tenantId}::uuid AND n.document_id = e.record_id)
    SELECT last.serial, i.id AS "itemId", i.name AS item,
      CASE WHEN last.record_type IN ('sales_invoice', 'delivery') THEN 'sold'
        WHEN last.record_type = 'purchase_return' THEN 'sent_back' ELSE 'here' END AS state,
      supplier.name AS supplier, bought.number AS "boughtNumber", bought.event_date::text AS "boughtOn",
      customer.name AS customer, sold.number AS "soldNumber", sold.event_date::text AS "soldOn",
      sold.warranty_until::text AS "warrantyUntil"
    FROM (SELECT DISTINCT ON (item_id, serial) * FROM told ORDER BY item_id, serial, event_date DESC, happened_at DESC, id DESC) last
    JOIN item i ON i.tenant_id = ${tenantId}::uuid AND i.id = last.item_id
    LEFT JOIN LATERAL (SELECT * FROM told t WHERE t.item_id = last.item_id AND t.serial = last.serial
      AND t.record_type IN ('goods_receipt', 'supplier_bill') ORDER BY t.event_date DESC, t.happened_at DESC LIMIT 1) bought ON true
    LEFT JOIN party supplier ON supplier.tenant_id = ${tenantId}::uuid AND supplier.id = bought.party_id
    -- The sale that still holds: a piece that came back is not sold.
    LEFT JOIN LATERAL (SELECT * FROM told t WHERE t.item_id = last.item_id AND t.serial = last.serial
      AND last.record_type IN ('sales_invoice', 'delivery') AND t.id = last.id) sold ON true
    LEFT JOIN party customer ON customer.tenant_id = ${tenantId}::uuid AND customer.id = sold.party_id
    ORDER BY last.serial, i.name LIMIT 100`;
}

export async function missingSerials({ tx, tenantId, permissions }: Ctx): Promise<MissingSerials> {
  const seen = (Object.keys(RIGHTS) as SerialRecord[]).filter((type) => permissions.has(RIGHTS[type].view));
  const since = toDate(todayInIndia());
  since.setUTCDate(since.getUTCDate() - 90);
  const rows = await tx.$queryRaw<(Omit<MissingSerials[number], 'date'> & { date: Date })[]>`
    SELECT m.record_type AS "recordType", m.record_id AS "recordId", n.formatted AS number, min(m.date) AS date, i.name AS item,
      (floor(sum(m.quantity)) - (SELECT count(*) FROM serial_event e WHERE e.tenant_id = ${tenantId}::uuid
        AND e.record_type = m.record_type AND e.record_id = m.record_id AND e.item_id = i.id))::int AS missing
    FROM ${movingLines(tenantId)} m
    JOIN item i ON i.tenant_id = ${tenantId}::uuid AND i.id = m.item_id AND i.track_serial
    LEFT JOIN document_number n ON n.tenant_id = ${tenantId}::uuid AND n.document_id = m.record_id
    WHERE m.record_type = ANY (${seen}::text[]) AND m.date >= ${since}
    GROUP BY m.record_type, m.record_id, n.formatted, i.id
    HAVING floor(sum(m.quantity)) > (SELECT count(*) FROM serial_event e WHERE e.tenant_id = ${tenantId}::uuid
      AND e.record_type = m.record_type AND e.record_id = m.record_id AND e.item_id = i.id)
    ORDER BY min(m.date), n.formatted, i.name LIMIT 200`;
  return rows.map((row) => ({ ...row, date: fromDate(row.date) }));
}
