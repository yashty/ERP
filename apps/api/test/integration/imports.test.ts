import type { ImportJob, ImportKind, ImportRow, Item, Party } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { handlers } from '../../src/handlers.ts';
import { processEvent } from '../../src/kernel/jobs.ts';
import { readSheet } from '../../src/modules/masters/excel.ts';
import { asBuffer, makeExcel, upload } from '../excel-helpers.ts';
import { addMember, asTenant, errorCode, Person } from '../helpers.ts';

let owner: Person;
let company: string;
const base = () => `/companies/${company}`;

beforeAll(async () => {
  owner = await Person.create();
});
/** Each test gets an empty company. */
const newCompany = async () => {
  company = await owner.createCompany();
};

const start = async (kind: ImportKind, rows: unknown[][], who = owner) =>
  (await upload(who, company, kind, await makeExcel(rows as never)).expect(201)).body as ImportJob;
const map = async (job: ImportJob, change: { mapping?: object; updateExisting?: boolean } = {}) =>
  (
    await owner
      .send('put', `${base()}/imports/${job.id}/mapping`, { mapping: job.mapping, updateExisting: false, ...change })
      .expect(200)
  ).body as ImportJob;
const rowsOf = async (job: ImportJob, show = 'all') =>
  ((await owner.get(`${base()}/imports/${job.id}/rows?show=${show}`).expect(200)).body as { items: ImportRow[] }).items;
const problems = async (job: ImportJob) =>
  Object.fromEntries((await rowsOf(job, 'problems')).map((r) => [r.rowNumber, r.problems.map((p) => `${p.column}:${p.problem}`)]));
const fix = (job: ImportJob, row: number, body: object) =>
  owner.send('put', `${base()}/imports/${job.id}/rows/${row}`, { values: {}, skip: false, ...body });
const confirm = (job: ImportJob, who = owner) => who.send('post', `${base()}/imports/${job.id}/confirm`);
const read = async (job: ImportJob) => (await owner.get(`${base()}/imports/${job.id}`).expect(200)).body as ImportJob;
/** Delivers the latest confirmed import to the worker's code, as the queue would. */
async function runJob(): Promise<string> {
  const [event] = await asTenant<{ id: string }>(
    company, null, `SELECT id FROM outbox_event WHERE type = 'import.confirmed' ORDER BY created_at DESC LIMIT 1`,
  );
  return processEvent(handlers, { tenantId: company, eventId: event?.id ?? '' });
}
const finish = async (job: ImportJob) => {
  await confirm(job).expect(200);
  await runJob();
  return read(job);
};
const items = async () => ((await owner.get(`${base()}/items?status=all`)).body as { items: Item[] }).items;
const customers = async () => ((await owner.get(`${base()}/parties?kind=customer`)).body as { items: Party[] }).items;

