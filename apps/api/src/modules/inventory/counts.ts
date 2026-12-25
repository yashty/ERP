import { decimal, type createCountSchema, type saveCountSchema, type StockCount, type StockCountRow } from '@erp/shared';
import type { z } from 'zod';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, toDate } from '../../kernel/context.ts';
import { plain } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { readWarehouse, stale } from '../masters/index.ts';
import { estimateValue, writeAdjustment } from './documents.ts';
import { changeShelves, heldOnShelves, unsortedOf, waitingIn } from './shelves.ts';

/**
 * Counting the shelves. The expected quantity is noted when the count starts, and only the
 * difference is posted, so goods may keep moving while people count. In a warehouse with shelves
 * each line is about one shelf, and what is on none has a line of its own.
 */

export async function startCount(ctx: Ctx, input: z.output<typeof createCountSchema>): Promise<StockCount> {
  const { tx, tenantId, actor } = ctx;
  await readWarehouse(ctx, input.warehouseId);
  const positions = await tx.stockPosition.findMany({
    where: {
      tenantId,
      warehouseId: input.warehouseId,
      quantity: { not: 0 },
      item: input.groupId ? { groupId: input.groupId } : {},
    },
    include: { batch: true },
    orderBy: [{ item: { name: 'asc' } }, { id: 'asc' }],
  });
  const { place } = input;
  const hasShelves = (await tx.shelf.count({ where: { tenantId, warehouseId: input.warehouseId } })) > 0;
  const placed = hasShelves
    ? await tx.shelfPosition.findMany({
        where: { tenantId, warehouseId: input.warehouseId, quantity: { gt: 0 } },
        include: { shelf: true },
        orderBy: { shelf: { code: 'asc' } },
      })
    : [];
  const waiting = await waitingIn(ctx, input.warehouseId, positions.map((position) => position.itemId));
  const lines = positions
    .flatMap((position) => {
      const { itemId, batchId } = position;
      const here = placed.filter((p) => p.itemId === itemId && p.batchId === batchId);
      const unsorted = here.reduce((left, p) => left.minus(plain(p.quantity)), decimal(plain(position.quantity)).minus(hasShelves ? (waiting.get(`${itemId}|${batchId}`) ?? '0') : '0'));
      return [
        ...here.map((p) => ({ itemId, batchId, shelfId: p.shelfId, code: p.shelf.code, expected: plain(p.quantity) })),
        ...(unsorted.isZero() ? [] : [{ itemId, batchId, shelfId: null, code: '', expected: unsorted.toFixed() }]),
      ];
    })
    .filter((line) => place === null || line.shelfId === (place === 'unsorted' ? null : place))
    // Shelf by shelf, the way people walk. Within one the items are already in order.
    .toSorted((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  if (lines.length === 0) throw new AppError('nothing_to_post', 'Nothing to count here');
  const { id } = await tx.stockCount.create({
    data: {
      tenantId,
      warehouseId: input.warehouseId,
      countDate: toDate(input.date),
      notes: input.notes,
      byShelf: hasShelves,
      createdBy: actor.userId,
    },
  });
  await tx.stockCountLine.createMany({
    data: lines.map(({ code: _, ...line }, index) => ({ ...line, tenantId, countId: id, lineNo: index + 1 })),
  });
  return getCount(ctx, id);
}

export async function listCounts({ tx, tenantId }: Ctx): Promise<StockCountRow[]> {
  const rows = await tx.stockCount.findMany({
    where: { tenantId },
    include: { warehouse: true, stockCountLine_count: { select: { counted: true } } },
    orderBy: { id: 'desc' },
    take: 100,
  });
  return rows.map((row) => ({
    id: row.id,
    date: fromDate(row.countDate),
    warehouse: row.warehouse.name,
    notes: row.notes,
    status: row.status as StockCount['status'],
    lines: row.stockCountLine_count.length,
    counted: row.stockCountLine_count.filter((line) => line.counted !== null).length,
  }));
}

export async function getCount({ tx, tenantId }: Ctx, id: string): Promise<StockCount> {
  const row = await tx.stockCount.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      warehouse: true,
      stockCountLine_count: { include: { item: { include: { unit: true } }, batch: true, shelf: true }, orderBy: { lineNo: 'asc' } },
    },
  });
  if (!row) throw notFound();
  return {
    id: row.id,
    date: fromDate(row.countDate),
    warehouse: row.warehouse.name,
    notes: row.notes,
    status: row.status as StockCount['status'],
    rowVersion: row.rowVersion,
    byShelf: row.byShelf,
    lines: row.stockCountLine_count.map((line) => ({
      lineNo: line.lineNo,
      shelf: line.shelf?.code ?? null,
      item: line.item.name,
      sku: line.item.sku,
      unit: line.item.unit.code,
      batch: line.batch?.batchNumber ?? null,
      expected: plain(line.expected),
      counted: line.counted ? plain(line.counted) : null,
    })),
  };
}

async function lockOpenCount({ tx, tenantId }: Ctx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM stock_count WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const row = await tx.stockCount.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!row) throw notFound();
  if (row.status !== 'open') throw new AppError('already_decided', 'This count is finished');
  return row;
}

