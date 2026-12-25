import type { Account, AccountCategory } from '@erp/shared';
import { onCompanyCreated } from '../../kernel/company-hooks.ts';
import { financialYearOf, todayInIndia } from '@erp/shared';
import { AppError, notFound } from '../../kernel/errors.ts';
import { stale } from '../masters/index.ts';
import { type Ctx, toDate } from '../../kernel/context.ts';
import { type AccountRole, ensureYear } from './ledger.ts';

onCompanyCreated(async (tx, tenantId, { userId: createdBy }) => {
  await tx.$executeRaw`SELECT add_default_accounts()`;
  const year = financialYearOf(todayInIndia());
  await tx.accountingSetting.create({ data: { tenantId, booksFrom: toDate(`${year}-04-01`), createdBy } });
  await ensureYear(tx, tenantId, createdBy, year);
});

/** Adds accounts that only some companies need. A name that is taken gets a number behind it. */
export async function ensureAccounts(
  { tx, tenantId, actor }: Ctx,
  wanted: readonly { role: AccountRole; name: string; category: AccountCategory }[],
): Promise<void> {
  const names = new Set((await tx.account.findMany({ where: { tenantId } })).map((account) => account.name.toLowerCase()));
  for (const { role, name, category } of wanted) {
    if ((await tx.accountRole.count({ where: { tenantId, role } })) > 0) continue;
    const free = [name, ...Array.from({ length: 99 }, (_, i) => `${name} ${i + 2}`)].find((n) => !names.has(n.toLowerCase())) ?? name;
    const { id } = await tx.account.create({ data: { tenantId, name: free, category, isControl: true, createdBy: actor.userId } });
    await tx.accountRole.create({ data: { tenantId, role, accountId: id } });
  }
}

/** `balance` is null unless asked for by someone who sees the accounts. */
export async function listAccounts(ctx: Ctx, withBalances: boolean): Promise<Account[]> {
  const { tx, tenantId } = ctx;
  const show = withBalances && ctx.permissions.has('accounts.view');
  return tx.$queryRaw<Account[]>`
    SELECT a.id, a.name, a.category, a.money_kind AS "moneyKind", a.is_control AS "isControl",
      a.needs_party AS "needsParty", r.role, a.is_active AS "isActive", a.row_version AS "rowVersion",
      CASE WHEN ${show} THEN coalesce((SELECT sum(l.debit - l.credit) FROM journal_line l
        WHERE l.tenant_id = a.tenant_id AND l.account_id = a.id), 0)::numeric(18,2)::text END AS balance
    FROM account a
    LEFT JOIN account_role r ON r.tenant_id = a.tenant_id AND r.account_id = a.id
    WHERE a.tenant_id = ${tenantId}::uuid
    ORDER BY a.category, lower(a.name)`;
}

export async function findAccount(ctx: Ctx, id: string) {
  const account = await ctx.tx.account.findUnique({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  if (!account) throw notFound();
  return account;
}

async function readAccount(ctx: Ctx, id: string): Promise<Account> {
  const account = (await listAccounts(ctx, false)).find((a) => a.id === id);
  if (!account) throw notFound();
  return account;
}

async function assertNameFree({ tx, tenantId }: Ctx, name: string, id?: string): Promise<void> {
  const [other] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM account WHERE tenant_id = ${tenantId}::uuid AND lower(name) = lower(${name})`;
  if (other && other.id !== id) throw new AppError('name_taken', 'This name is already used');
}

interface AccountInput {
  name: string;
  category: AccountCategory;
  moneyKind: 'cash' | 'bank' | null;
}

export async function createAccount(ctx: Ctx, input: AccountInput): Promise<Account> {
  await assertNameFree(ctx, input.name);
  const { id } = await ctx.tx.account.create({
    data: { ...input, tenantId: ctx.tenantId, createdBy: ctx.actor.userId },
  });
  return readAccount(ctx, id);
}

export async function updateAccount(
  ctx: Ctx,
  id: string,
  input: AccountInput & { isActive: boolean; rowVersion: number },
): Promise<Account> {
  const { tx, tenantId } = ctx;
  const current = await findAccount(ctx, id);
  const role = await tx.accountRole.findFirst({ where: { tenantId, accountId: id } });
  await assertNameFree(ctx, input.name, id);
  // The reports of past years depend on the category, and posting rules depend on the roles.
  const moved = input.category !== current.category;
  const used = moved && (role !== null || (await tx.journalLine.count({ where: { tenantId, accountId: id }, take: 1 })) > 0);
  if (used || input.moneyKind !== current.moneyKind || (role && !input.isActive)) {
    throw new AppError('account_in_use', 'This account is in use');
  }
  const { count } = await tx.account.updateMany({
    where: { tenantId, id, rowVersion: input.rowVersion },
    data: { name: input.name, category: input.category, isActive: input.isActive, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  return readAccount(ctx, id);
}
