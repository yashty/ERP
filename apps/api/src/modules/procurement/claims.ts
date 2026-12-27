import {
  type Claim,
  type ClaimDetail,
  type claimEntrySchema,
  type ClaimList,
  type ClaimState,
  type createClaimSchema,
  Money,
  todayInIndia,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { type Ctx, invalid, toDate } from '../../kernel/context.ts';
import { sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { ensureSeries, issueNumber } from '../../kernel/numbering.ts';
import { readParty } from '../masters/index.ts';

/** What suppliers owe for claims, followed until it has come. See docs/adr/0037-beside-the-main-path.md. */

type Row = Omit<Claim, 'open' | 'state'>;

async function rows({ tx, tenantId }: Ctx, id: string | null): Promise<Claim[]> {
  const found = await tx.$queryRaw<Row[]>`
    SELECT c.id, n.formatted AS number, c.party_id AS "partyId", p.name AS party, c.kind, c.claim_date::text AS date, c.details,
      c.amount::text AS claimed,
      (SELECT e.amount::text FROM claim_entry e WHERE e.tenant_id = c.tenant_id AND e.claim_id = c.id AND e.kind = 'decided'
        ORDER BY e.id DESC LIMIT 1) AS accepted,
      (SELECT coalesce(sum(e.amount), 0)::numeric(18,2)::text FROM claim_entry e
        WHERE e.tenant_id = c.tenant_id AND e.claim_id = c.id AND e.kind = 'received') AS received
    FROM claim c JOIN party p ON p.tenant_id = c.tenant_id AND p.id = c.party_id
    JOIN document_number n ON n.tenant_id = c.tenant_id AND n.document_id = c.id
    WHERE c.tenant_id = ${tenantId}::uuid AND ${id === null ? sql`TRUE` : sql`c.id = ${id}::uuid`}
    ORDER BY c.claim_date, c.id`;
  return found.map((row) => {
    const owed = Money.of(row.accepted ?? row.claimed);
    const left = owed.minus(Money.of(row.received));
    const open = left.compare(Money.ZERO) > 0 ? left : Money.ZERO;
    let state: ClaimState = row.accepted === null ? 'claimed' : 'accepted';
    if (owed.isZero()) state = 'rejected';
    else if (open.isZero()) state = 'settled';
    return { ...row, open: open.toString(), state };
  });
}

export async function listClaims(ctx: Ctx, { show }: { show: 'open' | 'all' }): Promise<ClaimList> {
  const all = await rows(ctx, null);
  return {
    items: show === 'all' ? all : all.filter((claim) => claim.state === 'claimed' || claim.state === 'accepted'),
    open: Money.sum(all.map((claim) => Money.of(claim.open))).toString(),
  };
}

export async function getClaim(ctx: Ctx, id: string): Promise<ClaimDetail> {
  const [claim] = await rows(ctx, id);
  if (!claim) throw notFound();
  const entries = await ctx.tx.$queryRaw<ClaimDetail['entries']>`
    SELECT e.id, e.kind, e.entry_date::text AS date, e.amount::text AS amount, e.reference, u.name AS "createdBy"
    FROM claim_entry e JOIN app_user u ON u.id = e.created_by
    WHERE e.tenant_id = ${ctx.tenantId}::uuid AND e.claim_id = ${id}::uuid ORDER BY e.id`;
  return { ...claim, entries };
}

export async function createClaim(ctx: Ctx, input: z.output<typeof createClaimSchema>): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  if (input.date > todayInIndia()) throw new AppError('date_in_future', 'This date is in the future');
  await readParty(ctx, input.partyId, 'supplier');
  const id = uuidv7();
  await tx.claim.create({
    data: { id, tenantId, partyId: input.partyId, kind: input.kind, claimDate: toDate(input.date), amount: input.amount, details: input.details, createdBy: actor.userId },
  });
  await ensureSeries(tx, { tenantId, userId: actor.userId }, 'claim');
  const { formatted } = await issueNumber(tx, tenantId, { type: 'claim', id, date: input.date });
  return { id, number: formatted };
}

export async function addClaimEntry(ctx: Ctx, claimId: string, input: z.output<typeof claimEntrySchema>): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  // Two people must not record the same money twice without seeing each other.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`claim:${claimId}`}, 0))`;
  const [claim] = await rows(ctx, claimId);
  if (!claim) throw notFound();
  if (input.date > todayInIndia()) throw new AppError('date_in_future', 'This date is in the future');
  if (input.date < claim.date) throw invalid('date', 'Before the claim was made');
  const amount = Money.of(input.amount);
  if (input.kind === 'decided') {
    if (amount.compare(Money.of(claim.received)) < 0) throw invalid('amount', 'More than that has already come');
  } else {
    const total = Money.of(claim.received).plus(amount);
    if (total.compare(Money.ZERO) < 0 || total.compare(Money.of(claim.accepted ?? claim.claimed)) > 0) throw invalid('amount', 'More than is still to come');
  }
  await tx.claimEntry.create({
    data: {
      id: uuidv7(), tenantId, claimId, kind: input.kind, entryDate: toDate(input.date), amount: input.amount,
      reference: input.reference || null, createdBy: actor.userId,
    },
  });
}
