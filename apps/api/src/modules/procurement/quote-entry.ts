import type { SupplierQuoteInput } from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { type Ctx, invalid, toDate } from '../../kernel/context.ts';

/** Writes a supplier's answer, replacing their earlier one. The caller has locked the request. */
export async function writeQuote({ tx, tenantId, actor }: Ctx, rfqId: string, input: SupplierQuoteInput, bySupplier: boolean): Promise<void> {
  const asked = new Set((await tx.rfqLine.findMany({ where: { tenantId, rfqId } })).map((line) => line.id));
  input.lines.forEach((line, index) => {
    if (!asked.has(line.rfqLineId)) throw invalid(`lines.${index}.rfqLineId`, 'Not asked for');
  });
  await tx.supplierQuote.updateMany({ where: { tenantId, rfqId, partyId: input.partyId, isCancelled: false }, data: { isCancelled: true } });
  const id = uuidv7();
  await tx.supplierQuote.create({
    data: {
      id,
      tenantId,
      rfqId,
      partyId: input.partyId,
      quoteDate: toDate(input.date),
      reference: input.reference,
      validUntil: input.validUntil ? toDate(input.validUntil) : null,
      deliveryDays: input.deliveryDays,
      paymentTerms: input.paymentTerms,
      freight: input.freight,
      notes: input.notes,
      bySupplier,
      createdBy: actor.userId,
    },
  });
  await tx.supplierQuoteLine.createMany({ data: input.lines.map((line) => ({ ...line, tenantId, quoteId: id })) });
}
