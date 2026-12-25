import { financialYearOf, todayInIndia } from '@erp/shared';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { addMember, asTenant, Company } from '../helpers.ts';

const today = todayInIndia();
const START = `${financialYearOf(today)}-04-01`;
interface Row {
  itemId: string;
  batchId: string | null;
  shelfId: string | null;
  shelf: string | null;
  quantity: string;
  suggestedId: string | null;
}
interface Count {
  id: string;
  byShelf: boolean;
  lines: { lineNo: number; shelf: string | null; item: string; expected: string }[];
}
type Goods = Awaited<ReturnType<Company['item']>>;

class Godown {
  readonly shelves: Record<string, string> = {};
  private constructor(
    readonly company: Company,
    readonly warehouse: string,
    readonly supplier: string,
  ) {}
  static async create(codes: string[]): Promise<Godown> {
    const company = await Company.create();
    const made = new Godown(company, await company.warehouse(), await company.party('Bharat Mills', 'supplier'));
    await company.send('post', `warehouses/${made.warehouse}/shelves`, { codes });
    await made.readShelves();
    return made;
  }
  list = () => this.company.get<{ id: string; code: string; goods: number; isActive: boolean; rowVersion: number }[]>(`warehouses/${this.warehouse}/shelves`);
  async readShelves() {
    for (const { id, code } of await this.list()) this.shelves[code] = id;
  }
  receive = ({ itemId, unitId }: Goods, quantity: string, batch: string | null = null) =>
    this.company.send<{ id: string }>('post', 'goods-receipts', {
      date: today, partyId: this.supplier, warehouseId: this.warehouse, orderId: null, reference: null, notes: null,
      lines: [{ orderLineId: null, itemId, unitId, quantity, price: '10', batch: batch ? { number: batch, expiryDate: null, mrp: null } : null }],
    });
  adjustment = (reason: string, { itemId, unitId }: Goods, quantity: string) => ({
    date: today, warehouseId: this.warehouse, reason, notes: null, lines: [{ itemId, unitId, quantity }],
  });
  adjust = (reason: string, goods: Goods, quantity: string) =>
    this.company.send<{ id: string }>('post', 'adjustments', this.adjustment(reason, goods, quantity));
  move = (goods: Goods, from: string | null, to: string | null, quantity: string, batchId: string | null = null) => ({
    lines: [{
      itemId: goods.itemId, batchId, quantity,
      fromShelfId: from && (this.shelves[from] ?? null), toShelfId: to && (this.shelves[to] ?? null),
    }],
  });
  get moves() {
    return `warehouses/${this.warehouse}/shelf-moves`;
  }
  put = (...args: Parameters<Godown['move']>) => this.company.send('post', this.moves, this.move(...args));
  tryPut = (...args: Parameters<Godown['move']>) => this.company.try('post', this.moves, this.move(...args));
  rows = async (query = '') => (await this.company.get<{ items: Row[] }>(`warehouses/${this.warehouse}/shelf-stock?${query}`)).items;
  /** Quantity by place, such as `{ 'A-1': '5', unsorted: '3' }`. */
  async where({ itemId }: Goods): Promise<Record<string, string>> {
    return Object.fromEntries((await this.rows()).filter((row) => row.itemId === itemId).map((row) => [row.shelf ?? 'unsorted', row.quantity]));
  }
  async agrees() {
    const { id, owner } = this.company;
    expect(
      await withTenant(id, { userId: owner.userId }, (tx) =>
        recordsThatDiffer({ tx, tenantId: id, actor: { userId: owner.userId }, permissions: new Set() })),
    ).toBe(0);
  }
}