describe('importing items', () => {
  it('goes from file to items, and keeps no copy of the file', async () => {
    await newCompany();
    const job = await start('items', [
      ['Item Name', 'Code', 'UOM', 'Rate', 'HSN Code', 'Category', 'Alternate unit', 'Conversion'],
      ['Assam Tea', 'T1', 'Nos', 120.5, 902, 'Beverages', 'Box', 12],
      ['Coffee', 'C1', 'KG', '₹1,250.25', '0901', 'beverages', null, null],
    ]);
    expect(job.status).toBe('mapping');
    expect(Object.keys(job.mapping)).toHaveLength(8);
    expect((await map(job)).counts).toMatchObject({ total: 2, create: 2, error: 0 });
    expect(await items()).toEqual([]);

    expect(await finish(job)).toMatchObject({ status: 'done', counts: { create: 2 } });
    expect(await items()).toMatchObject([
      { name: 'Assam Tea', sku: 'T1', unitCode: 'PCS', salePrice: '120.50', hsnCode: '0902', groupName: 'Beverages', packs: [{ quantity: '12' }] },
      { name: 'Coffee', unitCode: 'KG', salePrice: '1250.25', groupName: 'Beverages', packs: [] },
    ]);
    expect(await asTenant(company, null, 'SELECT 1 FROM import_row')).toEqual([]);
    const audit = await asTenant(company, owner.userId, `SELECT 1 FROM audit_event WHERE table_name = 'item' AND actor_id = $1`, [owner.userId]);
    expect(audit).toHaveLength(2);
    // The job may be delivered twice.
    expect(await runJob()).toBe('skipped');
    expect(errorCode(await confirm(job))).toBe('import_closed');
  });

  it('names each problem, and accepts only once they are fixed or skipped', async () => {
    await newCompany();
    const job = await start('items', [
      ['Name', 'Unit', 'Sale price', 'HSN', 'Item code'],
      ['Soap', 'PCS', '10', '3401', 'S1'],
      ['', 'PCS', 'ten', '34', 'S2'],
      ['Brush', 'Barrel', '5', '', 'S1'],
      ['SOAP', 'PCS', '-4', '', ''],
    ]);
    await map(job);
    expect(await problems(job)).toEqual({
      3: ['name:required', 'hsnCode:invalid', 'salePrice:invalid'],
      4: ['unit:unknown', 'sku:duplicate'],
      5: ['salePrice:invalid', 'name:duplicate'],
    });
    expect(errorCode(await confirm(job))).toBe('import_has_errors');

    await fix(job, 3, { values: { name: 'Shampoo', hsnCode: '3305', salePrice: '99' } }).expect(200);
    await fix(job, 4, { values: { unit: 'pcs', sku: 'S3' } }).expect(200);
    const after = (await fix(job, 5, { skip: true }).expect(200)).body as ImportJob;
    expect(after.counts).toEqual({ total: 4, create: 3, update: 0, error: 0, warning: 0, skipped: 1 });
    await finish(job);
    expect((await items()).map((i) => i.name)).toEqual(['Brush', 'Shampoo', 'Soap']);
  });

  it('an export can be edited and imported again, changing only what was edited', async () => {
    await newCompany();
    await finish(await start('items', [['Name', 'Unit', 'Item code', 'Sale price', 'MRP', 'Track batch'], ['Oil', 'LTR', 'O1', 100, 110, 'yes'], ['Salt', 'KG', 'O2', 20, 25, 'no']]).then(map));
    const file = (await owner.get(`${base()}/items/export`).buffer(true).parse(asBuffer).expect(200)).body as Buffer;
    const { headers, rows } = await readSheet(file);
    const price = headers.indexOf('Sale price');
    const edited = rows.map(({ cells }) => cells.map((cell, i) => (i === price && cells[0] === 'Oil' ? '105.75' : cell)));

    const job = await start('items', [headers, ...edited]);
    await map(job);
    expect(await problems(job)).toEqual({ 2: ['sku:exists'], 3: ['sku:exists'] });
    expect((await map(job, { updateExisting: true })).counts).toMatchObject({ create: 0, update: 2, error: 0 });
    await finish(job);
    expect(await items()).toMatchObject([
      { name: 'Oil', salePrice: '105.75', mrp: '110.00', trackBatch: true },
      { name: 'Salt', salePrice: '20.00', mrp: '25.00' },
    ]);
  });

  it('writes all rows or none if something changed after confirming', async () => {
    await newCompany();
    const job = await start('items', [['Name', 'Unit'], ['One', 'PCS'], ['Two', 'PCS']]);
    await map(job);
    await confirm(job).expect(200);
    const [unit] = await asTenant<{ id: string }>(company, null, `SELECT id FROM unit WHERE code = 'PCS'`);
    await owner
      .send('post', `${base()}/items`, {
        name: 'Two', sku: null, barcode: null, kind: 'stocked', hsnCode: null, groupId: null, unitId: unit?.id, packs: [],
        mrp: null, salePrice: null, trackBatch: false, trackExpiry: false, isActive: true,
      })
      .expect(201);
    await runJob();
    expect(await read(job)).toMatchObject({ status: 'review', counts: { create: 1, error: 1 } });
    expect((await items()).map((i) => i.name)).toEqual(['Two']);
  });

  it('does nothing if the person has left the company meanwhile', async () => {
    await newCompany();
    const manager = await addMember(owner, company, ['manager']);
    const job = await start('items', [['Name', 'Unit'], ['Late', 'PCS']], manager);
    await map(job);
    await confirm(job, manager).expect(200);
    const members = (await owner.get(`${base()}/members`)).body as { id: string; email: string }[];
    await owner.send('delete', `${base()}/members/${members.find((m) => m.email === manager.email)?.id}`).expect(200);
    await runJob();
    expect(await items()).toEqual([]);
    expect((await read(job)).status).toBe('review');
  });

  it('handles 5,000 rows, and refuses more', async () => {
    await newCompany();
    const many = (n: number) => [['Name', 'Unit', 'Sale price'], ...Array.from({ length: n }, (_, i) => [`Item ${i}`, 'PCS', i + 0.25])];
    const res = await upload(owner, company, 'items', await makeExcel(many(5001)));
    expect(errorCode(res)).toBe('file_too_long');
    const job = await start('items', many(5000));
    expect((await map(job)).counts.create).toBe(5000);
    expect((await finish(job)).status).toBe('done');
    const [row] = await asTenant<{ n: number; total: string }>(company, null, 'SELECT count(*)::int AS n, sum(sale_price)::text AS total FROM item');
    expect(row).toEqual({ n: 5000, total: '12498750.0000' });
  }, 60_000);
});

