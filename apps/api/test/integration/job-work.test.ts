import { type Bill, type Challan, type Home, type JobWorkStatus, type Outside, type ProductionOrder, taxRulesSchema, todayInIndia, type UnbilledWork } from '@erp/shared';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { asBuffer, unzipAll } from '../excel-helpers.ts';
import rules from '../fixtures/fictional-rules.json' with { type: 'json' };
import { addMember, asTenant, type Company, ownerDb, Seller } from '../helpers.ts';

const TODAY = todayInIndia();
const daysAgo = (days: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
type Goods = Awaited<ReturnType<Company['item']>>;
type Result = { id: string; number: string; status: string };

/** A company that has shirts sewn outside. */
class Tailoring {
  worker = '';
  cloth!: Goods;
  thread!: Goods;
  shirt!: Goods;
  recipe = '';
  private bills = 0;
  private constructor(readonly seller: Seller) {}
  get company() {
    return this.seller.company;
  }
  static async create(scheme: 'regular' | 'unregistered' = 'regular', booksFrom?: string): Promise<Tailoring> {
    const t = new Tailoring(await Seller.create(scheme));
    if (booksFrom) {
      const opening = await t.company.get<{ rowVersion: number }>('opening');
      await t.company.send('put', 'opening/start', { booksFrom, rowVersion: opening.rowVersion });
    }
    await t.company.send('put', 'production-settings', { on: true, rowVersion: 0 });
    t.worker = await t.addWorker('Sharma Stitching');
    t.cloth = await t.seller.goods('Cloth', '0', '0', { hsnCode: '5208' });
    t.thread = await t.seller.goods('Thread', '0', '0', { hsnCode: '5204' });
    t.shirt = await t.seller.goods('Shirt', '0', '0', { hsnCode: '6205' });
    const early = daysAgo(500);
    await t.seller.stock(t.cloth, '100', '10', null, early);
    await t.seller.stock(t.thread, '100', '1', null, early);
    t.recipe = (
      await t.company.send<{ id: string }>('post', 'recipes', {
        kind: 'make', name: 'Shirt', itemId: t.shirt.itemId, unitId: t.shirt.unitId, quantity: '1', workRate: '99', notes: null,
        lines: [t.line(t.cloth, '2'), t.line(t.thread, '1')].map((line) => ({ role: 'material', ...line })),
      })
    ).id;
    return t;
  }
  addWorker = (name: string, state = '27') =>
    this.company.party(name, 'supplier', { gstTreatment: 'registered', gstin: `${state}PQRST5678K1Z1`, addresses: [{ ...Seller.HOME, stateCode: state }] });
  line = (goods: Goods, quantity: string, more: object = {}) => ({ itemId: goods.itemId, unitId: goods.unitId, quantity, ...more });
  challanBody = (lines: object[], more: object = {}) => ({ date: TODAY, partyId: this.worker, warehouseId: this.seller.warehouse, notes: null, lines, ...more });
  challan = (lines: object[], more: object = {}) => this.company.send<Result>('post', 'job-work-challans', this.challanBody(lines, more));
  tryChallan = (lines: object[], more: object = {}) => this.company.try('post', 'job-work-challans', this.challanBody(lines, more));
  get = (id: string) => this.company.get<Challan>(`job-work-challans/${id}`);
  outside = () => this.company.get<Outside>('job-work/outside');
  back = (lines: object[], more: object = {}) => ({ date: TODAY, warehouseId: this.seller.warehouse, workerChallan: null, notes: null, lines, ...more });
  cancel = (path: string) => this.company.try('post', `${path}/cancel`, { date: TODAY, reason: 'Wrong' });
  async order(quantity: string, rate = '5', more: object = {}): Promise<string> {
    const { id } = await this.company.send<Result>('post', 'production-orders', {
      date: daysAgo(400), dueDate: null, warehouseId: this.seller.warehouse, recipeId: this.recipe, unitId: this.shirt.unitId, quantity, notes: null, materials: null,
      jobWork: { partyId: this.worker, rate, nature: 'Stitching' }, ...more,
    });
    await this.company.send('post', `production-orders/${id}/release`);
    return id;
  }
  getOrder = (id: string) => this.company.get<ProductionOrder>(`production-orders/${id}`);
  add = (id: string, body: object) => this.company.send<Result>('post', `production-orders/${id}/entries`, { date: TODAY, ...body });
  tryAdd = (id: string, body: object) => this.company.try('post', `production-orders/${id}/entries`, { date: TODAY, ...body });
  use = (goods: Goods, quantity: string, batchId: string | null = null) => ({ itemId: goods.itemId, quantity, batchId });
  made = (quantity: string) => ({ quantity, batch: null });
  billBody = (lines: object[], total: string, more: object = {}) => ({
    date: TODAY, partyId: this.worker, supplierNumber: `S/${++this.bills}`, billDate: TODAY, dueDate: TODAY, warehouseId: null, notes: null, lines, total, ...more,
  });
  unbilled = () => this.company.get<UnbilledWork>(`unbilled-work?partyId=${this.worker}`);
  places = async (goods: Goods) => {
    const card = await this.company.get<{ quantity: string; value: string; places: { warehouse: string; quantity: string }[] }>(`stock/${goods.itemId}`);
    return { total: card.quantity, value: card.value, ...Object.fromEntries(card.places.map((place) => [place.warehouse.includes('(job work)') ? 'outside' : 'here', place.quantity])) };
  };
  balances = () => this.company.balances('2020-04-01', TODAY);
  differ = () =>
    withTenant(this.company.id, { userId: this.company.owner.userId }, (tx) =>
      recordsThatDiffer({ tx, tenantId: this.company.id, actor: { userId: this.company.owner.userId }, permissions: new Set() }));
}

describe('from the challan to the bill', () => {
  let t: Tailoring;
  let sent: Result, order: string, first: Result, last: Result;
  beforeAll(async () => {
    t = await Tailoring.create();
  });

  it('sends goods with a numbered challan; they stay in our stock and the books do not change', async () => {
    const before = await t.balances();
    sent = await t.challan([t.line(t.cloth, '1', { unitId: t.cloth.boxId, price: '120' }), t.line(t.cloth, '18'), t.line(t.thread, '10', { price: '1.5' })]);
    expect(sent.number).toMatch(/^JW\/\d\d-\d\d\/00001$/);
    expect(await t.places(t.cloth)).toEqual({ total: '100', value: '1000.00', here: '70', outside: '30' });
    expect(await t.balances()).toEqual(before);
    const [year, rest] = [Number(TODAY.slice(0, 4)) + 1, TODAY.slice(4)];
    const lastDay = new Date(Date.parse(`${year}${rest === '-02-29' ? '-02-28' : rest}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    expect(await t.get(sent.id)).toMatchObject({
      state: 'open', party: 'Sharma Stitching', lastDay, total: '315.00', back: [],
      lines: [{ item: 'Cloth', sent: '12', left: '12', price: '10', amount: '120.00' }, { sent: '18', price: '10', amount: '180.00' }, { item: 'Thread', sent: '10', amount: '15.00' }],
    });
    expect(await t.differ()).toBe(0);
  });

  it('nobody can sell, count or move goods from there as if it were a warehouse', async () => {
    const places = await asTenant<{ id: string }>(t.company.id, null, 'SELECT id FROM warehouse WHERE job_worker_id IS NOT NULL');
    const place = places[0]?.id ?? '';
    expect(JSON.stringify(await t.company.get('warehouses'))).not.toContain(place);
    expect(await t.company.try('post', 'transfers', { date: TODAY, fromWarehouseId: place, toWarehouseId: t.seller.warehouse, received: true, notes: null, lines: [t.line(t.cloth, '1')] })).toBe('validation_failed');
    expect(await t.company.try('post', 'adjustments', { date: TODAY, warehouseId: place, reason: 'lost', notes: null, lines: [t.line(t.cloth, '1')] })).toBe('validation_failed');
    // More than is in the warehouse, though the company has it.
    expect(await t.tryChallan([t.line(t.cloth, '71')])).toBe('not_enough_stock');
  });

  it('an order made outside takes its materials there and brings the goods here with the agreed charge', async () => {
    order = await t.order('10');
    expect(await t.getOrder(order)).toMatchObject({
      jobWork: { party: 'Sharma Stitching', rate: '5', nature: 'Stitching' }, materials: [{ item: 'Cloth', here: '30', short: '0' }, { item: 'Thread', here: '10', short: '0' }],
    });
    await t.add(order, { used: [t.use(t.cloth, '20'), t.use(t.thread, '10')] });
    expect(await t.places(t.cloth)).toEqual({ total: '80', value: '800.00', here: '70', outside: '10' });
    first = await t.add(order, { made: t.made('4'), workerChallan: { number: 'SS-7', date: TODAY } });
    // 210 of materials and 50 of work for ten: 104 for four. Our own rate of 99 has no place here.
    expect(await t.places(t.shirt)).toEqual({ total: '4', value: '104.00', here: '4' });
    last = await t.add(order, { made: t.made('6'), close: true });
    expect(await t.getOrder(order)).toMatchObject({ state: 'closed', cost: { materials: '210.00', work: '50.00', goods: '260.00', loss: '0.00', perUnit: '26.00' } });
    const books = await t.balances();
    expect(books['Goods received, bill not yet come'] ?? Object.entries(books).find(([name]) => /received/i.test(name))?.[1]).toBe('-50.00');
    expect(books['Production cost recovered']).toBeUndefined();
    expect(await t.differ()).toBe(0);
  });

  it('knows which challan the materials had gone out with', async () => {
    const challan = await t.get(sent.id);
    expect(challan.state).toBe('part');
    expect(challan.lines.map((line) => line.left)).toEqual(['0', '10', '0']);
    expect(challan.back.map((row) => [row.kind, row.item, row.quantity])).toEqual([['entry', 'Cloth', '20'], ['entry', 'Thread', '10']]);
    expect(await t.outside()).toMatchObject([{ item: 'Cloth', sent: '18', left: '10', state: 'ok' }]);
    expect(await t.cancel(`job-work-challans/${sent.id}`)).toBe('has_later_documents');
    // There are ten there, but none for more than that.
    const other = await t.order('10');
    expect(await t.tryAdd(other, { used: [t.use(t.cloth, '11')] })).toBe('not_enough_stock');
    expect(await t.tryAdd(other, { date: daysAgo(3), used: [t.use(t.cloth, '1')] })).toMatch(/not_sent_out|not_enough_stock/);
  });

  it('the bill clears what was agreed, and a difference goes to the goods', async () => {
    expect(await t.unbilled()).toMatchObject([{ entryId: first.id, item: 'Shirt', left: '4', price: '5' }, { entryId: last.id, left: '6', price: '5' }]);
    const work = (entryId: string, quantity: string, price: string) => ({ kind: 'work', entryId, quantity, price });
    const stranger = await t.addWorker('Other Tailor', '07');
    expect(await t.company.try('post', 'bills', t.billBody([work(first.id, '4', '5')], '20', { partyId: stranger }))).toBe('validation_failed');
    expect(await t.company.try('post', 'bills', t.billBody([work(first.id, '4.5', '5')], '22.5'))).toBe('quantity_left');
    expect(await t.company.try('post', 'bills', t.billBody([work(first.id, '1', '5'), work(first.id, '1', '5')], '10'))).toBe('validation_failed');
    const before = await t.balances();
    // 1 more for each of four shirts, and 9.60 of GST that waits for GSTR-2B.
    const bill = await t.company.send<Result>('post', 'bills', t.billBody([work(first.id, '4', '6'), work(last.id, '2', '5')], '40.12', { cgst: '3.06', sgst: '3.06' }));
    expect((await t.places(t.shirt)).value).toBe('264.00');
    expect(await t.unbilled()).toMatchObject([{ entryId: last.id, left: '4', price: '5' }]);
    const doc = await t.company.get<Bill>(`bills/${bill.id}`);
    expect(doc).toMatchObject({ outstanding: '40.12', lines: [{ kind: 'work', name: 'Shirt', amount: '24.00', difference: '4.00', returnable: null }, { amount: '10.00', difference: '0.00' }] });
    // Work cannot go back like goods.
    expect(await t.company.try('post', 'purchase-returns', { date: TODAY, billId: bill.id, receiptId: null, reason: 'Bad', lines: [{ lineId: doc.lines[0]?.id, quantity: '1' }] })).toBe('validation_failed');
    expect(await t.differ()).toBe(0);
    // While it is billed, the delivery stays.
    expect(await t.cancel(`production-entries/${last.id}`)).toBe('has_later_documents');
    expect(await t.cancel(`bills/${bill.id}`)).toBe('ok');
    expect(await t.balances()).toEqual(before);
    expect((await t.places(t.shirt)).value).toBe('260.00');
    expect(await t.differ()).toBe(0);
  });

  it('can be undone from the last step back, to exactly how it was', async () => {
    const all = (await t.getOrder(order)).entries.toReversed();
    for (const entry of all) expect(await t.cancel(`production-entries/${entry.id}`)).toBe('ok');
    expect((await t.get(sent.id)).lines.map((line) => line.left)).toEqual(['12', '18', '10']);
    expect(await t.cancel(`job-work-challans/${sent.id}`)).toBe('ok');
    expect(await t.cancel(`job-work-challans/${sent.id}`)).toBe('already_reversed');
    expect(await t.places(t.cloth)).toEqual({ total: '100', value: '1000.00', here: '100' });
    expect(await t.outside()).toEqual([]);
    expect(await t.differ()).toBe(0);
  });
});

describe('coming back unused', () => {
  it('goes to the lines it went out with, and no more than was sent', async () => {
    const t = await Tailoring.create();
    const { id } = await t.challan([t.line(t.cloth, '5')]);
    const line = (await t.get(id)).lines[0]?.lineId;
    const send = (quantity: string, more: object = {}) => t.company.try('post', 'job-work-returns', t.back([{ challanLineId: line, quantity }], more));
    expect(await send('6')).toBe('quantity_left');
    expect(await send('1', { date: daysAgo(1) })).toBe('validation_failed');
    const back = await t.company.send<Result>('post', 'job-work-returns', t.back([{ challanLineId: line, quantity: '2' }], { workerChallan: { number: 'SS-1', date: TODAY } }));
    expect(back.number).toMatch(/^JR\//);
    expect(await t.places(t.cloth)).toMatchObject({ here: '97', outside: '3', value: '1000.00' });
    expect(await t.get(id)).toMatchObject({ state: 'part', back: [{ kind: 'return', id: back.id, quantity: '2' }] });
    expect(await t.cancel(`job-work-returns/${back.id}`)).toBe('ok');
    expect(await send('5')).toBe('ok');
    expect((await t.get(id)).state).toBe('done');
    expect(await t.differ()).toBe(0);
  });

  it('goes back to the right challan when an order gives materials back to the job worker', async () => {
    const t = await Tailoring.create();
    const old = await t.challan([t.line(t.cloth, '3')], { date: daysAgo(20) });
    const young = await t.challan([t.line(t.cloth, '10')], { date: daysAgo(10) });
    const order = await t.order('5');
    await t.add(order, { used: [t.use(t.cloth, '8')] });
    const left = async () => [(await t.get(old.id)).lines[0]?.left, (await t.get(young.id)).lines[0]?.left];
    expect(await left()).toEqual(['0', '5']);
    await t.add(order, { returned: [t.use(t.cloth, '6')] });
    expect(await left()).toEqual(['1', '10']);
    expect(await t.places(t.cloth)).toMatchObject({ here: '87', outside: '11' });
    expect(await t.differ()).toBe(0);
  });

  it('keeps batches apart', async () => {
    const t = await Tailoring.create('unregistered');
    const dye = await t.seller.goods('Dye', '0', '0', { trackBatch: true, trackExpiry: true }, null);
    for (const [number, year] of [['A', 2090], ['B', 2091]] as const) await t.seller.stock(dye, '5', '2', { number, expiryDate: `${year}-01-31`, mrp: null });
    const { id } = await t.challan([t.line(dye, '8')]);
    const challan = await t.get(id);
    expect(challan.lastDay).toBeNull();
    expect(challan.lines.map((line) => [line.batch, line.sent])).toEqual([['A', '5'], ['B', '3']]);
    const batches = await asTenant<{ id: string }>(t.company.id, null, `SELECT id FROM batch WHERE batch_number = 'B'`);
    const order = await t.order('1', '0', { materials: [t.line(dye, '2')] });
    await t.add(order, { used: [t.use(dye, '2', batches[0]?.id)] });
    expect((await t.get(id)).lines.map((line) => line.left)).toEqual(['5', '1']);
    expect(await t.differ()).toBe(0);
  });
});

describe('the time limit', () => {
  it('warns before the last day and after it, and on the home page', async () => {
    const t = await Tailoring.create();
    for (const days of [370, 320, 10]) await t.challan([t.line(t.cloth, '1')], { date: daysAgo(days) });
    expect((await t.outside()).map((row) => row.state)).toEqual(['late', 'soon', 'ok']);
    expect((await t.company.get<Home>('home')).jobWorkFalling).toBe(2);
    expect(await t.company.get<JobWorkStatus>('job-work')).toEqual({ allowed: true, months: 12 });
  });

  it('is refused until the GST rules say how it works', async () => {
    const old = { ...taxRulesSchema.parse(rules), code: 'FICTIONAL-NO-JOB-WORK', effectiveFrom: '2013-04-01', jobWork: undefined };
    await ownerDb.query(`INSERT INTO tax_rule_set (code, effective_from, is_fictional, rules) VALUES ($1, $2, true, $3)`, [old.code, old.effectiveFrom, JSON.stringify(old)]);
    try {
      const t = await Tailoring.create('regular', '2013-04-01');
      expect(await t.tryChallan([t.line(t.cloth, '1')], { date: '2013-05-02' })).toBe('job_work_unconfirmed');
      const body = { date: '2013-05-02', dueDate: null, warehouseId: t.seller.warehouse, recipeId: t.recipe, unitId: t.shirt.unitId, quantity: '1', notes: null, materials: null };
      expect(await t.company.try('post', 'production-orders', { ...body, jobWork: { partyId: t.worker, rate: '5', nature: 'Stitching' } })).toBe('job_work_unconfirmed');
      // Making goods here is not touched by that.
      expect(await t.company.try('post', 'production-orders', body)).toBe('ok');
    } finally {
      await ownerDb.query(`DELETE FROM tax_rule_set WHERE code = $1`, [old.code]);
    }
  });

  it('needs the state of the job worker, and a value from those who may not see costs', async () => {
    const t = await Tailoring.create();
    const nowhere = await t.company.party('No Address', 'supplier');
    expect(await t.tryChallan([t.line(t.cloth, '1')], { partyId: nowhere })).toBe('job_worker_state');
    const store = await addMember(t.company.owner, t.company.id, ['warehouse']);
    const permitted = ((await store.get(`/companies/${t.company.id}`)).body as { permissions: string[] }).permissions;
    const without = await t.company.try('post', 'job-work-challans', t.challanBody([t.line(t.cloth, '1')]), store);
    expect(without).toBe(permitted.includes('costs.view') ? 'ok' : 'validation_failed');
    expect(await t.company.try('post', 'job-work-challans', t.challanBody([t.line(t.cloth, '1', { price: '9' })]), store)).toBe('ok');
    const buyer = await addMember(t.company.owner, t.company.id, ['purchase']);
    expect(await t.company.try('post', 'job-work-challans', t.challanBody([t.line(t.cloth, '1')]), buyer)).toBe('forbidden');
  });
});

describe('several GSTINs', () => {
  it('goods of one GSTIN are not used up or brought back for another', async () => {
    const t = await Tailoring.create();
    const { id: gstRegistrationId } = await t.company.send<{ id: string }>('post', 'gst-registrations', { gstin: '07ABCDE1234F1Z5', line1: '9 Delhi Road', line2: null, city: 'Delhi', pincode: '110001' });
    const delhi = await t.company.warehouse('Delhi', { gstRegistrationId });
    const { id } = await t.challan([t.line(t.cloth, '5')]);
    const line = (await t.get(id)).lines[0]?.lineId;
    expect(await t.company.try('post', 'job-work-returns', t.back([{ challanLineId: line, quantity: '1' }], { warehouseId: delhi }))).toBe('different_gstins');
    const order = await t.order('1', '5', { warehouseId: delhi });
    expect(await t.tryAdd(order, { used: [t.use(t.cloth, '1')] })).toBe('not_sent_out');
  });
});

describe('papers', () => {
  it('prints three copies, and lists the months with the columns of ITC-04', async () => {
    const t = await Tailoring.create();
    const far = await t.addWorker('Delhi <b>Dyers</b>', '07');
    const near = await t.challan([t.line(t.cloth, '20', { price: '10' }), t.line(t.thread, '10', { price: '1' })]);
    const away = await t.challan([t.line(t.cloth, '4', { price: '10' })], { partyId: far });
    const order = await t.order('10');
    await t.add(order, { used: [t.use(t.cloth, '20'), t.use(t.thread, '10')] });
    await t.add(order, { made: t.made('9'), lost: '1', close: true, workerChallan: { number: 'SS-9', date: TODAY } });
    const line = (await t.get(away.id)).lines[0]?.lineId;
    await t.company.send('post', 'job-work-returns', t.back([{ challanLineId: line, quantity: '1' }]));

    const file = (path: string) => t.company.owner.get(`/companies/${t.company.id}/${path}`).buffer(true).parse(asBuffer).expect(200);
    for (const language of ['en', 'hi']) expect(((await file(`job-work-challans/${away.id}/pdf?language=${language}`)).body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

    const book = (await file(`job-work/export?from=${TODAY}&to=${TODAY}`)).body as Buffer;
    const text = unzipAll(book, 'xl/sharedStrings.xml');
    for (const word of [near.number, away.number, '27PQRST5678K1Z1', '07PQRST5678K1Z1', 'SS-9', 'Stitching', 'Returned without work', 'Inputs']) expect(text).toContain(word);
    const cells = (sheet: number) => [...unzipAll(book, `xl/worksheets/sheet${sheet}.xml`).matchAll(/<row [^>]*>(.*?)<\/row>/gs)].slice(1)
      .map((row) => [...(row[1] ?? '').matchAll(/<c r="([A-Z]+)\d+"(?:(?! t="s")[^>])*><v>([^<]*)<\/v>/g)].map((cell) => `${cell[1]}${cell[2]}`));
    // Quantity, value, central, state and integrated tax: 20 % as the made-up rules divide it.
    expect(cells(1)).toEqual([['F20', 'G200', 'I10', 'J10', 'K0', 'L0'], ['F10', 'G10', 'I10', 'J10', 'K0', 'L0'], ['F4', 'G40', 'I0', 'J0', 'K20', 'L0']]);
    // Nine shirts with one lost, and one piece of cloth that came back.
    expect(cells(2)).toEqual([['F9', 'K1'], ['F1']]);
    const store = await addMember(t.company.owner, t.company.id, ['warehouse']);
    expect(await t.company.try('get', `job-work/export?from=${TODAY}&to=${TODAY}`, undefined, store)).toBe('forbidden');
  });
});

describe('what must always hold', () => {
  it('goods at the job worker equal the open challans, whatever happens at the same time', async () => {
    const t = await Tailoring.create();
    const step = fc.record({ kind: fc.constantFrom('send', 'send', 'return', 'use', 'use', 'make', 'give', 'undo', 'close', 'bill'), quantity: fc.integer({ min: 1, max: 6 }) });
    await fc.assert(
      fc.asyncProperty(fc.array(fc.array(step, { minLength: 3, maxLength: 7 }), { minLength: 3, maxLength: 3 }), async (plans) => {
        await Promise.all(plans.map(async (plan) => {
          const order = await t.order('20', '3.33');
          for (const { kind, quantity } of plan) {
            const n = String(quantity);
            const run = async (): Promise<string> => {
              switch (kind) {
                case 'send': return t.tryChallan([t.line(t.cloth, n), t.line(t.thread, n)]);
                case 'return': {
                  const [open] = await t.outside();
                  return open ? t.company.try('post', 'job-work-returns', t.back([{ challanLineId: open.lineId, quantity: n }])) : 'ok';
                }
                case 'use': return t.tryAdd(order, { used: [t.use(t.cloth, n)] });
                case 'make': return t.tryAdd(order, { made: t.made(n) });
                case 'give': return t.tryAdd(order, { returned: [t.use(t.cloth, n)] });
                case 'close': return t.tryAdd(order, { close: true, made: t.made(n) });
                case 'undo': {
                  const last = (await t.getOrder(order)).entries.filter((entry) => entry.state === 'posted').at(-1);
                  return last ? t.cancel(`production-entries/${last.id}`) : 'ok';
                }
                case 'bill': {
                  const [work] = await t.unbilled();
                  return work ? t.company.try('post', 'bills', t.billBody([{ kind: 'work', entryId: work.entryId, quantity: work.left, price: '4' }], String(4 * Number(work.left)))) : 'ok';
                }
              }
            };
            // Nothing but these rules may stop it, and never a crash or a deadlock.
            expect(['ok', 'not_enough_stock', 'not_enough_stock_then', 'quantity_left', 'production_stage', 'production_no_materials', 'more_than_used', 'has_later_documents', 'validation_failed', 'already_reversed'])
              .toContain(await run());
          }
        }));
        expect(await t.differ()).toBe(0);
      }),
      { numRuns: 6 },
    );
  }, 90_000);

  it('the database itself refuses more than was sent, and changes to what is posted', async () => {
    const t = await Tailoring.create();
    await t.challan([t.line(t.cloth, '5')]);
    const order = await t.order('1');
    const { id: entry } = await t.add(order, { used: [t.use(t.cloth, '2')] });
    const run = (sql: string) => asTenant(t.company.id, t.company.owner.userId, sql).then(() => 'ok', () => 'refused');
    const use = (quantity: string) => run(`INSERT INTO job_work_use (id, tenant_id, entry_id, challan_line_id, quantity)
      SELECT gen_random_uuid(), tenant_id, '${entry}', id, ${quantity} FROM job_work_challan_line`);
    expect(await use('4')).toBe('refused');
    expect(await use('-3')).toBe('refused');
    expect(await run('UPDATE job_work_challan SET total = 1')).toBe('refused');
    expect(await run('UPDATE job_work_challan SET is_cancelled = true')).toBe('refused');
    expect(await run('UPDATE job_work_challan_line SET quantity = 1')).toBe('refused');
    expect(await run('DELETE FROM job_work_use')).toBe('refused');
    expect(await run('UPDATE production_order SET job_place_id = NULL, job_nature = NULL')).toBe('refused');
  });
});