describe('shelves in a warehouse', () => {
  let godown: Godown;
  beforeAll(async () => {
    godown = await Godown.create(['A-1', 'A-2', 'B-1']);
  });

  it('goods arrive unsorted, and go on a shelf without any entry in the accounts', async () => {
    const soap = await godown.company.item('Soap');
    await godown.receive(soap, '10');
    expect(await godown.where(soap)).toEqual({ unsorted: '10' });
    const before = await godown.company.balances(START, today);
    await godown.put(soap, null, 'A-1', '6');
    await godown.put(soap, 'A-1', 'B-1', '2.5');
    expect(await godown.where(soap)).toEqual({ unsorted: '4', 'A-1': '3.5', 'B-1': '2.5' });
    expect(await godown.company.balances(START, today)).toEqual(before);
    // The next goods should go where most of them are.
    const [loose] = await godown.rows(`place=unsorted&q=Soap`);
    expect(loose).toMatchObject({ quantity: '4', suggestedId: godown.shelves['A-1'] });
    expect(await godown.rows(`place=${godown.shelves['B-1']}`)).toMatchObject([{ quantity: '2.5' }]);
    expect(await godown.rows('q=b-1')).toHaveLength(1);
    const card = await godown.company.get<{ places: { shelves: object[] }[] }>(`stock/${soap.itemId}`);
    expect(card.places[0]?.shelves).toEqual([{ code: 'A-1', quantity: '3.5' }, { code: 'B-1', quantity: '2.5' }]);
    await godown.agrees();
  });

  it('nobody can take more off a shelf than is on it, or shelve more than there is', async () => {
    const tea = await godown.company.item('Tea');
    await godown.receive(tea, '5');
    await godown.put(tea, null, 'A-1', '3');
    expect(await godown.tryPut(tea, 'A-1', 'A-2', '4')).toBe('not_on_shelf');
    expect(await godown.tryPut(tea, null, 'A-2', '3')).toBe('not_on_shelf');
    expect(await godown.tryPut(tea, 'A-2', null, '1')).toBe('not_on_shelf');
    expect(await godown.where(tea)).toEqual({ unsorted: '2', 'A-1': '3' });
    const results = await Promise.all(Array.from({ length: 10 }, () => godown.tryPut(tea, null, 'B-1', '1')));
    expect(results.filter((r) => r === 'ok')).toHaveLength(2);
  });

  it('moves and stock changes at the same time take turns', async () => {
    const jam = await godown.company.item('Jam');
    await godown.receive(jam, '40');
    await godown.put(jam, null, 'A-1', '20');
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        i % 3 === 0 ? godown.company.try('post', 'adjustments', godown.adjustment('lost', jam, '5')) : godown.tryPut(jam, i % 3 === 1 ? 'A-1' : null, i % 3 === 1 ? 'A-2' : 'B-1', '3')),
    );
    expect(results.filter((r) => r !== 'ok' && r !== 'not_on_shelf')).toEqual([]);
    const rows = Object.values(await godown.where(jam)).map(Number);
    expect(rows.reduce((a, b) => a + b, 0)).toBe(20);
    expect(Math.min(...rows)).toBeGreaterThan(0);
    await godown.agrees();
  });

  it('goods that leave come from the unsorted ones first, then from the shelves by name', async () => {
    const rice = await godown.company.item('Rice');
    await godown.receive(rice, '10');
    await godown.put(rice, null, 'B-1', '4');
    await godown.put(rice, null, 'A-2', '4');
    await godown.adjust('lost', rice, '1');
    expect(await godown.where(rice)).toEqual({ unsorted: '1', 'A-2': '4', 'B-1': '4' });
    const lost = await godown.adjust('lost', rice, '6');
    expect(await godown.where(rice)).toEqual({ 'B-1': '3' });
    const { items } = await godown.company.get<{ items: { source: string; shelf: string; quantity: string; number: string | null }[] }>(`${godown.moves}?`);
    expect(items.slice(0, 2)).toMatchObject([
      { source: 'stock_adjustment', shelf: 'B-1', quantity: '-1' },
      { source: 'stock_adjustment', shelf: 'A-2', quantity: '-4' },
    ]);
    expect(items[0]?.number).toBeTruthy();
    // What comes back has to be put away again.
    await godown.company.send('post', `adjustments/${lost.id}/cancel`, { date: today, reason: 'Found' });
    expect(await godown.where(rice)).toEqual({ unsorted: '6', 'B-1': '3' });
    await godown.agrees();
  });

  it('a transfer takes goods off the shelves here and they arrive unsorted there', async () => {
    const oil = await godown.company.item('Oil');
    const other = await godown.company.warehouse('Second godown');
    await godown.receive(oil, '8');
    await godown.put(oil, null, 'A-1', '8');
    await godown.company.send('post', 'transfers', {
      date: today, fromWarehouseId: godown.warehouse, toWarehouseId: other, received: true, notes: null,
      lines: [{ itemId: oil.itemId, unitId: oil.unitId, quantity: '3' }],
    });
    expect(await godown.where(oil)).toEqual({ 'A-1': '5' });
    const there = await godown.company.get<{ items: Row[] }>(`warehouses/${other}/shelf-stock?q=Oil`);
    expect(there.items).toMatchObject([{ shelf: null, quantity: '3' }]);
    // A shelf of one warehouse is no place for goods of another.
    expect(
      await godown.company.try('post', `warehouses/${other}/shelf-moves`, godown.move(oil, null, 'A-1', '1')),
    ).toBe('validation_failed');
    await godown.agrees();
  });

  it('batches stay apart on a shelf', async () => {
    const milk = await godown.company.item('Milk', { trackBatch: true });
    await godown.receive(milk, '5', 'M1');
    await godown.receive(milk, '5', 'M2');
    const [first] = await godown.rows('q=Milk');
    await godown.put(milk, null, 'A-1', '5', first?.batchId);
    expect(await godown.tryPut(milk, null, 'A-1', '1', first?.batchId)).toBe('not_on_shelf');
    expect((await godown.rows('q=Milk')).map((row) => [row.shelf, row.quantity])).toEqual(expect.arrayContaining([['A-1', '5'], [null, '5']]));
    const soap = await godown.company.item('Other soap');
    expect(await godown.tryPut(soap, null, 'A-1', '1', first?.batchId)).toBe('validation_failed');
  });

  it('a shelf is switched off only when empty, and names are used once', async () => {
    const salt = await godown.company.item('Salt');
    await godown.company.send('post', `warehouses/${godown.warehouse}/shelves`, { codes: ['z-9', 'A-1'] });
    await godown.readShelves();
    expect((await godown.list()).map((shelf) => shelf.code)).toEqual(['A-1', 'A-2', 'B-1', 'Z-9']);
    await godown.receive(salt, '1');
    await godown.put(salt, null, 'Z-9', '1');
    const path = `shelves/${godown.shelves['Z-9']}`;
    expect(await godown.company.try('put', path, { code: 'Z-9', isActive: false, rowVersion: 1 })).toBe('shelf_not_empty');
    expect(await godown.company.try('put', path, { code: 'A-1', isActive: true, rowVersion: 1 })).toBe('name_taken');
    await godown.put(salt, 'Z-9', null, '1');
    await godown.company.send('put', path, { code: 'Z-9', isActive: false, rowVersion: 1 });
    expect(await godown.company.try('put', path, { code: 'Z-9', isActive: true, rowVersion: 1 })).toBe('stale_version');
    expect(await godown.tryPut(salt, null, 'Z-9', '1')).toBe('shelf_off');
  });

  it('people who only look cannot move goods or add shelves', async () => {
    const { company, warehouse } = godown;
    const seller = await addMember(company.owner, company.id, ['sales']);
    const clerk = await addMember(company.owner, company.id, ['warehouse']);
    const at = (path: string) => `/companies/${company.id}/warehouses/${warehouse}/${path}`;
    const salt = await company.item('Rock salt');
    await godown.receive(salt, '1');
    await seller.send('post', at('shelf-moves'), godown.move(salt, null, 'A-1', '1')).expect(403);
    await clerk.send('post', at('shelf-moves'), godown.move(salt, null, 'A-1', '1')).expect(201);
    await clerk.send('post', at('shelves'), { codes: ['C-1'] }).expect(403);
  });

  it('the database keeps shelf movements, and the app cannot write the totals itself', async () => {
    const { id, owner } = godown.company;
    await expect(asTenant(id, owner.userId, 'UPDATE shelf_movement SET quantity = 1')).rejects.toThrow(/permission denied/);
    await expect(asTenant(id, owner.userId, 'DELETE FROM shelf_movement')).rejects.toThrow(/permission denied/);
    await expect(asTenant(id, owner.userId, 'UPDATE shelf_position SET quantity = 1')).rejects.toThrow(/permission denied/);
  });
});

