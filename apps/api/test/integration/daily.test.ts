import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { daily } from '../../src/daily.ts';
import { handlers } from '../../src/handlers.ts';
import { Dispatcher, processEvent } from '../../src/kernel/jobs.ts';
import { redis } from '../../src/kernel/redis.ts';
import { asTenant, Company, ownerDb } from '../helpers.ts';
import { MailServer } from '../mail-server.ts';

const mail = new MailServer();
let company: Company;
beforeAll(async () => {
  await mail.start();
  company = await Company.create();
});
afterAll(() => mail.stop());

/** Changes rows as the owner, inside the company. */
async function change(sql: string): Promise<void> {
  const db = await ownerDb.connect();
  await db.query('BEGIN');
  await db.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [company.id, company.owner.userId]);
  await db.query(sql);
  await db.query('COMMIT');
  db.release();
}
const count = async (table: string, id = company.id) =>
  Number((await asTenant<{ n: string }>(id, null, `SELECT count(*) AS n FROM ${table}`))[0]?.n);

it('starts one job for each company, once a day', async () => {
  const prefix = `test-${randomUUID()}`;
  const [one, two] = [new Dispatcher(prefix), new Dispatcher(prefix)];
  const day = new Date('2031-01-01T00:10:00Z');
  const started = await Promise.all([one.startDaily(day), two.startDaily(day)]);
  expect(started.sort((a, b) => a - b)[0]).toBe(0);
  expect(started[1]).toBeGreaterThan(0);
  // Other tests add companies meanwhile.
  expect(await one.startDaily(new Date('2031-01-02T00:10:00Z'))).toBeGreaterThanOrEqual(started[1] ?? 0);
  expect(await one.health()).toMatchObject({ failed: expect.any(Number) as number });
  await Promise.all([one.stop(), two.stop()]);
  const keys = await redis.keys(`${prefix}:*`);
  if (keys.length > 0) await redis.del(keys);
});

it('deletes old plumbing of this company, and nothing else', async () => {
  const other = await Company.create();
  await company.party('Kept');
  await other.party('Kept');
  await change(`UPDATE outbox_event SET completed_at = now()`);
  await change(`INSERT INTO outbox_event (id, tenant_id, actor_id, type, payload, created_at) SELECT gen_random_uuid(), tenant_id, actor_id, 'x', '{}', now() - interval '1 year' FROM idempotency_key, (SELECT user_id AS actor_id FROM membership) m LIMIT 1`);
  await change(`UPDATE outbox_event SET failed_at = now() WHERE type = 'x'`);
  await change(`UPDATE idempotency_key SET created_at = now() - interval '31 days'`);
  const [parties, audit, otherKeys] = [await count('party'), await count('audit_event'), await count('idempotency_key', other.id)];
  await daily(company.id);
  expect(await count('idempotency_key')).toBe(0);
  // A job that failed is still there for a person to look at.
  expect(await count(`outbox_event WHERE type = 'x'`)).toBe(1);
  expect([await count('party'), await count('audit_event'), await count('idempotency_key', other.id)]).toEqual([parties, audit, otherKeys]);
  await change(`UPDATE outbox_event SET completed_at = now() WHERE type = 'x'`);
  await daily(company.id);
  expect(await count(`outbox_event WHERE type = 'x'`)).toBe(0);
});

it('tells owners once that payment is late, in the app and by email', async () => {
  await change(`UPDATE subscription SET trial_ends_at = now() - interval '5 hours'`);
  await daily(company.id);
  await daily(company.id);
  const { items } = await company.get<{ items: { type: string }[] }>('notifications');
  expect(items.map((item) => item.type)).toEqual(['payment_late']);
  const events = await asTenant<{ id: string }>(company.id, null, `SELECT id FROM outbox_event WHERE type = 'billing.reminder'`);
  expect(events).toHaveLength(1);
  await processEvent(handlers, { tenantId: company.id, eventId: events[0]?.id ?? '' });
  expect(mail.inbox.filter((m) => m.startsWith(`${company.owner.email}\n`) && m.includes(`/c/${company.id}/billing`))).toHaveLength(1);
});
