import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../../src/kernel/config.ts';
import { app, asTenant, errorCode } from '../helpers.ts';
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
const signUp = (email: string) => post('sign-up', { ...common, email, name: 'Asha Kumar' });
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
