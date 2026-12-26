import {
  type Dues,
  financialYearOf,
  type JOURNAL_SOURCES,
  type LedgerPage,
  Money,
  todayInIndia,
  type TrialBalance,
} from '@erp/shared';
import { notFound } from '../../kernel/errors.ts';
import { writeSheet } from '../masters/index.ts';
import { type Ctx, need } from '../../kernel/context.ts';
import { accountIds } from './ledger.ts';

const PAGE = 100;
/** A download reads this many lines at most; choose shorter dates for more. */
const EXPORT_LIMIT = 50_000;

/**
 * Income and expenses start from zero each April. Profit of earlier years that is not closed yet is
 * shown in retained earnings, so the report is right before and after the year is closed.
 * Opening entries count as opening, and the closing entry of a year inside the dates is left out,
 * or every income and expense would show zero.
 */
export async function trialBalance(ctx: Ctx, { from, to }: { from: string; to: string }): Promise<TrialBalance> {
  const { tx, tenantId } = ctx;
  const retained = (await accountIds(ctx, ['retained_earnings'])).get('retained_earnings');
  const yearStart = `${financialYearOf(from)}-04-01`;
  const rows = await tx.$queryRaw<TrialBalance['rows']>`
    WITH lines AS (
      SELECT CASE WHEN a.category IN ('sales', 'other_income', 'cost_of_sales', 'direct_expense', 'indirect_expense')
          AND j.posting_date < ${yearStart}::date THEN ${retained}::uuid ELSE l.account_id END AS account_id,
        l.debit, l.credit, j.posting_date < ${from}::date OR j.kind = 'opening' AS before
      FROM journal_line l
      JOIN journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
      JOIN account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
      WHERE l.tenant_id = ${tenantId}::uuid AND j.posting_date <= ${to}::date
        AND NOT (j.kind = 'year_close' AND j.posting_date >= ${from}::date)
    ), sums AS (
      SELECT account_id, coalesce(sum(debit - credit) FILTER (WHERE before), 0) AS opening,
        coalesce(sum(debit) FILTER (WHERE NOT before), 0) AS debit,
        coalesce(sum(credit) FILTER (WHERE NOT before), 0) AS credit
      FROM lines GROUP BY account_id
    )
    SELECT a.id AS "accountId", a.name AS account, a.category, opening::numeric(18,2)::text, debit::numeric(18,2)::text,
      credit::numeric(18,2)::text, (opening + debit - credit)::numeric(18,2)::text AS closing
    FROM sums s JOIN account a ON a.tenant_id = ${tenantId}::uuid AND a.id = s.account_id
    WHERE opening <> 0 OR debit <> 0 OR credit <> 0
    ORDER BY a.category, lower(a.name)`;
  const closing = rows.map((row) => Money.of(row.closing));
  return {
    rows,
    totalDebit: Money.sum(closing.filter((m) => m.compare(Money.ZERO) > 0)).toString(),
    totalCredit: Money.sum(closing.filter((m) => m.compare(Money.ZERO) < 0)).negate().toString(),
  };
}

interface LedgerQuery {
  from: string;
  to: string;
  accountId?: string | undefined;
  partyId?: string | undefined;
  after?: string | undefined;
}

