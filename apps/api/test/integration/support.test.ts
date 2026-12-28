import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import type { SupportAccess } from '@erp/shared';
import request, { type Response } from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { routes } from '../../src/app.ts';
import { createConsole } from '../../src/console/app.ts';
import { valuesFrom } from '../../src/console/rule-forms.ts';
import { config } from '../../src/kernel/config.ts';
import { redis } from '../../src/kernel/redis.ts';
import { readSession } from '../../src/kernel/session.ts';
import { codeAt, stepAt } from '../../src/kernel/totp.ts';
import { app, asTenant, Company, errorCode, ownerDb } from '../helpers.ts';

const console = createConsole();
const ORIGIN = 'http://localhost:4100';
const operator = (...args: string[]) =>
  execFileSync('npx', ['tsx', 'src/operator.ts', ...args], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    env: { ...process.env, MIGRATION_DATABASE_URL: 'postgresql://erp_owner:dev-only-owner@localhost:5432/erp_test' },
    encoding: 'utf8',
  });
const cookieOf = (res: Response) => String((res.headers['set-cookie'] as unknown as string[] | undefined)?.[0]).split(';')[0] ?? '';

class Staff {
  readonly email = `s-${randomUUID().slice(0, 8)}@erp.test`;
  password = '';
  secret = '';
  cookie = '';
  csrf = '';
  constructor() {
    const text = operator('add', this.email, 'Ravi Support');
    this.password = /Password: (\S+)/.exec(text)?.[1] ?? '';
    this.secret = /authenticator app: (\S+)/.exec(text)?.[1] ?? '';
  }
  signIn(more: object = {}, step = 0) {
    const code = codeAt(this.secret, stepAt(new Date()) + step);
    return request(console).post('/sign-in').set('Origin', ORIGIN).type('form').send({ email: this.email, password: this.password, code, ...more });
  }
  async start(step = 0): Promise<this> {
    this.cookie = cookieOf(await this.signIn({}, step).expect(303));
    this.csrf = /name="csrf" value="([^"]+)"/.exec((await this.get('/')).text)?.[1] ?? '';
    return this;
  }
  get(path: string) {
    return request(console).get(path).set('Cookie', this.cookie);
  }
  post(path: string, body: object = {}) {
    return request(console).post(path).set('Cookie', this.cookie).set('Origin', ORIGIN).type('form').send({ csrf: this.csrf, ...body });
  }
}

let staff: Staff;
let company: Company;
beforeAll(async () => {
  staff = await new Staff().start();
  company = await Company.create();
});

