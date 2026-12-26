import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { returnPathSchema, ROLE_CODES, ROLE_PERMISSIONS } from '@erp/shared';
import { routes } from '../../src/app.ts';
import { invitationToken } from '../../src/modules/identity/invitations.ts';
import { addMember, app, asTenant, errorCode, Person } from '../helpers.ts';

let owner: Person;
let company: string;

beforeAll(async () => {
  owner = await Person.create();
  company = await owner.createCompany();
});

interface MemberRow {
  id: string;
  email: string;
  roles: string[];
}
const members = async (viewer = owner, id = company) =>
  (await viewer.get(`/companies/${id}/members`).expect(200)).body as MemberRow[];

describe('signing in', () => {
  it('every endpoint but the sign-in ones needs a session', async () => {
    expect(routes.filter((r) => r.scope === 'public').map((r) => r.path)).toEqual([
      '/auth/sign-up',
      '/auth/forgot-password',
      '/auth/set-password',
      '/auth/sign-in',
      // Needs a pass from the staff console, which works once; see support.test.ts.
      '/auth/support',
      '/client-errors',
      // Signed by Meta, and its question about the address; see reminders.test.ts.
      '/webhooks/whatsapp',
      '/webhooks/whatsapp',
      // A supplier's link for one request; see sourcing.test.ts.
      '/quote/open',
      '/quote/send',
      // A customer's link for ordering; see ordering.test.ts.
      '/shop/open',
      '/shop/items',
      '/shop/price',
      '/shop/order',
      // The link itself is the secret; see sales.test.ts.
      '/shared/{token}',
      // Signed by Razorpay; see billing.test.ts.
      '/webhooks/razorpay',
    ]);
    for (const route of routes.filter((r) => r.scope !== 'public')) {
      const path = `/api/v1${route.path.replaceAll(/\{\w+\}/g, randomUUID())}`;
      const res = await request(app)[route.method](path);
      expect([route.path, res.status]).toEqual([route.path, 401]);
    }
  });

  it('changes need the CSRF token and our own origin', async () => {
    const call = () =>
      request(app)
        .post('/api/v1/companies')
        .set('Cookie', owner.cookie)
        .set('Idempotency-Key', randomUUID())
        .send({ name: 'Forged' });
    expect(errorCode(await call())).toBe('csrf_failed');
    expect(
      errorCode(await call().set('X-CSRF-Token', owner.csrf).set('Origin', 'https://evil.test')),
    ).toBe('csrf_failed');
  });

  it('only returns people to our own pages', () => {
    expect(returnPathSchema.safeParse('/c/1/users?a=b').success).toBe(true);
    for (const bad of ['https://evil.test', '//evil.test', '/\\evil.test', 'javascript:alert(1)', '']) {
      expect(returnPathSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('roles', () => {
  it('each role can do exactly what the matrix says, on every endpoint', async () => {
    const guarded = routes.filter((r) => r.scope === 'company' && r.permission);
    for (const role of ROLE_CODES) {
      const person = await addMember(owner, company, [role]);
      for (const route of guarded) {
        const path = route.path.replace('{companyId}', company).replaceAll(/\{\w+\}/g, randomUUID());
        // An empty body stops permitted writes at validation, so nothing changes.
        const res =
          route.method === 'get' ? await person.get(path) : await person.send(route.method, path, {});
        const allowed = ROLE_PERMISSIONS[role].some((p) => [route.permission].flat().includes(p));
        const label = `${role} ${route.method} ${route.path}`;
        if (allowed) expect(res.status, label).not.toBe(403);
        else expect([400, 403], label).toContain(res.status);
      }
    }
  });

  it('refuses a permitted-looking change from a role without the right', async () => {
    const clerk = await addMember(owner, company, ['accountant']);
    const res = await clerk.send('post', `/companies/${company}/invitations`, {
      email: 'friend@example.test',
      roles: ['owner'],
    });
    expect(errorCode(res)).toBe('forbidden');
  });

  it('removing a person takes effect on their next request', async () => {
    const clerk = await addMember(owner, company, ['accountant']);
    await clerk.get(`/companies/${company}`).expect(200);
    const row = (await members()).find((m) => m.email === clerk.email);
    await owner.send('delete', `/companies/${company}/members/${row?.id}`).expect(200);
    await clerk.get(`/companies/${company}`).expect(404);
  });

  it('two owners removing each other at once leaves one owner', async () => {
    const first = await Person.create();
    const id = await first.createCompany();
    const second = await addMember(first, id, ['owner']);
    const rows = await members(first, id);
    const idOf = (p: Person) => rows.find((m) => m.email === p.email)?.id;
    const results = await Promise.all([
      first.send('delete', `/companies/${id}/members/${idOf(second)}`),
      second.send('delete', `/companies/${id}/members/${idOf(first)}`),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const left = await asTenant(
      id,
      null,
      `SELECT 1 FROM membership WHERE tenant_id = app_tenant_id() AND status = 'active'`,
    );
    expect(left).toHaveLength(1);
  });

  it('the last owner cannot leave or step down', async () => {
    const person = await Person.create();
    const id = await person.createCompany();
    const [me] = await members(person, id);
    const path = `/companies/${id}/members/${me?.id}`;
    expect(errorCode(await person.send('delete', path))).toBe('last_owner');
    expect(errorCode(await person.send('put', path, { roles: ['sales'] }))).toBe('last_owner');
    expect((await members(person, id))[0]?.roles).toEqual(['owner']);
  });
});

describe('invitations', () => {
  const invite = async (email: string) => {
    const res = await owner
      .send('post', `/companies/${company}/invitations`, { email, roles: ['sales'] })
      .expect(201);
    return (res.body as { id: string }).id;
  };
  const accept = (person: Person, token: string) =>
    person.send('post', '/invitations/accept', { token });

  it('works only for the invited email address', async () => {
    const [right, wrong] = await Promise.all([Person.create(), Person.create()]);
    const token = invitationToken(company, await invite(right.email));
    expect(errorCode(await accept(wrong, token))).toBe('invitation_wrong_email');
    await accept(right, token).expect(200);
    // Opening the link twice is harmless.
    await accept(right, token).expect(200);
    expect((await members()).filter((m) => m.email === right.email)).toHaveLength(1);
  });

  it('refuses changed, cancelled and expired links', async () => {
    const person = await Person.create();
    const id = await invite(person.email);
    const token = invitationToken(company, id);
    expect(errorCode(await accept(person, `${token.slice(0, -2)}zz`))).toBe('invitation_invalid');
    await owner.send('delete', `/companies/${company}/invitations/${id}`).expect(200);
    expect(errorCode(await accept(person, token))).toBe('invitation_invalid');

    const second = await invite(person.email);
    await asTenant(company, owner.userId, `UPDATE invitation SET expires_at = now() - interval '1 second' WHERE id = $1`, [second]);
    expect(errorCode(await accept(person, invitationToken(company, second)))).toBe('invitation_invalid');
    // An expired invitation does not block a new one.
    await accept(person, invitationToken(company, await invite(person.email))).expect(200);
  });

  it('a removed person cannot return with their old link', async () => {
    const person = await Person.create();
    const token = invitationToken(company, await invite(person.email));
    await accept(person, token).expect(200);
    const row = (await members()).find((m) => m.email === person.email);
    await owner.send('delete', `/companies/${company}/members/${row?.id}`).expect(200);
    expect(errorCode(await accept(person, token))).toBe('invitation_invalid');
  });
});