export async function ledger(ctx: Ctx, query: LedgerQuery, limit = PAGE): Promise<LedgerPage> {
  const { tx, tenantId, permissions } = ctx;
  const accountId = query.accountId ?? null;
  const partyId = query.partyId ?? null;
  const account = accountId ? await tx.account.findFirst({ where: { tenantId, id: accountId } }) : null;
  const party = partyId ? await tx.party.findFirst({ where: { tenantId, id: partyId } }) : null;
  if ((accountId && !account) || (partyId && !party)) throw notFound();
  if (!permissions.has('accounts.view')) {
    // People without the accounts see statements of the parties they work with, and nothing else.
    if (accountId || !party) need(ctx, 'accounts.view');
    else if (!(party.isCustomer && permissions.has('receipts.view'))) need(ctx, party.isSupplier ? 'payments.view' : 'accounts.view');
  }
  const skip = Number(query.after ?? 0);
  type Row = LedgerPage['items'][number] & { source: (typeof JOURNAL_SOURCES)[number] };
  const [sums] = await tx.$queryRaw<{ opening: string; closing: string }[]>`
    SELECT coalesce(sum(l.debit - l.credit) FILTER (WHERE j.posting_date < ${query.from}::date), 0)::numeric(18,2)::text AS opening,
      coalesce(sum(l.debit - l.credit), 0)::numeric(18,2)::text AS closing
    FROM journal_line l JOIN journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
    WHERE l.tenant_id = ${tenantId}::uuid AND j.posting_date <= ${query.to}::date
      AND (${accountId}::uuid IS NULL OR l.account_id = ${accountId}::uuid)
      AND (${partyId}::uuid IS NULL OR l.party_id = ${partyId}::uuid)`;
  const rows = await tx.$queryRaw<Row[]>`
    WITH page AS (
      SELECT j.id, j.posting_date, j.source_type, j.source_id, j.narration, j.reverses_id, l.account_id, l.line_no,
        l.debit, l.credit, ${sums?.opening ?? '0'}::numeric + sum(l.debit - l.credit)
          OVER (ORDER BY j.posting_date, j.id, l.line_no) AS balance
      FROM journal_line l JOIN journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
      WHERE l.tenant_id = ${tenantId}::uuid AND j.posting_date BETWEEN ${query.from}::date AND ${query.to}::date
        AND (${accountId}::uuid IS NULL OR l.account_id = ${accountId}::uuid)
        AND (${partyId}::uuid IS NULL OR l.party_id = ${partyId}::uuid)
      ORDER BY j.posting_date, j.id, l.line_no LIMIT ${limit + 1} OFFSET ${skip}
    )
    SELECT p.id AS "journalId", p.posting_date::text AS date, n.formatted AS number, p.source_type AS source,
      p.narration, p.debit::text, p.credit::text, p.balance::numeric(18,2)::text AS balance,
      coalesce((SELECT string_agg(name, ', ') FROM (
        SELECT DISTINCT coalesce(op.name, a.name) AS name FROM journal_line o
        JOIN account a ON a.tenant_id = o.tenant_id AND a.id = o.account_id
        LEFT JOIN party op ON op.tenant_id = o.tenant_id AND op.id = o.party_id
        WHERE o.tenant_id = ${tenantId}::uuid AND o.journal_id = p.id AND o.account_id <> p.account_id
        ORDER BY 1 LIMIT 5) names), '') AS against
    FROM page p
    LEFT JOIN document_number n ON n.tenant_id = ${tenantId}::uuid
      AND n.document_id = CASE WHEN p.reverses_id IS NULL THEN p.source_id ELSE p.id END
    ORDER BY p.posting_date, p.id, p.line_no`;
  return {
    title: [party?.name, account?.name].filter(Boolean).join(', '),
    opening: sums?.opening ?? '0.00',
    closing: sums?.closing ?? '0.00',
    items: rows.slice(0, limit),
    nextAfter: rows.length > limit ? String(skip + limit) : null,
  };
}

export async function dues({ tx, tenantId }: Ctx, side: 'receivable' | 'payable'): Promise<Dues> {
  const advance = side === 'receivable' ? 'customer_advance' : 'supplier_advance';
  const rows = await tx.$queryRaw<Dues['rows']>`
    WITH open AS (
      SELECT o.party_id, o.side, ${todayInIndia()}::date - o.due_date AS late,
        o.amount - coalesce((SELECT sum(s.amount) FROM settlement s
          WHERE s.tenant_id = o.tenant_id AND s.open_item_id = o.id), 0) AS due
      FROM open_item o WHERE o.tenant_id = ${tenantId}::uuid AND o.side IN (${side}, ${advance})
    ), sums AS (
      SELECT party_id,
        coalesce(sum(due) FILTER (WHERE side = ${side} AND late <= 0), 0) AS not_due,
        coalesce(sum(due) FILTER (WHERE side = ${side} AND late BETWEEN 1 AND 30), 0) AS d30,
        coalesce(sum(due) FILTER (WHERE side = ${side} AND late BETWEEN 31 AND 60), 0) AS d60,
        coalesce(sum(due) FILTER (WHERE side = ${side} AND late BETWEEN 61 AND 90), 0) AS d90,
        coalesce(sum(due) FILTER (WHERE side = ${side} AND late > 90), 0) AS older,
        coalesce(sum(due) FILTER (WHERE side = ${side}), 0) AS total,
        coalesce(sum(due) FILTER (WHERE side = ${advance}), 0) AS advance
      FROM open WHERE due > 0 GROUP BY party_id
    )
    SELECT p.id AS "partyId", p.name, p.phone, not_due::numeric(18,2)::text AS "notDue", d30::numeric(18,2)::text AS days30,
      d60::numeric(18,2)::text AS days60, d90::numeric(18,2)::text AS days90, older::numeric(18,2)::text,
      total::numeric(18,2)::text, advance::numeric(18,2)::text
    FROM sums JOIN party p ON p.tenant_id = ${tenantId}::uuid AND p.id = sums.party_id
    ORDER BY total DESC, lower(p.name)`;
  return { rows };
}

