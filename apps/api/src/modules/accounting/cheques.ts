import {
  type Cheque,
  type ChequeDirection,
  type ChequePage,
  type chequeQuerySchema,
  type CreateCheques,
  type Permission,
  todayInIndia,
  type VoucherInput,
} from '@erp/shared';
import type { z } from 'zod';
import { type Ctx, fromDate, invalid, need, toDate } from '../../kernel/context.ts';
import { sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';

const PAGE = 50;
const VIEW: Record<ChequeDirection, Permission> = { received: 'receipts.view', issued: 'payments.view' };
const KEEP: Record<ChequeDirection, Permission[]> = { received: ['receipts.create', 'receipts.post'], issued: ['payments.post'] };

/** Cheques by number are taken one at a time, so the same one cannot be entered twice at once. */
export async function createCheques(ctx: Ctx, input: CreateCheques): Promise<string[]> {
  const { tx, tenantId, actor } = ctx;
  const { direction, partyId, bankName, notes, cheques } = input;
  const received = direction === 'received';
  need(ctx, ...KEEP[direction]);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`cheques:${tenantId}`}, 0))`;
  const party = await tx.party.findFirst({ where: { tenantId, id: partyId } });
  if (!party || !(received ? party.isCustomer : party.isSupplier)) throw invalid('partyId', 'Choose who the cheque is from or for');
  const account = input.moneyAccountId
    ? await tx.account.findFirst({ where: { tenantId, id: input.moneyAccountId, isActive: true, moneyKind: 'bank' } })
    : null;
  if (!received && !account) throw invalid('moneyAccountId', 'Choose a bank account');
  for (const [index, cheque] of cheques.entries()) {
    const [same] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM post_dated_cheque WHERE tenant_id = ${tenantId}::uuid AND direction = ${direction}
        AND cheque_number = ${cheque.number} AND NOT is_returned
        AND CASE WHEN ${received} THEN party_id = ${partyId}::uuid AND bank_name IS NOT DISTINCT FROM ${bankName}
          ELSE money_account_id = ${account?.id ?? null}::uuid END`;
    if (same) throw invalid(`cheques.${index}.number`, 'This cheque was entered already');
  }
  const made = await tx.postDatedCheque.createManyAndReturn({
    select: { id: true },
    data: cheques.map((cheque) => ({
      tenantId,
      direction,
      partyId,
      chequeNumber: cheque.number,
      chequeDate: toDate(cheque.date),
      bankName: received ? bankName : null,
      amount: cheque.amount,
      moneyAccountId: received ? null : (account?.id ?? null),
      notes,
      createdBy: actor.userId,
    })),
  });
  return made.map((row) => row.id);
}

const BOUNCED = sql`EXISTS (SELECT 1 FROM journal j JOIN journal r ON r.tenant_id = j.tenant_id AND r.reverses_id = j.id
  WHERE j.tenant_id = c.tenant_id AND j.source_id = c.voucher_id AND j.reverses_id IS NULL)`;
/** Not given back, and not used or used without success. */
const OPEN = sql`NOT c.is_returned AND (c.voucher_id IS NULL OR ${BOUNCED})`;

