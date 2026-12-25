import type { PickLine, PickList, SalesOrder, WaitingOrder } from '@erp/shared';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { barcodeSvg, labelsHtml } from '../../src/kernel/labels.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { addMember, asTenant, Company, Seller } from '../helpers.ts';

const TODAY = Seller.TODAY;
type Goods = Awaited<ReturnType<Company['item']>>;
interface Want {
  goods: Goods;
  quantity: string;
  unit?: 'unitId' | 'boxId';
  price?: string;
  free?: boolean;
}

/** A warehouse with shelves, and one customer who orders. */
class Depot {
  shelves: Record<string, string> = {};
  customer = '';
  private constructor(readonly seller: Seller) {}
  get company() {
    return this.seller.company;
  }
  static async create(codes: string[] = ['A-1', 'A-2', 'B-1']): Promise<Depot> {
    const depot = new Depot(await Seller.create('unregistered'));
    const at = `warehouses/${depot.seller.warehouse}/shelves`;
    if (codes.length > 0) await depot.company.send('post', at, { codes });
    for (const { id, code } of await depot.company.get<{ id: string; code: string }[]>(at)) depot.shelves[code] = id;
    depot.customer = await depot.seller.customer('Asha Stores');
    return depot;
  }
  goods = (name: string, quantity: string, more: object = {}) => this.seller.goods(name, quantity, '10', more, null);
  put = ({ itemId }: Goods, to: string, quantity: string, batchId: string | null = null, from: string | null = null) =>
    this.company.send('post', `warehouses/${this.seller.warehouse}/shelf-moves`, {
      lines: [{ itemId, batchId, fromShelfId: from && this.shelves[from], toShelfId: this.shelves[to], quantity }],
    });
  async order(...wants: Want[]): Promise<string> {
    const { id } = await this.company.send<{ id: string }>('post', 'sales-orders', {
      kind: 'order', date: TODAY, partyId: this.customer, warehouseId: this.seller.warehouse, quotationId: null, dueDate: null, reference: null, notes: null,
      lines: wants.map(({ goods, quantity, unit = 'unitId', price = '20', free = false }) => ({ itemId: goods.itemId, unitId: goods[unit], quantity, price: free ? '0' : price, discount: '0', free })),
    });
    return id;
  }
  getOrder = (id: string) => this.company.get<SalesOrder>(`sales-orders/${id}`);
  body = (...orderIds: string[]) => ({ warehouseId: this.seller.warehouse, orderIds });
  list = async (...orderIds: string[]) => (await this.company.send<{ id: string }>('post', 'pick-lists', this.body(...orderIds))).id;
  tryList = (...orderIds: string[]) => this.company.try('post', 'pick-lists', this.body(...orderIds));
  get = (id: string) => this.company.get<PickList>(`pick-lists/${id}`);
  waiting = () => this.company.get<WaitingOrder[]>(`pick-lists/waiting?warehouseId=${this.seller.warehouse}`);
  tryPick = (id: string, line: Pick<PickLine, 'id'> | undefined, add: string) =>
    this.company.try('post', `pick-lists/${id}/picks`, { lines: [{ lineId: line?.id, add }] });
  async pickAll(id: string) {
    const { lines } = await this.get(id);
    await this.company.send('post', `pick-lists/${id}/picks`, { lines: lines.map((line) => ({ lineId: line.id, add: line.quantity })) });
  }
  finish = (id: string, short: object[] = []) => this.company.try('post', `pick-lists/${id}/finish`, { short });
  /** The invoice that the page fills in for an order. */
  async invoiceBody(orderId: string) {
    const { lines, picking } = await this.getOrder(orderId);
    return this.seller.invoiceBody(
      this.customer,
      picking.ready.map(({ orderLineId, unitId, quantity, price, batchId }) => {
        const line = lines.find((l) => l.id === orderLineId);
        return { itemId: line?.itemId, unitId, quantity, price, discount: '0', free: line?.free, orderLineId, batchId };
      }),
      { orderId },
    );
  }
  async lose({ itemId, unitId }: Goods, quantity: string) {
    return this.company.try('post', 'adjustments', { date: TODAY, warehouseId: this.seller.warehouse, reason: 'lost', notes: null, lines: [{ itemId, unitId, quantity }] });
  }
  async where({ itemId }: Goods): Promise<Record<string, string>> {
    const { places } = await this.company.get<{ places: { quantity: string; waiting: string; shelves: { code: string; quantity: string }[] }[] }>(`stock/${itemId}`);
    const all = places.flatMap((p) => [...p.shelves.map((s) => [s.code, Number(s.quantity)] as const), ['waiting', Number(p.waiting)] as const, ['stock', Number(p.quantity)] as const]);
    const sum: Record<string, number> = {};
    for (const [key, quantity] of all) sum[key] = (sum[key] ?? 0) + quantity;
    return Object.fromEntries(Object.entries(sum).filter(([, quantity]) => quantity !== 0).map(([key, quantity]) => [key, String(quantity)]));
  }
  async agrees() {
    const { id, owner } = this.company;
    expect(
      await withTenant(id, { userId: owner.userId }, (tx) => recordsThatDiffer({ tx, tenantId: id, actor: { userId: owner.userId }, permissions: new Set() })),
    ).toBe(0);
  }
}

