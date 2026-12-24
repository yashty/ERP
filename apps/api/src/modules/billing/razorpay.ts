import { createHmac, timingSafeEqual } from 'node:crypto';
import { SUBSCRIPTION_STATUSES } from '@erp/shared';
import { z } from 'zod';
import { config } from '../../kernel/config.ts';
import { AppError } from '../../kernel/errors.ts';
import { logger } from '../../kernel/logger.ts';

/**
 * The few calls we make to Razorpay Subscriptions. Sources are listed in docs/adr/0017-billing.md.
 * Times are in seconds, amounts in paise.
 */
const seconds = z.number().int().positive();
// Razorpay sends an empty list when there are no notes.
const notesSchema = z.preprocess((value) => (Array.isArray(value) ? {} : value), z.object({ tenant_id: z.uuid().optional() }));

const subscriptionSchema = z.object({
  id: z.string(),
  plan_id: z.string(),
  status: z.enum(SUBSCRIPTION_STATUSES).exclude(['none']),
  quantity: z.number().int().positive(),
  current_end: seconds.nullish(),
  paid_count: z.number().int().nonnegative(),
  short_url: z.url().nullish(),
  has_scheduled_changes: z.boolean().default(false),
  notes: notesSchema,
});
export type RazorpaySubscription = z.infer<typeof subscriptionSchema>;

/** Monthly payments before the customer must agree again: ten years. */
const TOTAL_COUNT = 120;

async function call(method: 'GET' | 'POST' | 'PATCH', path: string, body?: object): Promise<RazorpaySubscription> {
  const key = Buffer.from(`${config.RAZORPAY_KEY_ID}:${config.RAZORPAY_KEY_SECRET}`).toString('base64');
  let res: Response;
  let data: unknown;
  try {
    res = await fetch(`${config.RAZORPAY_API_URL}/v1/subscriptions${path}`, {
      method,
      headers: { Authorization: `Basic ${key}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    data = await res.json();
  } catch (error) {
    logger.error({ err: error, method }, 'Razorpay does not answer');
    throw new AppError('service_down', 'The payment service does not answer. Try again in a minute.');
  }
  if (res.ok) return subscriptionSchema.parse(data);
  const reason = z.object({ error: z.object({ code: z.string(), description: z.string() }) }).safeParse(data);
  logger.error({ status: res.status, method, reason: reason.data?.error }, 'Razorpay refused');
  if (res.status >= 500 || res.status === 429) {
    throw new AppError('service_down', 'The payment service does not answer. Try again in a minute.');
  }
  throw new AppError('billing_refused', 'The payment service refused this');
}

const inSeconds = (date: Date) => Math.floor(date.getTime() / 1000);

export const createSubscription = (input: { planId: string; users: number; startAt: Date | null; tenantId: string }) =>
  call('POST', '', {
    plan_id: input.planId,
    quantity: input.users,
    total_count: TOTAL_COUNT,
    customer_notify: 1,
    ...(input.startAt ? { start_at: inSeconds(input.startAt) } : {}),
    notes: { tenant_id: input.tenantId },
  });
export const fetchSubscription = (id: string) => call('GET', `/${encodeURIComponent(id)}`);
export const updateSubscription = (id: string, input: { planId: string; users: number; when: 'now' | 'cycle_end' }) =>
  call('PATCH', `/${encodeURIComponent(id)}`, { plan_id: input.planId, quantity: input.users, schedule_change_at: input.when });
export const cancelSubscription = (id: string, atPeriodEnd: boolean) =>
  call('POST', `/${encodeURIComponent(id)}/cancel`, { cancel_at_cycle_end: atPeriodEnd ? 1 : 0 });

/** Compared in constant time, so the right signature cannot be found by measuring. */
export function isSigned(body: Buffer, signature: string | undefined, secret = config.RAZORPAY_WEBHOOK_SECRET): boolean {
  if (!secret || !signature) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(body).digest('hex'));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export const webhookSchema = z.object({
  event: z.string().max(100),
  created_at: seconds,
  payload: z.object({
    subscription: z.object({ entity: z.object({ id: z.string().max(100), notes: notesSchema }) }).optional(),
    payment: z.object({ entity: z.object({ id: z.string().max(100), amount: z.number().int().nonnegative() }) }).optional(),
  }),
});
