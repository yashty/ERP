import { decimal, type DocumentQuery, type DocumentRow, Money } from '@erp/shared';
import { AppError, notFound } from './errors.ts';
import type { Ctx } from './context.ts';
import { Prisma } from '../generated/prisma/client.ts';

/** Things every kind of document does the same way. */

export const PAGE = 50;
export const likeText = (q: string) => `%${q.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;

export function pageOf<T>(rows: T[], after: string | undefined): { items: T[]; nextAfter: string | null } {
  return { items: rows.slice(0, PAGE), nextAfter: rows.length > PAGE ? String(Number(after ?? 0) + PAGE) : null };
}

/**
 * One page of a document list, newest first. `select` returns id, party_id, date, name, reference,
 * total and state for this company's documents.
 */
export async function listDocuments(
  { tx, tenantId }: Ctx,
  query: DocumentQuery,
  select: Prisma.Sql,
  options: { showTotal: boolean } = { showTotal: true },
): Promise<{ items: DocumentRow[]; nextAfter: string | null }> {
  const { q, after, partyId, show } = query;
  const rows = await tx.$queryRaw<DocumentRow[]>`
    SELECT d.id, n.formatted AS number, d.date::text AS date, d.name, d.reference, d.total::text AS total, d.state
    FROM (${select}) d
    LEFT JOIN document_number n ON n.tenant_id = ${tenantId}::uuid AND n.document_id = d.id
    WHERE (${partyId ?? null}::uuid IS NULL OR d.party_id = ${partyId ?? null}::uuid)
      AND (${show} = 'all' OR d.state IN ('open', 'part', 'sent', 'draft', 'released', 'started'))
      AND (${q} = '' OR d.name ILIKE ${likeText(q)} OR n.formatted ILIKE ${likeText(q)} OR d.reference ILIKE ${likeText(q)})
    ORDER BY d.date DESC, d.id DESC LIMIT ${PAGE + 1} OFFSET ${Number(after ?? 0)}`;
  return pageOf(options.showTotal ? rows : rows.map((row) => ({ ...row, total: null })), after);
}

export const sql = Prisma.sql;
export const joinSql = Prisma.join;

type DocumentTable =
  | 'stock_transfer'
  | 'stock_adjustment'
  | 'purchase_requisition'
  | 'rfq'
  | 'agreement'
  | 'purchase_order'
  | 'goods_receipt'
  | 'supplier_bill'
  | 'purchase_return'
  | 'supplier_credit'
  | 'freight_charge'
  | 'self_invoice'
  | 'sales_order'
  | 'delivery'
  | 'sales_invoice'
  | 'sales_note'
  | 'production_entry'
  | 'job_work_challan'
  | 'job_work_return'
  | 'gst_setoff'
  | 'tax_payment';

/** Holds a document still until commit, so its state cannot change while we act on it. */
export async function lockDocument({ tx, tenantId }: Ctx, table: DocumentTable, id: string): Promise<void> {
  const rows = await tx.$queryRaw<{ cancelled: boolean }[]>`
    SELECT is_cancelled AS cancelled FROM ${Prisma.raw(table)}
    WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  if (!rows[0]) throw notFound();
  if (rows[0].cancelled) throw new AppError('already_reversed', 'This is already cancelled');
}

/** The number of a document and who made it. */
export async function headOf({ tx, tenantId }: Ctx, document: { id: string; createdBy: string }) {
  const number = await tx.documentNumber.findFirst({ where: { tenantId, documentId: document.id } });
  const person = await tx.appUser.findUnique({ where: { id: document.createdBy } });
  return { id: document.id, number: number?.formatted ?? null, createdBy: person?.name ?? '' };
}

/** A quantity without needless zeros: 12.000 is 12. */
export const plain = (value: { toFixed: () => string }) => value.toFixed();

type Decimal = ReturnType<typeof decimal>;
export const money = (value: { toFixed: (digits: number) => string }) => Money.of(value.toFixed(2));

/** Turns a quantity in the item's unit into the unit of a document line: 24 pieces are 2 boxes. */
export function inLineUnit(base: Decimal, line: { quantity: { toFixed: () => string }; unitQuantity: { toFixed: () => string } }): string {
  return base.times(plain(line.unitQuantity)).dividedBy(plain(line.quantity)).toDecimalPlaces(3).toFixed();
}

/** The part of a value that goes with some of its goods. The last part takes what is left, so no paisa is lost. */
export function shareOf(line: { quantity: Decimal; value: Money }, used: { quantity: Decimal; value: Money }, quantity: Decimal): Money {
  if (line.quantity.minus(used.quantity).equals(quantity)) return line.value.minus(used.value);
  return Money.round(decimal(line.value.toString()).times(quantity).dividedBy(line.quantity));
}