/** Several people may save different lines of one count, so there is no version check. */
export async function saveCount(ctx: Ctx, id: string, { lines }: z.output<typeof saveCountSchema>): Promise<StockCount> {
  const { tx, tenantId } = ctx;
  await lockOpenCount(ctx, id);
  for (const { lineNo, counted } of lines) {
    await tx.stockCountLine.updateMany({ where: { tenantId, countId: id, lineNo }, data: { counted } });
  }
  await tx.stockCount.update({ where: { tenantId_id: { tenantId, id } }, data: { rowVersion: { increment: 1 } } });
  return getCount(ctx, id);
}

async function setStatus(ctx: Ctx, id: string, status: 'posted' | 'cancelled') {
  await ctx.tx.stockCount.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: { status, rowVersion: { increment: 1 } },
  });
}

export async function cancelCount(ctx: Ctx, id: string): Promise<void> {
  await lockOpenCount(ctx, id);
  await setStatus(ctx, id, 'cancelled');
}

async function readDifferences({ tx, tenantId }: Ctx, id: string) {
  const rows = await tx.stockCountLine.findMany({
    where: { tenantId, countId: id, counted: { not: null } },
    include: { item: true },
    orderBy: { lineNo: 'asc' },
  });
  return rows.map(({ item, itemId, batchId, shelfId, counted, expected }) => ({
    item,
    itemId,
    batchId,
    shelfId,
    quantity: decimal(plain(counted ?? expected)).minus(plain(expected)),
  }));
}
type Difference = Awaited<ReturnType<typeof readDifferences>>[number];

/** Five less on one shelf and five more on another is no change of stock. */
function changeOfStock(rows: readonly Difference[]) {
  const net = new Map<string, Difference>();
  for (const row of rows) {
    const key = `${row.itemId}|${row.batchId}`;
    const seen = net.get(key);
    net.set(key, seen ? { ...seen, quantity: seen.quantity.plus(row.quantity) } : row);
  }
  return [...net.values()]
    .filter((row) => !row.quantity.isZero())
    .map(({ item, itemId, batchId, quantity }) => ({ item, itemId, batchId, quantity: quantity.toFixed(), unitCost: null }));
}
const differences = async (ctx: Ctx, id: string) => changeOfStock(await readDifferences(ctx, id));

/** The version stops numbers that were changed between the request and the approval. */
export const countCommand = defineCommand<{ countId: string; rowVersion: number }>({
  type: 'stock_count',
  postPermission: () => 'stock.adjust',
  approvePermission: () => 'stock.approve',
  triggers: async (input, ctx) => [
    { trigger: 'stock_adjustment', amount: await estimateValue(ctx, await differences(ctx, input.countId)) },
  ],
  summary: async (input, ctx) => {
    const count = await getCount(ctx, input.countId);
    return {
      amount: await estimateValue(ctx, await differences(ctx, input.countId)),
      date: count.date,
      name: count.warehouse,
      text: count.notes,
    };
  },
  post: async ({ countId, rowVersion }, ctx) => {
    const count = await lockOpenCount(ctx, countId);
    if (count.rowVersion !== rowVersion) throw stale();
    const { warehouseId } = count;
    const rows = await readDifferences(ctx, countId);
    const lines = changeOfStock(rows);
    await setStatus(ctx, countId, 'posted');
    const post = () =>
      lines.length === 0
        ? Promise.resolve({ id: countId, number: null })
        : writeAdjustment(ctx, { date: fromDate(count.countDate), warehouseId, reason: 'count', notes: count.notes, countId, lines });
    const onShelves = rows.flatMap((row) => (row.shelfId && !row.quantity.isZero() ? [{ ...row, shelfId: row.shelfId }] : []));
    if (onShelves.length === 0) return post();

    // Missing goods leave their shelf first, then the stock is corrected, then extra goods go on theirs.
    // Goods may have moved since the count began, so no more is moved than there is now.
    const source = { type: 'stock_count' as const, id: countId };
    await ctx.tx.$queryRaw`SELECT 1 FROM lock_item_costs(${[...new Set(rows.map((row) => row.itemId))]}::uuid[])`;
    const move = async (list: typeof onShelves, there: (row: (typeof onShelves)[number]) => Promise<string>) => {
      const changes = [];
      const left = new Map<string, ReturnType<typeof decimal>>();
      for (const row of list) {
        const { itemId, batchId, shelfId } = row;
        const takes = row.quantity.isNegative();
        const key = [itemId, batchId, takes ? shelfId : ''].join('|');
        const free = left.get(key) ?? decimal(await there(row));
        const wanted = row.quantity.abs();
        const part = wanted.greaterThan(free) ? free : wanted;
        left.set(key, free.minus(part));
        changes.push({ itemId, batchId, shelfId, quantity: (takes ? part.negated() : part).toFixed() });
      }
      await changeShelves(ctx, warehouseId, source, changes);
    };
    await move(
      onShelves.filter((row) => row.quantity.isNegative()),
      (row) => heldOnShelves(ctx, warehouseId, row, row.shelfId),
    );
    const result = await post();
    await move(
      onShelves.filter((row) => !row.quantity.isNegative()),
      (row) => unsortedOf(ctx, warehouseId, row),
    );
    return result;
  },
});
