import { randomInt, randomUUID } from 'node:crypto';
import { PRIVACY_VERSION } from '@erp/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../../src/kernel/config.ts';
import { readSession } from '../../src/kernel/session.ts';
import { codeAt, stepAt } from '../../src/kernel/totp.ts';
import { invitationToken } from '../../src/modules/identity/invitations.ts';
import { app, asTenant, Company, errorCode, Person } from '../helpers.ts';
import { MailServer } from '../mail-server.ts';

const mail = new MailServer();
beforeAll(() => mail.start());
afterAll(() => mail.stop());

const PASSWORD = 'copper lantern 7 monsoon';
const newEmail = () => `a-${randomUUID().slice(0, 8)}@example.test`;
/** Each caller gets its own address, so one test's limits do not affect another's. */
const post = (path: string, body: object, ip = `10.0.0.${Math.floor(Math.random() * 250)}`) =>
  request(app)
    .post(`/api/v1/auth/${path}`)
    .set('Origin', config.WEB_ORIGIN)
    .set('X-Forwarded-For', ip)
    .send(body);
const common = { locale: 'en', returnTo: '/companies' };
const signUp = (email: string) =>
  post('sign-up', { ...common, email, name: 'Asha Kumar', privacyVersion: PRIVACY_VERSION });
const forgot = (email: string) => post('forgot-password', { ...common, email });
const signIn = (email: string, password = PASSWORD, ip?: string) =>
  post('sign-in', { email, password }, ip);
const mailsTo = (email: string) => mail.inbox.filter((m) => m.startsWith(`${email}\n`));
const lastToken = (email: string) =>
  /\/set-password#([\w-]+)/.exec(mailsTo(email).at(-1) ?? '')?.[1] ?? 'none';
const setPassword = (token: string, password = PASSWORD) => post('set-password', { token, password });
const cookieOf = (res: { headers: Record<string, unknown> }) =>
  String((res.headers['set-cookie'] as string[] | undefined)?.at(-1)).split(';')[0] ?? '';
const session = (cookie: string) => request(app).get('/api/v1/session').set('Cookie', cookie);

async function register(): Promise<{ email: string; cookie: string }> {
  const email = newEmail();
  await signUp(email).expect(200);
  return { email, cookie: cookieOf(await setPassword(lastToken(email)).expect(200)) };
}

describe('creating an account', () => {
  it('creates nothing until the emailed link is used, then signs in', async () => {
    const email = newEmail();
    await signUp(email.toUpperCase()).expect(200);
    expect(errorCode(await signIn(email))).toBe('sign_in_failed');
    const res = await setPassword(lastToken(email)).expect(200);
    expect(res.headers['set-cookie']?.[0]).toMatch(/HttpOnly.*SameSite=Lax/);
    const me = await session(cookieOf(res)).expect(200);
    expect(me.body).toMatchObject({ user: { email, name: 'Asha Kumar' } });
    await signIn(email).expect(200);
  });

  it('a link works once, even for simultaneous requests', async () => {
    const email = newEmail();
    await signUp(email).expect(200);
    const token = lastToken(email);
    const results = await Promise.all([1, 2, 3, 4].map(() => setPassword(token)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 404, 404, 404]);
    expect(errorCode(await setPassword('made-up'))).toBe('link_invalid');
  });

  it('refuses weak passwords without using up the link', async () => {
    const email = newEmail();
    await signUp(email).expect(200);
    const token = lastToken(email);
    expect(errorCode(await setPassword(token, 'short'))).toBe('validation_failed');
    for (const weak of ['aaaaaaaaaaaaaa', 'password123456', `${email.split('@')[0]}2026`, 'ashaKUMAR-2026']) {
      expect([weak, errorCode(await setPassword(token, weak))]).toEqual([weak, 'password_weak']);
    }
    await setPassword(token).expect(200);
  });
});

