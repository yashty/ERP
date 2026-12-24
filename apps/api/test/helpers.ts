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

export type Method = 'post' | 'put' | 'delete';

/** Short calls inside one company. They fail the test when the answer is not the expected one. */
export class Company {
  constructor(
    readonly id: string,
    readonly owner: Person,
  ) {}
  static async create(owner?: Person): Promise<Company> {
    const person = owner ?? (await Person.create());
    return new Company(await person.createCompany(), person);
  }
  async get<T>(path: string, who = this.owner): Promise<T> {
    const res = await who.get(`/companies/${this.id}/${path}`);
    if (res.status !== 200) throw new Error(`GET ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as T;
  }
  async send<T>(method: Method, path: string, body?: object, who = this.owner): Promise<T> {
    const res = await who.send(method, `/companies/${this.id}/${path}`, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as T;
  }
  /** The error code, or "ok". */
  async try(method: Method, path: string, body?: object, who = this.owner): Promise<string> {
    const res = await who.send(method, `/companies/${this.id}/${path}`, body);
    return res.status < 300 ? 'ok' : (errorCode(res) ?? String(res.status));
  }
  async party(name: string, kind: 'customer' | 'supplier' | 'both' = 'customer', more: object = {}): Promise<string> {
    const { id } = await this.send<{ id: string }>('post', 'parties', {
      name,
      isCustomer: kind !== 'supplier',
      isSupplier: kind !== 'customer',
      gstTreatment: 'unregistered',
      gstin: null,
      contactName: null,
      phone: null,
      email: null,
      priceListId: null,
      addresses: [],
      isActive: true,
      ...more,
    });
    return id;
  }
  /** A stocked item counted in pieces, and in boxes of 12. */
  async item(name: string, more: object = {}): Promise<{ itemId: string; unitId: string; boxId: string }> {
    const units = await this.get<{ id: string; code: string }[]>('units');
    const unitOf = (code: string) => units.find((unit) => unit.code === code)?.id ?? '';
    const [unitId, boxId] = [unitOf('PCS'), unitOf('BOX')];
    const { id } = await this.send<{ id: string }>('post', 'items', {
      name, sku: null, barcode: null, kind: 'stocked', hsnCode: null, groupId: null, unitId,
      packs: [{ unitId: boxId, quantity: '12' }], mrp: null, salePrice: null, trackBatch: false, trackExpiry: false,
      isActive: true, ...more,
    });
    return { itemId: id, unitId, boxId };
  }
  async warehouse(name?: string): Promise<string> {
    if (!name) return (await this.get<{ id: string; isDefault: boolean }[]>('warehouses')).find((w) => w.isDefault)?.id ?? '';
    const place = { line1: null, city: null, stateCode: null, pincode: null };
    return (await this.send<{ id: string }>('post', 'warehouses', { name, ...place, isDefault: false, isActive: true })).id;
  }
  /** Account ids by role, or by name for accounts without one. */
  async accounts(): Promise<Record<string, string>> {
    const rows = await this.get<{ id: string; name: string; role: string | null }[]>('accounts');
    return Object.fromEntries(rows.map((row) => [row.role ?? row.name, row.id]));
  }
  /** Closing balances by account name, without zero accounts. */
  async balances(from: string, to: string): Promise<Record<string, string>> {
    const { rows } = await this.get<{ rows: { account: string; closing: string }[] }>(
      `trial-balance?from=${from}&to=${to}`,
    );
    return Object.fromEntries(rows.filter((r) => r.closing !== '0.00').map((r) => [r.account, r.closing]));
  }
}
