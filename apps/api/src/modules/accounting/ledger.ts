import {
  type CalendarDate,
  financialYearOf,
  type JournalSource,
  Money,
  type OpenItemSide,
  todayInIndia,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';

/** Accounts the system posts to by purpose. Created by add_default_accounts() in the database. */
export const ACCOUNT_ROLES = [
  'cash', 'bank', 'receivables', 'payables', 'supplier_advances', 'customer_advances', 'inventory',
  'goods_delivered', 'goods_received', 'input_pending_cgst', 'input_pending_sgst', 'input_pending_igst',
  'input_pending_cess', 'input_cgst', 'input_sgst', 'input_igst', 'input_cess', 'output_cgst', 'output_sgst',
  'output_igst', 'output_cess', 'reverse_charge_payable', 'gst_payable', 'tds_payable', 'tds_receivable',
  'capital', 'retained_earnings', 'opening_difference', 'sales', 'sales_returns', 'freight_recovered',
  'discount_received', 'interest_income', 'stock_gain', 'cost_of_goods_sold', 'purchase_difference',
  'stock_written_off', 'freight_expense', 'discount_allowed', 'bad_debts', 'bank_charges', 'sales_promotion',
  'round_off', 'interest_late_fee',
] as const;
/** Only in companies that make goods, added by ensureAccounts() when they switch that on. */
export const PRODUCTION_ROLES = ['work_in_progress', 'production_loss', 'production_recovered'] as const;
/** Only in companies that pay salaries here. */
export const PAYROLL_ROLES = [
  'salaries', 'employer_contributions', 'salaries_payable', 'pf_payable', 'esi_payable', 'professional_tax_payable', 'salary_tax_payable', 'staff_advances',
] as const;
/** Added when first needed: writing back an old due, or giving GST credit back. */
export const LATER_ROLES = ['dues_written_back', 'gst_credit_back'] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number] | (typeof LATER_ROLES)[number] | (typeof PRODUCTION_ROLES)[number] | (typeof PAYROLL_ROLES)[number];

/** The control account that holds each kind of open item. */
export const ROLE_OF_SIDE: Record<OpenItemSide, AccountRole> = {
  receivable: 'receivables',
  payable: 'payables',
  customer_advance: 'customer_advances',
  supplier_advance: 'supplier_advances',
};

export interface PostLine {
  account: AccountRole | { id: string };
  partyId?: string | null;
  debit?: Money;
  credit?: Money;
  memo?: string | null;
  /** Whose GST this is, when not that of the posting. */
  gstRegistrationId?: string | null;
}
export interface Posting {
  date: CalendarDate;
  kind?: 'normal' | 'opening' | 'year_close';
  source: { type: JournalSource; id: string };
  narration: string | null;
  /** The GSTIN whose tax this posting is about. Empty: the main one. Set on GST lines only. */
  gstRegistrationId?: string | null;
  lines: PostLine[];
  /** Bills and advances this posting creates. */
  openItems?: {
    id?: string;
    partyId: string;
    side: OpenItemSide;
    reference: string | null;
    date: CalendarDate;
    dueDate: CalendarDate;
    amount: Money;
  }[];
  /** Bills and advances this posting settles. */
  settlements?: { openItemId: string; amount: Money }[];
}

const CHUNK = 1000;

