import {
  type Agreement,
  type AgreementInput,
  decimal,
  type DocumentQuery,
  lineAmount,
  Money,
  todayInIndia,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, inLineUnit, listDocuments, lockDocument, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { ensureSeries, issueNumber } from '../../kernel/numbering.ts';
import { readItemLines, readParty } from './lines.ts';

/** Long agreements. Sales and purchases use them the same way. See docs/adr/0038-long-agreements.md. */

type Side = 'sales' | 'purchase';
type Decimal = ReturnType<typeof decimal>;
/** What orders have taken of an agreement, by item, in the item's unit. Only the module of the orders knows. */
export type Drawn = (ctx: Ctx, agreementId: string) => Promise<Map<string, Decimal>>;

const PARTY = { sales: 'customer', purchase: 'supplier' } as const;
const NUMBERED = { sales: 'sales_agreement', purchase: 'purchase_agreement' } as const;

export async function createAgreement(ctx: Ctx, side: Side, input: AgreementInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  await readParty(ctx, input.partyId, PARTY[side]);
  const lines = await readItemLines(ctx, input.lines);
  const id = uuidv7();
  const amounts = input.lines.map((line) => lineAmount(line.quantity, line.price, line.discount));
  await tx.agreement.create({
    data: {
      id,
      tenantId,
      side,
      partyId: input.partyId,
      agreementDate: toDate(input.date),
      validFrom: toDate(input.validFrom),
      validTo: toDate(input.validTo),
      reference: input.reference,
      notes: input.notes,
      total: Money.sum(amounts).toString(),
      createdBy: actor.userId,
    },
  });
  await tx.agreementLine.createMany({
    data: input.lines.map((given, index) => ({
      id: uuidv7(),
      tenantId,
      agreementId: id,
      lineNo: index + 1,
      itemId: given.itemId,
      unitId: given.unitId,
      unitQuantity: given.quantity,
      quantity: lines[index]?.quantity ?? '',
      price: given.price,
      discount: given.discount,
      amount: (amounts[index] ?? Money.ZERO).toString(),
    })),
  });
  await ensureSeries(tx, { tenantId, userId: actor.userId }, NUMBERED[side]);
  const { formatted } = await issueNumber(tx, tenantId, { type: NUMBERED[side], id, date: input.date });
  return { id, number: formatted };
}

async function find({ tx, tenantId }: Ctx, side: Side, id: string) {
  const row = await tx.agreement.findFirst({
    where: { tenantId, id, side },
    include: { party: true, lines: { include: { item: true, unit: true }, orderBy: { lineNo: 'asc' } } },
  });
  if (!row) throw notFound();
  return row;
}

export async function listAgreements(ctx: Ctx, side: Side, query: DocumentQuery, seesPrice: boolean) {
  return listDocuments(
    ctx,
    query,
    sql`SELECT a.id, a.party_id, a.agreement_date AS date, p.name, a.reference, a.total,
        CASE WHEN a.is_cancelled THEN 'cancelled' WHEN a.is_closed OR a.valid_to < ${todayInIndia()}::date THEN 'closed' ELSE 'open' END AS state
      FROM agreement a JOIN party p ON p.tenant_id = a.tenant_id AND p.id = a.party_id
      WHERE a.tenant_id = ${ctx.tenantId}::uuid AND a.side = ${side}`,
    { showTotal: seesPrice },
  );
}

export async function getAgreement(ctx: Ctx, side: Side, id: string, drawn: Drawn, seesPrice: boolean): Promise<Agreement> {
  const row = await find(ctx, side, id);
  const taken = await drawn(ctx, id);
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.agreementDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : row.isClosed || fromDate(row.validTo) < todayInIndia() ? 'closed' : 'open',
    partyId: row.partyId,
    party: row.party.name,
    validFrom: fromDate(row.validFrom),
    validTo: fromDate(row.validTo),
    reference: row.reference,
    total: seesPrice ? row.total.toFixed(2) : null,
    lines: row.lines.map((line) => {
      const used = taken.get(line.itemId) ?? decimal('0');
      const left = decimal(plain(line.quantity)).minus(used);
      return {
        id: line.id,
        itemId: line.itemId,
        item: line.item.name,
        unitId: line.unitId,
        unit: line.unit.code,
        quantity: plain(line.unitQuantity),
        batch: null,
        price: seesPrice ? plain(line.price) : null,
        discount: plain(line.discount),
        amount: seesPrice ? line.amount.toFixed(2) : null,
        drawn: inLineUnit(used, line),
        left: left.isNegative() ? '0' : inLineUnit(left, line),
      };
    }),
  };
}

/**
 * Holds an agreement still and checks an order against it: the same party, a date inside it, the agreed
 * price, and no more than is left. Free goods are not drawn.
 */
export async function drawOnAgreement(
  ctx: Ctx,
  side: Side,
  drawn: Drawn,
  order: {
    agreementId: string;
    partyId: string;
    date: string;
    /** `quantity` is in the item's unit. */
    lines: readonly { itemId: string; unitId: string; quantity: string; price: string; discount: string; free: boolean }[];
  },
): Promise<void> {
  await lockDocument(ctx, 'agreement', order.agreementId);
  const row = await find(ctx, side, order.agreementId);
  if (row.partyId !== order.partyId) throw invalid('agreementId', 'The agreement is with someone else');
  if (row.isClosed) throw new AppError('nothing_to_post', 'This agreement is closed');
  if (order.date < fromDate(row.validFrom) || order.date > fromDate(row.validTo)) throw invalid('date', 'Outside the agreement');
  const taken = await drawn(ctx, order.agreementId);
  for (const [index, given] of order.lines.entries()) {
    if (given.free) continue;
    const agreed = row.lines.find((line) => line.itemId === given.itemId);
    if (!agreed) throw invalid(`lines.${index}.itemId`, 'Not on the agreement');
    if (agreed.unitId !== given.unitId) throw invalid(`lines.${index}.unitId`, 'The agreement counts in another unit');
    if (!decimal(given.price).equals(plain(agreed.price)) || !decimal(given.discount).equals(plain(agreed.discount))) {
      throw invalid(`lines.${index}.price`, 'The agreement has another price');
    }
    const before = taken.get(given.itemId) ?? decimal('0');
    const total = before.plus(given.quantity);
    if (total.greaterThan(plain(agreed.quantity))) {
      const left = decimal(plain(agreed.quantity)).minus(before);
      throw new AppError('quantity_left', 'More than the agreement has left', [{ path: agreed.item.name, message: inLineUnit(left, agreed) }]);
    }
    taken.set(given.itemId, total);
  }
}

export async function closeAgreement(ctx: Ctx, side: Side, id: string): Promise<void> {
  await find(ctx, side, id);
  await lockDocument(ctx, 'agreement', id);
  await ctx.tx.agreement.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data: { isClosed: true } });
}

export async function cancelAgreement(ctx: Ctx, side: Side, id: string): Promise<void> {
  const { tx, tenantId } = ctx;
  await find(ctx, side, id);
  await lockDocument(ctx, 'agreement', id);
  const where = { tenantId, agreementId: id, isCancelled: false };
  const orders = side === 'sales' ? await tx.salesOrder.count({ where }) : await tx.purchaseOrder.count({ where });
  if (orders > 0) throw new AppError('has_later_documents', 'Orders were made from this agreement');
  await tx.agreement.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}