describe('counting by shelf', () => {
  const start = (godown: Godown, place: string | null = null) =>
    godown.company.send<Count>('post', 'counts', { date: today, warehouseId: godown.warehouse, groupId: null, place, notes: null });
  const finish = async (godown: Godown, count: Count, counted: string[]) => {
    await godown.company.send('put', `counts/${count.id}`, { lines: counted.map((value, index) => ({ lineNo: index + 1, counted: value })) });
    return godown.company.send<{ status: string; number: string | null }>('post', `counts/${count.id}/post`);
  };

  it('corrects each shelf, and posts only the change of the whole', async () => {
    const godown = await Godown.create(['A-1', 'A-2']);
    const soap = await godown.company.item('Soap');
    await godown.receive(soap, '20');
    await godown.put(soap, null, 'A-1', '8');
    await godown.put(soap, null, 'A-2', '8');
    const count = await start(godown);
    expect(count.byShelf).toBe(true);
    expect(count.lines.map((line) => [line.shelf, line.expected])).toEqual([[null, '4'], ['A-1', '8'], ['A-2', '8']]);
    // While they count, someone puts two more on A-1. That stays.
    await godown.put(soap, null, 'A-1', '2');
    await finish(godown, count, ['4', '5', '12']);
    expect(await godown.where(soap)).toEqual({ unsorted: '2', 'A-1': '7', 'A-2': '12' });
    expect(await godown.company.balances(START, today)).toMatchObject({ Inventory: '210.00', 'Stock gain': '-10.00' });
    await godown.agrees();
  });

  it('goods on the wrong shelf change no stock', async () => {
    const godown = await Godown.create(['A-1', 'A-2']);
    const soap = await godown.company.item('Soap');
    await godown.receive(soap, '10');
    await godown.put(soap, null, 'A-1', '5');
    await godown.put(soap, null, 'A-2', '5');
    expect(await finish(godown, await start(godown), ['3', '7'])).toMatchObject({ status: 'posted', number: null });
    expect(await godown.where(soap)).toEqual({ 'A-1': '3', 'A-2': '7' });
    await godown.agrees();
  });

  it('one shelf can be counted alone, and goods sold meanwhile do no harm', async () => {
    const godown = await Godown.create(['A-1', 'A-2']);
    const soap = await godown.company.item('Soap');
    await godown.receive(soap, '10');
    await godown.put(soap, null, 'A-1', '6');
    const count = await start(godown, godown.shelves['A-1']);
    expect(count.lines).toMatchObject([{ shelf: 'A-1', expected: '6' }]);
    await godown.adjust('lost', soap, '9');
    expect(await godown.where(soap)).toEqual({ 'A-1': '1' });
    await finish(godown, count, ['5']);
    expect(await godown.where(soap)).toEqual({});
    expect(await godown.company.try('post', 'counts', { date: today, warehouseId: godown.warehouse, groupId: null, place: 'unsorted', notes: null })).toBe('nothing_to_post');
    await godown.agrees();
  });
});