describe('not revealing who has an account', () => {
  it('gives the same answers for known and unknown addresses', async () => {
    const { email } = await register();
    const stranger = newEmail();
    const [a, b] = await Promise.all([forgot(email), forgot(stranger)]);
    expect([a.status, a.body]).toEqual([b.status, b.body]);
    expect(mailsTo(stranger).at(-1)).toContain('No ERP account');
    expect(mailsTo(stranger).at(-1)).not.toContain('set-password');

    const again = await signUp(email).expect(200);
    expect(again.body).toEqual(a.body);
    expect(mailsTo(email).at(-1)).toContain('already have an ERP account');

    const [wrong, unknown] = await Promise.all([signIn(email, 'not the password'), signIn(stranger)]);
    expect(errorCode(wrong)).toBe('sign_in_failed');
    expect(errorCode(unknown)).toBe('sign_in_failed');
  });
});

describe('passwords and sessions', () => {
  it('a new password ends every open session and the old password', async () => {
    const { email, cookie } = await register();
    const other = cookieOf(await signIn(email).expect(200));
    await forgot(email).expect(200);
    const fresh = cookieOf(await setPassword(lastToken(email), 'walnut 42 harbour silk').expect(200));
    await session(cookie).expect(401);
    await session(other).expect(401);
    await session(fresh).expect(200);
    expect(errorCode(await signIn(email))).toBe('sign_in_failed');
    await signIn(email, 'walnut 42 harbour silk').expect(200);
  });

  it('signing out ends the session on the server', async () => {
    const { cookie } = await register();
    const me = await session(cookie).expect(200);
    await request(app)
      .post('/api/v1/auth/sign-out')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', (me.body as { csrfToken: string }).csrfToken)
      .set('Idempotency-Key', randomUUID())
      .expect(200);
    await session(cookie).expect(401);
  });

  it('stores only a salted hash', async () => {
    const [one, two] = await Promise.all([register(), register()]);
    const hash = async (cookie: string) => {
      const { id } = ((await session(cookie)).body as { user: { id: string } }).user;
      const rows = await asTenant<{ h: string }>(null, id, 'SELECT password_hash AS h FROM user_credential');
      return rows[0]?.h;
    };
    const [a, b] = [await hash(one.cookie), await hash(two.cookie)];
    expect(a).toMatch(/^scrypt\$15\$8\$3\$/);
    expect(a).not.toBe(b);
  });
});

describe('abuse', () => {
  it('slows guessing from one place without locking the owner out elsewhere', async () => {
    const { email } = await register();
    for (let i = 0; i < 10; i++) {
      expect(errorCode(await signIn(email, 'wrong guess here', '203.0.113.9'))).toBe('sign_in_failed');
    }
    expect(errorCode(await signIn(email, PASSWORD, '203.0.113.9'))).toBe('rate_limited');
    await signIn(email, PASSWORD, '198.51.100.7').expect(200);
  });

  it('sends one address at most 5 links an hour', async () => {
    const email = newEmail();
    for (let i = 0; i < 5; i++) await signUp(email).expect(200);
    expect(errorCode(await signUp(email))).toBe('rate_limited');
    expect(mailsTo(email)).toHaveLength(5);
  });

  it('refuses calls from other sites, and unsafe return addresses', async () => {
    const body = { email: newEmail(), password: PASSWORD };
    const from = (origin?: string) => {
      const call = request(app).post('/api/v1/auth/sign-in');
      return (origin ? call.set('Origin', origin) : call).send(body);
    };
    expect(errorCode(await from('https://evil.test'))).toBe('csrf_failed');
    expect(errorCode(await from())).toBe('csrf_failed');
    const res = await post('sign-up', { ...common, email: newEmail(), name: 'Asha', returnTo: '//evil.test' });
    expect(errorCode(res)).toBe('validation_failed');
  });
});