describe('the staff console', () => {
  it('needs a password and a code, and a code works once', async () => {
    const other = new Staff();
    expect((await other.signIn({ password: 'wrong' })).status).toBe(401);
    expect((await other.signIn({ code: '000000' })).status).toBe(401);
    // The very same code twice, also when the next half minute starts in between.
    const code = codeAt(other.secret, stepAt(new Date()));
    expect((await other.signIn({ code })).status).toBe(303);
    expect((await other.signIn({ code })).status).toBe(401);
    for (const path of ['/', '/actions', `/companies/${company.id}`]) expect((await request(console).get(path)).text).toContain('Code from your phone');
    // A session of the product is no key to the console.
    expect((await request(console).get('/').set('Cookie', company.owner.cookie)).text).toContain('Code from your phone');
  });

  it('refuses forms from elsewhere or without the token', async () => {
    const path = `/companies/${company.id}/trial`;
    const body = { days: '7', reason: 'Asked by phone', csrf: staff.csrf };
    const send = (origin: string, form: object) => request(console).post(path).set('Cookie', staff.cookie).set('Origin', origin).type('form').send(form);
    expect((await send('https://evil.example', body)).status).toBe(403);
    expect((await send(ORIGIN, { ...body, csrf: 'x' })).status).toBe(403);
  });

  it('shows whether a company pays and works, and gives it more time, in both logs', async () => {
    const before = (await company.get<{ trialEndsAt: string }>('billing')).trialEndsAt;
    await staff.post(`/companies/${company.id}/trial`, { days: '7', reason: 'Was <ill>' }).expect(303);
    const after = (await company.get<{ trialEndsAt: string }>('billing')).trialEndsAt;
    expect((Date.parse(after) - Date.parse(before)) / 86_400_000).toBe(7);
    const page = await staff.get(`/companies/${company.id}`).expect(200);
    expect(page.text).toContain('7 days: Was &lt;ill&gt;');
    const [entry] = (await company.get<{ items: { actorName: string; table: string }[] }>('audit-events?table=subscription')).items;
    expect(entry?.actorName).toBe('Ravi Support (ERP)');
  });

  it('tries failed jobs again', async () => {
    await asTenant(company.id, null, `INSERT INTO outbox_event (id, tenant_id, actor_id, type, payload, failed_at, published_at)
      VALUES (gen_random_uuid(), $1, $2, 'export.requested', '{}', now(), now())`, [company.id, company.owner.userId]);
    expect((await staff.get(`/companies/${company.id}`)).text).toContain('export.requested: 1');
    await staff.post(`/companies/${company.id}/retry`).expect(303);
    expect((await staff.get(`/companies/${company.id}`)).text).toContain('None.');
    await asTenant(company.id, null, `UPDATE outbox_event SET completed_at = now() WHERE type = 'export.requested'`);
  });

  it('someone switched off is out at once', async () => {
    const other = await new Staff().start();
    operator('off', other.email);
    expect((await other.get('/')).text).toContain('Code from your phone');
    expect((await other.signIn({}, 1)).status).toBe(401);
  });

  it('adds rules for every company, after they were checked, and never changes them', async () => {
    const listed = await staff.get('/rules').expect(200);
    expect(listed.text).toContain('FICTIONAL-1');
    const blank = await staff.get('/rules/tax/new').expect(200);
    expect(blank.text).toContain('name="rates"');
    const copy = await staff.get('/rules/tax/new?from=FICTIONAL-1').expect(200);
    expect(copy.text).toContain('&quot;sez&quot;');
    expect(copy.text).not.toContain('value="FICTIONAL-1"');

    const rules = JSON.parse(await readFile(new URL('../fixtures/fictional-rules.json', import.meta.url), 'utf8')) as object;
    // Far off, so that no other test is touched.
    const form = { ...valuesFrom('tax', rules), code: 'CONSOLE-1', effectiveFrom: '2099-04-01', confirmedBy: 'A <CA>', confirmedOn: '2026-12-01', fictional: 'yes' };
    const wrong = await staff.post('/rules/tax/check', { ...form, rates: '[', code: 'FICTIONAL-1' }).expect(400);
    expect(wrong.text).toContain('not valid JSON');
    const checked = await staff.post('/rules/tax/check', { ...form, rates: '["5"]' }).expect(200);
    expect(checked.text).toContain('What differs from FICTIONAL-1');
    expect(checked.text).toContain('A &lt;CA&gt;');
    // Without the tick nothing is added.
    await staff.post('/rules/tax', form).expect(400);
    expect((await staff.get('/rules')).text).not.toContain('CONSOLE-1');
    await staff.post('/rules/tax', { ...form, checked: 'yes' }).expect(303);
    expect((await staff.get('/rules/tax/CONSOLE-1').expect(200)).text).toContain('2099-04-01');
    expect((await staff.get('/actions')).text).toContain('tax CONSOLE-1, in force from 2099-04-01');
    // The same code or first day again.
    expect((await staff.post('/rules/tax', { ...form, checked: 'yes' }).expect(400)).text).toContain('Used already');
    expect((await staff.post('/rules/tax/check', { ...form, code: 'CONSOLE-2' }).expect(400)).text).toContain('Another set starts on this day');
    // Not without signing in, and not from another site.
    expect((await request(console).get('/rules')).text).toContain('Code from your phone');
    await request(console).post('/rules/tax').set('Cookie', staff.cookie).set('Origin', 'https://evil.example').type('form').send({ ...form, csrf: staff.csrf }).expect(403);
  });

  it('nobody can change what the log says', async () => {
    await expect(ownerDb.query(`SET ROLE erp_app; SELECT * FROM staff_action`)).rejects.toThrow();
  });
});

