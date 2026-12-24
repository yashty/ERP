import {
  type AccountCategory,
  type BalanceSheet,
  EXPENSE_CATEGORIES,
  financialYearOf,
  INCOME_CATEGORIES,
  Money,
  type ProfitAndLoss,
  type StatementGroup,
} from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { writeSheet } from '../masters/index.ts';
import { accountIds } from './ledger.ts';

interface Balance {
  accountId: string;
  account: string;
  category: AccountCategory;
  /** Debits less credits. */
  amount: Money;
}

/** The same day a year before. 29 February becomes 28 February. */
function yearBefore(date: string): string {
  const year = Number(date.slice(0, 4)) - 1;
  return `${year}${date.slice(4) === '-02-29' ? '-02-28' : date.slice(4)}`;
}

/** What moved between two dates, by account. The entry that closes a year is not trade, so it is left out on request. */
async function movements(
  { tx, tenantId }: Ctx,
  { from, to, withYearClose }: { from: string; to: string; withYearClose: boolean },
): Promise<Balance[]> {
  const rows = await tx.$queryRaw<(Omit<Balance, 'amount'> & { amount: string })[]>`
    SELECT a.id AS "accountId", a.name AS account, a.category, sum(l.debit - l.credit)::numeric(18,2)::text AS amount
    FROM journal_line l
    JOIN journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
    JOIN account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
    WHERE l.tenant_id = ${tenantId}::uuid AND j.posting_date BETWEEN ${from}::date AND ${to}::date
      AND (${withYearClose} OR j.kind <> 'year_close')
    GROUP BY a.id, a.name, a.category HAVING sum(l.debit - l.credit) <> 0
    ORDER BY lower(a.name)`;
  return rows.map((row) => ({ ...row, amount: Money.of(row.amount) }));
}

const isIncome = (category: AccountCategory) => INCOME_CATEGORIES.includes(category);
const isExpense = (category: AccountCategory) => EXPENSE_CATEGORIES.includes(category);
/** Income less expenses. */
const profitOf = (rows: readonly Balance[]) =>
  Money.sum(rows.filter((row) => isIncome(row.category) || isExpense(row.category)).map((row) => row.amount)).negate();

/** One group per category, this time beside last time. `credit` groups show credits as positive. */
function groupsOf(categories: readonly AccountCategory[], credit: (c: AccountCategory) => boolean, now: Balance[], before: Balance[]): StatementGroup[] {
  return categories.map((category) => {
    const sign = (amount: Money) => (credit(category) ? amount.negate() : amount);
    const accounts = new Map<string, { account: string; amount: Money; previous: Money }>();
    for (const [rows, key] of [[now, 'amount'], [before, 'previous']] as const) {
      for (const row of rows.filter((r) => r.category === category)) {
        const entry = accounts.get(row.accountId) ?? { account: row.account, amount: Money.ZERO, previous: Money.ZERO };
        accounts.set(row.accountId, { ...entry, [key]: sign(row.amount) });
      }
    }
    const all = [...accounts.values()];
    return {
      category,
      rows: [...accounts].map(([accountId, row]) => ({
        accountId, account: row.account, amount: row.amount.toString(), previous: row.previous.toString(),
      })),
      total: Money.sum(all.map((row) => row.amount)).toString(),
      previous: Money.sum(all.map((row) => row.previous)).toString(),
    };
  });
}

const TRADING: readonly AccountCategory[] = ['sales', 'cost_of_sales', 'direct_expense'];

export async function profitAndLoss(ctx: Ctx, { from, to }: { from: string; to: string }): Promise<ProfitAndLoss> {
  const [previousFrom, previousTo] = [yearBefore(from), yearBefore(to)];
  const now = await movements(ctx, { from, to, withYearClose: false });
  const before = await movements(ctx, { from: previousFrom, to: previousTo, withYearClose: false });
  const trading = (rows: Balance[]) => rows.filter((row) => TRADING.includes(row.category));
  const both = (of: (rows: Balance[]) => Money) => ({ amount: of(now).toString(), previous: of(before).toString() });
  return {
    previousFrom,
    previousTo,
    groups: groupsOf(['sales', 'cost_of_sales', 'direct_expense', 'other_income', 'indirect_expense'], isIncome, now, before),
    grossProfit: both((rows) => profitOf(trading(rows))),
    netProfit: both(profitOf),
  };
}

const ASSETS: readonly AccountCategory[] = ['fixed_asset', 'current_asset', 'cash_bank'];
const LIABILITIES: readonly AccountCategory[] = ['capital', 'loan', 'current_liability'];