it('shelves always fit the stock, whatever happens in whatever order', async () => {
  const codes = ['A', 'B', 'C'];
  const place = fc.constantFrom(null, ...codes);
  const step = fc.oneof(
    fc.record({ kind: fc.constant('in' as const), quantity: fc.integer({ min: 1, max: 20 }) }),
    fc.record({ kind: fc.constant('out' as const), quantity: fc.integer({ min: 1, max: 20 }) }),
    fc.record({ kind: fc.constant('undo' as const), quantity: fc.nat() }),
    fc.record({ kind: fc.constant('move' as const), quantity: fc.integer({ min: 1, max: 15 }), from: place, to: place }),
  );
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 8, maxLength: 20 }), async (steps) => {
      const godown = await Godown.create(codes);
      const goods = await godown.company.item('Mixed');
      const made: string[] = [];
      for (const s of steps) {
        if (s.kind === 'move') {
          if (s.from !== s.to) expect(['ok', 'not_on_shelf']).toContain(await godown.tryPut(goods, s.from, s.to, String(s.quantity)));
        } else if (s.kind === 'undo') {
          const id = made.splice(s.quantity % Math.max(made.length, 1), 1)[0];
          if (id) expect(['ok', 'not_enough_stock']).toContain(await godown.company.try('post', `adjustments/${id}/cancel`, { date: today, reason: 'Undo' }));
        } else {
          const body = godown.adjustment(s.kind === 'in' ? 'found' : 'lost', goods, String(s.quantity));
          const res = await godown.company.owner.send('post', `/companies/${godown.company.id}/adjustments`, body);
          if (res.status === 201) made.push((res.body as { id: string }).id);
          else expect(res.body).toMatchObject({ error: { code: 'not_enough_stock' } });
        }
      }
      await godown.agrees();
      const rows = Object.values(await godown.where(goods)).map(Number);
      const { quantity } = await godown.company.get<{ quantity: string }>(`stock/${goods.itemId}`);
      expect(rows.reduce((a, b) => a + b, 0)).toBe(Number(quantity));
    }),
    { numRuns: 8 },
  );
}, 60_000);

