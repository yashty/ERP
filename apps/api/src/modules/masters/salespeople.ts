import type { Route, Salesperson, SalespersonInput } from '@erp/shared';
import { type Ctx, invalid } from '../../kernel/context.ts';
import type { Prisma } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { stale } from './common.ts';

const sameName = (name: string, id?: string) => ({
  name: { equals: name.replaceAll(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const },
  ...(id ? { NOT: { id } } : {}),
});
const nameTaken = () => new AppError('name_taken', 'This name is already used');

// Routes ------------------------------------------------------------------------------

export const listRoutes = ({ tx, tenantId }: Ctx): Promise<Route[]> => tx.route.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });

export async function createRoute({ tx, tenantId, actor }: Ctx, input: Pick<Route, 'name' | 'isActive'>): Promise<Route> {
  if ((await tx.route.count({ where: { tenantId, ...sameName(input.name) } })) > 0) throw nameTaken();
  return tx.route.create({ data: { ...input, tenantId, createdBy: actor.userId } });
}

export async function updateRoute({ tx, tenantId }: Ctx, id: string, { rowVersion, ...data }: Omit<Route, 'id'>): Promise<Route> {
  const key = { tenantId_id: { tenantId, id } };
  if (!(await tx.route.findUnique({ where: key }))) throw notFound();
  if ((await tx.route.count({ where: { tenantId, ...sameName(data.name, id) } })) > 0) throw nameTaken();
  const { count } = await tx.route.updateMany({ where: { tenantId, id, rowVersion }, data: { ...data, rowVersion: { increment: 1 } } });
  if (count === 0) throw stale();
  return tx.route.findUniqueOrThrow({ where: key });
}

// Salespeople ---------------------------------------------------------------------------

const toSalesperson = (row: Prisma.SalespersonGetPayload<object>, permissions: Ctx['permissions']): Salesperson => ({
  id: row.id,
  name: row.name,
  phone: row.phone,
  userId: row.userId,
  commission: permissions.has('salespeople.manage') ? row.commission.toFixed() : null,
  isActive: row.isActive,
  rowVersion: row.rowVersion,
});

export async function listSalespeople({ tx, tenantId, permissions }: Ctx): Promise<Salesperson[]> {
  const rows = await tx.salesperson.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  return rows.map((row) => toSalesperson(row, permissions));
}

export async function listLogins({ tx, tenantId }: Ctx) {
  const rows = await tx.membership.findMany({ where: { tenantId, status: 'active' }, include: { user: true } });
  return rows.map(({ userId, user }) => ({ userId, name: user.name })).toSorted((a, b) => a.name.localeCompare(b.name));
}

async function check({ tx, tenantId }: Ctx, input: SalespersonInput, id?: string): Promise<void> {
  if ((await tx.salesperson.count({ where: { tenantId, ...sameName(input.name, id) } })) > 0) throw nameTaken();
  if (!input.userId) return;
  if (!(await tx.membership.findFirst({ where: { tenantId, userId: input.userId, status: 'active' } }))) {
    throw invalid('userId', 'Choose someone who works here');
  }
  const other = await tx.salesperson.findFirst({ where: { tenantId, userId: input.userId } });
  if (other && other.id !== id) throw invalid('userId', 'This login belongs to another salesperson');
}

export async function createSalesperson(ctx: Ctx, input: SalespersonInput): Promise<Salesperson> {
  await check(ctx, input);
  const row = await ctx.tx.salesperson.create({ data: { ...input, tenantId: ctx.tenantId, createdBy: ctx.actor.userId } });
  return toSalesperson(row, ctx.permissions);
}

export async function updateSalesperson(ctx: Ctx, id: string, { rowVersion, ...input }: SalespersonInput & { rowVersion: number }): Promise<Salesperson> {
  const { tx, tenantId } = ctx;
  const key = { tenantId_id: { tenantId, id } };
  if (!(await tx.salesperson.findUnique({ where: key }))) throw notFound();
  await check(ctx, input, id);
  const { count } = await tx.salesperson.updateMany({ where: { tenantId, id, rowVersion }, data: { ...input, rowVersion: { increment: 1 } } });
  if (count === 0) throw stale();
  return toSalesperson(await tx.salesperson.findUniqueOrThrow({ where: key }), ctx.permissions);
}

/** Who a sale counts for: the one asked for, or else the usual one. */
export async function salespersonFor({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, asked: string | null | undefined, usual: string | null): Promise<string | null> {
  if (asked === undefined || asked === null) return asked === null ? null : usual;
  const row = await tx.salesperson.findUnique({ where: { tenantId_id: { tenantId, id: asked } } });
  if (!row) throw invalid('salespersonId', 'Choose a salesperson');
  return row.id;
}
