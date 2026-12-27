import { z } from 'zod';
import { dateSchema } from './accounting.ts';

/** Trips: which van or transporter takes which invoices, and whether they arrived. */

const text = (max: number) => z.string().trim().max(max).nullable().default(null);
const transport = { vehicle: text(20), driver: text(100), transporter: text(100), lrNumber: text(50) };

export const createDispatchSchema = z.strictObject({ date: dateSchema, ...transport, invoiceIds: z.array(z.uuid()).min(1).max(100) });
export const updateDispatchSchema = z.strictObject(transport);
export const dispatchOutcomeSchema = z.strictObject({ outcome: z.enum(['delivered', 'not_delivered']), date: dateSchema, note: z.string().trim().min(1).max(200) });
export const dispatchQuerySchema = z.object({ show: z.enum(['open', 'all']).default('open') });

const head = {
  id: z.uuid(),
  number: z.string(),
  date: dateSchema,
  vehicle: z.string().nullable(),
  driver: z.string().nullable(),
  transporter: z.string().nullable(),
  lrNumber: z.string().nullable(),
  cancelled: z.boolean(),
  invoices: z.number().int(),
  /** Invoices nobody has said anything about yet. */
  waiting: z.number().int(),
};
export const dispatchListSchema = z.array(z.object(head));
export type DispatchList = z.infer<typeof dispatchListSchema>;
export const dispatchSchema = z.object({
  ...head,
  /** Money received with this trip's number as its reference. */
  collected: z.string(),
  lines: z.array(
    z.object({
      invoiceId: z.uuid(),
      number: z.string(),
      partyId: z.uuid(),
      party: z.string(),
      total: z.string(),
      /** Still to be paid on the invoice. */
      outstanding: z.string(),
      openItemId: z.uuid().nullable(),
      cancelled: z.boolean(),
      outcome: z.enum(['delivered', 'not_delivered']).nullable(),
      outcomeDate: dateSchema.nullable(),
      outcomeNote: z.string().nullable(),
    }),
  ),
});
export type Dispatch = z.infer<typeof dispatchSchema>;
export const dispatchWaitingSchema = z.array(z.object({ invoiceId: z.uuid(), number: z.string(), party: z.string(), date: dateSchema, total: z.string() }));
export type DispatchWaiting = z.infer<typeof dispatchWaitingSchema>;
