import { decimal, type Item, type ItemInput } from '@erp/shared';
import type { Actor, Prisma, Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { activeFilter, like, pageOf, priceText, stale, words } from './common.ts';

const include = { unit: true, group: true, packs: { orderBy: { quantity: 'asc' } } } as const;
type Row = Prisma.ItemGetPayload<{ include: typeof include }>;

const toItem = (row: Row): Item => ({
  id: row.id,
  name: row.name,
  sku: row.sku,
  barcode: row.barcode,
  kind: row.kind as Item['kind'],
  hsnCode: row.hsnCode,
  groupId: row.groupId,
  groupName: row.group?.name ?? null,
  unitId: row.unitId,
  unitCode: row.unit.code,
  packs: row.packs.map((pack) => ({ unitId: pack.unitId, quantity: pack.quantity.toFixed() })),
  mrp: priceText(row.mrp),
  salePrice: priceText(row.salePrice),
  trackBatch: row.trackBatch,
  trackExpiry: row.trackExpiry,
  checkOnArrival: row.checkOnArrival,
  trackSerial: row.trackSerial,
  warrantyMonths: row.warrantyMonths,
  isActive: row.isActive,
  rowVersion: row.rowVersion,
});

export interface ItemFilter {
  q: string;
  status: 'active' | 'inactive' | 'all';
  groupId?: string | undefined;
}

export const itemWhere = (tenantId: string, filter: ItemFilter): Prisma.ItemWhereInput => ({
  tenantId,
  ...activeFilter(filter.status),
  ...(filter.groupId ? { groupId: filter.groupId } : {}),
  AND: words(filter.q).map((word) => ({
    OR: [{ name: like(word) }, { sku: like(word) }, { barcode: word }, { hsnCode: { startsWith: word } }],
  })),
});

export async function listItems(
  tx: Tx,
  tenantId: string,
  query: ItemFilter & { after?: string | undefined; limit: number },
) {
  const rows = await tx.item.findMany({
    where: itemWhere(tenantId, query),
    include,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: query.limit + 1,
    ...(query.after ? { cursor: { tenantId_id: { tenantId, id: query.after } }, skip: 1 } : {}),
  });
  return pageOf(rows.map(toItem), query.limit);
}

export async function findItems(tx: Tx, where: Prisma.ItemWhereInput): Promise<Item[]> {
  return (await tx.item.findMany({ where, include, orderBy: { name: 'asc' } })).map(toItem);
}

export async function getItem(tx: Tx, tenantId: string, id: string): Promise<Item> {
  const row = await tx.item.findUnique({ where: { tenantId_id: { tenantId, id } }, include });
  if (!row) throw notFound();
  return toItem(row);
}

async function assertUnique(tx: Tx, tenantId: string, input: ItemInput, id?: string): Promise<void> {
  const others = await tx.item.findMany({
    where: {
      tenantId,
      ...(id ? { NOT: { id } } : {}),
      OR: [
        { name: { equals: input.name.replaceAll(/[\\%_]/g, '\\$&'), mode: 'insensitive' } },
        ...(input.sku ? [{ sku: input.sku }] : []),
        ...(input.barcode ? [{ barcode: input.barcode }] : []),
      ],
    },
  });
  if (others.some((o) => o.name.toLowerCase() === input.name.toLowerCase())) {
    throw new AppError('name_taken', 'Another item has this name');
  }
  if (input.sku && others.some((o) => o.sku === input.sku)) {
    throw new AppError('sku_taken', 'Another item has this code');
  }
  if (others.length > 0) throw new AppError('barcode_taken', 'Another item has this barcode');
}

export async function createItem(tx: Tx, tenantId: string, actor: Actor, input: ItemInput): Promise<Item> {
  await assertUnique(tx, tenantId, input);
  const { packs, ...data } = input;
  const { id } = await tx.item.create({ data: { ...data, tenantId, createdBy: actor.userId } });
  await tx.itemPack.createMany({ data: packs.map((pack) => ({ ...pack, tenantId, itemId: id })) });
  return getItem(tx, tenantId, id);
}

export async function updateItem(
  tx: Tx,
  tenantId: string,
  id: string,
  input: ItemInput & { rowVersion: number },
): Promise<Item> {
  const current = await getItem(tx, tenantId, id);
  await assertUnique(tx, tenantId, input, id);
  const { packs, rowVersion, ...data } = input;
  const { count } = await tx.item.updateMany({
    where: { tenantId, id, rowVersion },
    data: { ...data, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  if (packKey(packs) !== packKey(current.packs)) {
    await tx.itemPack.deleteMany({ where: { tenantId, itemId: id } });
    await tx.itemPack.createMany({ data: packs.map((pack) => ({ ...pack, tenantId, itemId: id })) });
  }
  return getItem(tx, tenantId, id);
}

const packKey = (packs: Item['packs']) =>
  packs
    .map((pack) => `${pack.unitId}:${decimal(pack.quantity).toFixed()}`)
    .sort()
    .join();