/** Adds the months of a financial year, from the start of the books. Safe to run at the same time twice. */
export async function ensureYear(tx: Tx, tenantId: string, userId: string, year: number): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO accounting_period (id, tenant_id, starts_on, ends_on, created_by)
    SELECT gen_random_uuid(), s.tenant_id, m::date, (m + interval '1 month' - interval '1 day')::date, ${userId}::uuid
    FROM accounting_setting s,
      generate_series(make_date(${year}::int, 4, 1), make_date(${year + 1}::int, 3, 1), interval '1 month') AS m
    WHERE s.tenant_id = ${tenantId}::uuid AND m::date >= s.books_from
    ON CONFLICT (tenant_id, starts_on) DO NOTHING`;
}

/** Finds the month for a date and holds it open until commit. */
export async function lockOpenPeriod(ctx: Ctx, date: CalendarDate): Promise<string> {
  const { tx, tenantId } = ctx;
  if (date > todayInIndia()) throw new AppError('date_in_future', 'This date has not come yet');
  await ensureYear(tx, tenantId, ctx.actor.userId, financialYearOf(date));
  const [period] = await tx.$queryRaw<{ id: string; status: string }[]>`
    SELECT id, status FROM accounting_period
    WHERE tenant_id = ${tenantId}::uuid AND ${date}::date BETWEEN starts_on AND ends_on FOR SHARE`;
  if (!period) throw new AppError('before_books', 'This is before the books start');
  if (period.status === 'closed' || (period.status === 'soft_closed' && !ctx.permissions.has('periods.manage'))) {
    throw new AppError('period_closed', 'This month is closed');
  }
  return period.id;
}

export async function accountIds(
  { tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>,
  roles: readonly AccountRole[],
): Promise<Map<AccountRole, string>> {
  const rows = await tx.accountRole.findMany({ where: { tenantId, role: { in: [...new Set(roles)] } } });
  const map = new Map(rows.map((row) => [row.role as AccountRole, row.accountId]));
  for (const role of roles) if (!map.has(role)) throw new Error(`No account for ${role}`);
  return map;
}

/** Accounts that are kept for each GSTIN. */
const GST_ROLE = /^(input_|output_|gst_payable$|reverse_charge_payable$)/;

async function addLines(
  ctx: Ctx,
  journalId: string,
  lines: readonly PostLine[],
  { after = 0, gstRegistrationId = null }: { after?: number; gstRegistrationId?: string | null | undefined } = {},
): Promise<void> {
  const { tx, tenantId } = ctx;
  const nets = lines
    .map((line) => ({ ...line, net: (line.debit ?? Money.ZERO).minus(line.credit ?? Money.ZERO) }))
    .filter((line) => !line.net.isZero());
  if (!Money.sum(nets.map((line) => line.net)).isZero()) throw new Error('Posting does not balance');
  const roles = await accountIds(ctx, nets.flatMap(({ account }) => (typeof account === 'string' ? [account] : [])));
  const separate = gstRegistrationId !== null || nets.some((line) => line.gstRegistrationId);
  // Opening balances name the account and not its role.
  const chosen = separate ? await tx.accountRole.findMany({ where: { tenantId, accountId: { in: nets.flatMap(({ account }) => (typeof account === 'string' ? [] : [account.id])) } } }) : [];
  const isGst = (account: PostLine['account']) =>
    typeof account === 'string' ? GST_ROLE.test(account) : chosen.some((row) => row.accountId === account.id && GST_ROLE.test(row.role));
  const rows = nets.map((line, index) => ({
    tenantId,
    journalId,
    lineNo: after + index + 1,
    accountId: typeof line.account === 'string' ? (roles.get(line.account) ?? '') : line.account.id,
    partyId: line.partyId ?? null,
    debit: line.net.compare(Money.ZERO) > 0 ? line.net.toString() : '0',
    credit: line.net.compare(Money.ZERO) < 0 ? line.net.negate().toString() : '0',
    memo: line.memo ?? null,
    gstRegistrationId: isGst(line.account) ? (line.gstRegistrationId === undefined ? gstRegistrationId : line.gstRegistrationId) : null,
  }));
  for (let i = 0; i < rows.length; i += CHUNK) await tx.journalLine.createMany({ data: rows.slice(i, i + CHUNK) });
}

/**
 * The only way to write to the ledger. The database checks at commit that the journal balances,
 * and refuses closed months, wrong parties and over-settled bills whatever the app does.
 */
export async function postJournal(ctx: Ctx, posting: Posting): Promise<string> {
  const { tx, tenantId } = ctx;
  const periodId = await lockOpenPeriod(ctx, posting.date);
  const id = posting.source.type === 'journal' ? posting.source.id : uuidv7();
  await tx.journal.create({
    data: {
      id,
      tenantId,
      periodId,
      postingDate: toDate(posting.date),
      kind: posting.kind ?? 'normal',
      sourceType: posting.source.type,
      sourceId: posting.source.id,
      narration: posting.narration,
      createdBy: ctx.actor.userId,
    },
  });
  await addLines(ctx, id, posting.lines, { gstRegistrationId: posting.gstRegistrationId });
  const items = (posting.openItems ?? []).filter((item) => !item.amount.isZero());
  for (let i = 0; i < items.length; i += CHUNK) {
    await tx.openItem.createMany({
      data: items.slice(i, i + CHUNK).map(({ date, dueDate, amount, ...item }) => ({
        ...item,
        tenantId,
        journalId: id,
        itemDate: toDate(date),
        dueDate: toDate(dueDate),
        amount: amount.toString(),
      })),
    });
  }
  // In a fixed order, so two people settling the same bills cannot block each other for ever.
  const settlements = (posting.settlements ?? []).toSorted((a, b) => (a.openItemId < b.openItemId ? -1 : 1));
  for (const { openItemId, amount } of settlements) {
    await tx.settlement.create({ data: { tenantId, journalId: id, openItemId, amount: amount.toString() } });
  }
  return id;
}

/** Posts unless every amount is zero, as for free goods. The month must be open either way. */
export async function postJournalIfAny(ctx: Ctx, posting: Posting): Promise<string | null> {
  if (posting.lines.some((line) => !(line.debit ?? Money.ZERO).equals(line.credit ?? Money.ZERO))) {
    return postJournal(ctx, posting);
  }
  await lockOpenPeriod(ctx, posting.date);
  return null;
}

/**
 * Cancels a journal by posting its mirror image. Bills it settled are due again. A bill it created
 * must not be settled by anything else yet.
 */
export async function reverseJournal(
  ctx: Ctx,
  journalId: string,
  {
    date,
    narration,
    extra = [],
  }: {
    date: CalendarDate;
    narration: string | null;
    /** Lines on top of the mirror image, when stock cannot go back at its old cost. They must balance. */
    extra?: PostLine[];
  },
): Promise<string> {
  const { tx, tenantId } = ctx;
  // Taking turns on the source keeps two people from cancelling the same document.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${journalId}, 0))`;
  const original = await tx.journal.findUnique({
    where: { tenantId_id: { tenantId, id: journalId } },
    include: { journalLine_journal: { orderBy: { lineNo: 'asc' } }, settlement_journal: true, openItem_journal: true },
  });
  if (!original) throw notFound();
  const done = await tx.journal.count({ where: { tenantId, reversesId: journalId } });
  if (done > 0 || original.reversesId) throw new AppError('already_reversed', 'This is already cancelled');
  if (date < fromDate(original.postingDate)) throw invalid('date', 'Before the original date');

  const items = await outstanding(ctx, { ids: original.openItem_journal.map((item) => item.id) });
  if (items.some((item) => !item.outstanding.equals(item.amount))) {
    throw new AppError('already_settled', 'A payment is set against this. Cancel that first.');
  }
  const periodId = await lockOpenPeriod(ctx, date);
  const id = uuidv7();
  await tx.journal.create({
    data: {
      id,
      tenantId,
      periodId,
      postingDate: toDate(date),
      kind: original.kind,
      sourceType: original.sourceType,
      sourceId: original.sourceId,
      narration,
      reversesId: journalId,
      createdBy: ctx.actor.userId,
    },
  });
  await tx.journalLine.createMany({
    data: original.journalLine_journal.map((line) => ({
      tenantId,
      journalId: id,
      lineNo: line.lineNo,
      accountId: line.accountId,
      partyId: line.partyId,
      debit: line.credit,
      credit: line.debit,
      memo: line.memo,
      gstRegistrationId: line.gstRegistrationId,
    })),
  });
  await addLines(ctx, id, extra, { after: original.journalLine_journal.length });
  const settlements = [
    ...original.settlement_journal.map((s) => ({ openItemId: s.openItemId, amount: s.amount.negated() })),
    ...original.openItem_journal.map((item) => ({ openItemId: item.id, amount: item.amount })),
  ].sort((a, b) => (a.openItemId < b.openItemId ? -1 : 1));
  for (const settlement of settlements) {
    await tx.settlement.create({ data: { tenantId, journalId: id, ...settlement } });
  }
  // The bank never saw a cancelled entry, so its statement line is free to match again.
  await tx.bankMatch.deleteMany({ where: { tenantId, journalLine: { journalId } } });
  await issueNumber(tx, tenantId, { type: 'journal', id, date });
  return id;
}

