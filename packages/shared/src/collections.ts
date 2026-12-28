import { z } from 'zod';
import { dateSchema, moneySchema, optionalText, positiveMoneySchema, settlementsSchema } from './accounting.ts';

/** Money a salesperson takes in a shop. It is not a receipt until the office accepts it. */

const id = z.uuid();
export const COLLECTION_MODES = ['cash', 'upi', 'bank_transfer', 'cheque'] as const;
export type CollectionMode = (typeof COLLECTION_MODES)[number];
export const COLLECTION_STATES = ['waiting', 'accepted', 'refused', 'bounced'] as const;
export type CollectionState = (typeof COLLECTION_STATES)[number];

export const collectSchema = z
  .strictObject({
    /** Made on the phone, so that money sent twice is there once. */
    id,
    partyId: id,
    mode: z.enum(COLLECTION_MODES),
    amount: positiveMoneySchema,
    reference: optionalText(100),
    bankName: optionalText(100),
    chequeNumber: z.string().regex(/^\d{6}$/).nullable(),
    chequeDate: dateSchema.nullable(),
    notes: optionalText(300),
    /** The day it was taken, when it could not be sent at once. */
    takenOn: dateSchema.optional(),
  })
  .refine((v) => (v.mode === 'cheque') === (v.chequeNumber !== null), { path: ['chequeNumber'], message: 'Six digits, for a cheque only' })
  .refine((v) => (v.mode === 'cheque') === (v.chequeDate !== null), { path: ['chequeDate'], message: 'For a cheque only' })
  .refine((v) => (v.mode !== 'upi' && v.mode !== 'bank_transfer') || v.reference !== null, { path: ['reference'], message: 'Needed, so that the office can find the money' });
export type CollectInput = z.input<typeof collectSchema>;

export const collectionSchema = z.object({
  id,
  partyId: id,
  party: z.string(),
  phone: z.string().nullable(),
  /** The salesperson, or else the person who entered it. */
  takenBy: z.string(),
  collectedOn: dateSchema,
  mode: z.enum(COLLECTION_MODES),
  amount: z.string(),
  reference: z.string().nullable(),
  bankName: z.string().nullable(),
  chequeNumber: z.string().nullable(),
  chequeDate: dateSchema.nullable(),
  notes: z.string().nullable(),
  state: z.enum(COLLECTION_STATES),
  /** Of the receipt, once there is one. */
  number: z.string().nullable(),
  refusedReason: z.string().nullable(),
});
export type Collection = z.infer<typeof collectionSchema>;
export const collectionsSchema = z.array(collectionSchema);
export const collectionQuerySchema = z.object({ show: z.enum(['waiting', 'all']).default('waiting') });

export const acceptCollectionSchema = z.strictObject({
  date: dateSchema,
  /** `null` only for a cheque with a later date, which goes into the cheque register. */
  moneyAccountId: id.nullable(),
  discount: moneySchema.default('0.00'),
  tds: moneySchema.default('0.00'),
  settlements: settlementsSchema.default([]),
});
export const refuseCollectionSchema = z.strictObject({ reason: z.string().trim().min(3).max(300) });
export const acceptedSchema = z.object({
  /** `null`: the cheque is in the register, and the receipt is made from there. */
  number: z.string().nullable(),
});

/** What a customer owes, as the salesperson sees it. */
export const fieldDuesSchema = z.object({
  bills: z.array(z.object({ reference: z.string().nullable(), date: dateSchema, dueDate: dateSchema, daysLate: z.number().int(), outstanding: z.string() })),
  due: z.string(),
  overdue: z.string(),
  /** Money on account, not yet set against a bill. */
  advance: z.string(),
  chequesHeld: z.string(),
  /** Collected and not yet accepted by the office. */
  waiting: z.string(),
});
export type FieldDues = z.infer<typeof fieldDuesSchema>;
export const fieldDueListSchema = z.array(z.object({ partyId: id, due: z.string(), overdue: z.string() }));
export type FieldDueList = z.infer<typeof fieldDueListSchema>;
/** For the QR code a customer pays by. */
export const fieldPaySchema = z.object({ upiId: z.string().nullable(), seller: z.string() });
export type FieldPay = z.infer<typeof fieldPaySchema>;
