import type { DirectDeliveryInput } from '@erp/shared';
import { submit } from '../../kernel/approvals.ts';
import { type Ctx, invalid, need } from '../../kernel/context.ts';
import { AppError } from '../../kernel/errors.ts';
import { createReceipt, getPurchaseOrder } from '../procurement/index.ts';
import { deliveryCommand } from '../sales/index.ts';

/**
 * A supplier sends goods straight to our customer. In the books they come in and go out again: a goods
 * receipt and a delivery on the customer's order, saved together or not at all.
 * See docs/adr/0040-direct-shipping.md.
 */
export async function directDelivery(ctx: Ctx, orderId: string, input: DirectDeliveryInput): Promise<{ receipt: string; delivery: string }> {
  need(ctx, 'deliveries.post');
  const { tx, tenantId } = ctx;
  const order = await getPurchaseOrder(ctx, orderId);
  if (!order.salesOrder) throw new AppError('nothing_to_post', 'This order is not sent to a customer');
  if (order.state === 'cancelled') throw new AppError('already_reversed', 'This order is cancelled');
  const sale = await tx.salesOrder.findUniqueOrThrow({
    where: { tenantId_id: { tenantId, id: order.salesOrder.id } },
    include: { salesOrderLine_order: true },
  });
  const lines = input.lines.map((given, index) => {
    const line = order.lines.find((l) => l.id === given.orderLineId);
    const sold = sale.salesOrderLine_order.find((l) => l.id === line?.salesOrderLineId);
    if (!line || !sold) throw invalid(`lines.${index}.orderLineId`, 'Not on this order');
    return { given, line, sold };
  });

  const receipt = await createReceipt(
    ctx,
    {
      date: input.date,
      partyId: order.partyId,
      warehouseId: order.warehouseId,
      orderId,
      reference: input.reference,
      notes: null,
      lines: lines.map(({ given, line }) => ({
        orderLineId: line.id,
        itemId: line.itemId,
        unitId: line.unitId,
        quantity: given.quantity,
        price: null,
        batch: given.batch,
      })),
    },
    { direct: true },
  );
  // The delivery takes the very batches that just came.
  const arrived = await tx.goodsReceiptLine.findMany({ where: { tenantId, receiptId: receipt.id }, orderBy: { lineNo: 'asc' } });
  const sent = await submit(
    deliveryCommand,
    {
      date: input.date,
      partyId: sale.partyId,
      warehouseId: sale.warehouseId,
      orderId: sale.id,
      reason: `Sent by the supplier, ${order.number ?? ''}`.trim(),
      reference: input.reference,
      lines: lines.map(({ given, line, sold }, index) => ({
        itemId: line.itemId,
        unitId: line.unitId,
        quantity: given.quantity,
        price: sold.price.toFixed(),
        discount: sold.discount.toFixed(),
        free: sold.isFree,
        batchId: arrived[index]?.batchId ?? null,
        orderLineId: sold.id,
      })),
    },
    ctx,
  );
  // Goods that are already on their way cannot wait for someone's approval while we count them as ours.
  if (sent.status === 'waiting') {
    throw new AppError('credit_blocked', 'This customer is over the credit limit. Someone who may approve it must record this.');
  }
  return { receipt: receipt.number, delivery: sent.number ?? '' };
}
