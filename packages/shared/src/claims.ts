import { z } from 'zod';
import { dateSchema, moneySchema, positiveMoneySchema } from './accounting.ts';

/** Claims on a supplier or manufacturer: expired and broken goods, schemes they pay back. */

export const CLAIM_KINDS = ['expiry', 'damage', 'scheme', 'other'] as const;
export const CLAIM_STATES = ['claimed', 'accepted', 'rejected', 'settled'] as const;
export type ClaimState = (typeof CLAIM_STATES)[number];

export const createClaimSchema = z.strictObject({
  partyId: z.uuid(),
  kind: z.enum(CLAIM_KINDS),
  date: dateSchema,
  amount: positiveMoneySchema,
  details: z.string().trim().min(1).max(500),
});
export const claimEntrySchema = z
  .strictObject({
    kind: z.enum(['decided', 'received']),
    date: dateSchema,
    /** Decided: what they agreed to, nothing for a refusal. Received: what came, below zero to take back a mistake. */
    amount: z.string().regex(/^-?\d{1,13}(\.\d{1,2})?$/),
    reference: z.string().trim().max(100).nullable().default(null),
  })
  .refine((e) => e.kind === 'received' || moneySchema.safeParse(e.amount).success, { path: ['amount'], message: 'Enter an amount' })
  .refine((e) => e.kind === 'decided' || Number(e.amount) !== 0, { path: ['amount'], message: 'Enter an amount' });

export const claimSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  partyId: z.uuid(),
  party: z.string(),
  kind: z.enum(CLAIM_KINDS),
  date: dateSchema,
  details: z.string(),
  claimed: z.string(),
  /** `null`: no answer yet. */
  accepted: z.string().nullable(),
  received: z.string(),
  /** What is still to come. */
  open: z.string(),
  state: z.enum(CLAIM_STATES),
});
export type Claim = z.infer<typeof claimSchema>;
export const claimListSchema = z.object({ items: z.array(claimSchema), open: z.string() });
export type ClaimList = z.infer<typeof claimListSchema>;
export const claimQuerySchema = z.object({ show: z.enum(['open', 'all']).default('open') });
export const claimDetailSchema = claimSchema.extend({
  entries: z.array(
    z.object({ id: z.uuid(), kind: z.enum(['decided', 'received']), date: dateSchema, amount: z.string(), reference: z.string().nullable(), createdBy: z.string() }),
  ),
});
export type ClaimDetail = z.infer<typeof claimDetailSchema>;