export interface Outstanding {
  id: string;
  partyId: string;
  side: OpenItemSide;
  reference: string | null;
  date: string;
  dueDate: string;
  amount: Money;
  outstanding: Money;
}

/** Open items with what is left of each. Settled ones are included only when asked for by id. */
export async function outstanding(
  { tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>,
  filter: { ids: string[] } | { partyId: string },
): Promise<Outstanding[]> {
  const ids = 'ids' in filter ? filter.ids : null;
  if (ids?.length === 0) return [];
  const partyId = 'partyId' in filter ? filter.partyId : null;
  const rows = await tx.$queryRaw<
    (Omit<Outstanding, 'amount' | 'outstanding'> & { amount: string; outstanding: string })[]
  >`
    SELECT o.id, o.party_id AS "partyId", o.side, coalesce(o.reference, n.formatted) AS reference,
      o.item_date::text AS date, o.due_date::text AS "dueDate", o.amount::text AS amount,
      (o.amount - coalesce(s.total, 0))::text AS outstanding
    FROM open_item o
    JOIN journal j ON j.tenant_id = o.tenant_id AND j.id = o.journal_id
    LEFT JOIN document_number n ON n.tenant_id = o.tenant_id AND n.document_id = j.source_id
    LEFT JOIN LATERAL (SELECT sum(amount) AS total FROM settlement
      WHERE tenant_id = o.tenant_id AND open_item_id = o.id) s ON true
    WHERE o.tenant_id = ${tenantId}::uuid
      AND (${ids}::uuid[] IS NULL OR o.id = ANY (${ids}::uuid[]))
      AND (${partyId}::uuid IS NULL OR (o.party_id = ${partyId}::uuid AND o.amount > coalesce(s.total, 0)))
    ORDER BY o.due_date, o.item_date, o.id`;
  return rows.map((row) => ({ ...row, amount: Money.of(row.amount), outstanding: Money.of(row.outstanding) }));
}
