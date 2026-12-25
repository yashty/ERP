import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { handlers } from '../../src/handlers.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { Dispatcher, processEvent, startWorker } from '../../src/kernel/jobs.ts';
import { redis } from '../../src/kernel/redis.ts';
import { sendInvitationMail } from '../../src/modules/identity/index.ts';
import { invitationToken } from '../../src/modules/identity/invitations.ts';
import { asTenant, ownerDb, Person } from '../helpers.ts';
import { MailServer } from '../mail-server.ts';

const mailServer = new MailServer();
const { inbox } = mailServer;

let owner: Person;
let company: string;

beforeAll(async () => {
  await mailServer.start();
  owner = await Person.create();
  company = await owner.createCompany('Sharma Traders');
});
afterAll(() => mailServer.stop());

const invite = async (email: string) => {
  const res = await owner
    .send('post', `/companies/${company}/invitations`, { email, roles: ['sales'] })
    .expect(201);
  const id = (res.body as { id: string }).id;
  const [event] = await asTenant<{ id: string }>(
    company,
    null,
    `SELECT id FROM outbox_event WHERE payload ->> 'invitationId' = $1`,
    [id],
  );
  return { id, eventId: event?.id ?? '' };
};
const outbox = async (id: string) =>
  (
    await asTenant<{ completed_at: Date | null; last_error: string | null }>(
      company,
      null,
      'SELECT completed_at, last_error FROM outbox_event WHERE id = $1',
      [id],
    )
  )[0];

describe('background jobs', () => {
  it('sends the invitation once, from outbox to inbox, and stores no secret', async () => {
    const { id, eventId } = await invite('ravi@example.test');
    const token = invitationToken(company, id);
    const [stored] = await asTenant<{ text: string }>(
      company,
      null,
      `SELECT (SELECT string_agg(o::text, '') FROM outbox_event o) ||
              (SELECT string_agg(k::text, '') FROM idempotency_key k) AS text`,
    );
    expect(stored?.text).not.toContain(token.split('.')[2]);

    const prefix = `test-${randomUUID()}`;
    const dispatcher = new Dispatcher(prefix);
    const worker = startWorker(handlers, { daily: () => Promise.resolve(), morning: () => Promise.resolve() }, prefix);
    try {
      dispatcher.start(50);
      await vi.waitFor(async () => expect((await outbox(eventId))?.completed_at).not.toBeNull(), 10_000);
    } finally {
      await dispatcher.stop();
      await worker.close();
    }
    const mails = inbox.filter((mail) => mail.includes('ravi@example.test'));
    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain(token);
    // Delivered again, for example after a crash: nothing happens.
    expect(await processEvent(handlers, { tenantId: company, eventId })).toBe('skipped');
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(keys);
  });

  it('a job that names the wrong company does nothing', async () => {
    const { eventId } = await invite('wrong@example.test');
    const other = await Person.create();
    const otherCompany = await other.createCompany();
    expect(await processEvent(handlers, { tenantId: otherCompany, eventId })).toBe('skipped');
    // Even a forged event cannot reach another company's invitation.
    const { id } = await invite('forged@example.test');
    await withTenant(otherCompany, { userId: other.userId }, (tx) =>
      sendInvitationMail(tx, otherCompany, { invitationId: id }),
    );
    expect(inbox.filter((mail) => /wrong@|forged@/.test(mail))).toEqual([]);
  });

  it('keeps the event open when sending fails, so it can be retried', async () => {
    const { eventId } = await invite('later@example.test');
    mailServer.down = true;
    await expect(processEvent(handlers, { tenantId: company, eventId })).rejects.toThrow(/mail server is down/);
    expect((await outbox(eventId))?.completed_at).toBeNull();
    mailServer.down = false;
    expect(await processEvent(handlers, { tenantId: company, eventId })).toBe('done');
    expect(inbox.filter((mail) => mail.includes('later@example.test'))).toHaveLength(1);
  });

  it('waits when the dispatcher still holds the event, and does it only once', async () => {
    const { eventId } = await invite('fast@example.test');
    const holder = await ownerDb.connect();
    await holder.query('BEGIN');
    await holder.query(`SELECT set_config('app.tenant_id', $1, true)`, [company]);
    const { rowCount } = await holder.query('SELECT 1 FROM outbox_event WHERE id = $1 FOR UPDATE', [eventId]);
    expect(rowCount).toBe(1);
    const twice = [1, 2].map(() => processEvent(handlers, { tenantId: company, eventId }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await holder.query('COMMIT');
    holder.release();
    expect((await Promise.all(twice)).sort()).toEqual(['done', 'skipped']);
    expect(inbox.filter((mail) => mail.includes('fast@example.test'))).toHaveLength(1);
  });
});
