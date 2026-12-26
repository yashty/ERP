import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { asTenant, errorCode, Person } from '../helpers.ts';

let owner: Person;
let company: string;

beforeAll(async () => {
  owner = await Person.create();
  company = await owner.createCompany('First name');
});

interface AuditRow {
  seq: string;
  table: string;
  action: string;
  actorName: string;
  requestId: string;
  before: { name?: string } | null;
  after: { name?: string } | null;
}
const audit = async (query = '') =>
  (await owner.get(`/companies/${company}/audit-events${query}`).expect(200)).body as {
    items: AuditRow[];
    nextBefore: string | null;
  };

describe('audit log', () => {
  it('records who, what, when, before and after, and the request', async () => {
    const res = await owner
      .send('put', `/companies/${company}`, { name: 'Second name', rowVersion: 1 })
      .expect(200);
    const [event] = (await audit('?table=tenant')).items;
    expect(event).toMatchObject({
      action: 'update',
      subject: { name: 'Second name', role: null },
      before: { name: 'First name' },
      after: { name: 'Second name' },
      requestId: res.headers['x-request-id'],
    });
    expect(event?.actorName).toMatch(/^Person /);
  });

  it('pages without repeats', async () => {
    const all = (await audit('?limit=100')).items.map((e) => e.seq);
    expect(all).toHaveLength(100);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: AuditRow[]; nextBefore: string | null } = await audit(
        `?limit=7${cursor ? `&before=${cursor}` : ''}`,
      );
      seen.push(...page.items.map((e) => e.seq));
      cursor = page.nextBefore;
    } while (cursor);
    expect(seen.slice(0, 100)).toEqual(all);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('cannot be changed, deleted or forged by the app', async () => {
    for (const sql of [
      `UPDATE audit_event SET actor_id = gen_random_uuid()`,
      `DELETE FROM audit_event`,
      `TRUNCATE audit_event`,
      `INSERT INTO audit_event (tenant_id, actor_id, table_name, action) SELECT app_tenant_id(), app_user_id(), 'tenant', 'update'`,
      `SELECT * FROM audit_event_202612`,
    ]) {
      await expect(asTenant(company, owner.userId, sql), sql).rejects.toThrow(/permission denied/);
    }
  });

  it('a change with no signed-in actor fails', async () => {
    await expect(asTenant(company, null, `UPDATE tenant SET name = 'Nobody did this'`)).rejects.toThrow(
      /needs a signed-in actor/,
    );
  });
});

describe('idempotency', () => {
  const path = () => `/companies/${company}/invitations`;

  it('ten identical requests at once make one change and get one answer', async () => {
    const key = randomUUID();
    const body = { email: 'once@example.test', roles: ['sales'] };
    const results = await Promise.all(
      Array.from({ length: 10 }, () => owner.send('post', path(), body, key)),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    expect(new Set(results.map((r) => (r.body as { id: string }).id)).size).toBe(1);
    expect(results.filter((r) => r.headers['idempotency-replayed'] === 'true')).toHaveLength(9);
    expect(
      await asTenant(company, null, `SELECT 1 FROM invitation WHERE email = 'once@example.test'`),
    ).toHaveLength(1);
  });

  it('refuses one key for two different requests, and a missing key', async () => {
    const key = randomUUID();
    await owner.send('post', path(), { email: 'k1@example.test', roles: ['sales'] }, key).expect(201);
    const reused = await owner.send('post', path(), { email: 'k2@example.test', roles: ['sales'] }, key);
    expect(errorCode(reused)).toBe('idempotency_key_reused');
    expect(errorCode(await owner.send('delete', `/companies/${company}/members/${randomUUID()}`, undefined, ''))).toBe(
      'idempotency_key_required',
    );
  });

  it('a failed attempt does not use up the key', async () => {
    const key = randomUUID();
    const body = { email: owner.email, roles: ['sales'] };
    expect(errorCode(await owner.send('post', path(), body, key))).toBe('already_member');
    expect(errorCode(await owner.send('post', path(), body, key))).toBe('already_member');
  });

  it('creating a company twice with one key makes one company', async () => {
    const person = await Person.create();
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => person.send('post', '/companies', { name: 'Only one' }, key)),
    );
    expect(new Set(results.map((r) => (r.body as { id: string }).id)).size).toBe(1);
    const session = await person.get('/session').expect(200);
    expect((session.body as { companies: unknown[] }).companies).toHaveLength(1);
  });
});
