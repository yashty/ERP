import {
  EXPENSE_CATEGORIES,
  type FinancialYear,
  financialYearLabel,
  financialYearOf,
  INCOME_CATEGORIES,
  Money,
  type Period,
  type PeriodChecklist,
  type PostResult,
  todayInIndia,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Prisma } from '../../kernel/db.ts';
import { defineCommand, submit } from '../../kernel/approvals.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { stale } from '../masters/index.ts';
import { type Ctx, fromDate, invalid, need, toDate } from '../../kernel/context.ts';
import { openingStatus } from './journals.ts';
import { ensureYear, postJournal, reverseJournal } from './ledger.ts';
import { recordsThatDiffer } from './reports.ts';

interface Change {
  status: Period['status'];
  reason: string | null;
  rowVersion: number;
}

const toPeriod = (row: { id: string; startsOn: Date; endsOn: Date; status: string; rowVersion: number }): Period => ({
  id: row.id,
  startsOn: fromDate(row.startsOn),
  endsOn: fromDate(row.endsOn),
  status: row.status as Period['status'],
  rowVersion: row.rowVersion,
});

export async function listYears(ctx: Ctx): Promise<FinancialYear[]> {
  const { tx, tenantId } = ctx;
  const { booksFrom } = await openingStatus(ctx);
  const now = financialYearOf(todayInIndia());
  const years: FinancialYear[] = [];
  const closings = await tx.journal.findMany({ where: { tenantId, sourceType: 'year_close' } });
  const undone = new Set(closings.map((journal) => journal.reversesId));
  for (let year = now; year >= financialYearOf(booksFrom); year--) {
    await ensureYear(tx, tenantId, ctx.actor.userId, year);
    const periods = await tx.accountingPeriod.findMany({
      where: { tenantId, startsOn: { gte: toDate(`${year}-04-01`), lte: toDate(`${year + 1}-03-31`) } },
      orderBy: { startsOn: 'asc' },
    });
    years.push({
      year,
      label: financialYearLabel(year),
      closed: closings.some((j) => !j.reversesId && !undone.has(j.id) && fromDate(j.postingDate) === `${year + 1}-03-31`),
      periods: periods.map(toPeriod),
    });
  }
  return years;
}