describe('two-step login', () => {
  async function withSecondStep() {
    const { email, cookie } = await register();
    const csrf = (await readSession(cookie.split('=')[1] ?? ''))?.csrfToken ?? '';
    const send = (path: string, body: object) =>
      request(app).post(`/api/v1/account/second-step/${path}`).set('Cookie', cookie).set('X-CSRF-Token', csrf).set('Idempotency-Key', randomUUID()).send(body);
    expect(errorCode(await send('start', { password: 'not the password' }))).toBe('password_wrong');
    const { secret, qr } = (await send('start', { password: PASSWORD }).expect(200)).body as { secret: string; qr: string[] };
    expect(qr.every((row) => row.length === qr.length && /^[01]+$/.test(row))).toBe(true);
    // Not on until the phone has shown one right code.
    await signIn(email).expect(200);
    expect(errorCode(await send('confirm', { code: '000000' }))).toBe('code_wrong');
    const code = (step: number) => codeAt(secret, stepAt(new Date()) + step);
    const { recoveryCodes } = (await send('confirm', { code: code(-1) }).expect(200)).body as { recoveryCodes: string[] };
    return { email, send, code, secret, recoveryCodes };
  }
  const withCode = (email: string, code: string) => post('sign-in', { email, password: PASSWORD, code });

  it('asks for a code after the right password only, and takes each code once', async () => {
    const { email, code, secret, recoveryCodes } = await withSecondStep();
    expect(errorCode(await signIn(email))).toBe('code_required');
    expect(errorCode(await signIn(email, 'not the password'))).toBe('sign_in_failed');
    expect(errorCode(await withCode(email, '000000'))).toBe('code_wrong');
    const now = code(0);
    const both = await Promise.all([withCode(email, now), withCode(email, now)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
    // A recovery code, for a lost phone, also works once.
    expect((await withCode(email, recoveryCodes[0] ?? '')).status).toBe(200);
    expect(errorCode(await withCode(email, recoveryCodes[0] ?? ''))).toBe('code_wrong');
    // The secret is not readable in the database, and no other person can reach it.
    const rows = await asTenant<{ secret: string }>(null, randomUUID(), 'SELECT secret FROM user_second_step');
    expect(rows).toEqual([]);
    expect(secret).toHaveLength(32);
  });

  it('a new password by email does not get around it', async () => {
    const { email } = await withSecondStep();
    await forgot(email).expect(200);
    const res = await setPassword(lastToken(email), 'another lantern 8 monsoon').expect(200);
    expect(res.body).toEqual({ returnTo: '/companies', signedIn: false });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(errorCode(await signIn(email, 'another lantern 8 monsoon'))).toBe('code_required');
  });

  it('turning it off needs the password and a code, and sends an email', async () => {
    const { email, send, recoveryCodes } = await withSecondStep();
    expect(errorCode(await send('stop', { password: PASSWORD, code: '000000' }))).toBe('code_wrong');
    await send('stop', { password: PASSWORD, code: recoveryCodes[1] }).expect(200);
    await signIn(email).expect(200);
    expect(mailsTo(email).filter((m) => /Two-step login is (on|off)/.test(m))).toHaveLength(2);
  });
});

describe('privacy', () => {
  const as = async (cookie: string) => {
    const csrf = (await readSession(cookie.split('=')[1] ?? ''))?.csrfToken ?? '';
    return (method: 'post' | 'put', path: string, body: object) =>
      request(app)[method](`/api/v1${path}`).set('Cookie', cookie).set('X-CSRF-Token', csrf).set('Idempotency-Key', randomUUID()).send(body);
  };

  it('nobody can sign up without agreeing, and what they agreed to is kept', async () => {
    const res = await post('sign-up', { ...common, email: newEmail(), name: 'Asha Kumar' });
    expect(errorCode(res)).toBe('validation_failed');
    const { cookie } = await register();
    expect((await session(cookie)).body).toMatchObject({ privacyAccepted: true });
  });

  it('a person can correct their name, and delete their account but not leave a company without an owner', async () => {
    const { email, cookie } = await register();
    const send = await as(cookie);
    await send('put', '/profile', { name: 'Asha K. Rao' }).expect(200);
    const { user } = (await session(cookie)).body as { user: { id: string; name: string } };
    expect(user.name).toBe('Asha K. Rao');
    expect(errorCode(await send('post', '/account/delete', { password: 'wrong' }))).toBe('password_wrong');

    // A member of one company, and the only owner of another.
    const boss = await Company.create();
    const { id } = await boss.send<{ id: string }>('post', 'invitations', { email, roles: ['sales'] });
    await send('post', '/invitations/accept', { token: invitationToken(boss.id, id) }).expect(200);
    const own = (await send('post', '/companies', { name: 'Own company' })).body as { id: string };
    expect(errorCode(await send('post', '/account/delete', { password: PASSWORD }))).toBe('last_owner');
    expect((await session(cookie)).body).toMatchObject({ companies: expect.arrayContaining([expect.objectContaining({ id: boss.id })]) as unknown[] });

    const friend = await Person.create();
    const invite = (await send('post', `/companies/${own.id}/invitations`, { email: friend.email, roles: ['owner'] })).body as { id: string };
    await friend.send('post', '/invitations/accept', { token: invitationToken(own.id, invite.id) }).expect(200);
    await send('post', '/account/delete', { password: PASSWORD }).expect(200);

    expect(errorCode(await session(cookie))).toBe('not_signed_in');
    expect(errorCode(await signIn(email))).toBe('sign_in_failed');
    const [row] = await asTenant<{ email: string; name: string }>(null, user.id, 'SELECT email, name FROM app_user WHERE id = app_user_id()');
    expect(row).toEqual({ email: `deleted-${user.id}@deleted.invalid`, name: 'Asha K. Rao' });
    expect(await asTenant(null, user.id, 'SELECT 1 FROM user_credential')).toEqual([]);
    expect(await boss.get<unknown[]>('members')).toHaveLength(1);
    // The address is free again.
    await signUp(email).expect(200);
    expect(errorCode(await setPassword(lastToken(email)))).toBeUndefined();
  });

  it('takes error reports from browsers on our own pages only, and not too many', async () => {
    // A new address each time: the limit lasts longer than a test run.
    const ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`;
    const body = { message: 'x is undefined', stack: 'at a.js:1', path: '/c/1/home' };
    const report = (origin: string) =>
      request(app).post('/api/v1/client-errors').set('Origin', origin).set('X-Forwarded-For', ip).send(body);
    expect(errorCode(await report('https://evil.example'))).toBe('csrf_failed');
    const results = [];
    for (let i = 0; i < 22; i++) results.push((await report(config.WEB_ORIGIN)).status);
    expect(results.filter((status) => status === 200)).toHaveLength(20);
  });
});

describe('during a pilot', () => {
  const chosen = newEmail();
  beforeAll(() => void (config.SIGN_UP_EMAILS = [chosen]));
  afterAll(() => void (config.SIGN_UP_EMAILS = []));
  const started = async (cookie: string) => {
    const csrf = (await readSession(cookie.split('=')[1] ?? ''))?.csrfToken ?? '';
    return errorCode(await request(app).post('/api/v1/companies').set('Cookie', cookie).set('X-CSRF-Token', csrf).set('Idempotency-Key', randomUUID()).send({ name: 'Pilot Traders' }));
  };

  it('only chosen people open an account and a company, and a stranger learns nothing on the screen', async () => {
    await signUp(chosen).expect(200);
    expect(await started(cookieOf(await setPassword(lastToken(chosen)).expect(200)))).toBeUndefined();
    const stranger = newEmail();
    const answer = await signUp(stranger).expect(200);
    expect(answer.body).toEqual((await signUp(chosen).expect(200)).body);
    expect(lastToken(stranger)).toBe('none');
    expect(mailsTo(stranger).at(-1)).toContain('a few companies first');
  });

  it('an invited colleague gets an account, but no company of their own', async () => {
    const company = await Company.create().catch(() => undefined);
    expect(company).toBeUndefined();
    config.SIGN_UP_EMAILS = [];
    const own = await Company.create();
    config.SIGN_UP_EMAILS = [chosen];
    const email = newEmail();
    const { id } = await own.send<{ id: string }>('post', 'invitations', { email, roles: ['sales'] });
    const invitation = invitationToken(own.id, id);
    const ask = (to: string, token: string) => post('sign-up', { ...common, email: to, name: 'Asha Kumar', privacyVersion: PRIVACY_VERSION, invitation: token }).expect(200);
    const other = newEmail();
    await ask(other, invitation);
    await ask(email, `${invitation}x`);
    expect([lastToken(other), lastToken(email)]).toEqual(['none', 'none']);
    await ask(email, invitation);
    const cookie = cookieOf(await setPassword(lastToken(email)).expect(200));
    expect(await started(cookie)).toBe('sign_up_closed');
    await own.send('delete', `invitations/${id}`);
    const late = newEmail();
    const second = await own.send<{ id: string }>('post', 'invitations', { email: late, roles: ['sales'] });
    await own.send('delete', `invitations/${second.id}`);
    await ask(late, invitationToken(own.id, second.id));
    expect(lastToken(late)).toBe('none');
  });
});
