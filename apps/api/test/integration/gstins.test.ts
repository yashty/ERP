import type { Bill, GstMonth, InputMatch, NumberSeries, Registration, SalesInvoice, Transfer } from '@erp/shared';
import { taxRulesSchema } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { printedHtml } from '../../src/modules/sales/print.ts';
import { withTenant } from '../../src/kernel/db.ts';
import rules from '../fixtures/fictional-rules.json' with { type: 'json' };
import { handlers } from '../../src/handlers.ts';
import { processEvent } from '../../src/kernel/jobs.ts';
import { makeExcel, upload } from '../excel-helpers.ts';
import { asTenant, type Company, ownerDb, Seller } from '../helpers.ts';

/** One company with a GSTIN in Maharashtra (the main one) and one in Delhi. */

const TODAY = Seller.TODAY;
const LAST = new Date(Date.UTC(Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
const [MONTH, NOW] = [LAST.slice(0, 7), TODAY.slice(0, 7)];
const DELHI = { gstin: '07ABCDE1234F1Z5', line1: '9 Delhi Road', line2: null, city: 'Delhi', pincode: '110001' };
const PLACE = { line1: null, city: null, stateCode: null, pincode: null };

describe('several GSTINs in one company', () => {
  let seller: Seller;
  let company: Company;
  let delhi: Registration;
  let delhiGodown: string;
  let stuff: { itemId: string; unitId: string };
  const line = (quantity: string, price: string) => ({ ...stuff, quantity, price });
  const month = (of?: string, which = MONTH) => company.get<GstMonth>(`gst-month?month=${which}${of ? `&gstRegistrationId=${of}` : ''}`);
  const transfer = (price: string | null, more: object = {}) => ({
    date: TODAY, fromWarehouseId: seller.warehouse, toWarehouseId: delhiGodown, received: false, notes: null, lines: [{ ...stuff, quantity: '2', price }], ...more,
  });

  beforeAll(async () => {
    seller = await Seller.create();
    ({ company } = seller);
    const { itemId, unitId } = await seller.goods('Stuff', '0', '0', { hsnCode: '1234' });
    stuff = { itemId, unitId };
    await seller.stock(stuff, '100', '10', null, LAST);
  });

  it('adds a GSTIN of the same PAN, with its own numbers', async () => {
    const add = (gstin: string) => company.try('post', 'gst-registrations', { ...DELHI, gstin });
    expect(await add('07ZZZZZ1234F1Z5')).toBe('gstin_other_pan');
    expect(await add('27ABCDE1234F1Z5')).toBe('gstin_taken');
    delhi = await company.send<Registration>('post', 'gst-registrations', DELHI);
    expect(delhi).toMatchObject({ stateCode: '07', isMain: false, inUse: false });
    expect(await add(DELHI.gstin)).toBe('gstin_taken');
    const all = await company.get<Registration[]>('gst-registrations');
    expect(all.map((row) => [row.gstin, row.stateCode, row.isMain])).toEqual([['27ABCDE1234F1Z5', '27', true], [DELHI.gstin, '07', false]]);
    const series = (await company.get<NumberSeries[]>('number-series')).filter((row) => row.gstRegistrationId === delhi.id);
    expect(series.map((row) => row.prefix).sort()).toEqual(['C07', 'D07', 'I07', 'S07', 'T07']);
  });

  it('keeps the main GSTIN regular and of the same PAN', async () => {
    const details = await company.get<object>('details');
    expect(await company.try('put', 'details', { ...details, gstScheme: 'composition' })).toBe('needs_regular');
    expect(await company.try('put', 'details', { ...details, gstScheme: 'unregistered', gstin: null })).toBe('needs_regular');
    expect(await company.try('put', 'details', { ...details, gstin: '27ZZZZZ1234F1Z5' })).toBe('gstin_other_pan');
    const other = await Seller.create('unregistered');
    expect(await other.company.try('post', 'gst-registrations', DELHI)).toBe('needs_regular');
    // Another company's GSTIN cannot be used anywhere.
    expect(await other.company.try('post', 'warehouses', { name: 'Theirs', ...PLACE, isDefault: false, isActive: true, gstRegistrationId: delhi.id })).toBe('validation_failed');
    expect(await other.company.try('get', `gst-month?month=${MONTH}&gstRegistrationId=${delhi.id}`)).toBe('validation_failed');
  });

  it('puts a warehouse under a GSTIN, for good once it is used', async () => {
    const body = { name: 'Delhi godown', ...PLACE, isDefault: false, isActive: true, gstRegistrationId: delhi.id };
    expect(await company.try('post', 'warehouses', { ...body, stateCode: '27' })).toBe('validation_failed');
    const made = await company.send<{ id: string; rowVersion: number }>('post', 'warehouses', body);
    delhiGodown = made.id;
    const main = (await company.get<Registration[]>('gst-registrations'))[0]?.id;
    const moved = await company.send<{ rowVersion: number }>('put', `warehouses/${made.id}`, { ...body, gstRegistrationId: main, rowVersion: made.rowVersion });
    const back = await company.send<{ rowVersion: number }>('put', `warehouses/${made.id}`, { ...body, rowVersion: moved.rowVersion });
    await company.send('post', 'adjustments', {
      date: LAST, warehouseId: made.id, reason: 'found', notes: null, lines: [{ ...stuff, quantity: '50', unitCost: '10', batch: null }],
    });
    expect(await company.try('put', `warehouses/${made.id}`, { ...body, gstRegistrationId: main, rowVersion: back.rowVersion })).toBe('warehouse_in_use');
    // Saying nothing about the GSTIN keeps it.
    await company.send('put', `warehouses/${made.id}`, { ...body, gstRegistrationId: null, rowVersion: back.rowVersion });
    expect((await company.get<Registration[]>('gst-registrations'))[1]).toMatchObject({ inUse: true });
    const fields = { ...DELHI, isActive: true, rowVersion: delhi.rowVersion };
    expect(await company.try('put', `gst-registrations/${delhi.id}`, { ...fields, gstin: '07ABCDE1234F2Z5' })).toBe('registration_in_use');
    expect(await company.try('put', `gst-registrations/${delhi.id}`, { ...fields, isActive: false })).toBe('registration_in_use');
  });

  it('sells with the GSTIN of the warehouse: its state, address and numbers', async () => {
    const buyer = await seller.registered('Delhi buyer', '07');
    const from = async (warehouseId: string) => {
      const { id } = await seller.invoice(buyer, [line('10', '100')], { warehouseId, date: LAST });
      return company.get<SalesInvoice>(`invoices/${id}`);
    };
    const main = await from(seller.warehouse);
    expect(main).toMatchObject({ igst: '200.00', cgst: '0.00', seller: { gstin: '27ABCDE1234F1Z5' } });
    expect(main.number).toMatch(/^INV\//);
    const other = await from(delhiGodown);
    expect(other).toMatchObject({ igst: '0.00', cgst: '100.00', sgst: '100.00', seller: { gstin: DELHI.gstin, stateCode: '07', lines: ['9 Delhi Road', 'Delhi 110001'] } });
    expect(other.number).toMatch(/^I07\/.*\/00001$/);
    // Each GSTIN has its own return.
    expect(await month()).toMatchObject({ outward: { taxable: '1000.00', igst: '200.00' }, numbers: [{ count: 1 }], setoff: { owed: { igst: '200.00', cgst: '0.00' } } });
    expect(await month(delhi.id)).toMatchObject({ outward: { taxable: '1000.00', cgst: '100.00' }, numbers: [{ count: 1 }], setoff: { owed: { igst: '0.00', cgst: '100.00' } } });
    // Goods come back to the GSTIN that sold them.
    const lines = [{ lineId: other.lines[0]?.id, quantity: '1', restock: true }];
    expect(await company.try('post', 'sales-notes', seller.noteBody(other.id, 'return', lines, { date: LAST }))).toBe('different_gstins');
    const note = await seller.note(other.id, 'return', lines, { date: LAST, warehouseId: delhiGodown });
    expect(note.number).toMatch(/^C07\//);
    expect((await month(delhi.id)).setoff.owed).toMatchObject({ cgst: '90.00', sgst: '90.00' });
    expect((await month()).setoff.owed).toMatchObject({ cgst: '0.00', igst: '200.00' });
  });

  it('bills goods of one GSTIN only on an invoice', async () => {
    const buyer = await seller.customer('Two places');
    const sent = await company.send<{ id: string }>('post', 'deliveries', {
      date: TODAY, partyId: buyer, warehouseId: delhiGodown, orderId: null, reference: null, reason: 'Urgent', lines: [line('1', '100')],
    });
    const { lines } = await company.get<{ lines: { id: string }[] }>(`deliveries/${sent.id}`);
    const body = (warehouseId: string) => seller.invoiceBody(buyer, [{ ...line('1', '100'), deliveryLineId: lines[0]?.id }], { warehouseId });
    expect(await company.try('post', 'invoices', body(seller.warehouse))).toBe('different_gstins');
    expect(await company.try('post', 'invoices', body(delhiGodown))).toBe('ok');
  });

  it('gives credit, set-off and dues to the GSTIN that bought', async () => {
    const supplier = await company.party('Supply House', 'supplier', { gstTreatment: 'registered', gstin: '07AAAAA1111A1Z1' });
    const { Rent: rent } = await company.accounts();
    const bill = (supplierNumber: string, more: object) => ({
      date: LAST, partyId: supplier, supplierNumber, billDate: LAST, dueDate: TODAY, warehouseId: null, notes: null, cgst: '30', sgst: '30', total: '360', ...more,
    });
    const goods = { warehouseId: delhiGodown, lines: [{ kind: 'goods', ...line('10', '30'), batch: null }] };
    const main = (await company.get<Registration[]>('gst-registrations'))[0]?.id;
    expect(await company.try('post', 'bills', bill('A0', { ...goods, gstRegistrationId: main }))).toBe('different_gstins');
    const bought = await company.send<{ id: string }>('post', 'bills', bill('A1', goods));
    expect(await company.get<Bill>(`bills/${bought.id}`)).toMatchObject({ ownGstin: DELHI.gstin });
    const expense = { lines: [{ kind: 'expense', accountId: rent, amount: '300', description: null }] };
    await company.send('post', 'bills', bill('A2', { ...expense, gstRegistrationId: delhi.id }));
    await company.send('post', 'bills', bill('A3', expense));
    const matches = async (of?: string) => (await company.get<{ items: InputMatch[] }>(`gst-credit?show=open${of ? `&gstRegistrationId=${of}` : ''}`)).items;
    expect((await matches(delhi.id)).map((m) => m.number).sort()).toEqual(['A1', 'A2']);
    expect((await matches()).map((m) => m.number)).toEqual(['A3']);
    expect(await month(delhi.id)).toMatchObject({ waiting: { cgst: '60.00' } });

    // The portal file belongs to the GSTIN it was uploaded for.
    const header = ['GSTIN of supplier', 'Trade/Legal name', 'Invoice number', 'Invoice Date', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax', 'Cess'];
    const file = await makeExcel([header, ...['A1', 'A3'].map((n) => ['07AAAAA1111A1Z1', 'Supply House', n, LAST, 300, 0, 30, 30, 0])]);
    const res = await upload(company.owner, company.id, 'gstr2b', file, undefined, `imports?kind=gstr2b&fileName=2b.xlsx&gstRegistrationId=${delhi.id}`);
    const job = res.body as { id: string; mapping: object };
    await company.send('put', `imports/${job.id}/mapping`, { mapping: job.mapping, updateExisting: false });
    await company.send('post', `imports/${job.id}/confirm`);
    const [event] = await asTenant<{ id: string }>(company.id, null, `SELECT id FROM outbox_event WHERE type = 'import.confirmed'`);
    await processEvent(handlers, { tenantId: company.id, eventId: event?.id ?? '' });
    const found = await matches(delhi.id);
    expect(Object.fromEntries(found.map((m) => [m.number, m.match]))).toEqual({ A1: 'same', A2: 'only_books', A3: 'only_portal' });
    const ours = (await matches())[0];
    expect(ours?.match).toBe('only_books');
    const accept = (documentId: unknown, lineId: unknown, note: string | null) => ({ date: LAST, documents: [{ documentId, lineId, note }] });
    const stray = found.find((m) => m.number === 'A3')?.lineId;
    expect(await company.try('post', 'gst-credit/accept', accept(ours?.documentId, stray, 'Same number'))).toBe('validation_failed');
    const same = found.find((m) => m.match === 'same');
    await company.send('post', 'gst-credit/accept', accept(same?.documentId, same?.lineId, null));

    // Delhi's credit pays Delhi's tax and nothing else.
    expect((await month()).setoff).toMatchObject({ credit: { cgst: '0.00' }, toPay: { igst: '200.00' } });
    expect((await month(delhi.id)).setoff).toMatchObject({ credit: { cgst: '30.00' }, toPay: { cgst: '60.00', sgst: '60.00' } });
    await company.send('post', 'gst-setoffs', { month: MONTH, gstRegistrationId: delhi.id });
    expect(await company.try('post', 'gst-setoffs', { month: MONTH, gstRegistrationId: delhi.id })).toBe('conflict');
    expect((await month()).setoff.done).toBeNull();
    await company.send('post', 'gst-setoffs', { month: MONTH });
    expect(await company.get('tax-dues')).toMatchObject({ gst: '200.00' });
    expect(await company.get(`tax-dues?gstRegistrationId=${delhi.id}`)).toMatchObject({ gst: '120.00' });
    const { bank } = await company.accounts();
    const pay = (gst: string, gstRegistrationId: string | null) =>
      company.try('post', 'tax-payments', { date: TODAY, moneyAccountId: bank, reference: null, gst, reverseCharge: '0', tds: '0', interest: '0', gstRegistrationId });
    expect(await pay('121', delhi.id)).toBe('validation_failed');
    expect(await pay('120', delhi.id)).toBe('ok');
    expect(await company.get('tax-dues')).toMatchObject({ gst: '200.00' });
    expect(await company.get<{ gstin: string }[]>('tax-payments')).toMatchObject([{ gstin: DELHI.gstin }]);
  });

  it('takes opening credit for each GSTIN', async () => {
    const accounts = await company.accounts();
    await company.send('post', 'opening', { gstRegistrationId: delhi.id, lines: [{ accountId: accounts.input_igst, debit: '7' }], bills: [] });
    expect((await month(delhi.id, NOW)).setoff.credit.igst).toBe('7.00');
    expect((await month(undefined, NOW)).setoff.credit.igst).toBe('0.00');
    const journals = await company.get<{ items: { id: string }[] }>(`journals?from=2020-04-01&to=2020-04-01`);
    await company.send('post', `journals/${journals.items[0]?.id}/cancel`, { date: TODAY, reason: 'Mistake' });
    expect((await month(delhi.id, NOW)).setoff.credit.igst).toBe('0.00');
  });

  it('taxes goods sent to another GSTIN, and never as a sale', async () => {
    const before = await company.balances(TODAY, TODAY);
    expect(await company.try('post', 'transfers', transfer(null))).toBe('validation_failed');
    const sent = await company.send<{ id: string; number: string }>('post', 'transfers', transfer('50'));
    expect(sent.number).toMatch(/^TI\//);
    expect(await company.get<Transfer>(`transfers/${sent.id}`)).toMatchObject({
      state: 'sent', supply: { fromGstin: '27ABCDE1234F1Z5', toGstin: DELHI.gstin, goodsTotal: '100.00', igst: '20.00', total: '120.00' },
      lines: [{ price: '50', amount: '100.00', gstRate: '20' }],
    });
    const after = await company.balances(TODAY, TODAY);
    expect(after.Sales).toBe(before.Sales);
    expect(after['Stock in hand']).toBe(before['Stock in hand']);
    expect(await month(undefined, NOW)).toMatchObject({ registered: [{ kind: 'stock_transfer', number: sent.number, gstin: DELHI.gstin, place: '07', igst: '20.00' }], setoff: { owed: { igst: '20.00' } } });
    const { items } = await company.get<{ items: InputMatch[] }>(`gst-credit?show=open&gstRegistrationId=${delhi.id}`);
    expect(items.find((m) => m.sourceId === sent.id)).toMatchObject({ gstin: '27ABCDE1234F1Z5', number: sent.number, ours: { igst: '20.00' } });
    const { html } = await withTenant(company.id, { userId: company.owner.userId }, (tx) =>
      printedHtml({ tx, tenantId: company.id, actor: { userId: company.owner.userId }, permissions: new Set() }, 'stock_transfer', sent.id, 'en', 'all'));
    for (const text of [DELHI.gstin, '27ABCDE1234F1Z5', 'Tax invoice', sent.number, '120.00']) expect(html).toContain(text);

    await company.send('post', `transfers/${sent.id}/cancel`, { date: TODAY, reason: 'Truck broke' });
    expect((await month(undefined, NOW)).setoff.owed.igst).toBe('0.00');
    expect((await month(undefined, NOW)).registered).toEqual([]);
    expect(await company.balances(TODAY, TODAY)).toEqual(before);
    const back = await company.send<{ number: string }>('post', 'transfers', transfer('40', { fromWarehouseId: delhiGodown, toWarehouseId: seller.warehouse, received: true }));
    expect(back.number).toMatch(/^T07\//);
  });

  it('needs no tax between warehouses of one GSTIN', async () => {
    const second = await company.warehouse('Second Delhi godown', { gstRegistrationId: delhi.id });
    const moved = await company.send<{ id: string; number: string }>('post', 'transfers', transfer('5', { fromWarehouseId: delhiGodown, toWarehouseId: second, received: true }));
    expect(moved.number).toMatch(/^ST\//);
    expect((await company.get<Transfer>(`transfers/${moved.id}`)).supply).toBeNull();
    const res = await company.owner.get(`/companies/${company.id}/transfers/${moved.id}/pdf`);
    expect(res.status).toBe(404);
  });

  it('refuses such transfers until the rules say how they are taxed', async () => {
    const old = { ...taxRulesSchema.parse(rules), code: 'FICTIONAL-NO-BRANCH', effectiveFrom: '2014-04-01', transfersBetweenGstins: undefined };
    await ownerDb.query(`INSERT INTO tax_rule_set (code, effective_from, is_fictional, rules) VALUES ($1, $2, true, $3)`, [old.code, old.effectiveFrom, JSON.stringify(old)]);
    try {
      const early = await Seller.create();
      const opening = await early.company.get<{ rowVersion: number }>('opening');
      await early.company.send('put', 'opening/start', { booksFrom: '2015-04-01', rowVersion: opening.rowVersion });
      const { id: gstRegistrationId } = await early.company.send<Registration>('post', 'gst-registrations', DELHI);
      const toWarehouseId = await early.company.warehouse('Delhi', { gstRegistrationId });
      const work = await early.goods('Rope', '0', '0');
      const body = { date: '2014-05-02', fromWarehouseId: early.warehouse, toWarehouseId, received: true, notes: null, lines: [{ itemId: work.itemId, unitId: work.unitId, quantity: '1', price: '5' }] };
      await early.company.send('put', 'opening/start', { booksFrom: '2014-04-01', rowVersion: opening.rowVersion + 1 });
      expect(await early.company.try('post', 'transfers', body)).toBe('branch_transfer_unconfirmed');
    } finally {
      await ownerDb.query(`DELETE FROM tax_rule_set WHERE code = $1`, [old.code]);
    }
  });

  it('an older row without a registration belongs to the main GSTIN', async () => {
    const rows = await asTenant<{ count: string }>(company.id, null, 'SELECT count(*) FROM journal_line WHERE gst_registration_id = $1', [
      (await company.get<Registration[]>('gst-registrations'))[0]?.id,
    ]);
    expect(rows[0]?.count).toBe('0');
  });
});