async function lockPeriod({ tx, tenantId }: Ctx, id: string): Promise<Period> {
  // Waits for postings into this month to finish, so none are missed by the checks.
  await tx.$queryRaw`SELECT 1 FROM accounting_period WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const row = await tx.accountingPeriod.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!row) throw notFound();
  return toPeriod(row);
}

export async function checklist(ctx: Ctx, id: string): Promise<PeriodChecklist> {
  const { tx, tenantId } = ctx;
  const row = await tx.accountingPeriod.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!row) throw notFound();
  const { difference } = await openingStatus(ctx);
  const [counts] = await tx.$queryRaw<{ waiting: number; unmatched: number }[]>`
    SELECT (SELECT count(*)::int FROM approval_request WHERE tenant_id = ${tenantId}::uuid AND status = 'waiting'
        AND summary ->> 'date' BETWEEN ${fromDate(row.startsOn)} AND ${fromDate(row.endsOn)}) AS waiting,
      (SELECT count(*)::int FROM bank_statement_line s WHERE s.tenant_id = ${tenantId}::uuid
        AND s.line_date BETWEEN ${row.startsOn}::date AND ${row.endsOn}::date
        AND NOT EXISTS (SELECT 1 FROM bank_match m WHERE m.tenant_id = s.tenant_id AND m.statement_line_id = s.id))
        AS unmatched`;
  const check = (name: PeriodChecklist[number]['check'], count: number, blocking: boolean) => ({
    check: name,
    ok: count === 0,
    blocking,
    count,
  });
  return [
    check(
      'earlier_open',
      await tx.accountingPeriod.count({ where: { tenantId, startsOn: { lt: row.startsOn }, status: { not: 'closed' } } }),
      true,
    ),
    check('records_differ', await recordsThatDiffer(ctx), true),
    check('opening_difference', difference === '0.00' ? 0 : 1, false),
    check('approvals_waiting', counts?.waiting ?? 0, false),
    check('bank_unmatched', counts?.unmatched ?? 0, false),
  ];
}

async function setStatus({ tx, tenantId }: Ctx, id: string, status: Period['status'], rowVersion: number) {
  const { count } = await tx.accountingPeriod.updateMany({
    where: { tenantId, id, rowVersion },
    data: { status, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
}

/** Opening a closed month changes reports that may already have been filed, so an owner must agree. */
const reopen = defineCommand<Change & { periodId: string }>({
  type: 'period_reopen',
  postPermission: () => 'periods.reopen',
  approvePermission: () => 'periods.reopen',
  triggers: () => Promise.resolve([{ trigger: 'period_reopen' as const, amount: null }]),
  summary: async (input, { tx, tenantId }) => {
    const row = await tx.accountingPeriod.findUnique({ where: { tenantId_id: { tenantId, id: input.periodId } } });
    return { date: row ? fromDate(row.startsOn) : null, text: input.reason };
  },
  post: async (input, ctx) => {
    const { tx, tenantId } = ctx;
    const period = await lockPeriod(ctx, input.periodId);
    if (period.status !== 'closed') throw stale();
    const later = await tx.accountingPeriod.count({
      where: { tenantId, startsOn: { gt: toDate(period.startsOn) }, status: 'closed' },
    });
    if (later > 0) throw new AppError('period_order', 'Reopen the later months first');
    await setStatus(ctx, period.id, input.status, input.rowVersion);
    if (period.endsOn.endsWith('-03-31')) {
      const closings = await tx.journal.findMany({
        where: { tenantId, sourceType: 'year_close', postingDate: toDate(period.endsOn), reversesId: null },
      });
      for (const closing of closings) {
        const undone = await tx.journal.count({ where: { tenantId, reversesId: closing.id } });
        if (undone === 0) {
          // The approver may lack periods.manage; the reversal belongs to this approved step.
          const permissions = new Set(ctx.permissions).add('periods.manage');
          await reverseJournal({ ...ctx, permissions }, closing.id, { date: period.endsOn, narration: input.reason });
        }
      }
    }
    return { id: period.id, number: null };
  },
});

export async function changePeriod(ctx: Ctx, id: string, input: Change): Promise<PostResult> {
  const { tx, tenantId } = ctx;
  const period = await lockPeriod(ctx, id);
  if (period.rowVersion !== input.rowVersion || period.status === input.status) throw stale();
  if (period.status === 'closed') {
    if (!input.reason) throw invalid('reason', 'Say why');
    return submit(reopen, { ...input, periodId: id }, ctx);
  }
  need(ctx, 'periods.manage');
  if (input.status === 'closed') {
    if (period.endsOn >= todayInIndia()) throw new AppError('date_in_future', 'This month is not over yet');
    const problems = (await checklist(ctx, id)).filter((item) => item.blocking && !item.ok);
    if (problems.some((p) => p.check === 'earlier_open')) {
      throw new AppError('period_order', 'Close the earlier months first');
    }
    if (problems.length > 0) throw new AppError('has_problems', 'Fix the problems in the list first');
    if (period.endsOn.endsWith('-03-31')) await closeYear(ctx, period.endsOn);
  }
  await setStatus({ ...ctx, tx, tenantId }, id, input.status, input.rowVersion);
  return { status: 'posted', id, number: null };
}

/** Moves the year's income and expenses to retained earnings, so the new year starts at zero. */
async function closeYear(ctx: Ctx, date: string): Promise<void> {
  const { tx, tenantId } = ctx;
  const categories = [...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES];
  const rows = await tx.$queryRaw<{ id: string; balance: Prisma.Decimal }[]>`
    SELECT a.id, sum(l.debit - l.credit) AS balance FROM journal_line l
    JOIN journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
    JOIN account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
    WHERE l.tenant_id = ${tenantId}::uuid AND j.posting_date <= ${date}::date AND a.category = ANY (${categories})
    GROUP BY a.id HAVING sum(l.debit - l.credit) <> 0`;
  if (rows.length === 0) return;
  const id = uuidv7();
  const balances = rows.map((row) => ({ id: row.id, balance: Money.of(row.balance) }));
  await postJournal(ctx, {
    date,
    kind: 'year_close',
    source: { type: 'year_close', id },
    narration: null,
    lines: [
      ...balances.map((row) => ({ account: { id: row.id }, credit: row.balance })),
      { account: 'retained_earnings' as const, debit: Money.sum(balances.map((row) => row.balance)) },
    ],
  });
  await issueNumber(tx, tenantId, { type: 'journal', id, date });
}
