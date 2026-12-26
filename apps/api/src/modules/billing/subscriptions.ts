import { type Billing, Money, type Plan, TRIAL_DAYS } from '@erp/shared';
import type { Request } from 'express';
import { config } from '../../kernel/config.ts';
import { isSigned } from '../../kernel/crypto.ts';
import { type Actor, type Tx, withTenant } from '../../kernel/db.ts';
import { entitlement, seatsTaken } from '../../kernel/entitlements.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { logger } from '../../kernel/logger.ts';
import { emit } from '../../kernel/outbox.ts';
import * as razorpay from './razorpay.ts';

interface Context {
  tx: Tx;
  tenantId: string;
  actor: Actor;
}
/** What the provider told us was not done by a person. */
export const SYSTEM = '00000000-0000-0000-0000-000000000000';
const TRIAL_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000;
/** A payment can be missing or due, but the agreement with the customer stands. */
export const LIVE: readonly string[] = ['authenticated', 'active', 'pending', 'halted', 'paused'];

/** Runs in the transaction that creates a company. */
export async function startTrial(tx: Tx, tenantId: string, actor: Actor): Promise<void> {
  await tx.subscription.create({
    data: { tenantId, trialEndsAt: new Date(Date.now() + TRIAL_MS), createdBy: actor.userId },
  });
}

const showPlan = (row: Awaited<ReturnType<Tx['plan']['findFirstOrThrow']>>): Plan => ({
  code: row.code,
  name: row.name,
  nameHi: row.nameHi,
  pricePerUser: row.pricePerUser.toFixed(2),
  minUsers: row.minUsers,
  maxUsers: row.maxUsers,
  features: row.features as Plan['features'],
});

export async function getBilling({ tx, tenantId }: Context): Promise<Billing> {
  const row = await tx.subscription.findUniqueOrThrow({ where: { tenantId }, include: { plan: true } });
  const { state, until } = await entitlement(tx, tenantId);
  const plans = await tx.plan.findMany({ where: { isActive: true }, orderBy: [{ pricePerUser: 'asc' }, { code: 'asc' }] });
  const payments = await tx.billingEvent.findMany({
    where: { tenantId, type: 'subscription.charged', paymentId: { not: null } },
    orderBy: { occurredAt: 'desc' },
    take: 24,
  });
  return {
    state,
    until: until?.toISOString() ?? null,
    trialEndsAt: row.trialEndsAt.toISOString(),
    paidUntil: row.paidUntil?.toISOString() ?? null,
    usersNow: await seatsTaken(tx, tenantId),
    plans: plans.map(showPlan),
    subscription: {
      status: row.status as Billing['subscription']['status'],
      plan: row.plan ? showPlan(row.plan) : null,
      users: row.users,
      payUrl: row.status === 'created' ? row.payUrl : null,
      endsAtPeriodEnd: row.endsAtPeriodEnd,
      changePending: row.changePending,
      rowVersion: row.rowVersion,
    },
    payments: payments.map((p) => ({ id: p.paymentId ?? '', paidAt: p.occurredAt.toISOString(), amount: p.amount?.toFixed(2) ?? '0.00' })),
  };
}

/** Whole paise to text, without fractions of a number. */
const rupeesOf = (paise: number) => `${Math.trunc(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;

/** Billing changes in one company take turns. */
async function lock(tx: Tx, tenantId: string) {
  if (config.BILLING_PROVIDER === 'none') throw notFound();
  await tx.$queryRaw`SELECT 1 FROM subscription WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
  return tx.subscription.findUniqueOrThrow({ where: { tenantId }, include: { plan: true } });
}

async function checkChoice({ tx, tenantId }: Context, input: { planCode: string; users: number }) {
  const plan = await tx.plan.findFirst({ where: { code: input.planCode, isActive: true } });
  if (!plan) throw notFound();
  const least = Math.max(plan.minUsers, await seatsTaken(tx, tenantId));
  if (input.users < least || input.users > plan.maxUsers) {
    throw new AppError('validation_failed', 'This plan does not fit', [
      { path: 'users', message: `Between ${least} and ${plan.maxUsers}` },
    ]);
  }
  return plan;
}

