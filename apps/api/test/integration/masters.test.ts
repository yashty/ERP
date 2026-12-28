import type { Item, ItemInput, Party, PartyInput, SearchResult, Unit, Warehouse } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { addMember, asTenant, errorCode, Person } from '../helpers.ts';

let owner: Person;
let company: string;
let unitId: string;
let boxId: string;
const base = () => `/companies/${company}`;

beforeAll(async () => {
  owner = await Person.create();
  company = await owner.createCompany();
  const units = (await owner.get(`${base()}/units`).expect(200)).body as Unit[];
  unitId = units.find((u) => u.code === 'PCS')?.id ?? '';
  boxId = units.find((u) => u.code === 'BOX')?.id ?? '';
});

const item = (change: Partial<ItemInput>): ItemInput => ({
  name: 'Item', sku: null, barcode: null, kind: 'stocked', hsnCode: null, groupId: null, unitId, packs: [],
  mrp: null, salePrice: null, trackBatch: false, trackExpiry: false, checkOnArrival: false, trackSerial: false, warrantyMonths: null, isActive: true, ...change,
});
const party = (change: Partial<PartyInput>): PartyInput => ({
  name: 'Party', isCustomer: true, isSupplier: false, gstTreatment: 'unregistered', gstin: null, contactName: null,
  phone: null, email: null, priceListId: null, addresses: [], isActive: true, ...change,
});
const add = async <T>(path: string, body: object, who = owner) =>
  (await who.send('post', `${base()}/${path}`, body).expect(201)).body as T;

describe('company set-up', () => {
  it('starts with units and one default warehouse', async () => {
    const warehouses = (await owner.get(`${base()}/warehouses`).expect(200)).body as Warehouse[];
    expect(warehouses).toMatchObject([{ name: 'Main Godown', isDefault: true }]);
  });

  it('saves GST details, and links warehouses to the registration', async () => {
    const own = await owner.createCompany();
    const details = {
      legalName: 'Sharma Traders LLP', gstScheme: 'regular', gstin: '27aapfu0939f1zv', phone: null, email: '',
      line1: '1 Main Road', line2: null, city: 'Pune', stateCode: '27', pincode: '411001', rowVersion: 1,
    };
    const res = await owner.send('put', `/companies/${own}/details`, details).expect(200);
    expect(res.body).toMatchObject({ gstin: '27AAPFU0939F1ZV', email: null, rowVersion: 2 });
    expect(errorCode(await owner.send('put', `/companies/${own}/details`, details))).toBe('stale_version');
    const missing = await owner.send('put', `/companies/${own}/details`, { ...details, gstin: null, rowVersion: 2 });
    expect(missing.body).toMatchObject({ error: { fields: [{ path: 'gstin' }] } });
    expect(
      await asTenant(own, owner.userId, 'SELECT 1 FROM warehouse w JOIN gst_registration g ON g.id = w.gst_registration_id'),
    ).toHaveLength(1);
  });

  it('always has exactly one default warehouse, even with simultaneous changes', async () => {
    const own = await owner.createCompany();
    const path = `/companies/${own}/warehouses`;
    const make = (name: string) =>
      owner.send('post', path, { name, line1: null, city: null, stateCode: null, pincode: null, isDefault: true, isActive: true });
    const results = await Promise.all(['A', 'B', 'C', 'D'].map(make));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const rows = (await owner.get(path)).body as Warehouse[];
    expect(rows.filter((w) => w.isDefault)).toHaveLength(1);
    const { id, ...current } = rows.find((w) => w.isDefault) as Warehouse;
    expect(errorCode(await owner.send('put', `${path}/${id}`, { ...current, isDefault: false }))).toBe('needs_default');
    expect(errorCode(await make('a'))).toBe('name_taken');
  });
});

