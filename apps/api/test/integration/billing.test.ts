import { randomUUID } from 'node:crypto';
import { type Billing, todayInIndia } from '@erp/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { routes } from '../../src/app.ts';
import { handlers } from '../../src/handlers.ts';
import { processEvent } from '../../src/kernel/jobs.ts';
import { FakeRazorpay } from '../fake-razorpay.ts';
import { addMember, app, asTenant, Company, errorCode, ownerDb } from '../helpers.ts';

const fake = new FakeRazorpay({ port: 4511, keyId: 'rzp_test_key', keySecret: 'test-key-secret', webhookSecret: 'test-webhook-secret' });
beforeAll(() => fake.start());
afterAll(() => fake.stop());

let company: Company;
beforeEach(async () => {
  fake.calls.length = 0;
  fake.down = false;
  company = await Company.create();
});

const billing = () => company.get<Billing>('billing');
const deliver = (message: ReturnType<FakeRazorpay['message']>, more: { signature?: string } = {}) =>
  request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Signature', more.signature ?? message.signature)
    .set('X-Razorpay-Event-Id', message.eventId)
    .send(message.body);
/** Runs the jobs that messages left behind. */
const work = async (id = company.id) => {
  const events = await asTenant<{ id: string }>(id, null, `SELECT id FROM outbox_event WHERE type = 'billing.sync' AND completed_at IS NULL`);
  for (const event of events) await processEvent(handlers, { tenantId: id, eventId: event.id });
  return events.length;
};
/** Moves the end of what is free or paid, as if days had passed. */
const move = (trial: string, paid: string | null = null) =>
  ownerDb.connect().then(async (db) => {
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [company.id, company.owner.userId]);
    await db.query(`UPDATE subscription SET trial_ends_at = now() + $2::interval, paid_until = now() + $3::interval WHERE tenant_id = $1`, [company.id, trial, paid]);
    await db.query('COMMIT');
    db.release();
  });
const idOf = async () =>
  (await asTenant<{ provider_id: string }>(company.id, null, 'SELECT provider_id FROM subscription'))[0]?.provider_id ?? '';
const pay = async () => {
  const id = await idOf();
  const charged = () => fake.message(id, 'subscription.charged', { id: `pay_${randomUUID().slice(0, 8)}`, amount: 30_005 });
  await fake.pay(id);
  const message = charged();
  await deliver(message).expect(200);
  await work();
  return message;
};
const subscribe = (planCode: string, users: number) => company.send<Billing>('post', 'billing/subscribe', { planCode, users });
const PARTY = {
  name: 'New customer', isCustomer: true, isSupplier: false, gstTreatment: 'unregistered', gstin: null, contactName: null, phone: null,
  email: null, priceListId: null, addresses: [], isActive: true,
};