describe('importing customers and suppliers', () => {
  const GST = '27AAPFU0939F1ZV';

  it('fills in what the GSTIN already says, and only warns about its last character', async () => {
    await newCompany();
    const job = await start('customers', [
      ['Party Name', 'GSTIN', 'Mobile', 'State', 'City', 'Credit limit', 'Credit days'],
      ['Asha Stores', GST, 9876543210, '', 'Pune', '50,000', 30],
      ['Ravi Mart', '27AAPFU0939F1ZX', '', '', '', '', ''],
      ['Meena', '', 'call later', 'Atlantis', '', '', ''],
    ]);
    await map(job);
    expect(await problems(job)).toEqual({ 3: ['gstin:check_gstin'], 4: ['stateCode:invalid', 'phone:invalid'] });
    await fix(job, 4, { values: { phone: '', stateCode: 'Goa' } }).expect(200);
    await finish(job);
    expect(await customers()).toMatchObject([
      { name: 'Asha Stores', gstTreatment: 'registered', phone: '9876543210', addresses: [{ city: 'Pune', stateCode: '27' }], credit: { limit: '50000.00', days: 30 } },
      { name: 'Meena', gstTreatment: 'unregistered', addresses: [{ stateCode: '30' }] },
      { name: 'Ravi Mart' },
    ]);
  });

  it('a supplier with the name of a customer becomes both', async () => {
    await newCompany();
    await finish(await start('customers', [['Name', 'Phone'], ['Asha Stores', '9876543210']]).then(map));
    const job = await start('suppliers', [['Name', 'City'], ['asha stores', 'Nashik']]);
    await map(job, { updateExisting: true });
    await finish(job);
    expect(await customers()).toMatchObject([{ isCustomer: true, isSupplier: true, phone: '9876543210', addresses: [{ city: 'Nashik' }] }]);
  });

  it('an accountant can import customers but not credit limits or items', async () => {
    await newCompany();
    const clerk = await addMember(owner, company, ['accountant']);
    const file = [['Name', 'Credit limit'], ['Asha', 5000]];
    const job = await start('customers', file, clerk);
    expect(job.columns).not.toContain('creditLimit');
    expect(job.mapping).toEqual({ name: 0 });
    const res = await clerk.send('put', `${base()}/imports/${job.id}/mapping`, { mapping: { name: 0, creditLimit: 1 }, updateExisting: false });
    expect(errorCode(res)).toBe('validation_failed');
    expect(errorCode(await upload(clerk, company, 'items', await makeExcel(file)))).toBe('forbidden');
  });

  it('finds the salesperson and the route by name', async () => {
    await newCompany();
    await owner.send('post', `${base()}/salespeople`, { name: 'Sunil', phone: null, userId: null, commission: '0', isActive: true }).expect(201);
    await owner.send('post', `${base()}/routes`, { name: 'Station road', isActive: true }).expect(201);
    const job = await start('customers', [['Name', 'Salesperson', 'Route'], ['Asha Stores', 'sunil', 'STATION ROAD'], ['Meena', 'Nobody we know', '']]);
    await map(job);
    expect(await problems(job)).toEqual({ 3: ['salesperson:unknown'] });
    await fix(job, 3, { skip: true }).expect(200);
    await finish(job);
    const rows = await asTenant(company, null, `SELECT p.name, s.name AS seller, r.name AS route FROM party p JOIN salesperson s ON s.id = p.salesperson_id JOIN route r ON r.id = p.route_id`);
    expect(rows).toEqual([{ name: 'Asha Stores', seller: 'Sunil', route: 'Station road' }]);
  });
});

describe('uploading', () => {
  it('refuses the wrong kind of file, a huge file, and an empty one', async () => {
    await newCompany();
    expect(errorCode(await upload(owner, company, 'items', Buffer.from('a,b')))).toBe('file_not_excel');
    expect(errorCode(await upload(owner, company, 'items', Buffer.alloc(6 * 1024 * 1024)))).toBe('file_too_big');
    expect(errorCode(await upload(owner, company, 'items', await makeExcel([['Name', 'Unit']])))).toBe('file_empty');
  });

  it('the same upload sent twice makes one import; cancelling deletes its rows', async () => {
    await newCompany();
    const file = await makeExcel([['Name', 'Unit'], ['A1', 'PCS']]);
    const key = 'same-upload-key';
    const [a, b] = await Promise.all([upload(owner, company, 'items', file, key), upload(owner, company, 'items', file, key)]);
    expect((a.body as ImportJob).id).toBe((b.body as ImportJob).id);
    const other = await upload(owner, company, 'items', await makeExcel([['Name', 'Unit'], ['B1', 'PCS']]), key);
    expect(errorCode(other)).toBe('idempotency_key_reused');
    await owner.send('delete', `${base()}/imports/${(a.body as ImportJob).id}`).expect(200);
    expect(await asTenant(company, null, 'SELECT 1 FROM import_row')).toEqual([]);
  });

  it('a template has the columns the import understands', async () => {
    await newCompany();
    for (const kind of ['customers', 'suppliers', 'items'] as const) {
      const file = (await owner.get(`${base()}/imports/template?kind=${kind}`).buffer(true).parse(asBuffer).expect(200)).body as Buffer;
      const ExcelJS = (await import('exceljs')).default;
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(file as never);
      const headers = (book.worksheets[0]?.getRow(1).values as string[]).slice(1);
      const job = await start(kind, [headers, headers.map(() => 'x')]);
      expect(Object.keys(job.mapping).sort()).toEqual([...job.columns].sort());
    }
  });
});
