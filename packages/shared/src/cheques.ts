import { z } from 'zod';
import { dateSchema, optionalText, positiveMoneySchema } from './accounting.ts';

/**
 * Cheques with a later date, received from customers or given to suppliers. They are a promise,
 * so nothing is posted until the cheque goes to the bank.
 */

export const CHEQUE_DIRECTIONS = ['received', 'issued'] as const;
export type ChequeDirection = (typeof CHEQUE_DIRECTIONS)[number];
/** `bounced`: it was used, and that entry was cancelled. It can be used again or given back. */
export const CHEQUE_STATES = ['held', 'bounced', 'used', 'returned'] as const;

const id = z.uuid();
const number = z.string().trim().regex(/^\d{6}$/, 'Six digits');

export const createChequesSchema = z.strictObject({
  direction: z.enum(CHEQUE_DIRECTIONS),
  partyId: id,
  /** The bank printed on the cheque. */
  bankName: optionalText(100),
  /** Our own account. Only for cheques we give. */
  moneyAccountId: id.nullable().default(null),
  notes: optionalText(300),
  cheques: z
    .array(z.strictObject({ number, date: dateSchema, amount: positiveMoneySchema }))
    .min(1)
    .max(24)
    .refine((c) => new Set(c.map((x) => x.number)).size === c.length, 'Each cheque once'),
});
export type CreateCheques = z.output<typeof createChequesSchema>;
export const returnChequeSchema = z.strictObject({ reason: z.string().trim().min(3).max(300) });

export const chequeSchema = z.object({
  id,
  direction: z.enum(CHEQUE_DIRECTIONS),
  partyId: id,
  party: z.string(),
  number: z.string(),
  date: dateSchema,
  bankName: z.string().nullable(),
  amount: z.string(),
  moneyAccountId: id.nullable(),
  notes: z.string().nullable(),
  state: z.enum(CHEQUE_STATES),
  /** The date has come, so the bank takes it. */
  isDue: z.boolean(),
  /** More than three months after its date a bank no longer pays it. */
  isTooOld: z.boolean(),
  /** The receipt or payment it was last used for. */
  voucherNumber: z.string().nullable(),
  returnReason: z.string().nullable(),
});
export type Cheque = z.infer<typeof chequeSchema>;
export const chequeQuerySchema = z.object({
  direction: z.enum(CHEQUE_DIRECTIONS),
  show: z.enum(['open', 'all']).default('open'),
  q: z.string().trim().max(100).default(''),
  after: z.string().regex(/^\d{1,9}$/).optional(),
});
export const chequePageSchema = z.object({
  items: z.array(chequeSchema),
  nextAfter: z.string().nullable(),
  /** All cheques not used yet, whatever is shown. */
  open: z.object({ count: z.number().int(), total: z.string(), dueCount: z.number().int(), dueTotal: z.string() }),
});
export type ChequePage = z.infer<typeof chequePageSchema>;
