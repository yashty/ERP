import { z } from 'zod';
import { dateSchema, moneySchema } from './accounting.ts';
import { Money, decimal, type DecimalInput } from './money.ts';

/** Shapes that purchase, stock and sales documents share. */

const id = z.uuid();
export const documentTextSchema = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().trim().max(max).nullable());
export const quantitySchema = z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/).refine((v) => /[1-9]/.test(v), 'Enter more than zero');
export const priceSchema = z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/);
/** A discount in percent. */
export const percentSchema = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,2})?$/)
  .refine((v) => Number(v) <= 100);
export const batchInputSchema = z.strictObject({
  number: z.string().trim().toUpperCase().min(1).max(40),
  expiryDate: dateSchema.nullable(),
  mrp: z.preprocess((v) => (v === '' ? null : v), moneySchema.nullable()),
});

/** GST amounts as printed on a supplier's paper. The system does not work them out. */
export const GST_PARTS = ['cgst', 'sgst', 'igst', 'cess'] as const;
export type GstPart = (typeof GST_PARTS)[number];
const zero = moneySchema.default('0.00');
export const gstAmounts = { cgst: zero, sgst: zero, igst: zero, cess: zero };
export type GstAmounts = Record<GstPart, string>;

/** Value of a line before GST: quantity × price, less the discount, rounded once. */
export function lineAmount(quantity: DecimalInput, price: DecimalInput, discountPercent: DecimalInput = '0'): Money {
  const gross = decimal(quantity).times(decimal(price));
  return Money.round(gross.minus(gross.times(decimal(discountPercent)).dividedBy(100)));
}

export const DOCUMENT_STATES = [
  'open',
  'part',
  'done',
  'closed',
  'cancelled',
  'posted',
  'sent',
  'received',
  // Stages of a production order.
  'draft',
  'released',
  'started',
] as const;
export type DocumentState = (typeof DOCUMENT_STATES)[number];

export const documentQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  partyId: id.optional(),
  /** `open`: only what still needs something done. */
  show: z.enum(['all', 'open']).default('all'),
  after: z.string().regex(/^\d{1,9}$/).optional(),
});
export type DocumentQuery = z.infer<typeof documentQuerySchema>;

export const documentRowSchema = z.object({
  id,
  number: z.string().nullable(),
  date: dateSchema,
  /** The customer or supplier, or for stock documents the warehouse. */
  name: z.string(),
  reference: z.string().nullable(),
  /** `null` when the reader may not see costs. */
  total: z.string().nullable(),
  state: z.enum(DOCUMENT_STATES),
});
export type DocumentRow = z.infer<typeof documentRowSchema>;
export const documentPageSchema = z.object({ items: z.array(documentRowSchema), nextAfter: z.string().nullable() });

/** What every document shows. */
export const documentHead = {
  id,
  number: z.string().nullable(),
  date: dateSchema,
  notes: z.string().nullable(),
  state: z.enum(DOCUMENT_STATES),
  createdBy: z.string(),
};
export const lineHead = {
  id,
  itemId: id,
  item: z.string(),
  unitId: id,
  unit: z.string(),
  /** In the unit of the line. */
  quantity: z.string(),
  batch: z.string().nullable(),
};
export const cancelSchema = z.strictObject({ date: dateSchema, reason: z.string().trim().min(3).max(300) });
export const createdSchema = z.object({ id, number: z.string().nullable() });
