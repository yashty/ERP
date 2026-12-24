import { randomUUID } from 'node:crypto';
import type { RoleCode } from '@erp/shared';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.ts';
import { readSession, SESSION_COOKIE, createSession } from '../src/kernel/session.ts';
import { invitationToken } from '../src/modules/identity/invitations.ts';
import { saveAccount } from '../src/modules/identity/accounts.ts';

export const app = createApp();

/** Raw connection as the app's own database role, for attacking RLS directly. */
export const appDb = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });

/** The table owner is under FORCE ROW LEVEL SECURITY too, so it is used for catalogue checks. */
export const ownerDb = new pg.Pool({
  connectionString:
    process.env.TEST_OWNER_DATABASE_URL ??
    'postgresql://erp_owner:dev-only-owner@localhost:5432/erp_test',
  max: 2,
});

export class Person {
  private constructor(
    readonly userId: string,
    readonly email: string,
    readonly cookie: string,
    readonly csrf: string,
  ) {}

  static async create(): Promise<Person> {
    const tag = randomUUID().slice(0, 8);
    const email = `p-${tag}@example.test`;
    // Not a usable hash: only the sign-in tests need real passwords, which are slow to hash.
    const userId = await saveAccount({ email, name: `Person ${tag}`, locale: 'en' }, 'none');
    if (!userId) throw new Error('No account');
    const id = await createSession(userId);
    const session = await readSession(id);
    return new Person(userId, email, `${SESSION_COOKIE}=${id}`, session?.csrfToken ?? '');
  }

  get(path: string) {
    return request(app).get(`/api/v1${path}`).set('Cookie', this.cookie);
  }

  send(method: 'post' | 'put' | 'delete', path: string, body?: object, key: string = randomUUID()) {
    const call = request(app)[method](`/api/v1${path}`)
      .set('Cookie', this.cookie)
      .set('X-CSRF-Token', this.csrf)
      .set('Idempotency-Key', key);
    return body ? call.send(body) : call;
  }

  async createCompany(name = `Company ${randomUUID().slice(0, 8)}`): Promise<string> {
    const res = await this.send('post', '/companies', { name }).expect(201);
    return (res.body as { id: string }).id;
  }
}

export async function addMember(
  owner: Person,
  companyId: string,
  roles: RoleCode[],
): Promise<Person> {
  const person = await Person.create();
  const res = await owner
    .send('post', `/companies/${companyId}/invitations`, { email: person.email, roles })
    .expect(201);
  const token = invitationToken(companyId, (res.body as { id: string }).id);
  await person.send('post', '/invitations/accept', { token }).expect(200);
  return person;
}

export const errorCode = (res: { body: unknown }) =>
  (res.body as { error?: { code: string } }).error?.code;

/** Runs raw SQL as the app role, inside a company. */
export async function asTenant<T extends pg.QueryResultRow>(
  tenantId: string | null,
  userId: string | null,
  sql: string,
  values: unknown[] = [],
): Promise<T[]> {
  const db = await appDb.connect();
  try {
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [
      tenantId ?? '',
      userId ?? '',
    ]);
    const { rows } = await db.query<T>(sql, values);
    await db.query('COMMIT');
    return rows;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