describe('picking', () => {
  let depot: Depot;
  beforeAll(async () => {
    depot = await Depot.create();
  });

  it('walks shelf by shelf, waits for the invoice, and changes stock only then', async () => {
    const soap = await depot.goods('Soap', '10');
    const tea = await depot.goods('Tea', '5');
    await depot.put(soap, 'B-1', '4');
    await depot.put(soap, 'A-2', '3');
    await depot.put(tea, 'A-1', '5');
    const first = await depot.order({ goods: soap, quantity: '6' });
    const second = await depot.order({ goods: tea, quantity: '2' }, { goods: soap, quantity: '3' });
    expect((await depot.waiting()).map(({ id, items, stock }) => ({ id, items, stock }))).toEqual([
      { id: first, items: 1, stock: 'all' }, { id: second, items: 2, stock: 'all' },
    ]);
    const id = await depot.list(first, second);
    const list = await depot.get(id);
    expect(list.number).toMatch(/^PL/);
    expect(list.lines.map((l) => [l.shelf, l.item, l.quantity, l.orderId === first ? 1 : 2])).toEqual([
      ['A-1', 'Tea', '2', 2], ['A-2', 'Soap', '3', 1], ['B-1', 'Soap', '3', 1], ['B-1', 'Soap', '1', 2], [null, 'Soap', '2', 2],
    ]);
    expect(await depot.waiting()).toEqual([]);
    expect(await depot.where(soap)).toEqual({ stock: '10', 'A-2': '3', 'B-1': '4' });
    // Nothing is ready, and the order cannot be sent past the picker.
    const order = await depot.getOrder(first);
    expect(order.picking).toMatchObject({ lists: [{ id, open: true }], ready: [] });
    const early = depot.seller.invoiceBody(depot.customer, [{ itemId: soap.itemId, unitId: soap.unitId, quantity: '6', price: '20', orderLineId: order.lines[0]?.id }], { orderId: first });
    expect(await depot.company.try('post', 'invoices', early)).toBe('being_picked');
    await depot.pickAll(id);
    expect(await depot.where(soap)).toEqual({ stock: '10', waiting: '9' });
    // What waits is not offered to be put away.
    await expect(depot.put(soap, 'A-1', '2')).rejects.toThrow('not_on_shelf');
    await depot.put(soap, 'A-1', '1');
    await depot.agrees();
    expect(await depot.finish(id)).toBe('ok');
    expect(await depot.get(id)).toMatchObject({ state: 'done' });
    await depot.company.send('post', 'invoices', await depot.invoiceBody(first));
    expect(await depot.where(soap)).toEqual({ stock: '4', waiting: '3', 'A-1': '1' });
    expect((await depot.get(id)).orders.map((o) => o.sent)).toEqual(expect.arrayContaining([true, false]));
    await depot.company.send('post', 'deliveries', { ...(({ date, partyId, warehouseId, orderId, lines }) => ({ date, partyId, warehouseId, orderId, lines }))((await depot.invoiceBody(second)) as unknown as { date: string; partyId: string; warehouseId: string; orderId: string; lines: object[] }), reason: 'Sent first', reference: null });
    expect(await depot.where(soap)).toEqual({ stock: '1', 'A-1': '1' });
    expect(await depot.get(id)).toMatchObject({ state: 'sent' });
    expect((await depot.getOrder(second)).state).toBe('done');
    await depot.agrees();
  });

  it('two people cannot both have the last piece', async () => {
    const last = await depot.goods('Last one', '1');
    await depot.put(last, 'A-1', '1');
    const orders = await Promise.all([1, 2, 3, 4].map(() => depot.order({ goods: last, quantity: '1' })));
    const made = await Promise.all(orders.map((id) => depot.tryList(id)));
    expect(made.toSorted()).toEqual(['nothing_to_pick', 'nothing_to_pick', 'nothing_to_pick', 'ok']);
    const open = (await depot.company.get<{ items: { id: string }[] }>('pick-lists?show=open')).items[0]?.id ?? '';
    const [line] = (await depot.get(open)).lines;
    const picks = await Promise.all([1, 2, 3, 4, 5].map(() => depot.tryPick(open, line, '1')));
    expect(picks.toSorted()).toEqual(['more_than_asked', 'more_than_asked', 'more_than_asked', 'more_than_asked', 'ok']);
    // Nobody else can sell, lose or move it either.
    expect(await depot.lose(last, '1')).toBe('kept_for_orders');
    expect(await depot.company.try('post', 'invoices', depot.seller.invoiceBody(depot.customer, [{ itemId: last.itemId, unitId: last.unitId, quantity: '1', price: '20' }]))).toBe('kept_for_orders');
    await depot.company.send('post', `pick-lists/${open}/cancel`);
    expect(await depot.where(last)).toEqual({ stock: '1' });
    expect(await depot.lose(last, '1')).toBe('ok');
    await depot.agrees();
  });

  it('a mistake goes back to its shelf', async () => {
    const jam = await depot.goods('Jam', '5');
    await depot.put(jam, 'A-1', '5');
    const id = await depot.list(await depot.order({ goods: jam, quantity: '3' }));
    const [line] = (await depot.get(id)).lines;
    expect(await depot.tryPick(id, line, '3')).toBe('ok');
    expect(await depot.tryPick(id, line, '-1')).toBe('ok');
    expect(await depot.where(jam)).toEqual({ stock: '5', waiting: '2', 'A-1': '3' });
    expect(await depot.tryPick(id, line, '-3')).toBe('more_than_asked');
    expect(await depot.tryPick(id, { id: crypto.randomUUID() }, '1')).toBe('stale_version');
    await depot.agrees();
  });

  it('missing goods need a reason, stay on the order, and are free for others', async () => {
    const rice = await depot.goods('Rice', '10');
    await depot.put(rice, 'A-1', '10');
    const order = await depot.order({ goods: rice, quantity: '8' });
    const id = await depot.list(order);
    const [line] = (await depot.get(id)).lines;
    expect(await depot.finish(id)).toBe('nothing_picked');
    await depot.tryPick(id, line, '5');
    expect(await depot.finish(id)).toBe('validation_failed');
    expect(await depot.finish(id, [{ lineId: line?.id, reason: 'damaged' }])).toBe('ok');
    expect(await depot.tryPick(id, line, '1')).toBe('picking_over');
    expect((await depot.getOrder(order)).picking).toMatchObject({
      ready: [{ quantity: '5' }], missing: [{ item: 'Rice', quantity: '3 PCS', reason: 'damaged' }], lists: [{ id, open: false }],
    });
    expect(await depot.lose(rice, '6')).toBe('kept_for_orders');
    expect(await depot.lose(rice, '3')).toBe('ok');
    await depot.company.send('post', 'invoices', await depot.invoiceBody(order));
    // The rest can be picked later.
    expect(await depot.getOrder(order)).toMatchObject({ state: 'part', lines: [{ pending: '3' }] });
    const next = await depot.get(await depot.list(order));
    expect(next.lines).toMatchObject([{ quantity: '2', shelf: 'A-1' }]);
    await depot.agrees();
  });

  it('looks again when goods were moved or arrived meanwhile', async () => {
    const oil = await depot.goods('Oil', '4');
    await depot.put(oil, 'A-1', '4');
    const id = await depot.list(await depot.order({ goods: oil, quantity: '6' }));
    const [line] = (await depot.get(id)).lines;
    await depot.tryPick(id, line, '1');
    await depot.put(oil, 'B-1', '3', null, 'A-1');
    expect(await depot.tryPick(id, line, '3')).toBe('not_on_shelf');
    await depot.seller.stock(oil, '1', '10');
    await depot.company.send('post', `pick-lists/${id}/plan-again`);
    expect((await depot.get(id)).lines.map((l) => [l.shelf, l.quantity, l.picked])).toEqual([['A-1', '1', '1'], ['B-1', '3', '0'], [null, '1', '0']]);
    await depot.agrees();
  });

  it('takes the batch that expires first, never an expired one, and ordinary sales leave it alone', async () => {
    const milk = await depot.goods('Milk', '0', { trackBatch: true, trackExpiry: true });
    const batch = (number: string, expiryDate: string) => ({ number, expiryDate, mrp: null });
    await depot.seller.stock(milk, '5', '10', batch('LATE', '2098-01-01'));
    await depot.seller.stock(milk, '5', '10', batch('SOON', '2097-01-01'));
    const order = await depot.order({ goods: milk, quantity: '6' });
    const id = await depot.list(order);
    expect((await depot.get(id)).lines.map((l) => [l.batch, l.quantity]).toSorted()).toEqual([['LATE', '1'], ['SOON', '5']]);
    // The sale asks for no batch, so it gets one that is free.
    await depot.seller.invoice(depot.customer, [{ itemId: milk.itemId, unitId: milk.unitId, quantity: '4', price: '20' }]);
    expect(await depot.company.try('post', 'invoices', depot.seller.invoiceBody(depot.customer, [{ itemId: milk.itemId, unitId: milk.unitId, quantity: '1', price: '20' }]))).toBe('not_enough_stock');
    await depot.pickAll(id);
    await depot.finish(id);
    await depot.company.send('post', 'invoices', await depot.invoiceBody(order));
    expect(await depot.where(milk)).toEqual({});
    await depot.agrees();
  });

  it('boxes that are not full are billed as pieces, and free goods stay free', async () => {
    const pen = await depot.goods('Pen', '20');
    const order = await depot.order({ goods: pen, quantity: '1', unit: 'boxId', price: '100' }, { goods: pen, quantity: '2', free: true });
    const id = await depot.list(order);
    const list = await depot.get(id);
    const [box, free] = [list.lines.find((l) => l.quantity === '12'), list.lines.find((l) => l.quantity === '2')];
    await depot.tryPick(id, box, '7');
    await depot.tryPick(id, free, '2');
    await depot.finish(id, [{ lineId: box?.id, reason: 'later' }]);
    expect((await depot.getOrder(order)).picking.ready).toEqual([
      expect.objectContaining({ unitId: pen.unitId, quantity: '7', price: '8.3333' }),
      expect.objectContaining({ unitId: pen.unitId, quantity: '2', price: '0' }),
    ]);
    const body = await depot.invoiceBody(order);
    const { id: invoiceId } = await depot.company.send<{ id: string }>('post', 'invoices', body);
    expect(await depot.company.get(`invoices/${invoiceId}`)).toMatchObject({ total: '58.00' });
    // Whole boxes stay boxes.
    await depot.seller.stock(pen, '24', '10');
    const whole = await depot.order({ goods: pen, quantity: '2', unit: 'boxId', price: '100' });
    const next = await depot.list(whole);
    await depot.pickAll(next);
    await depot.finish(next);
    expect((await depot.getOrder(whole)).picking.ready).toMatchObject([{ unitId: pen.boxId, quantity: '2', price: '100' }]);
    await depot.agrees();
  });

  it('picking, invoices, moves and new lists at the same time take turns', async () => {
    const goods = await Promise.all(['Cup', 'Lid', 'Mug'].map((name) => depot.goods(name, '60')));
    for (const each of goods) await depot.put(each, 'A-1', '40');
    const wants = goods.map((each) => ({ goods: each, quantity: '3' }));
    const orders = await Promise.all(Array.from({ length: 6 }, (_, i) => depot.order(...(i % 2 ? wants : wants.toReversed()))));
    const lists = await Promise.all(orders.slice(0, 4).map((id) => depot.list(id)));
    const done = lists.slice(0, 2);
    for (const id of done) {
      await depot.pickAll(id);
      await depot.finish(id);
    }
    const bodies = await Promise.all(orders.slice(0, 2).map((id) => depot.invoiceBody(id)));
    const results = await Promise.all([
      ...bodies.map((body) => depot.company.try('post', 'invoices', body)),
      ...lists.slice(2).map(async (id) => depot.company.try('post', `pick-lists/${id}/picks`, { lines: (await depot.get(id)).lines.map((l) => ({ lineId: l.id, add: l.quantity })) })),
      ...orders.slice(4).map((id) => depot.tryList(id)),
      ...goods.map((each) => depot.put(each, 'B-1', '5').then(() => 'ok')),
      ...lists.slice(2).map((id) => depot.company.try('post', `pick-lists/${id}/plan-again`)),
    ]);
    // Looking again gives new lines, so a picker who was slower has to load the page again.
    expect(results.filter((r) => r !== 'ok' && r !== 'stale_version')).toEqual([]);
    await depot.agrees();
  });

  it('closing or cancelling the order lets the goods go, but not while someone picks', async () => {
    const salt = await depot.goods('Salt', '5');
    const order = await depot.order({ goods: salt, quantity: '5' });
    const id = await depot.list(order);
    expect(await depot.company.try('post', `sales-orders/${order}/cancel`)).toBe('being_picked');
    await depot.pickAll(id);
    await depot.finish(id);
    await depot.company.send('post', `sales-orders/${order}/close`);
    expect(await depot.where(salt)).toEqual({ stock: '5' });
    expect(await depot.company.try('post', `pick-lists/${id}/cancel`)).toBe('picking_over');
    expect(await depot.tryList(order)).toBe('validation_failed');
    await depot.agrees();
  });

  it('works without shelves, and the picked goods are not counted as unsorted', async () => {
    const small = await Depot.create([]);
    const nut = await small.goods('Nut', '5');
    const id = await small.list(await small.order({ goods: nut, quantity: '2' }));
    expect((await small.get(id)).lines).toMatchObject([{ shelf: null, quantity: '2' }]);
    await small.pickAll(id);
    const count = (depotOf: Depot) => depotOf.company.send<{ lines: { expected: string }[] }>('post', 'counts', { date: TODAY, warehouseId: depotOf.seller.warehouse, groupId: null, notes: null });
    // Without shelves people count everything there is.
    expect((await count(small)).lines).toMatchObject([{ expected: '5' }]);
    await small.company.send('post', `warehouses/${small.seller.warehouse}/shelves`, { codes: ['A-1'] });
    expect((await count(small)).lines).toMatchObject([{ expected: '3' }]);
    await small.agrees();
  });

  it('people who only look cannot pick, and a warehouse clerk can', async () => {
    const { company } = depot;
    const seller = await addMember(company.owner, company.id, ['sales']);
    const clerk = await addMember(company.owner, company.id, ['warehouse']);
    const bolt = await depot.goods('Bolt', '1');
    const order = await depot.order({ goods: bolt, quantity: '1' });
    await seller.send('post', `/companies/${company.id}/pick-lists`, depot.body(order)).expect(403);
    const res = await clerk.send('post', `/companies/${company.id}/pick-lists`, depot.body(order)).expect(201);
    await seller.get(`/companies/${company.id}/pick-lists/${(res.body as { id: string }).id}`).expect(200);
  });

  it('companies from before get the number series when they pick first', async () => {
    const { id, owner } = depot.company;
    await asTenant(id, owner.userId, `UPDATE number_series SET is_default = false WHERE document_type = 'pick_list'`);
    const nail = await depot.goods('Nail', '3');
    const made = await Promise.all([1, 2, 3].map(async () => depot.tryList(await depot.order({ goods: nail, quantity: '1' }))));
    expect(made).toEqual(['ok', 'ok', 'ok']);
  });

  it('the database refuses to keep more than there is, whoever asks', async () => {
    const { id, owner } = depot.company;
    await expect(asTenant(id, owner.userId, `UPDATE pick_line SET kept = quantity, picked = quantity WHERE kept = 0 AND picked < quantity`)).rejects.toThrow(/RULE:/);
    await expect(asTenant(id, owner.userId, 'DELETE FROM pick_list')).rejects.toThrow(/permission denied/);
  });
});

