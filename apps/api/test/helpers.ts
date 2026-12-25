import { randomUUID } from 'node:crypto';
import { type RoleCode, todayInIndia } from '@erp/shared';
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
    return Person.returning(userId, email);
  }

  /** Someone whose account is there already. */
  static async returning(userId: string, email: string): Promise<Person> {
    const id = await createSession(userId);
    const session = await readSession(id);
    return new Person(userId, email, `${SESSION_COOKIE}=${id}`, session?.csrfToken ?? '');
  }

  get(path: string) {
    return request(app).get(`/api/v1${path}`).set('Cookie', this.cookie);
  }

  send(method: Method, path: string, body?: object, key: string = randomUUID()) {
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

export type Method = 'get' | 'post' | 'put' | 'delete';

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
  async warehouse(name?: string, more: object = {}): Promise<string> {
    if (!name) return (await this.get<{ id: string; isDefault: boolean }[]>('warehouses')).find((w) => w.isDefault)?.id ?? '';
    const place = { line1: null, city: null, stateCode: null, pincode: null };
    return (await this.send<{ id: string }>('post', 'warehouses', { name, ...place, isDefault: false, isActive: true, ...more })).id;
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

/** A GST-registered company in Maharashtra that sells under the made-up test rules. */
export class Seller {
  static readonly TODAY = todayInIndia();
  static readonly HOME = { label: 'Main', line1: '1 Market Road', line2: null, city: 'Pune', stateCode: '27', pincode: '411001' };
  warehouse = '';
  private constructor(readonly company: Company) {}

  static create = async (scheme: 'regular' | 'unregistered' = 'regular') => Seller.of(await Company.create(), scheme);
  static async of(company: Company, scheme: 'regular' | 'unregistered' = 'regular'): Promise<Seller> {
    const seller = new Seller(company);
    const details = await company.get<{ rowVersion: number }>('details');
    await company.send('put', 'details', {
      legalName: 'Pune Traders', gstScheme: scheme, gstin: scheme === 'regular' ? '27ABCDE1234F1Z5' : null, phone: null, email: null,
      line1: '1 Yard', line2: null, city: 'Pune', stateCode: '27', pincode: '411001', rowVersion: details.rowVersion,
    });
    const opening = await company.get<{ booksFrom: string; rowVersion: number }>('opening');
    if (opening.booksFrom !== '2020-04-01') await company.send('put', 'opening/start', { booksFrom: '2020-04-01', rowVersion: opening.rowVersion });
    seller.warehouse = await company.warehouse();
    return seller;
  }
  customer = (name: string, more: object = {}) => this.company.party(name, 'customer', { addresses: [Seller.HOME], ...more });
  registered = (name: string, state = '27', more: object = {}) =>
    this.customer(name, {
      gstTreatment: 'registered', gstin: `${state}PQRST5678K1Z1`, addresses: [{ ...Seller.HOME, stateCode: state }], ...more,
    });
  async rate(itemId: string, gstRate = '20', cessRate = '0', treatment = 'taxable') {
    await this.company.send('put', 'gst-rates', { itemIds: [itemId], from: '2020-04-01', treatment, gstRate, cessRate });
  }
  /** An item with stock that cost `cost` each, and a GST rate. */
  async goods(name: string, quantity: string, cost: string, more: object = {}, gstRate: string | null = '20') {
    const item = await this.company.item(name, more);
    if (gstRate) await this.rate(item.itemId, gstRate);
    if (quantity !== '0') await this.stock(item, quantity, cost);
    return item;
  }
  async stock(item: { itemId: string; unitId: string }, quantity: string, cost: string, batch: object | null = null, date = Seller.TODAY) {
    await this.company.send('post', 'adjustments', {
      date, warehouseId: this.warehouse, reason: 'found', notes: null,
      lines: [{ itemId: item.itemId, unitId: item.unitId, quantity, unitCost: cost, batch }],
    });
  }
  invoiceBody = (partyId: string, lines: object[], more: object = {}) => ({
    date: Seller.TODAY, dueDate: Seller.TODAY, partyId, warehouseId: this.warehouse, orderId: null, reference: null, notes: null,
    shipTo: null, sentToAnother: false, charges: '0', lines, ...more,
  });
  invoice = (partyId: string, lines: object[], more: object = {}, who = this.company.owner) =>
    this.company.send<{ id: string; number: string; status: string; approvalId: string }>(
      'post', 'invoices', this.invoiceBody(partyId, lines, more), who,
    );
  noteBody = (invoiceId: string, reason: 'return' | 'price' | 'discount' | 'undercharged', lines: object[], more: object = {}) => ({
    kind: reason === 'undercharged' ? 'debit' : 'credit', reason, invoiceId, date: Seller.TODAY, withGst: reason !== 'discount',
    warehouseId: this.warehouse, notes: null, lines, ...more,
  });
  note = (...args: Parameters<Seller['noteBody']>) =>
    this.company.send<{ id: string; number: string; status: string }>('post', 'sales-notes', this.noteBody(...args));
}
