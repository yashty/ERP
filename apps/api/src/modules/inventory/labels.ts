import { batchCode, type itemLabelQuerySchema, type shelfLabelQuerySchema } from '@erp/shared';
import type { z } from 'zod';
import { type Ctx, fromDate } from '../../kernel/context.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { labelFile } from '../../kernel/labels.ts';
import { printDay, showAmount } from '../../kernel/show.ts';

/** Labels for shelves and for goods without a barcode of their own. */

export async function shelfLabels({ tx, tenantId }: Ctx, warehouseId: string, { size, shelfId }: z.output<typeof shelfLabelQuerySchema>) {
  const warehouse = await tx.warehouse.findFirst({ where: { tenantId, id: warehouseId, isTransit: false } });
  if (!warehouse) throw notFound();
  const shelves = await tx.shelf.findMany({ where: { tenantId, warehouseId, isActive: true, ...(shelfId ? { id: shelfId } : {}) }, orderBy: { code: 'asc' } });
  return labelFile('shelf-labels', shelves.map(({ code }) => ({ title: code, lines: [warehouse.name], code })), size);
}

export async function itemLabels({ tx, tenantId }: Ctx, itemId: string, { size, copies, batchId }: z.output<typeof itemLabelQuerySchema>) {
  const item = await tx.item.findUnique({ where: { tenantId_id: { tenantId, id: itemId } } });
  const batch = batchId ? await tx.batch.findFirst({ where: { tenantId, id: batchId, itemId } }) : null;
  if (!item || (batchId && !batch)) throw notFound();
  const own = item.barcode ?? item.sku;
  if (!own) throw new AppError('no_code', 'Give this item a barcode or a code first');
  const mrp = batch?.mrp ?? item.mrp;
  const label = {
    title: item.name,
    lines: [
      [batch?.batchNumber, batch?.expiryDate ? `EXP ${printDay(fromDate(batch.expiryDate))}` : null].filter(Boolean).join('  '),
      mrp ? `MRP ₹ ${showAmount(mrp.toFixed(2))}` : '',
    ],
    code: batch ? batchCode(own, batch.batchNumber) : own,
  };
  return labelFile('item-labels', Array.from({ length: copies }, () => label), size);
}