/** Makes a subscription at the provider. It counts only once the customer pays on the provider's page. */
export async function subscribe(ctx: Context, input: { planCode: string; users: number }): Promise<Billing> {
  const { tx, tenantId } = ctx;
  const row = await lock(tx, tenantId);
  if (LIVE.includes(row.status) && !row.endsAtPeriodEnd) {
    throw new AppError('subscription_active', 'There is a subscription already');
  }
  const plan = await checkChoice(ctx, input);
  // The page of an earlier try must stop working, or it could be paid as well.
  if (row.providerId && (row.status === 'created' || row.status === 'authenticated')) {
    const old = await razorpay.fetchSubscription(row.providerId);
    if (old.status === 'active' || (old.status === 'authenticated' && !row.endsAtPeriodEnd)) {
      await apply(tx, tenantId, old);
      return getBilling(ctx);
    }
    if (old.status === 'created' || old.status === 'authenticated') await razorpay.cancelSubscription(row.providerId, false);
  }
  // Time that is free or paid already is not charged again.
  const covered = new Date(Math.max(row.trialEndsAt.getTime(), row.paidUntil?.getTime() ?? 0));
  const startAt = covered.getTime() > Date.now() + 60 * 60 * 1000 ? covered : null;
  const made = await razorpay.createSubscription({ planId: plan.razorpayPlanId, users: input.users, startAt, tenantId });
  await tx.subscription.update({
    where: { tenantId },
    data: {
      planCode: plan.code,
      users: input.users,
      providerId: made.id,
      status: made.status,
      payUrl: made.short_url ?? null,
      endsAtPeriodEnd: false,
      changePending: false,
      rowVersion: { increment: 1 },
    },
  });
  return getBilling(ctx);
}

/** More starts now. Less starts with the next month, which is paid already until then. */
export async function changePlan(ctx: Context, input: { planCode: string; users: number; rowVersion: number }): Promise<Billing> {
  const { tx, tenantId } = ctx;
  const row = await lock(tx, tenantId);
  if (row.rowVersion !== input.rowVersion) throw new AppError('stale_version', 'Someone else changed this. Reload first.');
  if (!row.providerId || row.status !== 'active' || !row.plan || row.endsAtPeriodEnd) {
    throw new AppError('billing_refused', 'Only a paid subscription can be changed');
  }
  const plan = await checkChoice(ctx, input);
  const cost = (price: { toFixed: (n: number) => string }, users: number) => Money.of(price.toFixed(2)).times(String(users));
  const more = cost(plan.pricePerUser, input.users).minus(cost(row.plan.pricePerUser, row.users ?? 1));
  await razorpay.updateSubscription(row.providerId, {
    planId: plan.razorpayPlanId,
    users: input.users,
    when: more.toString().startsWith('-') ? 'cycle_end' : 'now',
  });
  await apply(tx, tenantId, await razorpay.fetchSubscription(row.providerId));
  return getBilling(ctx);
}

/** The company keeps what it paid for until the end of the month. */
export async function cancel(ctx: Context): Promise<Billing> {
  const { tx, tenantId } = ctx;
  const row = await lock(tx, tenantId);
  if (!row.providerId || row.endsAtPeriodEnd || !(LIVE.includes(row.status) || row.status === 'created')) {
    throw new AppError('billing_refused', 'There is nothing to cancel');
  }
  // Before the first payment there is no month to finish, and the provider refuses to wait for its end.
  const atPeriodEnd = row.status === 'active';
  const now = await razorpay.cancelSubscription(row.providerId, atPeriodEnd);
  await apply(tx, tenantId, now);
  if (atPeriodEnd) await tx.subscription.update({ where: { tenantId }, data: { endsAtPeriodEnd: true } });
  return getBilling(ctx);
}