describe('paying', () => {
  it('a trial, a plan chosen in it, and the first payment when it ends', async () => {
    expect(await billing()).toMatchObject({ state: 'trial', usersNow: 1, subscription: { status: 'none', plan: null } });
    const chosen = await subscribe('test-full', 3);
    expect(chosen.subscription).toMatchObject({ status: 'created', users: 3, payUrl: expect.stringContaining('/pay/') as string });
    // Nothing is charged for days that are free.
    const trialEnd = Math.floor(new Date(chosen.trialEndsAt ?? '').getTime() / 1000);
    expect(fake.calls.at(-1)?.body).toMatchObject({ plan_id: 'plan_test_full', quantity: 3, start_at: trialEnd, notes: { tenant_id: company.id } });
    await fake.pay(await idOf());
    expect(await company.send<Billing>('post', 'billing/refresh')).toMatchObject({ state: 'trial', subscription: { status: 'authenticated', payUrl: null } });
    expect(await company.try('post', 'billing/subscribe', { planCode: 'test-basic', users: 1 })).toBe('subscription_active');
  });

  it('a payment opens the account again, and the same message counts once', async () => {
    await move('-30 days');
    expect((await billing()).state).toBe('read_only');
    await subscribe('test-basic', 2);
    expect(fake.calls.at(-1)?.body).not.toHaveProperty('start_at');
    const message = await pay();
    const paid = await billing();
    expect(paid).toMatchObject({ state: 'active', subscription: { status: 'active', users: 2 } });
    expect(paid.payments.map((p) => p.amount)).toEqual(['300.05']);

    await Promise.all([deliver(message), deliver(message)]);
    expect(await work()).toBe(0);
    expect((await billing()).payments).toHaveLength(1);
    // The log says that no person did this.
    const [entry] = (await company.get<{ items: { actorName: string | null }[] }>('audit-events?table=subscription')).items;
    expect(entry?.actorName).toBeNull();
  });

  it('messages in the wrong order do no harm', async () => {
    await move('-30 days');
    await subscribe('test-basic', 1);
    const id = await idOf();
    const early = fake.message(id, 'subscription.pending');
    await fake.pay(id);
    await deliver(fake.message(id, 'subscription.charged', { id: 'pay_1', amount: 100 })).expect(200);
    await work();
    const { paidUntil } = await billing();
    await deliver(early).expect(200);
    await work();
    expect(await billing()).toMatchObject({ state: 'active', paidUntil });
  });

  it('refuses a forged message, and one about another company changes only what the provider confirms', async () => {
    await move('-30 days');
    await subscribe('test-basic', 1);
    const id = await idOf();
    const message = fake.message(id, 'subscription.charged', { id: 'pay_x', amount: 1 });
    expect(errorCode(await deliver(message, { signature: 'f'.repeat(64) }))).toBe('forbidden');
    expect(await work()).toBe(0);

    const other = await Company.create();
    const sub = fake.subscriptions.get(id);
    if (sub) sub.notes = { tenant_id: other.id };
    await fake.pay(id);
    await deliver(fake.message(id, 'subscription.charged', { id: 'pay_y', amount: 1 })).expect(200);
    await work(other.id);
    expect(await other.get<Billing>('billing')).toMatchObject({ state: 'trial', subscription: { status: 'none' } });
  });

  it('more users start now, fewer with the next month, and cancelling keeps the paid days', async () => {
    await move('-30 days');
    await subscribe('test-full', 3);
    await pay();
    const change = async (planCode: string, users: number) => {
      const { rowVersion } = (await billing()).subscription;
      return company.send<Billing>('put', 'billing/plan', { planCode, users, rowVersion });
    };
    expect((await change('test-full', 5)).subscription).toMatchObject({ users: 5, changePending: false });
    expect(fake.calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toMatchObject({ quantity: 5, schedule_change_at: 'now' });
    expect((await change('test-basic', 1)).subscription).toMatchObject({ users: 5, plan: { code: 'test-full' }, changePending: true });
    expect(await company.try('put', 'billing/plan', { planCode: 'test-full', users: 9, rowVersion: 1 })).toBe('stale_version');
    const cancelled = await company.send<Billing>('post', 'billing/cancel');
    expect(cancelled).toMatchObject({ state: 'active', subscription: { endsAtPeriodEnd: true } });
    expect(await company.try('post', 'billing/cancel')).toBe('billing_refused');
  });

  it('choosing again closes the page of the first choice', async () => {
    await subscribe('test-basic', 1);
    const first = await idOf();
    await subscribe('test-full', 3);
    expect(fake.subscriptions.get(first)?.status).toBe('cancelled');
    expect(await idOf()).not.toBe(first);
  });

  it('says so when the provider is down, and changes nothing', async () => {
    fake.down = true;
    expect(await company.try('post', 'billing/subscribe', { planCode: 'test-basic', users: 1 })).toBe('service_down');
    expect((await billing()).subscription.status).toBe('none');
  });
});

describe('limits', () => {
  it('a plan has room for so many people, also when two are invited at once', async () => {
    await addMember(company.owner, company.id, ['sales']);
    expect(await company.try('post', 'billing/subscribe', { planCode: 'test-basic', users: 1 })).toBe('validation_failed');
    expect(await company.try('post', 'billing/subscribe', { planCode: 'test-basic', users: 6 })).toBe('validation_failed');
    await move('-30 days');
    await subscribe('test-basic', 3);
    await pay();
    const invite = () => company.try('post', 'invitations', { email: `${randomUUID()}@example.test`, roles: ['sales'] });
    expect((await Promise.all([invite(), invite(), invite()])).sort()).toEqual(['no_free_seat', 'no_free_seat', 'ok']);
  });

  it('parts outside the plan are refused after the trial', async () => {
    const rule = (rowVersion: number) =>
      company.try('put', 'approval-limits', { trigger: 'journal_amount', enabled: true, threshold: '5', rowVersion });
    expect(await rule(0)).toBe('ok');
    await move('-30 days');
    await subscribe('test-basic', 1);
    await pay();
    expect(await rule(1)).toBe('feature_not_in_plan');
    expect((await company.get<{ account: { features: string[] } }>('')).account.features).toEqual([]);
  });
});

describe('without payment', () => {
  /** Kept short on purpose: everything else must be refused. */
  const ALLOWED = [
    'delete /companies/{companyId}/invitations/{invitationId}',
    'delete /companies/{companyId}/members/{memberId}',
    'delete /companies/{companyId}/parties/{partyId}/order-link',
    'delete /companies/{companyId}/support-access/{accessId}',
    'post /companies/{companyId}/billing/cancel',
    'post /companies/{companyId}/billing/refresh',
    'post /companies/{companyId}/billing/subscribe',
    'post /companies/{companyId}/e-documents/{eDocumentId}/cancel',
    'post /companies/{companyId}/exports',
    'post /companies/{companyId}/field/price',
    'post /companies/{companyId}/invoices/preview',
    'post /companies/{companyId}/invoices/{invoiceId}/link',
    'post /companies/{companyId}/notifications/read',
    'post /companies/{companyId}/parties/{partyId}/statement/link',
    'post /companies/{companyId}/purchase-orders/{orderId}/link',
    'post /companies/{companyId}/purchase-returns/{returnId}/link',
    'post /companies/{companyId}/sales-notes/{noteId}/link',
    'post /companies/{companyId}/sales-orders/{salesOrderId}/link',
    'post /companies/{companyId}/schemes/apply',
    'post /companies/{companyId}/supplier-credits/{creditId}/link',
    'post /companies/{companyId}/support-access',
    'post /companies/{companyId}/vouchers/{voucherId}/link',
    'put /companies/{companyId}/billing/plan',
    'put /companies/{companyId}/setup',
  ];

  it('changes stop after a week of grace; seeing, printing, paying and taking data out go on', async () => {
    const open = routes.filter((r) => r.scope === 'company' && r.method !== 'get' && (r.whenUnpaid || r.calculates));
    expect(open.map((r) => `${r.method} ${r.path}`).sort()).toEqual(ALLOWED);

    await move('-3 days');
    expect((await billing()).state).toBe('grace');
    expect(await company.try('post', 'parties', PARTY)).toBe('ok');
    await move('-8 days');
    expect(await company.try('post', 'parties', { ...PARTY, name: 'Too late' })).toBe('account_read_only');
    const today = todayInIndia();
    for (const path of ['parties?kind=customer&status=all', `trial-balance?from=${today}&to=${today}`, 'home', 'exports', 'billing']) await company.get(path);
    await company.owner.get(`/companies/${company.id}/parties/export?kind=customer&status=all`).expect(200);
    expect(await company.try('post', 'exports', { kind: 'full' })).toBe('ok');
  });
});
