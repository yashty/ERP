import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { documentHead, documentTextSchema, lineHead, percentSchema, priceSchema, quantitySchema } from './documents.ts';

/** Long agreements: prices and quantities settled once, which sales or purchase orders then draw from. */

const id = z.uuid();

export const createAgreementSchema = z
  .strictObject({
    date: dateSchema,
    partyId: id,
    validFrom: dateSchema,
    validTo: dateSchema,
    /** Their number for it. */
    reference: documentTextSchema(100),
    notes: documentTextSchema(500),
    lines: z
      .array(z.strictObject({ itemId: id, unitId: id, quantity: quantitySchema, price: priceSchema, discount: percentSchema.default('0') }))
      .min(1)
      .max(200),
  })
  .refine((a) => a.validTo >= a.validFrom, { path: ['validTo'], message: 'Before it starts' })
  .refine((a) => new Set(a.lines.map((line) => line.itemId)).size === a.lines.length, { path: ['lines'], message: 'An item is there twice' });
export type AgreementInput = z.infer<typeof createAgreementSchema>;

export const agreementSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  validFrom: dateSchema,
  validTo: dateSchema,
  reference: z.string().nullable(),
  /** `null`: the person may not see buying prices. */
  total: z.string().nullable(),
  lines: z.array(
    z.object({
      ...lineHead,
      price: z.string().nullable(),
      discount: z.string(),
      amount: z.string().nullable(),
      /** Taken by orders, and what can still be ordered, in the unit of the line. */
      drawn: z.string(),
      left: z.string(),
    }),
  ),
});
export type Agreement = z.infer<typeof agreementSchema>;