/** How far each control account is from the records it stands for. Every count must be zero. */
type RecordCheck = (ctx: Ctx) => Promise<number>;
const recordChecks: RecordCheck[] = [];
/** Lets a module that keeps its own records, such as stock, compare them with the ledger. */
export const onRecordCheck = (check: RecordCheck) => recordChecks.push(check);

export async function recordsThatDiffer(ctx: Ctx): Promise<number> {
  const { tx, tenantId } = ctx;
  const [row] = await tx.$queryRaw<{ count: number }[]>`
    WITH ledger AS (
      SELECT r.role, l.party_id, sum(l.debit - l.credit) AS balance FROM journal_line l
      JOIN account_role r ON r.tenant_id = l.tenant_id AND r.account_id = l.account_id
      WHERE l.tenant_id = ${tenantId}::uuid
        AND r.role IN ('receivables', 'payables', 'customer_advances', 'supplier_advances')
      GROUP BY r.role, l.party_id
    ), records AS (
      SELECT CASE o.side WHEN 'receivable' THEN 'receivables' WHEN 'payable' THEN 'payables'
          WHEN 'customer_advance' THEN 'customer_advances' ELSE 'supplier_advances' END AS role, o.party_id,
        sum((o.amount - coalesce((SELECT sum(s.amount) FROM settlement s
            WHERE s.tenant_id = o.tenant_id AND s.open_item_id = o.id), 0))
          * CASE WHEN o.side IN ('receivable', 'supplier_advance') THEN 1 ELSE -1 END) AS balance
      FROM open_item o WHERE o.tenant_id = ${tenantId}::uuid GROUP BY o.side, o.party_id
    )
    SELECT count(*)::int AS count FROM ledger FULL JOIN records USING (role, party_id)
    WHERE coalesce(ledger.balance, 0) <> coalesce(records.balance, 0)`;
  let count = row?.count ?? 0;
  for (const check of recordChecks) count += await check(ctx);
  return count;
}

const number = (text: string) => Number(text);

export async function exportTrialBalance(ctx: Ctx, range: { from: string; to: string }) {
  const { rows } = await trialBalance(ctx, range);
  return {
    fileName: `trial-balance-${range.from}-${range.to}.xlsx`,
    data: await writeSheet(
      'Trial balance',
      ['Account', 'Opening', 'Debit', 'Credit', 'Closing'],
      rows.map((r) => [r.account, number(r.opening), number(r.debit), number(r.credit), number(r.closing)]),
    ),
  };
}

export async function exportLedger(ctx: Ctx, query: LedgerQuery) {
  const { title, opening, closing, items } = await ledger(ctx, { ...query, after: undefined }, EXPORT_LIMIT);
  return {
    fileName: `ledger-${query.from}-${query.to}.xlsx`,
    data: await writeSheet(
      'Ledger',
      ['Date', 'Number', 'Account', 'Details', 'Debit', 'Credit', 'Balance'],
      [
        [query.from, null, title, 'Opening balance', null, null, number(opening)],
        ...items.map((r) => [r.date, r.number, r.against, r.narration, number(r.debit), number(r.credit), number(r.balance)]),
        [query.to, null, title, 'Closing balance', null, null, number(closing)],
      ],
    ),
  };
}

export async function exportDues(ctx: Ctx, side: 'receivable' | 'payable') {
  const { rows } = await dues(ctx, side);
  return {
    fileName: `${side === 'receivable' ? 'customer' : 'supplier'}-dues-${todayInIndia()}.xlsx`,
    data: await writeSheet(
      'Dues',
      ['Name', 'Phone', 'Not due', '1-30 days', '31-60 days', '61-90 days', 'Over 90 days', 'Total', 'Advance'],
      rows.map((r) => [r.name, r.phone, ...[r.notDue, r.days30, r.days60, r.days90, r.older, r.total, r.advance].map(number)]),
    ),
  };
}
