import { z } from 'zod';
import { moneySchema } from './accounting.ts';

/** Plans, users paid for, and what happens when nobody pays. */
export const TRIAL_DAYS = 14;
export const GRACE_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

/** Parts that a plan may leave out. Taking your own data out is never one of them. */
export const FEATURES = ['approvals', 'bank_matching', 'gst_matching', 'production', 'payroll', 'salesman_pro'] as const;
export type Feature = (typeof FEATURES)[number];

export const ACCOUNT_STATES = ['off', 'trial', 'active', 'grace', 'read_only'] as const;
export type AccountState = (typeof ACCOUNT_STATES)[number];

/** `until` is when the state ends. Read-only lasts until someone pays. */
export function accountState(
  { trialEndsAt, paidUntil }: { trialEndsAt: Date; paidUntil: Date | null },
  now: Date,
): { state: AccountState; until: Date | null } {
  if (paidUntil && now < paidUntil) return { state: 'active', until: paidUntil };
  if (now < trialEndsAt) return { state: 'trial', until: trialEndsAt };
  const covered = Math.max(trialEndsAt.getTime(), paidUntil?.getTime() ?? 0);
  const end = new Date(covered + GRACE_DAYS * DAY);
  return now < end ? { state: 'grace', until: end } : { state: 'read_only', until: null };
}

const users = z.number().int().min(1).max(1000);
const code = z.string().regex(/^[a-z0-9-]{2,40}$/);

/** A file that an operator loads. Prices are the owner's decision, so none is in the program. */
export const planFileSchema = z.strictObject({
  /** Made up, for development and tests. Refused in production. */
  fictional: z.boolean(),
  plans: z
    .array(
      z.strictObject({
        code,
        name: z.string().min(1).max(60),
        nameHi: z.string().min(1).max(60),
        /** Each month, for one user, with taxes: exactly the amount of the plan at Razorpay, which is what people pay. */
        pricePerUser: moneySchema,
        minUsers: users,
        maxUsers: users,
        features: z.array(z.enum(FEATURES)),
        razorpayPlanId: z.string().min(1).max(60),
        /** False: nobody new can choose it. Companies already on it stay. */
        isActive: z.boolean(),
      }),
    )
    .min(1)
    .refine((plans) => new Set(plans.map((p) => p.code)).size === plans.length, 'Each code once')
    .refine((plans) => plans.every((p) => p.minUsers <= p.maxUsers), 'minUsers is more than maxUsers'),
});

const planSchema = z.object({
  code: z.string(),
  name: z.string(),
  nameHi: z.string(),
  pricePerUser: z.string(),
  minUsers: z.number().int(),
  maxUsers: z.number().int(),
  features: z.array(z.enum(FEATURES)),
});
export type Plan = z.infer<typeof planSchema>;

/** The words Razorpay uses, plus `none` before the first try. */
export const SUBSCRIPTION_STATUSES = [
  'none',
  'created',
  'authenticated',
  'active',
  'pending',
  'halted',
  'paused',
  'cancelled',
  'completed',
  'expired',
] as const;

const timestamp = z.iso.datetime();
export const companyAccountSchema = z.object({
  state: z.enum(ACCOUNT_STATES),
  until: timestamp.nullable(),
  /** Parts this company may use. */
  features: z.array(z.enum(FEATURES)),
});

export const billingSchema = z.object({
  state: z.enum(ACCOUNT_STATES),
  until: timestamp.nullable(),
  trialEndsAt: timestamp.nullable(),
  paidUntil: timestamp.nullable(),
  /** People in the company, and invitations that still count. */
  usersNow: z.number().int(),
  plans: z.array(planSchema),
  subscription: z.object({
    status: z.enum(SUBSCRIPTION_STATUSES),
    plan: planSchema.nullable(),
    users: z.number().int().nullable(),
    /** Where to pay. Only while the first payment is open. */
    payUrl: z.string().nullable(),
    endsAtPeriodEnd: z.boolean(),
    changePending: z.boolean(),
    rowVersion: z.number().int(),
  }),
  payments: z.array(z.object({ id: z.string(), paidAt: timestamp, amount: z.string() })),
});
export type Billing = z.infer<typeof billingSchema>;

export const choosePlanSchema = z.strictObject({ planCode: code, users });
export const changePlanSchema = choosePlanSchema.extend({ rowVersion: z.number().int() });