describe('packing', () => {
  const asBuffer = (res: NodeJS.ReadableStream, done: (error: Error | null, body: Buffer) => void) => {
    const parts: Buffer[] = [];
    res.on('data', (part: Buffer) => parts.push(part));
    res.on('end', () => done(null, Buffer.concat(parts)));
  };

  it('boxes hold what was picked and no more, and have papers', async () => {
    const depot = await Depot.create();
    const soap = await depot.goods('Soap & <b>', '10', { sku: 'SOAP-1' });
    const order = await depot.order({ goods: soap, quantity: '10' });
    const id = await depot.list(order);
    const path = `pick-lists/${id}/orders/${order}`;
    const [line] = (await depot.get(id)).lines;
    const boxes = async (...quantities: string[]) => ({ boxes: quantities.map((quantity) => [{ lineId: line?.id, quantity }]), rowVersion: (await depot.get(id)).rowVersion });
    expect(await depot.company.try('put', `${path}/boxes`, await boxes('1'))).toBe('not_picked_yet');
    await depot.pickAll(id);
    await depot.finish(id);
    expect(await depot.company.try('get', `${path}/packing-slip`)).toBe('nothing_to_post');
    expect(await depot.company.try('put', `${path}/boxes`, await boxes('6', '5'))).toBe('more_than_picked');
    const wanted = await boxes('6', '4');
    expect(await Promise.all([1, 2].map(() => depot.company.try('put', `${path}/boxes`, wanted)))).toEqual(expect.arrayContaining(['ok', 'stale_version']));
    expect((await depot.get(id)).orders).toMatchObject([{ boxes: [[{ quantity: '6' }], [{ quantity: '4' }]] }]);
    expect(await depot.company.try('put', `${path}/boxes`, { boxes: [[{ lineId: crypto.randomUUID(), quantity: '1' }]], rowVersion: (await depot.get(id)).rowVersion })).toBe('validation_failed');
    const files = [`pick-lists/${id}/pdf?language=hi`, `${path}/packing-slip`, `${path}/box-labels?size=roll`, `items/${soap.itemId}/labels?copies=30`, `warehouses/${depot.seller.warehouse}/shelf-labels`];
    for (const file of files) {
      const res = await depot.company.owner.get(`/companies/${depot.company.id}/${file}`).buffer(true).parse(asBuffer as never).expect(200);
      expect((res.body as Buffer).subarray(0, 5).toString(), file).toBe('%PDF-');
    }
    const plain = await depot.goods('No code', '0');
    expect(await depot.company.try('get', `items/${plain.itemId}/labels`)).toBe('no_code');
  });

  it('labels escape what people typed, and change to a square code when bars would not fit', async () => {
    const html = await labelsHtml([{ title: '<script>', lines: ['a & b'], code: 'A-1' }], 'sheet');
    expect(html).not.toContain('<script>');
    expect(html).toContain('a &#38; b');
    expect(await barcodeSvg('8901234567890', 'roll')).toMatchObject({ square: false });
    expect(await barcodeSvg('8901234567890/BATCH-2027-01', 'roll')).toMatchObject({ square: true });
    expect(await barcodeSvg('गोदाम-1', 'sheet')).toMatchObject({ square: true });
  });
});

