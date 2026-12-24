import { type CalendarDate, GST_PARTS, type GstAmounts, Money, type TaxParts, type TaxRate } from '@erp/shared';
import { type Ctx, toDate } from '../../kernel/context.ts';
import { AppError } from '../../kernel/errors.ts';

/**
 * What the GST returns are made from. Sales and purchases write here in the transaction that
 * posts them, so a return can never miss a document or show one that failed.
 */

export interface OutputDocument {
  type: 'sales_invoice' | 'credit_note' | 'debit_note';
  id: string;
  date: CalendarDate;
  party: { id: string; name: string; gstin: string | null; treatment: string };
  placeOfSupply: string | null;
  interState: boolean;
  total: Money;
  lines: { hsnCode: string | null; unitCode: string; quantity: string; rate: TaxRate; taxable: Money; tax: TaxParts }[];
}

export async function recordOutput({ tx, tenantId, actor }: Ctx, document: OutputDocument): Promise<void> {
  // A credit note takes away.
  const sign = (value: Money) => (document.type === 'credit_note' ? value.negate() : value).toString();
  await tx.taxEntry.createMany({
    data: document.lines.map(({ hsnCode, unitCode, quantity, rate, taxable, tax }) => ({
      tenantId,
      sourceType: document.type,
      sourceId: document.id,
      entryDate: toDate(document.date),
      partyId: document.party.id,
      partyName: document.party.name,
      gstin: document.party.gstin,
      partyTreatment: document.party.treatment,
      placeOfSupply: document.placeOfSupply,
      interState: document.interState,
      hsnCode,
      unitCode,
      quantity: document.type === 'credit_note' && quantity !== '0' ? `-${quantity}` : quantity,
      ...rate,
      taxable: sign(taxable),
      ...Object.fromEntries(GST_PARTS.map((part) => [part, sign(tax[part])])) as GstAmounts,
      documentTotal: sign(document.total),
      createdBy: actor.userId,
    })),
  });
}

/** The mirror image, on the same date, so the document leaves the return it was in. */
export async function cancelOutput({ tx, tenantId, actor }: Ctx, sourceId: string): Promise<void> {
  const rows = await tx.taxEntry.findMany({ where: { tenantId, sourceId, isCancellation: false } });
  await tx.taxEntry.createMany({
    data: rows.map(({ id: _id, createdAt: _at, ...row }) => ({
      ...row,
      isCancellation: true,
      quantity: row.quantity.negated(),
      taxable: row.taxable.negated(),
      cgst: row.cgst.negated(),
      sgst: row.sgst.negated(),
      igst: row.igst.negated(),
      cess: row.cess.negated(),
      documentTotal: row.documentTotal.negated(),
      createdBy: actor.userId,
    })),
  });
}

export interface InputDocument {
  type: 'supplier_bill' | 'purchase_return';
  id: string;
  partyId: string;
  number: string | null;
  date: CalendarDate;
  taxable: Money;
  gst: GstAmounts;
  reverseCharge: boolean;
}

/** GST on a purchase that credit may be taken for. It waits until the supplier's data confirms it. */
export async function recordInput({ tx, tenantId, actor }: Ctx, document: InputDocument): Promise<void> {
  if (GST_PARTS.every((part) => Money.of(document.gst[part]).isZero())) return;
  const party = await tx.party.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: document.partyId } } });
  await tx.inputDocument.create({
    data: {
      tenantId,
      sourceType: document.type,
      sourceId: document.id,
      partyId: party.id,
      gstin: party.gstin,
      documentNumber: document.number,
      documentDate: toDate(document.date),
      taxable: document.taxable.toString(),
      ...Object.fromEntries(GST_PARTS.map((part) => [part, document.gst[part]])) as GstAmounts,
      reverseCharge: document.reverseCharge,
      createdBy: actor.userId,
    },
  });
}

export async function cancelInput({ tx, tenantId }: Ctx, sourceId: string): Promise<void> {
  const row = await tx.inputDocument.findUnique({ where: { tenantId_sourceId: { tenantId, sourceId } } });
  if (!row) return;
  if (row.journalId) throw new AppError('has_later_documents', 'Its GST credit is already taken');
  await tx.inputDocument.update({ where: { tenantId_id: { tenantId, id: row.id } }, data: { isCancelled: true } });
}
