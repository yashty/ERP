import { z } from 'zod';
import { dateSchema } from './accounting.ts';

/** Serial numbers of single pieces, and their warranty. */

const id = z.uuid();

/** The documents that move pieces, by the start of their address. */
export const SERIAL_RECORDS = ['goods_receipt', 'supplier_bill', 'sales_invoice', 'delivery', 'sales_note', 'purchase_return'] as const;
export type SerialRecord = (typeof SERIAL_RECORDS)[number];

const serials = z
  .array(z.string().trim().toUpperCase().min(1).max(60))
  .max(1000)
  .refine((all) => new Set(all).size === all.length, { message: 'Twice' });

export const saveSerialsSchema = z.strictObject({ itemId: id, serials });
/** Pieces that were in stock before their numbers were recorded. */
export const openingSerialsSchema = z.strictObject({ itemId: id, serials: serials.refine((all) => all.length > 0, { message: 'Enter a number' }) });

export const documentSerialsSchema = z.array(
  z.object({ itemId: id, item: z.string(), expected: z.number(), serials: z.array(z.string()) }),
);
export type DocumentSerials = z.infer<typeof documentSerialsSchema>;

export const serialQuerySchema = z.object({ q: z.string().trim().max(60).default('') });
export const serialListSchema = z.array(
  z.object({
    serial: z.string(),
    itemId: id,
    item: z.string(),
    state: z.enum(['here', 'sold', 'sent_back']),
    supplier: z.string().nullable(),
    boughtNumber: z.string().nullable(),
    boughtOn: dateSchema.nullable(),
    customer: z.string().nullable(),
    soldNumber: z.string().nullable(),
    soldOn: dateSchema.nullable(),
    warrantyUntil: dateSchema.nullable(),
  }),
);
export type SerialList = z.infer<typeof serialListSchema>;

/** Documents of the last 90 days whose pieces still lack numbers. */
export const missingSerialsSchema = z.array(
  z.object({ recordType: z.enum(SERIAL_RECORDS), recordId: id, number: z.string().nullable(), date: dateSchema, item: z.string(), missing: z.number() }),
);
export type MissingSerials = z.infer<typeof missingSerialsSchema>;