/** Ask the provider now, for a person who has just paid and does not want to wait for the message. */
export async function refresh(ctx: Context): Promise<Billing> {
  const row = await lock(ctx.tx, ctx.tenantId);
  if (row.providerId) await apply(ctx.tx, ctx.tenantId, await razorpay.fetchSubscription(row.providerId));
  return getBilling(ctx);
}

/** Copies the provider's current answer. Safe to repeat, and never moves the paid date back. */
async function apply(tx: Tx, tenantId: string, now: razorpay.RazorpaySubscription): Promise<void> {
  const row = await tx.subscription.findUniqueOrThrow({ where: { tenantId } });
  if (row.providerId !== now.id || now.notes.tenant_id !== tenantId) {
    logger.error({ tenantId, providerId: now.id }, 'A subscription does not belong to this company');
    return;
  }
  const plan = await tx.plan.findUnique({ where: { razorpayPlanId: now.plan_id } });
  if (!plan) logger.error({ tenantId, planId: now.plan_id }, 'A company is on a plan that is not loaded');
  const paid = now.status === 'active' && now.paid_count > 0 && now.current_end ? new Date(now.current_end * 1000) : null;
  const data = {
    status: now.status,
    planCode: plan?.code ?? row.planCode,
    users: now.quantity,
    changePending: now.has_scheduled_changes,
    paidUntil: paid && paid > (row.paidUntil ?? new Date(0)) ? paid : row.paidUntil,
  };
  const same = Object.entries(data).every(([key, value]) => String(row[key as keyof typeof data]) === String(value));
  if (!same) await tx.subscription.update({ where: { tenantId }, data: { ...data, rowVersion: { increment: 1 } } });
}

/** Job handler for `billing.sync`. */
export async function syncSubscription(tx: Tx, tenantId: string, { providerId }: { providerId: string }): Promise<void> {
  const row = await lock(tx, tenantId);
  if (row.providerId === providerId) await apply(tx, tenantId, await razorpay.fetchSubscription(providerId));
  else logger.warn({ tenantId, providerId }, 'Message about a subscription that was replaced');
}

/**
 * Messages from the provider can come twice, late, or in the wrong order. So a message is only written
 * down, once, and a job then asks the provider how things stand now.
 */
export async function receiveWebhook(body: Buffer, req: Request): Promise<void> {
  if (config.BILLING_PROVIDER === 'none') throw notFound();
  if (!isSigned(body, req.get('x-razorpay-signature'), config.RAZORPAY_WEBHOOK_SECRET)) {
    logger.warn({ ip: req.ip }, 'webhook with a wrong signature');
    throw new AppError('forbidden', 'Wrong signature');
  }
  const eventId = req.get('x-razorpay-event-id');
  const message = razorpay.webhookSchema.parse(JSON.parse(body.toString('utf8')));
  const subscription = message.payload.subscription?.entity;
  const tenantId = subscription?.notes.tenant_id;
  // Our Razorpay account may also be used for other things.
  if (!subscription || !tenantId || !eventId) return;
  const payment = message.payload.payment?.entity;
  const actor = { userId: SYSTEM, requestId: `webhook:${eventId}`.slice(0, 100) };
  await withTenant(tenantId, actor, async (tx) => {
    if (!(await tx.subscription.findUnique({ where: { tenantId } }))) return;
    const { count } = await tx.billingEvent.createMany({
      data: [
        {
          tenantId,
          providerEventId: eventId.slice(0, 200),
          type: message.event,
          providerId: subscription.id,
          paymentId: payment?.id ?? null,
          amount: payment ? rupeesOf(payment.amount) : null,
          occurredAt: new Date(message.created_at * 1000),
          createdBy: SYSTEM,
        },
      ],
      skipDuplicates: true,
    });
    if (count > 0) await emit(tx, { tenantId, actorId: SYSTEM }, 'billing.sync', { providerId: subscription.id });
  });
}
