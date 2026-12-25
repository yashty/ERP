import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { documentHead, documentTextSchema, priceSchema, quantitySchema } from './documents.ts';
import { workerChallanSchema } from './production.ts';

/** Goods that are sent to a job worker, and what comes back. */

const id = z.uuid();
const emptyIsNull = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? null : v), schema.nullable());

/** Goods whose last day is this near are shown as urgent. */
export const JOB_WORK_WARN_DAYS = 60;

export const jobWorkStatusSchema = z.object({
  /** False until the GST rules in use say how goods may go to a job worker. */
  allowed: z.boolean(),
  /** Months until the goods must be back. `null`: no limit, for a company without GST. */
  months: z.number().int().nullable(),
});
export type JobWorkStatus = z.infer<typeof jobWorkStatusSchema>;

export const createChallanSchema = z.strictObject({
  date: dateSchema,
  partyId: id,
  warehouseId: id,
  notes: documentTextSchema(500).default(null),
  lines: z
    .array(
      z.strictObject({
        itemId: id,
        unitId: id,
        quantity: quantitySchema,
        batchId: id.nullable().default(null),
        /** The value of one, for the paper. Empty: the average cost. */
        price: emptyIsNull(priceSchema).default(null),
      }),
    )
    .min(1)
    .max(200),
});
export type ChallanInput = z.output<typeof createChallanSchema>;

const outside = {
  lineId: id,
  itemId: id,
  item: z.string(),
  unit: z.string(),
  batch: z.string().nullable(),
  /** Quantities are in the item's own unit. */
  sent: z.string(),
  left: z.string(),
};
export const challanSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  warehouse: z.string(),
  warehouseId: id,
  /** The goods should be back by the end of this day. */
  lastDay: dateSchema.nullable(),
  total: z.string(),
  lines: z.array(z.object({ ...outside, price: z.string(), amount: z.string() })),
  /** What came back as it was, and what was used for goods they made. */
  back: z.array(
    z.object({
      kind: z.enum(['return', 'entry']),
      id,
      number: z.string().nullable(),
      date: dateSchema,
      item: z.string(),
      unit: z.string(),
      quantity: z.string(),
      cancelled: z.boolean(),
    }),
  ),
});
export type Challan = z.infer<typeof challanSchema>;

export const LAST_DAY_STATES = ['late', 'soon', 'ok'] as const;
export const outsideQuerySchema = z.object({ partyId: id.optional() });
/** Everything that is with job workers now, the most urgent first. */
export const outsideSchema = z.array(
  z.object({
    ...outside,
    challanId: id,
    number: z.string().nullable(),
    date: dateSchema,
    partyId: id,
    party: z.string(),
    lastDay: dateSchema.nullable(),
    state: z.enum(LAST_DAY_STATES),
  }),
);
export type Outside = z.infer<typeof outsideSchema>;

export const createJobReturnSchema = z.strictObject({
  date: dateSchema,
  warehouseId: id,
  workerChallan: workerChallanSchema,
  notes: documentTextSchema(500).default(null),
  lines: z
    .array(z.strictObject({ challanLineId: id, quantity: quantitySchema }))
    .min(1)
    .max(200)
    .refine((lines) => new Set(lines.map((line) => line.challanLineId)).size === lines.length, 'A line can be in the list once'),
});
export type JobReturnInput = z.output<typeof createJobReturnSchema>;

export const jobWorkReturnFormQuerySchema = z
  .object({ from: dateSchema, to: dateSchema, gstRegistrationId: id.optional() })
  .refine((q) => q.from <= q.to, { path: ['to'], message: 'Before the first day' });
export type JobWorkReturnFormQuery = z.infer<typeof jobWorkReturnFormQuerySchema>;
