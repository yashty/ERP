import {
  applySchemes,
  type applySchemesSchema,
  decimal,
  type Scheme,
  type SchemeInput,
  type SchemeResult,
} from '@erp/shared';
import type { z } from 'zod';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import type { Prisma } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { stale } from './common.ts';
import { readItemLines } from './lines.ts';

type Inside = Pick<Ctx, 'tx' | 'tenantId'>;
const include = { item: { include: { unit: true } }, freeItem: { include: { unit: true } }, priceList: true } as const;

const toScheme = (row: Prisma.SchemeGetPayload<{ include: typeof include }>): Scheme => ({
  id: row.id,
  name: row.name,
  itemId: row.itemId,
  buyQuantity: row.buyQuantity.toFixed(),
  freeItemId: row.freeItemId,
  freeQuantity: row.freeQuantity?.toFixed() ?? null,
  discount: row.discount?.toFixed() ?? null,
  priceListId: row.priceListId,
  validFrom: fromDate(row.validFrom),
  validTo: row.validTo ? fromDate(row.validTo) : null,
  isActive: row.isActive,
  rowVersion: row.rowVersion,
  item: row.item.name,
  unit: row.item.unit.code,
  freeItem: row.freeItem?.name ?? null,
  freeUnit: row.freeItem?.unit.code ?? null,
  priceList: row.priceList?.name ?? null,
});

export async function listSchemes({ tx, tenantId }: Inside): Promise<Scheme[]> {
  const rows = await tx.scheme.findMany({ where: { tenantId }, include, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });
  return rows.map(toScheme);
}

async function findScheme({ tx, tenantId }: Inside, id: string): Promise<Scheme> {
  const row = await tx.scheme.findUnique({ where: { tenantId_id: { tenantId, id } }, include });
  if (!row) throw notFound();
  return toScheme(row);
}

/** Checks what the scheme refers to, and gives the row to save. */
async function rowOf({ tx, tenantId }: Inside, input: SchemeInput, id?: string) {
  const name = { equals: input.name.replaceAll(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const };
  if ((await tx.scheme.count({ where: { tenantId, name, ...(id ? { NOT: { id } } : {}) } })) > 0) {
    throw new AppError('name_taken', 'This name is already used');
  }
  const check = async (itemId: string, quantity: string | null, path: string) => {
    const item = await tx.item.findUnique({ where: { tenantId_id: { tenantId, id: itemId } }, include: { unit: true } });
    if (!item) throw invalid(`${path}Id`, 'Choose an item');
    return decimal(quantity ?? '0').decimalPlaces() <= item.unit.decimals;
  };
  if (!(await check(input.itemId, input.buyQuantity, 'item'))) throw invalid('buyQuantity', 'Too many decimals for this unit');
  if (input.freeItemId && !(await check(input.freeItemId, input.freeQuantity, 'freeItem'))) {
    throw invalid('freeQuantity', 'Too many decimals for this unit');
  }
  if (input.priceListId && !(await tx.priceList.findUnique({ where: { tenantId_id: { tenantId, id: input.priceListId } } }))) {
    throw invalid('priceListId', 'Choose a price list');
  }
  return { ...input, validFrom: toDate(input.validFrom), validTo: input.validTo ? toDate(input.validTo) : null };
}

export async function createScheme(ctx: Ctx, input: SchemeInput): Promise<Scheme> {
  const { id } = await ctx.tx.scheme.create({ data: { ...(await rowOf(ctx, input)), tenantId: ctx.tenantId, createdBy: ctx.actor.userId } });
  return findScheme(ctx, id);
}

export async function updateScheme(ctx: Ctx, id: string, { rowVersion, ...input }: SchemeInput & { rowVersion: number }): Promise<Scheme> {
  await findScheme(ctx, id);
  const { count } = await ctx.tx.scheme.updateMany({
    where: { tenantId: ctx.tenantId, id, rowVersion },
    data: { ...(await rowOf(ctx, input, id)), rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  return findScheme(ctx, id);
}

/** What runs on a day for a customer. */
export async function runningSchemes({ tx, tenantId }: Inside, partyId: string | null, date: string, itemIds?: readonly string[]) {
  const party = partyId ? await tx.party.findUnique({ where: { tenantId_id: { tenantId, id: partyId } }, include: { priceList: true } }) : null;
  const list = party?.priceList?.isActive ? party.priceList.id : null;
  const day = toDate(date);
  const rows = await tx.scheme.findMany({
    where: {
      tenantId,
      isActive: true,
      ...(itemIds ? { itemId: { in: [...itemIds] } } : {}),
      validFrom: { lte: day },
      AND: [{ OR: [{ validTo: null }, { validTo: { gte: day } }] }, { OR: [{ priceListId: null }, ...(list ? [{ priceListId: list }] : [])] }],
      // Something that is no longer sold is not given away either.
      OR: [{ freeItemId: null }, { freeItem: { isActive: true } }],
    },
    include,
    orderBy: { buyQuantity: 'asc' },
  });
  return rows.map(toScheme);
}

/** Those that run for everyone or for one of these price lists, with what a phone needs to work them out. */
export async function schemesForLists({ tx, tenantId }: Inside, lists: readonly string[], date: string) {
  const day = toDate(date);
  const rows = await tx.scheme.findMany({
    where: {
      tenantId,
      isActive: true,
      validFrom: { lte: day },
      AND: [{ OR: [{ validTo: null }, { validTo: { gte: day } }] }, { OR: [{ priceListId: null }, { priceListId: { in: [...lists] } }] }],
      OR: [{ freeItemId: null }, { freeItem: { isActive: true } }],
    },
    include,
    orderBy: { buyQuantity: 'asc' },
  });
  return rows.map((row) => ({ ...toScheme(row), freeUnitId: row.freeItem?.unitId ?? null }));
}

/** What the running schemes give for goods, counted in each item's own unit. */
export async function schemesFor(
  ctx: Inside,
  partyId: string | null,
  date: string,
  bought: readonly { itemId: string; quantity: string }[],
): Promise<SchemeResult> {
  return applySchemes(await runningSchemes(ctx, partyId, date, bought.map((line) => line.itemId)), bought);
}

export async function previewSchemes(ctx: Inside, input: z.output<typeof applySchemesSchema>): Promise<SchemeResult> {
  const lines = await readItemLines(ctx, input.lines);
  return schemesFor(ctx, input.partyId, input.date, lines.map(({ item, quantity }) => ({ itemId: item.id, quantity })));
}