export async function listCheques(ctx: Ctx, query: z.output<typeof chequeQuerySchema>): Promise<ChequePage> {
  const { tx, tenantId } = ctx;
  need(ctx, VIEW[query.direction]);
  const today = todayInIndia();
  const skip = Number(query.after ?? 0);
  const like = `%${query.q.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;
  const items = await tx.$queryRaw<Cheque[]>`
    SELECT c.id, c.direction, c.party_id AS "partyId", p.name AS party, c.cheque_number AS number,
      c.cheque_date::text AS date, c.bank_name AS "bankName", c.amount::text, c.money_account_id AS "moneyAccountId", c.notes,
      CASE WHEN c.is_returned THEN 'returned' WHEN c.voucher_id IS NULL THEN 'held' WHEN ${BOUNCED} THEN 'bounced' ELSE 'used' END AS state,
      c.cheque_date <= ${today}::date AS "isDue", c.cheque_date + interval '3 months' < ${today}::date AS "isTooOld",
      n.formatted AS "voucherNumber", c.return_reason AS "returnReason"
    FROM post_dated_cheque c
    JOIN party p ON p.tenant_id = c.tenant_id AND p.id = c.party_id
    LEFT JOIN document_number n ON n.tenant_id = c.tenant_id AND n.document_id = c.voucher_id
    WHERE c.tenant_id = ${tenantId}::uuid AND c.direction = ${query.direction}
      AND (p.name ILIKE ${like} OR c.cheque_number ILIKE ${like}) AND (${query.show === 'all'} OR (${OPEN}))
    ORDER BY c.cheque_date, c.id LIMIT ${PAGE + 1} OFFSET ${skip}`;
  return {
    items: items.slice(0, PAGE),
    nextAfter: items.length > PAGE ? String(skip + PAGE) : null,
    open: await openCheques(ctx, query.direction, { by: today }),
  };
}

/** Cheques that can still be used. `due` counts those with a date up to `by`. */
export async function openCheques(
  { tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>,
  direction: ChequeDirection,
  { by, partyId = null }: { by: string; partyId?: string | null },
): Promise<ChequePage['open']> {
  const [row] = await tx.$queryRaw<ChequePage['open'][]>`
    SELECT count(*)::int AS count, coalesce(sum(c.amount), 0)::numeric(18,2)::text AS total,
      (count(*) FILTER (WHERE c.cheque_date <= ${by}::date))::int AS "dueCount",
      coalesce(sum(c.amount) FILTER (WHERE c.cheque_date <= ${by}::date), 0)::numeric(18,2)::text AS "dueTotal"
    FROM post_dated_cheque c
    WHERE c.tenant_id = ${tenantId}::uuid AND c.direction = ${direction}
      AND (${partyId}::uuid IS NULL OR c.party_id = ${partyId}::uuid) AND ${OPEN}`;
  return row ?? { count: 0, total: '0.00', dueCount: 0, dueTotal: '0.00' };
}

/** Holds the cheque, so that it cannot be used and given back at the same time. */
async function lockOpen({ tx, tenantId }: Ctx, id: string) {
  const held = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM post_dated_cheque WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  if (held.length === 0) throw notFound();
  const [open] = await tx.$queryRaw<{ id: string }[]>`
    SELECT c.id FROM post_dated_cheque c WHERE c.tenant_id = ${tenantId}::uuid AND c.id = ${id}::uuid AND ${OPEN}`;
  if (!open) throw new AppError('cheque_used', 'This cheque was used or given back already');
  return tx.postDatedCheque.findFirstOrThrow({ where: { tenantId, id } });
}

/** Given back, lost or replaced: it will not go to the bank. */
export async function returnCheque(ctx: Ctx, id: string, reason: string): Promise<void> {
  const found = await ctx.tx.postDatedCheque.findFirst({ where: { tenantId: ctx.tenantId, id } });
  if (!found) throw notFound();
  need(ctx, ...KEEP[found.direction as ChequeDirection]);
  await lockOpen(ctx, id);
  await ctx.tx.postDatedCheque.updateMany({ where: { tenantId: ctx.tenantId, id }, data: { isReturned: true, returnReason: reason } });
}

/** The receipt or payment must be exactly this cheque. Called while it is posted. */
export async function readCheque(ctx: Ctx, input: VoucherInput): Promise<void> {
  if (!input.chequeId) return;
  const cheque = await lockOpen(ctx, input.chequeId);
  if (input.kind !== (cheque.direction === 'received' ? 'receipt' : 'payment')) throw invalid('chequeId', 'Wrong kind of cheque');
  if (input.partyId !== cheque.partyId) throw invalid('partyId', 'The cheque is from or for someone else');
  if (input.mode !== 'cheque') throw invalid('mode', 'Choose cheque');
  if (input.amount !== cheque.amount.toFixed(2)) throw invalid('amount', 'Not the amount of the cheque');
  if (cheque.moneyAccountId && input.moneyAccountId !== cheque.moneyAccountId) throw invalid('moneyAccountId', 'The cheque is on another account');
  if (input.date < fromDate(cheque.chequeDate)) throw invalid('date', 'Before the date of the cheque');
}
export async function useCheque({ tx, tenantId }: Ctx, chequeId: string | null, voucherId: string): Promise<void> {
  if (chequeId) await tx.postDatedCheque.updateMany({ where: { tenantId, id: chequeId }, data: { voucherId } });
}
