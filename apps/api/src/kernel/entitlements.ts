import { type AccountState, accountState, type Feature, FEATURES } from '@erp/shared';
import { config } from './config.ts';
import type { Tx } from './db.ts';
import { AppError } from './errors.ts';

/**
 * What a company has paid for. The billing module keeps the subscription; this file only reads it,
 * because every module and the request layer need the answer.
 */
export interface Entitlement {
  state: AccountState;
  until: Date | null;
  features: Feature[];
  /** `null`: no limit. */
  users: number | null;
}
const EVERYTHING: Entitlement = { state: 'off', until: null, features: [...FEATURES], users: null };

export async function entitlement(tx: Tx, tenantId: string): Promise<Entitlement> {
  if (config.BILLING_PROVIDER === 'none') return EVERYTHING;
  const row = await tx.subscription.findUniqueOrThrow({ where: { tenantId }, include: { plan: true } });
  const { state, until } = accountState(row, new Date());
  // During the trial everything can be tried, whatever plan was chosen for later.
  if (state === 'trial' || !row.plan || !row.paidUntil) return { ...EVERYTHING, state, until };
  return {
    state,
    until,
    features: FEATURES.filter((feature) => row.plan?.features.includes(feature)),
    users: row.users,
  };
}

/** An unpaid company can read, print and take out everything, but not add or change. */
export async function assertPaid(tx: Tx, tenantId: string, feature?: Feature): Promise<void> {
  const { state, features } = await entitlement(tx, tenantId);
  if (state === 'read_only') throw new AppError('account_read_only', 'This account is read-only until it is paid');
  if (feature && !features.includes(feature)) throw new AppError('feature_not_in_plan', 'Your plan does not include this');
}

/** For reading what only some plans include. Writing is checked by `assertPaid`. */
export async function assertFeature(tx: Tx, tenantId: string, feature: Feature): Promise<void> {
  if (!(await entitlement(tx, tenantId)).features.includes(feature)) throw new AppError('feature_not_in_plan', 'Your plan does not include this');
}

/** People in the company plus invitations that can still be accepted. */
export async function seatsTaken(tx: Tx, tenantId: string): Promise<number> {
  const [members, invited] = [
    await tx.membership.count({ where: { tenantId, status: 'active' } }),
    await tx.invitation.count({ where: { tenantId, status: 'pending', expiresAt: { gt: new Date() } } }),
  ];
  return members + invited;
}

/** Call after adding someone, so that the count includes them. Takes turns with other additions. */
export async function assertSeats(tx: Tx, tenantId: string): Promise<void> {
  const { users } = await entitlement(tx, tenantId);
  if (users === null) return;
  await tx.$queryRaw`SELECT 1 FROM subscription WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
  if ((await seatsTaken(tx, tenantId)) > users) throw new AppError('no_free_seat', 'Your plan has no free place for another person');
}
