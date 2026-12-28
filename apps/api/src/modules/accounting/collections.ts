import {
  type acceptCollectionSchema,
  type Collection,
  type collectSchema,
  Money,
  todayInIndia,
} from '@erp/shared';
import type { z } from 'zod';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { membersWith, notify } from '../../kernel/notifications.ts';
import { createCheques } from './cheques.ts';
import { voucherCommands } from './vouchers.ts';

/**
 * Money taken by a salesperson. Nothing is posted until the office accepts it, as with post-dated
 * cheques. Who may collect from whom is decided by the caller.
 */

const SHOWN = 200;
/** A bank no longer pays a cheque this old. */
const CHEQUE_MONTHS = 3;

const monthsBefore = (date: string, months: number) => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCMonth(day.getUTCMonth() - months);
  return day.toISOString().slice(0, 10);
};

export async function createCollection(
  ctx: Ctx,
  input: Omit<z.output<typeof collectSchema>, 'takenOn'> & { collectedOn: string; salespersonId: string | null },
): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const { id, partyId, chequeNumber, chequeDate, collectedOn } = input;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`collections:${tenantId}:${partyId}`}, 0))`;
  const sent = await tx.fieldCollection.findFirst({ where: { tenantId, id } });
  if (sent) {
    if (sent.createdBy !== actor.userId || sent.partyId !== partyId) throw new AppError('conflict', 'Already used');
    return;
  }
  if (chequeDate && chequeDate < monthsBefore(collectedOn, CHEQUE_MONTHS)) throw invalid('chequeDate', 'Too old for the bank to pay');
  if (chequeNumber) {
    const same = await tx.fieldCollection.findFirst({
      where: { tenantId, partyId, chequeNumber, bankName: input.bankName, refusedReason: null },
    });
    if (same) throw invalid('chequeNumber', 'This cheque was entered already');
  }
  const party = await tx.party.findFirstOrThrow({ where: { tenantId, id: partyId } });
  await tx.fieldCollection.create({
    data: {
      ...input,
      tenantId,
      collectedOn: toDate(collectedOn),
      chequeDate: chequeDate ? toDate(chequeDate) : null,
      createdBy: actor.userId,
    },
  });
  await notify(tx, tenantId, await membersWith(tx, 'receipts.post', actor.userId), 'collection_waiting', {
    name: party.name,
    amount: Money.of(input.amount).toString(),
  });
}

/** Those still waiting, or the latest of all. `by` keeps to what one person entered. */
export async function listCollections({ tx, tenantId }: Ctx, { show, by = null }: { show: 'waiting' | 'all'; by?: string | null }): Promise<Collection[]> {
  return tx.$queryRaw<Collection[]>`
    SELECT c.id, c.party_id AS "partyId", p.name AS party, p.phone, coalesce(s.name, u.name, '') AS "takenBy",
      c.collected_on::text AS "collectedOn", c.mode, c.amount::text, c.reference, c.bank_name AS "bankName",
      c.cheque_number AS "chequeNumber", c.cheque_date::text AS "chequeDate", c.notes,
      CASE WHEN c.decided_at IS NULL THEN 'waiting' WHEN c.refused_reason IS NOT NULL THEN 'refused'
        WHEN ${BOUNCED} THEN 'bounced' ELSE 'accepted' END AS state,
      n.formatted AS number, c.refused_reason AS "refusedReason"
    FROM field_collection c
    JOIN party p ON p.tenant_id = c.tenant_id AND p.id = c.party_id
    LEFT JOIN salesperson s ON s.tenant_id = c.tenant_id AND s.id = c.salesperson_id
    LEFT JOIN app_user u ON u.id = c.created_by
    LEFT JOIN post_dated_cheque q ON q.tenant_id = c.tenant_id AND q.id = c.cheque_id
    LEFT JOIN document_number n ON n.tenant_id = c.tenant_id AND n.document_id = coalesce(c.voucher_id, q.voucher_id)
    WHERE c.tenant_id = ${tenantId}::uuid AND (${show === 'all'} OR c.decided_at IS NULL)
      AND (${by}::uuid IS NULL OR c.created_by = ${by}::uuid)
    ORDER BY c.decided_at IS NULL DESC, c.collected_on DESC, c.created_at DESC
    LIMIT ${show === 'all' || by ? SHOWN : 1000}`;
}
/** The receipt made from it was cancelled: the cheque came back, or the entry was wrong. */
const BOUNCED = sql`EXISTS (SELECT 1 FROM journal j JOIN journal r ON r.tenant_id = j.tenant_id AND r.reverses_id = j.id
  WHERE j.tenant_id = c.tenant_id AND j.source_id = c.voucher_id AND j.reverses_id IS NULL)`;

/** Collected and not yet decided, for one customer. */
export async function waitingAmount({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, partyId: string): Promise<Money> {
  const { _sum } = await tx.fieldCollection.aggregate({ where: { tenantId, partyId, decidedAt: null }, _sum: { amount: true } });
  return Money.of(_sum.amount?.toFixed(2) ?? '0');
}

/** Holds it, so that it cannot be accepted and refused at the same time. */
async function lockWaiting({ tx, tenantId }: Ctx, id: string) {
  const held = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM field_collection WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  if (held.length === 0) throw notFound();
  const row = await tx.fieldCollection.findFirstOrThrow({ where: { tenantId, id } });
  if (row.decidedAt) throw new AppError('conflict', 'This was accepted or refused already');
  return row;
}

const decided = ({ actor }: Ctx) => ({ decidedAt: new Date(), decidedBy: actor.userId });

export async function acceptCollection(ctx: Ctx, id: string, input: z.output<typeof acceptCollectionSchema>): Promise<{ number: string | null }> {
  const { tx, tenantId } = ctx;
  const row = await lockWaiting(ctx, id);
  const chequeDate = row.chequeDate ? fromDate(row.chequeDate) : null;
  const amount = row.amount.toFixed(2);
  if (chequeDate && chequeDate > todayInIndia()) {
    // Not money yet: it waits in the register, and the customer still owes it.
    const [chequeId] = await createCheques(ctx, {
      direction: 'received', partyId: row.partyId, bankName: row.bankName, moneyAccountId: null, notes: row.notes,
      cheques: [{ number: row.chequeNumber ?? '', date: chequeDate, amount }],
    });
    await tx.fieldCollection.updateMany({ where: { tenantId, id }, data: { chequeId: chequeId ?? null, ...decided(ctx) } });
    return { number: null };
  }
  if (!input.moneyAccountId) throw invalid('moneyAccountId', 'Choose a cash or bank account');
  if (input.date < fromDate(row.collectedOn)) throw invalid('date', 'Before the money was taken');
  if (chequeDate && input.date < chequeDate) throw invalid('date', 'Before the date of the cheque');
  const made = await voucherCommands.receipt.post(
    {
      kind: 'receipt', date: input.date, moneyAccountId: input.moneyAccountId, partyId: row.partyId, accountId: null,
      mode: row.mode as 'cash', reference: row.chequeNumber ?? row.reference, amount,
      discount: input.discount, tds: input.tds, settlements: input.settlements, narration: row.notes,
      statementLineId: null, chequeId: null,
    },
    ctx,
  );
  await tx.fieldCollection.updateMany({ where: { tenantId, id }, data: { voucherId: made.id, ...decided(ctx) } });
  return { number: made.number };
}

export async function refuseCollection(ctx: Ctx, id: string, reason: string): Promise<void> {
  await lockWaiting(ctx, id);
  await ctx.tx.fieldCollection.updateMany({ where: { tenantId: ctx.tenantId, id }, data: { refusedReason: reason, ...decided(ctx) } });
}