/** Profit of years that nobody has closed yet is shown in retained earnings, where closing would put it. */
async function position(ctx: Ctx, asOf: string): Promise<{ rows: Balance[]; profit: Money }> {
  const all = await movements(ctx, { from: '1900-01-01', to: asOf, withYearClose: true });
  const thisYear = await movements(ctx, { from: `${financialYearOf(asOf)}-04-01`, to: asOf, withYearClose: true });
  const profit = profitOf(thisYear);
  const earlier = profitOf(all).minus(profit);
  const retained = (await accountIds(ctx, ['retained_earnings'])).get('retained_earnings') ?? '';
  const account = await ctx.tx.account.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id: retained } } });
  const rows = all.filter((row) => !isIncome(row.category) && !isExpense(row.category) && row.accountId !== retained);
  const kept = Money.sum(all.filter((row) => row.accountId === retained).map((row) => row.amount)).minus(earlier);
  if (!kept.isZero()) rows.push({ accountId: retained, account: account.name, category: 'capital', amount: kept });
  return { rows, profit };
}

export async function balanceSheet(ctx: Ctx, { asOf }: { asOf: string }): Promise<BalanceSheet> {
  const previousAsOf = yearBefore(asOf);
  const now = await position(ctx, asOf);
  const before = await position(ctx, previousAsOf);
  const credit = (category: AccountCategory) => LIABILITIES.includes(category);
  const total = (categories: readonly AccountCategory[], rows: Balance[]) =>
    Money.sum(rows.filter((row) => categories.includes(row.category)).map((row) => row.amount));
  const owed = ({ rows, profit }: typeof now) => total(LIABILITIES, rows).negate().plus(profit);
  return {
    previousAsOf,
    assets: groupsOf(ASSETS, credit, now.rows, before.rows),
    liabilities: groupsOf(LIABILITIES, credit, now.rows, before.rows),
    profit: { amount: now.profit.toString(), previous: before.profit.toString() },
    totalAssets: { amount: total(ASSETS, now.rows).toString(), previous: total(ASSETS, before.rows).toString() },
    totalLiabilities: { amount: owed(now).toString(), previous: owed(before).toString() },
  };
}

const TITLES: Record<AccountCategory, string> = {
  fixed_asset: 'Fixed assets', current_asset: 'Current assets', cash_bank: 'Cash and bank', current_liability: 'Current liabilities',
  loan: 'Loans', capital: 'Capital', sales: 'Sales', other_income: 'Other income', cost_of_sales: 'Cost of sales',
  direct_expense: 'Direct expenses', indirect_expense: 'Indirect expenses',
};
type Line = (string | number | null)[];
const both = (label: string, { amount, previous }: { amount: string; previous: string }): Line => [label, Number(amount), Number(previous)];
const groupLines = (groups: readonly StatementGroup[]): Line[] =>
  groups
    .filter((group) => group.rows.length > 0)
    .flatMap((group) => [
      [TITLES[group.category], null, null],
      ...group.rows.map((row) => both(`    ${row.account}`, row)),
      both(`Total ${TITLES[group.category].toLowerCase()}`, { amount: group.total, previous: group.previous }),
    ]);

export async function exportProfitAndLoss(ctx: Ctx, range: { from: string; to: string }) {
  const report = await profitAndLoss(ctx, range);
  const above = report.groups.filter((group) => TRADING.includes(group.category));
  const below = report.groups.filter((group) => !TRADING.includes(group.category));
  return {
    fileName: `profit-and-loss-${range.from}-${range.to}.xlsx`,
    data: await writeSheet('Profit and loss', ['Account', `${range.from} to ${range.to}`, `${report.previousFrom} to ${report.previousTo}`], [
      ...groupLines(above),
      both('Gross profit', report.grossProfit),
      ...groupLines(below),
      both('Net profit', report.netProfit),
    ]),
  };
}

export async function exportBalanceSheet(ctx: Ctx, query: { asOf: string }) {
  const report = await balanceSheet(ctx, query);
  return {
    fileName: `balance-sheet-${query.asOf}.xlsx`,
    data: await writeSheet('Balance sheet', ['Account', query.asOf, report.previousAsOf], [
      ...groupLines(report.assets),
      both('Total assets', report.totalAssets),
      ...groupLines(report.liabilities),
      both('Profit this year', report.profit),
      both('Total liabilities and capital', report.totalLiabilities),
    ]),
  };
}