it('kept goods, shelves and stock always fit, whatever happens in whatever order', async () => {
  const n = fc.integer({ min: 1, max: 6 });
  const step = fc.record({ kind: fc.constantFrom('order', 'list', 'pick', 'back', 'finish', 'cancel', 'again', 'send', 'undo', 'lose', 'find', 'put' as const), n });
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 25, maxLength: 35 }), async (steps) => {
      const depot = await Depot.create(['A', 'B']);
      const goods = await depot.goods('Mixed', '15');
      const { company } = depot;
      const orders: string[] = [];
      const lists: string[] = [];
      const sent: string[] = [];
      const oneOf = (all: string[], i: number) => all[i % Math.max(all.length, 1)];
      const allowed = ['ok', 'not_on_shelf', 'kept_for_orders', 'more_than_asked', 'nothing_to_pick', 'nothing_picked', 'picking_over', 'being_picked', 'not_enough_stock', 'validation_failed', 'already_reversed'];
      for (const s of steps) {
        const [order, list, bill] = [oneOf(orders, s.n), oneOf(lists, s.n), oneOf(sent, s.n)];
        let result = 'ok';
        if (s.kind === 'order') orders.push(await depot.order({ goods, quantity: String(s.n) }));
        if (s.kind === 'find') await depot.seller.stock(goods, String(s.n), '10');
        if (s.kind === 'lose') result = await depot.lose(goods, String(s.n));
        if (s.kind === 'put') result = await company.try('post', `warehouses/${depot.seller.warehouse}/shelf-moves`, { lines: [{ itemId: goods.itemId, batchId: null, fromShelfId: null, toShelfId: depot.shelves[s.n % 2 ? 'A' : 'B'], quantity: String(s.n) }] });
        if (s.kind === 'list' && order) {
          const res = await company.owner.send('post', `/companies/${company.id}/pick-lists`, depot.body(order));
          if (res.status === 201) lists.push((res.body as { id: string }).id);
          else result = (res.body as { error: { code: string } }).error.code;
        }
        if (list && (s.kind === 'pick' || s.kind === 'back')) {
          const { lines } = await depot.get(list);
          result = await depot.tryPick(list, lines[s.n % lines.length], s.kind === 'pick' ? String(Math.ceil(s.n / 2)) : '-1');
        }
        if (list && s.kind === 'finish') result = await depot.finish(list, (await depot.get(list)).lines.map((l) => ({ lineId: l.id, reason: 'not_found' })));
        if (list && s.kind === 'cancel') result = await company.try('post', `pick-lists/${list}/cancel`);
        if (list && s.kind === 'again') result = await company.try('post', `pick-lists/${list}/plan-again`);
        if (order && s.kind === 'send') {
          const body = await depot.invoiceBody(order);
          if (body.lines.length > 0) sent.push((await company.send<{ id: string }>('post', 'invoices', body)).id);
        }
        if (bill && s.kind === 'undo') result = await company.try('post', `invoices/${bill}/cancel`, { date: TODAY, reason: 'Undo it' });
        expect(allowed, `${s.kind} ${s.n}`).toContain(result);
      }
      await depot.agrees();
    }),
    { numRuns: 5 },
  );
}, 60_000);