describe('support access', () => {
  const passFor = async (accessId: string) => {
    const res = await staff.post(`/companies/${company.id}/support`, { accessId });
    return /support#([\w-]+)/.exec(res.text)?.[1] ?? null;
  };
  const allow = async () => {
    await company.send('post', 'support-access', { reason: 'Total looks wrong', hours: 4 });
    return (await company.get<SupportAccess[]>('support-access'))[0]?.id ?? '';
  };
  const swap = (token: string) => request(app).post('/api/v1/auth/support').set('Origin', config.WEB_ORIGIN).send({ token });

  it('needs the owner, lets support look at one company only, and ends when withdrawn', async () => {
    expect((await staff.get(`/companies/${company.id}`)).text).toContain('Not allowed.');
    expect(await passFor(randomUUID())).toBeNull();
    const accessId = await allow();
    const pass = (await passFor(accessId)) ?? '';
    const opened = await swap(pass).expect(200);
    expect(opened.body).toEqual({ companyId: company.id });
    expect(errorCode(await swap(pass))).toBe('link_invalid');

    const cookie = cookieOf(opened);
    const session = await readSession(cookie.split('=')[1] ?? '');
    const get = (path: string) => request(app).get(`/api/v1${path}`).set('Cookie', cookie);
    expect((await get('/session').expect(200)).body).toMatchObject({ companies: [{ id: company.id }], user: { name: 'Ravi Support', email: '' } });
    await get(`/companies/${company.id}/parties?kind=customer&status=all`).expect(200);
    const other = await Company.create();
    expect(errorCode(await get(`/companies/${other.id}`))).toBe('not_found');

    // No change of any kind, no file, and nothing that belongs to a person.
    const wrong: string[] = [];
    for (const route of routes) {
      if (route.scope === 'public' || route.path === '/auth/sign-out' || route.path === '/session') continue;
      if (route.scope === 'company' && route.method === 'get' && !route.download) continue;
      const path = route.path.replace('{companyId}', company.id).replaceAll(/\{\w+\}/g, randomUUID());
      const res = await request(app)[route.method](`/api/v1${path}`).set('Cookie', cookie).set('X-CSRF-Token', session?.csrfToken ?? '').set('Idempotency-Key', randomUUID()).send(route.method === 'get' ? undefined : {});
      if (errorCode(res) !== 'support_read_only') wrong.push(`${route.method} ${route.path}: ${res.status} ${errorCode(res) ?? ''}`);
      await redis.del(`rate:user:${session?.userId ?? ''}`);
    }
    expect(wrong).toEqual([]);

    const [access] = await company.get<SupportAccess[]>('support-access');
    expect(access).toMatchObject({ active: true, visits: [{ staffName: 'Ravi Support' }] });
    await company.send('delete', `support-access/${accessId}`);
    expect(errorCode(await get(`/companies/${company.id}`))).toBe('not_found');
    expect(errorCode(await get('/session'))).toBe('not_signed_in');
    expect(await passFor(accessId)).toBeNull();
  });

  it('ends by itself, also for a pass that was handed out before', async () => {
    const accessId = await allow();
    const pass = (await passFor(accessId)) ?? '';
    const db = await ownerDb.connect();
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [company.id, company.owner.userId]);
    await db.query(`UPDATE support_access SET expires_at = now() WHERE id = $1`, [accessId]);
    await db.query('COMMIT');
    db.release();
    expect(errorCode(await swap(pass))).toBe('link_invalid');
  });
});