describe('items', () => {
  it('keeps prices exact and records packs', async () => {
    const made = await add<Item>('items', item({
      name: 'Assam Tea 250g', sku: 'tea-250', hsnCode: '0902', mrp: '99999999999.99', salePrice: '0.1234',
      packs: [{ unitId: boxId, quantity: '12' }],
    }));
    expect(made).toMatchObject({ sku: 'TEA-250', mrp: '99999999999.99', salePrice: '0.1234', unitCode: 'PCS', packs: [{ quantity: '12' }] });
  });

  it('refuses a repeated name, code or barcode', async () => {
    await add('items', item({ name: 'Ghee 1L', sku: 'GH1', barcode: '8901' }));
    const code = async (change: Partial<ItemInput>) =>
      errorCode(await owner.send('post', `${base()}/items`, item(change)));
    expect(await code({ name: 'GHEE 1l' })).toBe('name_taken');
    expect(await code({ name: 'Other', sku: 'gh1' })).toBe('sku_taken');
    expect(await code({ name: 'Other', barcode: '8901' })).toBe('barcode_taken');
    // A wildcard is an ordinary character here.
    await add('items', item({ name: 'Ghee %' }));
  });

  it('two people editing: the second is told, and nothing is lost', async () => {
    const made = await add<Item>('items', item({ name: 'Sugar' }));
    const change = (salePrice: string) =>
      owner.send('put', `${base()}/items/${made.id}`, { ...item({ name: 'Sugar', salePrice }), rowVersion: made.rowVersion });
    const results = await Promise.all([change('10'), change('20')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('lists in pages without missing or repeating any', async () => {
    const own = await owner.createCompany();
    const [unit] = (await owner.get(`/companies/${own}/units`)).body as Unit[];
    const names = Array.from({ length: 7 }, (_, i) => `Soap ${i}`);
    for (const name of names) await owner.send('post', `/companies/${own}/items`, { ...item({ name }), unitId: unit?.id }).expect(201);
    const seen: string[] = [];
    let after = '';
    for (;;) {
      const page = (await owner.get(`/companies/${own}/items?limit=3${after}`).expect(200)).body as { items: Item[]; nextAfter: string | null };
      seen.push(...page.items.map((i) => i.name));
      if (!page.nextAfter) break;
      after = `&after=${page.nextAfter}`;
    }
    expect(seen).toEqual(names);
  });

  it('special prices apply to one price list, and leave an audit trail', async () => {
    const made = await add<Item>('items', item({ name: 'Rice', salePrice: '50' }));
    const list = await add<{ id: string }>('price-lists', { name: 'Wholesale', isActive: true });
    const path = `${base()}/price-lists/${list.id}/prices`;
    await owner.send('put', `${path}/${made.id}`, { price: '45.5' }).expect(200);
    await owner.send('put', `${path}/${made.id}`, { price: '44' }).expect(200);
    expect((await owner.get(path)).body).toEqual([{ itemId: made.id, itemName: 'Rice', standardPrice: '50.00', price: '44.00' }]);
    await owner.send('delete', `${path}/${made.id}`).expect(200);
    const audit = (await owner.get(`${base()}/audit-events?table=price_list_line`)).body as { items: { action: string; subject: object }[] };
    expect(audit.items.map((e) => e.action)).toEqual(['delete', 'update', 'insert']);
    expect(audit.items[0]?.subject).toEqual({ name: 'Rice', role: null });
  });
});

describe('customers and suppliers', () => {
  const both = { isCustomer: true, isSupplier: true };

  it('shows each role only the parties and terms it may see', async () => {
    const [sales, purchase, warehouse] = await Promise.all([
      addMember(owner, company, ['sales']),
      addMember(owner, company, ['purchase']),
      addMember(owner, company, ['warehouse']),
    ]);
    const customer = await add<Party>('parties', party({ name: 'Zed Customer', credit: { limit: '50000', days: 30 } }));
    const supplier = await add<Party>('parties', party({ name: 'Zed Supplier', isCustomer: false, isSupplier: true }));
    expect(customer.credit).toEqual({ limit: '50000.00', days: 30 });

    await purchase.get(`${base()}/parties/${customer.id}`).expect(404);
    await sales.get(`${base()}/parties/${supplier.id}`).expect(404);
    expect(errorCode(await purchase.get(`${base()}/parties?kind=customer`))).toBe('forbidden');
    expect(((await warehouse.get(`${base()}/parties/${customer.id}`).expect(200)).body as Party).credit).toBeNull();
    const found = async (who: Person) =>
      ((await who.get(`${base()}/search?q=zed`).expect(200)).body as SearchResult).map((r) => r.kind);
    expect(await found(sales)).toEqual(['customer']);
    expect(await found(purchase)).toEqual(['supplier']);
  });

  it('a salesperson cannot set credit, or change someone who is also a supplier', async () => {
    const sales = await addMember(owner, company, ['sales']);
    const path = `${base()}/parties`;
    const withCredit = party({ name: 'Credit wish', credit: { limit: null, days: 90 } });
    expect(errorCode(await sales.send('post', path, withCredit))).toBe('forbidden');
    const made = await add<Party>('parties', party({ name: 'Both ways', ...both }));
    const change = { ...party({ name: 'Renamed' }), rowVersion: made.rowVersion };
    expect(errorCode(await sales.send('put', `${path}/${made.id}`, change))).toBe('forbidden');
    const own = await add<Party>('parties', party({ name: 'My customer' }), sales);
    const promote = { ...party({ name: 'My customer', ...both }), rowVersion: own.rowVersion };
    expect(errorCode(await sales.send('put', `${path}/${own.id}`, promote))).toBe('forbidden');
  });

  it('editing without credit terms keeps them', async () => {
    const made = await add<Party>('parties', party({ name: 'Keeps terms', credit: { limit: '100', days: 7 } }));
    const sales = await addMember(owner, company, ['sales']);
    const res = await sales
      .send('put', `${base()}/parties/${made.id}`, { ...party({ name: 'Keeps terms', phone: '9876543210' }), rowVersion: 1 })
      .expect(200);
    expect(res.body).toMatchObject({ phone: '9876543210', credit: { limit: '100.00', days: 7 } });
  });

  it('rewrites addresses only when they change', async () => {
    const address = { label: 'Main', line1: 'MG Road', line2: null, city: 'Nagpur', stateCode: '27', pincode: '440001' } as const;
    const made = await add<Party>('parties', party({ name: 'Mover', addresses: [address] }));
    const save = (body: PartyInput, rowVersion: number) =>
      owner.send('put', `${base()}/parties/${made.id}`, { ...body, rowVersion }).expect(200);
    const count = async () =>
      (await asTenant<{ n: number }>(company, owner.userId, `SELECT count(*)::int AS n FROM audit_event WHERE table_name = 'party_address'`))[0]?.n ?? 0;
    const before = await count();
    await save(party({ name: 'Mover', phone: '9876543210', addresses: [address] }), 1);
    expect(await count()).toBe(before);
    const res = await save(party({ name: 'Mover', addresses: [address, { ...address, label: 'Godown', city: 'Wardha' }] }), 2);
    expect((res.body as Party).addresses.map((a) => a.city)).toEqual(['Nagpur', 'Wardha']);
    const found = (await owner.get(`${base()}/parties?kind=customer&q=wardha`)).body as { items: Party[] };
    expect(found.items.map((p) => p.name)).toEqual(['Mover']);
  });
});