describe('the least a warehouse should hold', () => {
  it('suggests goods another warehouse can spare, and what to buy', async () => {
    const godown = await Godown.create(['A-1']);
    const { company, warehouse } = godown;
    const shop = await company.warehouse('Shop');
    const third = await company.warehouse('Third');
    const soap = await company.item('Soap');
    const level = (warehouseId: string, minimum: string, fillTo: string) =>
      company.send('put', `stock/${soap.itemId}/warehouse-level`, { warehouseId, rule: { minimum, fillTo } });
    const low = () => company.get<object[]>('low-in-warehouses');
    await godown.receive(soap, '30');
    await level(warehouse, '5', '10');
    await level(shop, '10', '20');
    expect(await low()).toMatchObject([
      { warehouse: 'Shop', inStock: '0', needed: '20', from: { warehouseId: warehouse, quantity: '20' }, toBuy: '0' },
    ]);
    // Together they need more than the first can spare and keep its own five.
    await level(third, '1', '10');
    expect(await low()).toMatchObject([
      { warehouse: 'Shop', from: { quantity: '20' }, toBuy: '0' },
      { warehouse: 'Third', from: { quantity: '5' }, toBuy: '5' },
    ]);
    // Goods on the way count.
    await company.send('post', 'transfers', {
      date: today, fromWarehouseId: warehouse, toWarehouseId: shop, received: false, notes: null,
      lines: [{ itemId: soap.itemId, unitId: soap.unitId, quantity: '12' }],
    });
    expect(await low()).toMatchObject([{ warehouse: 'Third' }]);
    // So does what a supplier still has to bring there, until the order is cancelled.
    const order = await company.send<{ id: string }>('post', 'purchase-orders', {
      date: today, partyId: godown.supplier, warehouseId: third, expectedDate: null, notes: null,
      lines: [{ itemId: soap.itemId, unitId: soap.unitId, quantity: '4', price: '10', discount: '0' }],
    });
    expect(await low()).toEqual([]);
    await company.send('post', `purchase-orders/${order.id}/cancel`);
    expect(await low()).toMatchObject([{ warehouse: 'Third', onTheWay: '0' }]);
    await company.send('put', `stock/${soap.itemId}/warehouse-level`, { warehouseId: third, rule: null });
    expect(await low()).toEqual([]);
    expect(await company.try('put', `stock/${soap.itemId}/warehouse-level`, { warehouseId: shop, rule: { minimum: '5', fillTo: '4' } })).toBe('validation_failed');
  });
});
