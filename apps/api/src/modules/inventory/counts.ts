import { decimal, type createCountSchema, type saveCountSchema, type StockCount, type StockCountRow } from '@erp/shared';
import type { z } from 'zod';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, toDate } from '../../kernel/context.ts';
import { plain } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { readWarehouse, stale } from '../masters/index.ts';
import { estimateValue, writeAdjustment } from './documents.ts';

/**
 * Counting the shelves. The expected quantity is noted when the count starts, and only the
 * difference is posted, so goods may keep moving while people count.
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
  if (positions.length === 0) throw new AppError('nothing_to_post', 'Nothing to count here');
  const { id } = await tx.stockCount.create({
    data: { tenantId, warehouseId: input.warehouseId, countDate: toDate(input.date), notes: input.notes, createdBy: actor.userId },
  });
  await tx.stockCountLine.createMany({
    data: positions.map((position, index) => ({
      tenantId,
      countId: id,
      lineNo: index + 1,
      itemId: position.itemId,
      batchId: position.batchId,
      expected: position.quantity,
    })),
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
      stockCountLine_count: { include: { item: { include: { unit: true } }, batch: true }, orderBy: { lineNo: 'asc' } },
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
    lines: row.stockCountLine_count.map((line) => ({
      lineNo: line.lineNo,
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

async function differences({ tx, tenantId }: Ctx, id: string) {
  const rows = await tx.stockCountLine.findMany({
    where: { tenantId, countId: id, counted: { not: null } },
    include: { item: true },
    orderBy: { lineNo: 'asc' },
  });
  return rows
    .map((row) => ({
      item: row.item,
      itemId: row.itemId,
      batchId: row.batchId,
      quantity: decimal(plain(row.counted ?? row.expected)).minus(decimal(plain(row.expected))).toFixed(),
      unitCost: null,
    }))
    .filter((row) => !decimal(row.quantity).isZero());
}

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
    const lines = await differences(ctx, countId);
    await setStatus(ctx, countId, 'posted');
    if (lines.length === 0) return { id: countId, number: null };
    return writeAdjustment(ctx, {
      date: fromDate(count.countDate),
      warehouseId: count.warehouseId,
      reason: 'count',
      notes: count.notes,
      countId,
      lines,
    });
  },
});
