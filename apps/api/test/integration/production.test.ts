import { decimal, type Need, type ProductionEntry, type ProductionOrder, type Recipe, todayInIndia, type Trace } from '@erp/shared';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { addMember, asTenant, Company, Seller } from '../helpers.ts';

const TODAY = todayInIndia();
type Goods = Awaited<ReturnType<Company['item']>>;
type Result = { id: string; number: string; status: string; approvalId: string };
const batch = (number: string) => ({ number, expiryDate: null, mrp: null });
const TRACKED = { trackBatch: true };

/** A company that makes things. */
class Maker {
  private constructor(readonly seller: Seller) {}
  get company() {
    return this.seller.company;
  }
  static async create(): Promise<Maker> {
    const maker = new Maker(await Seller.create('unregistered'));
    await maker.company.send('put', 'production-settings', { on: true, rowVersion: 0 });
    return maker;
  }
  goods = (name: string, quantity = '0', cost = '10', more: object = {}) => this.seller.goods(name, quantity, cost, more, null);
  line = (goods: Goods, quantity: string, more: object = {}) => ({ role: 'material', itemId: goods.itemId, unitId: goods.unitId, quantity, ...more });
  recipeBody = (goods: Goods, quantity: string, lines: object[], more: object = {}) => ({
    kind: 'make', name: `Recipe ${goods.itemId}`, itemId: goods.itemId, unitId: goods.unitId, quantity, workRate: null, notes: null, lines, ...more,
  });
  recipe = async (...args: Parameters<Maker['recipeBody']>) =>
    (await this.company.send<{ id: string }>('post', 'recipes', this.recipeBody(...args))).id;
  makeBody = (goods: Goods, recipeId: string, quantity: string, more: object = {}) => ({
    date: TODAY, warehouseId: this.seller.warehouse, recipeId, unitId: goods.unitId, quantity, notes: null, batch: null, batchId: null, used: null, gained: null, ...more,
  });
  make = (...args: Parameters<Maker['makeBody']>) => this.company.send<Result>('post', 'production-entries', this.makeBody(...args));
  tryMake = (...args: Parameters<Maker['makeBody']>) => this.company.try('post', 'production-entries', this.makeBody(...args));
  entry = (id: string) => this.company.get<ProductionEntry>(`production-entries/${id}`);
  cancel = (id: string, date = TODAY) => this.company.try('post', `production-entries/${id}/cancel`, { date, reason: 'Wrong' });
  orderBody = (goods: Goods, recipeId: string, quantity: string, more: object = {}) => ({
    date: TODAY, dueDate: null, warehouseId: this.seller.warehouse, recipeId, unitId: goods.unitId, quantity, notes: null, materials: null, ...more,
  });
  async order(goods: Goods, recipeId: string, quantity: string, more: object = {}, release = true): Promise<string> {
    const { id } = await this.company.send<Result>('post', 'production-orders', this.orderBody(goods, recipeId, quantity, more));
    if (release) await this.company.send('post', `production-orders/${id}/release`);
    return id;
  }
  get = (id: string, who = this.company.owner) => this.company.get<ProductionOrder>(`production-orders/${id}`, who);
  add = (id: string, body: object, who = this.company.owner) =>
    this.company.send<Result>('post', `production-orders/${id}/entries`, { date: TODAY, ...body }, who);
  tryAdd = (id: string, body: object) => this.company.try('post', `production-orders/${id}/entries`, { date: TODAY, ...body });
  use = (goods: Goods, quantity: string, batchId: string | null = null) => ({ itemId: goods.itemId, quantity, batchId });
  made = (quantity: string, number: string | null = null) => ({ quantity, batch: number && batch(number) });
  stockOf = (goods: Goods) => this.company.get<{ quantity: string; value: string; places: { batchId: string; batch: string; quantity: string }[] }>(`stock/${goods.itemId}`);
  async holds(goods: Goods): Promise<[string, string]> {
    const { quantity, value } = await this.stockOf(goods);
    return [quantity, value];
  }
  batchId = async (goods: Goods, number: string) =>
    (await this.company.get<{ batchId: string; itemId: string }[]>(`trace/batches?q=${number}`)).find((row) => row.itemId === goods.itemId)?.batchId ?? '';
  differ = () =>
    withTenant(this.company.id, { userId: this.company.owner.userId }, (tx) =>
      recordsThatDiffer({ tx, tenantId: this.company.id, actor: { userId: this.company.owner.userId }, permissions: new Set() }));
  balances = () => this.company.balances('2020-04-01', TODAY);
}

describe('switching it on', () => {
  it('stays hidden and refuses work until a company wants it', async () => {
    const seller = await Seller.create('unregistered');
    const { company } = seller;
    const oil = await company.item('Oil');
    const tin = await company.item('Tin');
    const body = { kind: 'make', name: 'Tin of oil', itemId: tin.itemId, unitId: tin.unitId, quantity: '1', workRate: null, notes: null, lines: [{ role: 'material', itemId: oil.itemId, unitId: oil.unitId, quantity: '1' }] };
    const parts = async () => ((await company.owner.get(`/companies/${company.id}`)).body as { parts: string[] }).parts;
    expect(await parts()).toEqual([]);
    expect(await company.try('post', 'recipes', body)).toBe('production_off');
    const before = (await company.get<{ type: string }[]>('number-series')).length;
    expect(await company.send('put', 'production-settings', { on: true, rowVersion: 0 })).toEqual({ on: true, rowVersion: 1 });
    expect(await parts()).toEqual(['production']);
    expect((await company.get<{ type: string }[]>('number-series')).length).toBe(before + 4);
    expect(await company.accounts()).toMatchObject({ work_in_progress: expect.any(String) as string, production_loss: expect.any(String) as string, production_recovered: expect.any(String) as string });
    expect(await company.try('post', 'recipes', body)).toBe('ok');

    const [recipe] = (await company.get<{ items: { id: string }[] }>('recipes')).items;
    const order = { date: TODAY, dueDate: null, warehouseId: seller.warehouse, recipeId: recipe?.id, unitId: tin.unitId, quantity: '1', notes: null, materials: null };
    const { id } = await company.send<Result>('post', 'production-orders', order);
    await company.send('post', `production-orders/${id}/release`);
    expect(await company.try('put', 'production-settings', { on: false, rowVersion: 1 })).toBe('production_open');
    await company.send('post', `production-orders/${id}/cancel`);
    expect(await company.try('put', 'production-settings', { on: false, rowVersion: 1 })).toBe('ok');
    // On again: the same series and accounts, not a second set.
    await company.send('put', 'production-settings', { on: true, rowVersion: 2 });
    expect((await company.get<{ type: string }[]>('number-series')).length).toBe(before + 4);
  });

  it('uses another account name when the company has that one', async () => {
    const { company } = await Seller.create('unregistered');
    await company.send('post', 'accounts', { name: 'Work in progress', category: 'current_asset', moneyKind: null });
    await company.send('put', 'production-settings', { on: true, rowVersion: 0 });
    const rows = await company.get<{ name: string; role: string | null }[]>('accounts');
    expect(rows.find((row) => row.role === 'work_in_progress')?.name).toBe('Work in progress 2');
  });
});

describe('recipes', () => {
  let maker: Maker, oil: Goods, tin: Goods, cap: Goods;
  beforeAll(async () => {
    maker = await Maker.create();
    [oil, tin, cap] = await Promise.all([maker.goods('Oil', '100'), maker.goods('Tin of oil'), maker.goods('Cap', '100', '1')]);
  });

  it('makes a new version when quantities change, and none for a new name', async () => {
    const id = await maker.recipe(tin, '1', [maker.line(oil, '2'), maker.line(cap, '1')], { name: 'Tin' });
    const get = (version = '') => maker.company.get<Recipe>(`recipes/${id}${version}`);
    const put = async (more: object, lines: object[]) =>
      maker.company.try('put', `recipes/${id}`, { ...maker.recipeBody(tin, '1', lines, { name: 'Tin' }), isActive: true, rowVersion: (await get()).rowVersion, ...more });
    expect(await put({ name: 'Tin, 1 litre' }, [maker.line(oil, '2.000'), maker.line(cap, '1')])).toBe('ok');
    expect(await get()).toMatchObject({ name: 'Tin, 1 litre', version: 1 });
    const draft = await maker.order(tin, id, '5', {}, false);
    expect(await put({}, [maker.line(oil, '3', { waste: '10' })])).toBe('ok');
    expect(await get()).toMatchObject({ version: 2, shown: 2, lines: [{ quantity: '3', waste: '10' }], versions: [{ number: 2 }, { number: 1 }] });
    expect(await get('?version=1')).toMatchObject({ version: 2, shown: 1, lines: [{ quantity: '2' }, { quantity: '1' }] });
    // The order that was there keeps the old one.
    expect(await maker.get(draft)).toMatchObject({ recipe: { version: 1 }, materials: [{ planned: '10' }, { planned: '5' }] });
    expect(await put({ rowVersion: 1 }, [maker.line(oil, '4')])).toBe('stale_version');
    expect(await put({ itemId: cap.itemId }, [maker.line(oil, '4')])).toBe('validation_failed');
    expect(await put({ isActive: false }, [maker.line(oil, '3', { waste: '10' })])).toBe('ok');
    expect(await maker.tryMake(tin, id, '1')).toBe('validation_failed');
  });

  it.each([
    ['nothing used', () => []],
    ['the item itself', () => [maker.line(tin, '1')]],
    ['an item twice', () => [maker.line(oil, '1'), maker.line(oil, '2')]],
    ['a part', () => [maker.line(oil, '1'), maker.line(cap, '1', { role: 'part', share: '100' })]],
    ['a by-product without a value', () => [maker.line(oil, '1'), maker.line(cap, '1', { role: 'byproduct' })]],
    ['only a by-product', () => [maker.line(cap, '1', { role: 'byproduct', rate: '1' })]],
    ['part of a piece', () => [maker.line(oil, '0.5')]],
  ])('refuses %s', async (_, lines) => {
    expect(await maker.company.try('post', 'recipes', maker.recipeBody(tin, '1', lines(), { name: 'Wrong' }))).toBe('validation_failed');
  });

  it('refuses shares that do not add up, a name that is taken, and another company\'s item', async () => {
    const apart = (a: string, b: string, name: string) =>
      maker.company.try('post', 'recipes', maker.recipeBody(tin, '1', [maker.line(oil, '1', { role: 'part', share: a }), maker.line(cap, '1', { role: 'part', share: b })], { kind: 'apart', name }));
    expect(await apart('60', '30', 'Apart')).toBe('validation_failed');
    expect(await apart('60', '40', 'Apart')).toBe('ok');
    expect(await apart('60', '40', 'APART')).toBe('name_taken');
    const other = await (await Seller.create('unregistered')).goods('Theirs', '0', '1', {}, null);
    expect(await maker.company.try('post', 'recipes', maker.recipeBody(tin, '1', [maker.line(other, '1')], { name: 'Theirs' }))).toBe('validation_failed');
  });

  it('keeps the unit of an item that is in a recipe', async () => {
    const item = await maker.company.get<object>(`items/${cap.itemId}`);
    expect(await maker.company.try('put', `items/${cap.itemId}`, { ...item, unitId: cap.boxId, packs: [] })).not.toBe('ok');
  });
});

describe('making goods in one step', () => {
  it('turns loose goods into packs at their cost, and back when it is cancelled', async () => {
    const maker = await Maker.create();
    const kg = (await maker.company.get<{ id: string; code: string }[]>('units')).find((unit) => unit.code === 'KG')?.id;
    const loose = { ...(await maker.goods('Loose tea', '0', '1', { unitId: kg, packs: [] })), unitId: kg ?? '' };
    await maker.seller.stock(loose, '100', '200');
    const pouch = await maker.goods('Pouch', '500', '1');
    const pack = await maker.goods('Half a kilo of tea');
    const id = await maker.recipe(pack, '1', [maker.line(loose, '0.5'), maker.line(pouch, '1', { waste: '1' })], { workRate: '0.25' });

    const need = await maker.company.get<Need>(`recipes/${id}/need?quantity=200&unitId=${pack.unitId}&warehouseId=${maker.seller.warehouse}`);
    expect(need.main).toMatchObject({ quantity: '200' });
    expect(need.lines).toMatchObject([{ quantity: '100', here: '100', short: '0' }, { quantity: '202', free: '500', short: '0' }]);
    expect((await maker.company.get<Need>(`recipes/${id}/need?quantity=250&unitId=${pack.unitId}&warehouseId=${maker.seller.warehouse}`)).lines[0]).toMatchObject({ quantity: '125', short: '25' });

    const { id: entryId, number } = await maker.make(pack, id, '200');
    expect(number).toMatch(/^PE/);
    expect(await maker.holds(pack)).toEqual(['200', '20252.00']);
    expect(await maker.holds(pouch)).toEqual(['298', '298.00']);
    expect(await maker.entry(entryId)).toMatchObject({ kind: 'make', state: 'posted', cost: { materials: '20202.00', work: '50.00', goods: '20252.00', byproducts: '0.00', loss: '0.00' } });
    const balances = await maker.balances();
    expect(balances['Work in progress']).toBeUndefined();
    expect(balances['Production cost recovered']).toBe('-50.00');
    // The stock card names the document.
    const { items } = await maker.company.get<{ items: { source: string; number: string }[] }>(`stock/${pack.itemId}/movements`);
    expect(items[0]).toMatchObject({ source: 'production', number });

    expect(await maker.tryMake(pack, id, '1')).toBe('not_enough_stock');
    expect(await maker.cancel(entryId)).toBe('ok');
    expect(await maker.cancel(entryId)).toBe('already_reversed');
    expect(await maker.holds(loose)).toEqual(['100', '20000.00']);
    expect(await maker.holds(pack)).toEqual(['0', '0.00']);
    expect(await maker.differ()).toBe(0);
  });

  it('takes other quantities and boxes, and gives by-products their set value', async () => {
    const maker = await Maker.create();
    const [seed, oil, cake] = [await maker.goods('Seed', '100', '10'), await maker.goods('Oil'), await maker.goods('Cake')];
    const id = await maker.recipe(oil, '12', [maker.line(seed, '30'), maker.line(cake, '20', { role: 'byproduct', rate: '3' })]);
    const { id: entryId } = await maker.make(oil, id, '1', { unitId: oil.boxId, used: [maker.use(seed, '33')], gained: [{ itemId: cake.itemId, quantity: '19', batch: null }] });
    expect(await maker.holds(seed)).toEqual(['67', '670.00']);
    expect(await maker.holds(cake)).toEqual(['19', '57.00']);
    expect(await maker.holds(oil)).toEqual(['12', '273.00']);
    expect((await maker.entry(entryId)).lines.map((line) => line.role)).toEqual(['material', 'byproduct', 'product']);
    // By-products cannot be worth more than what went in.
    expect(await maker.tryMake(oil, id, '1', { used: [maker.use(seed, '1')] , gained: [{ itemId: cake.itemId, quantity: '4', batch: null }] })).toBe('byproducts_too_high');
    expect(await maker.tryMake(oil, id, '1', { gained: [{ itemId: seed.itemId, quantity: '4', batch: null }] })).toBe('validation_failed');
    expect(await maker.tryMake(oil, id, '1', { used: [maker.use(oil, '1')] })).toBe('validation_failed');
    expect(await maker.tryMake(oil, id, '1', { used: [maker.use(cake, '1')] })).toBe('validation_failed');
    expect(await maker.differ()).toBe(0);
  });

  it('takes goods apart and shares the cost to the last paisa', async () => {
    const maker = await Maker.create();
    const [set, cup, plate, spoon] = [await maker.goods('Set', '3', '33.34'), await maker.goods('Cup'), await maker.goods('Plate'), await maker.goods('Spoon')];
    const part = (goods: Goods, quantity: string, share: string) => maker.line(goods, quantity, { role: 'part', share });
    const id = await maker.recipe(set, '1', [part(cup, '6', '33.33'), part(plate, '6', '33.33'), part(spoon, '1', '33.34')], { kind: 'apart' });
    await maker.make(set, id, '1');
    expect([await maker.holds(cup), await maker.holds(plate), await maker.holds(spoon)]).toEqual([['6', '11.11'], ['6', '11.11'], ['1', '11.12']]);
    // The spoon was missing, so the others carry its cost.
    await maker.make(set, id, '1', { gained: [{ itemId: cup.itemId, quantity: '6', batch: null }, { itemId: plate.itemId, quantity: '6', batch: null }] });
    expect([await maker.holds(cup), await maker.holds(plate), await maker.holds(set)]).toEqual([['12', '27.78'], ['12', '27.78'], ['1', '33.34']]);
    expect(await maker.differ()).toBe(0);
  });

  it('takes the batches that expire first, and asks for the batch it makes', async () => {
    const maker = await Maker.create();
    const milk = await maker.goods('Milk', '0', '1', { trackBatch: true, trackExpiry: true });
    const curd = await maker.goods('Curd', '0', '1', TRACKED);
    await maker.seller.stock(milk, '5', '10', { number: 'LATE', expiryDate: '2098-01-01', mrp: null });
    await maker.seller.stock(milk, '5', '10', { number: 'SOON', expiryDate: '2097-01-01', mrp: null });
    const id = await maker.recipe(curd, '1', [maker.line(milk, '1')]);
    expect(await maker.tryMake(curd, id, '7')).toBe('validation_failed');
    const { id: entryId } = await maker.make(curd, id, '7', { batch: batch('C1') });
    expect((await maker.entry(entryId)).lines).toMatchObject([
      { role: 'material', batch: 'SOON', quantity: '5' }, { role: 'material', batch: 'LATE', quantity: '2' }, { role: 'product', batch: 'C1', quantity: '7', value: '70.00' },
    ]);
  });
});

describe('production orders', () => {
  let maker: Maker, oil: Goods, tin: Goods, recipeId: string;
  beforeAll(async () => {
    maker = await Maker.create();
    oil = await maker.goods('Oil', '1000', '10');
    tin = await maker.goods('Tin');
    recipeId = await maker.recipe(tin, '1', [maker.line(oil, '2')]);
  });

  it('goes from draft to closed, and shares the cost over the parts', async () => {
    const id = await maker.order(tin, recipeId, '30', { dueDate: '2099-01-01' }, false);
    const draft = await maker.get(id);
    expect(draft).toMatchObject({ state: 'draft', number: expect.stringMatching(/^MO/) as string, quantity: '30', made: '0', materials: [{ planned: '60', used: '0', left: '60', short: '0' }] });
    const promised = async () => (await maker.company.get<{ items: { itemId: string; promised: string }[] }>('stock')).items.find((row) => row.itemId === oil.itemId)?.promised;
    expect(await promised()).toBe('0');
    expect(await maker.tryAdd(id, { used: [maker.use(oil, '1')] })).toBe('production_stage');
    // A draft can be changed; its materials too.
    const change = (rowVersion: number) => maker.company.try('put', `production-orders/${id}`, {
      ...maker.orderBody(tin, recipeId, '10', { materials: [{ itemId: oil.itemId, unitId: oil.unitId, quantity: '21' }] }), rowVersion,
    });
    expect(await change(draft.rowVersion)).toBe('ok');
    expect(await change(draft.rowVersion)).toBe('stale_version');
    await maker.company.send('post', `production-orders/${id}/release`);
    expect(await promised()).toBe('21');
    expect(await change(3)).toBe('production_stage');
    expect(await maker.tryAdd(id, { made: maker.made('1') })).toBe('production_no_materials');

    // Half of the materials, then goods: these carry their part of the whole cost, as far as it is there.
    await maker.add(id, { used: [maker.use(oil, '12')] });
    expect(await promised()).toBe('9');
    expect(await maker.get(id)).toMatchObject({ state: 'started', cost: { materials: '120.00', inWork: '120.00', perUnit: null } });
    expect((await maker.balances())['Work in progress']).toBe('120.00');
    expect(await maker.company.try('post', `production-orders/${id}/cancel`)).toBe('production_stage');
    await maker.add(id, { made: maker.made('4') });
    expect(await maker.get(id)).toMatchObject({ made: '4', cost: { goods: '84.00', inWork: '36.00', perUnit: '21.00' } });
    // The rest, with one that was used and came back.
    const { id: third } = await maker.add(id, { used: [maker.use(oil, '9')] });
    expect(await maker.tryAdd(id, { returned: [maker.use(oil, '22')] })).toBe('more_than_used');
    expect(await maker.tryAdd(id, { used: [maker.use(oil, '1')], returned: [maker.use(oil, '1')] })).toBe('validation_failed');
    await maker.add(id, { returned: [maker.use(oil, '1')] });
    const last = await maker.add(id, { made: maker.made('6'), close: true });
    expect(last.status).toBe('posted');
    const closed = await maker.get(id);
    expect(closed).toMatchObject({ state: 'closed', made: '10', cost: { materials: '200.00', goods: '200.00', loss: '0.00', inWork: '0.00', perUnit: '20.00' } });
    expect(closed.entries).toHaveLength(5);
    expect(await maker.tryAdd(id, { used: [maker.use(oil, '1')] })).toBe('production_stage');
    expect(await promised()).toBe('0');
    expect((await maker.balances())['Work in progress']).toBeUndefined();

    // Entries go back from the last one.
    expect(await maker.cancel(third)).toBe('has_later_documents');
    for (const entry of closed.entries.reverse()) expect(await maker.cancel(entry.id)).toBe('ok');
    expect(await maker.get(id)).toMatchObject({ state: 'released', made: '0', cost: { materials: '0.00', inWork: '0.00' } });
    expect(await maker.company.try('post', `production-orders/${id}/cancel`)).toBe('ok');
    expect(await maker.holds(oil)).toEqual(['1000', '10000.00']);
    expect(await maker.differ()).toBe(0);
  });

  it('writes off spoiled goods, and everything when nothing was made', async () => {
    const some = await maker.order(tin, recipeId, '10');
    await maker.add(some, { used: [maker.use(oil, '20')], made: maker.made('8'), lost: '2', close: true });
    expect(await maker.get(some)).toMatchObject({ state: 'closed', cost: { goods: '160.00', loss: '40.00' } });
    const none = await maker.order(tin, recipeId, '5');
    await maker.add(none, { used: [maker.use(oil, '10')] });
    await maker.add(none, { close: true });
    expect(await maker.get(none)).toMatchObject({ state: 'closed', made: '0', cost: { loss: '100.00', inWork: '0.00' } });
    expect((await maker.balances())['Production loss']).toBe('140.00');
    expect(await maker.differ()).toBe(0);
  });

  it('puts own work and by-products into the cost', async () => {
    const husk = await maker.goods('Husk');
    const flour = await maker.goods('Flour');
    const id = await maker.recipe(flour, '1', [maker.line(oil, '1'), maker.line(husk, '1', { role: 'byproduct', rate: '2' })], { workRate: '1.5' });
    const order = await maker.order(flour, id, '10');
    await maker.add(order, { used: [maker.use(oil, '10')], made: maker.made('5'), byproducts: [{ itemId: husk.itemId, quantity: '5', batch: null }] });
    // (100 materials + 15 work - 20 husk) / 10
    expect(await maker.get(order)).toMatchObject({ cost: { goods: '47.50', byproducts: '10.00', work: '7.50', inWork: '50.00' }, byproducts: [{ planned: '10', made: '5' }] });
    await maker.add(order, { made: maker.made('5'), byproducts: [{ itemId: husk.itemId, quantity: '5', batch: null }], close: true });
    expect(await maker.get(order)).toMatchObject({ cost: { goods: '95.00', inWork: '0.00', perUnit: '9.50' } });
    expect(await maker.tryAdd(order, { used: [maker.use(husk, '1')] })).toBe('production_stage');
  });

  it('shows what is short next to other promises', async () => {
    const rare = await maker.goods('Rare', '10', '5');
    const thing = await maker.goods('Thing');
    const id = await maker.recipe(thing, '1', [maker.line(rare, '1')]);
    const first = await maker.order(thing, id, '8');
    const second = await maker.order(thing, id, '8', {}, false);
    expect((await maker.get(first)).materials).toMatchObject([{ here: '10', free: '10', short: '0' }]);
    expect((await maker.get(second)).materials).toMatchObject([{ here: '10', free: '2', short: '6' }]);
    // A customer's order sees it too.
    const free = await maker.company.get<{ available: string }>(`sale-price?itemId=${rare.itemId}&warehouseId=${maker.seller.warehouse}`);
    expect(free.available).toBe('2');
  });

  it('refuses days that do not fit', async () => {
    const id = await maker.order(tin, recipeId, '1', { date: '2026-04-02' });
    expect(await maker.tryAdd(id, { date: '2026-04-01', used: [maker.use(oil, '1')] })).toBe('validation_failed');
    await maker.add(id, { used: [maker.use(oil, '2')] });
    expect(await maker.tryAdd(id, { date: '2026-04-02', made: maker.made('1') })).toBe('validation_failed');
    expect(await maker.tryAdd(id, {})).toBe('validation_failed');
    expect(await maker.company.try('post', 'production-orders', maker.orderBody(tin, recipeId, '1', { dueDate: '2020-01-01' }))).toBe('validation_failed');
  });
});

describe('who may do what', () => {
  it('lets the warehouse work, but not change recipes or see costs', async () => {
    const maker = await Maker.create();
    const [oil, tin] = [await maker.goods('Oil', '100'), await maker.goods('Tin')];
    const recipeId = await maker.recipe(tin, '1', [maker.line(oil, '1')], { workRate: '7' });
    const [store, accountant, sales] = await Promise.all([
      addMember(maker.company.owner, maker.company.id, ['warehouse']), addMember(maker.company.owner, maker.company.id, ['accountant']), addMember(maker.company.owner, maker.company.id, ['sales']),
    ]);
    const { company } = maker;
    expect(await company.try('post', 'production-entries', maker.makeBody(tin, recipeId, '1'), store)).toBe('ok');
    expect(await company.try('post', 'recipes', maker.recipeBody(oil, '1', [maker.line(tin, '1')]), store)).toBe('forbidden');
    expect((await company.get<Recipe>(`recipes/${recipeId}`, store)).workRate).toBeNull();
    const [row] = (await company.get<{ items: { id: string; total: string | null }[] }>('production-entries', store)).items;
    expect(row?.total).toBeNull();
    const entry = await company.get<ProductionEntry>(`production-entries/${row?.id}`, store);
    expect([entry.cost, ...entry.lines.map((line) => line.value)]).toEqual([null, null, null]);
    const id = await maker.order(tin, recipeId, '5');
    expect((await maker.get(id, store)).cost).toBeNull();
    expect((await maker.get(id, accountant)).cost).not.toBeNull();
    expect(await company.try('post', `production-orders/${id}/entries`, { date: TODAY, used: [maker.use(oil, '1')] }, accountant)).toBe('forbidden');
    expect(await company.try('get', 'production-orders', undefined, sales)).toBe('forbidden');
    expect(await company.try('put', 'production-settings', { on: false, rowVersion: 1 }, store)).toBe('forbidden');
  });

  it('asks a second person about a large loss', async () => {
    const maker = await Maker.create();
    const { company } = maker;
    const manager = await addMember(company.owner, company.id, ['manager']);
    const [oil, tin] = [await maker.goods('Oil', '0'), await maker.goods('Tin')];
    await maker.seller.stock(oil, '4', '10');
    await company.send('put', 'approval-limits', { trigger: 'stock_adjustment', enabled: true, threshold: '20', rowVersion: 0 });
    const recipeId = await maker.recipe(tin, '1', [maker.line(oil, '1')]);
    // Small enough: posted at once.
    const small = await maker.order(tin, recipeId, '1');
    expect((await maker.add(small, { used: [maker.use(oil, '1')], close: true })).status).toBe('posted');
    const id = await maker.order(tin, recipeId, '1');
    await maker.add(id, { used: [maker.use(oil, '3')] });
    const waiting = await maker.add(id, { close: true });
    expect(waiting.status).toBe('waiting');
    expect((await maker.get(id)).state).toBe('started');
    await company.send('post', `approvals/${waiting.approvalId}/decision`, { decision: 'approve', note: null }, manager);
    expect(await maker.get(id)).toMatchObject({ state: 'closed', cost: { loss: '30.00' } });
  });
});

describe('following a batch', () => {
  let maker: Maker, milk: Goods, curd: Goods, sweet: Goods, buyers: string[];
  const get = async (goods: Goods, number: string, who = maker.company.owner) => maker.company.get<Trace>(`trace/batches/${await maker.batchId(goods, number)}`, who);
  const names = (rows: { name: string; quantity: string }[] | null) => rows?.map((row) => [row.name, row.quantity]);
  beforeAll(async () => {
    maker = await Maker.create();
    [milk, curd, sweet] = [await maker.goods('Milk', '0', '1', TRACKED), await maker.goods('Curd', '0', '1', TRACKED), await maker.goods('Sweet', '0', '1', TRACKED)];
    const supplier = await maker.company.party('Dairy', 'supplier', { phone: '9800000001' });
    for (const number of ['M1', 'M2', 'M3']) {
      await maker.company.send('post', 'bills', {
        date: TODAY, partyId: supplier, supplierNumber: number, billDate: TODAY, dueDate: TODAY, warehouseId: maker.seller.warehouse, notes: null,
        lines: [{ kind: 'goods', itemId: milk.itemId, unitId: milk.unitId, quantity: '10', price: '5', batch: batch(number) }], cgst: '0', sgst: '0', total: '50',
      });
    }
    const [m1, m2, m3] = [await maker.batchId(milk, 'M1'), await maker.batchId(milk, 'M2'), await maker.batchId(milk, 'M3')];
    const curdRecipe = await maker.recipe(curd, '1', [maker.line(milk, '1')]);
    const sweetRecipe = await maker.recipe(sweet, '1', [maker.line(curd, '1')]);
    // M1 and M2 go into C1; M3 was opened and brought back.
    const order = await maker.order(curd, curdRecipe, '12');
    await maker.add(order, { used: [maker.use(milk, '6', m1), maker.use(milk, '6', m2), maker.use(milk, '2', m3)] });
    await maker.add(order, { returned: [maker.use(milk, '2', m3)], made: maker.made('12', 'C1'), close: true });
    await maker.make(curd, curdRecipe, '3', { batch: batch('C2'), used: [maker.use(milk, '3', m3)] });
    await maker.make(sweet, sweetRecipe, '4', { batch: batch('S1'), used: [maker.use(curd, '4', await maker.batchId(curd, 'C1'))] });
    const undone = await maker.make(sweet, sweetRecipe, '1', { batch: batch('S9'), used: [maker.use(curd, '1', await maker.batchId(curd, 'C1'))] });
    await maker.cancel(undone.id);

    buyers = await Promise.all(['Asha', 'Bela', 'Chand', 'Dev'].map((name) => maker.seller.customer(name, { phone: '9800000002' })));
    const sell = async (buyer: number, goods: Goods, number: string, quantity: string) =>
      maker.seller.invoice(buyers[buyer] ?? '', [{ itemId: goods.itemId, unitId: goods.unitId, quantity, price: '20', batchId: await maker.batchId(goods, number) }]);
    await sell(0, milk, 'M1', '1');
    await sell(1, curd, 'C1', '3');
    const { id } = await sell(1, curd, 'C1', '2');
    await sell(2, sweet, 'S1', '2');
    await sell(3, curd, 'C2', '1');
    const cancelled = await sell(3, sweet, 'S1', '1');
    await maker.company.send('post', `invoices/${cancelled.id}/cancel`, { date: TODAY, reason: 'Wrong' });
    const { lines } = await maker.company.get<{ lines: { id: string }[] }>(`invoices/${id}`);
    await maker.seller.note(id, 'return', [{ lineId: lines[0]?.id, quantity: '1' }]);
  }, 60_000);

  it('lists every customer of a bad material batch in one report, and nobody else', async () => {
    const bad = await get(milk, 'M1');
    expect(names(bad.customers)).toEqual([['Asha', '1'], ['Bela', '4'], ['Chand', '2']]);
    expect(bad.customers?.[1]).toMatchObject({ phone: '9800000002', item: 'Curd', number: 'C1', returned: '1' });
    expect(bad.customers?.[1]?.documents).toHaveLength(2);
    expect(bad.wentInto.map((row) => [row.number, row.quantity]).sort()).toEqual([['C1', '12'], ['S1', '4']]);
    expect(bad.inStock.map((row) => [row.number, row.quantity]).sort()).toEqual([['C1', '4'], ['M1', '3'], ['S1', '2']]);
    // What came back unused does not count.
    expect(names((await get(milk, 'M3')).customers)).toEqual([['Dev', '1']]);
  });

  it('goes back to the materials and their supplier', async () => {
    const made = await get(sweet, 'S1');
    expect(made.madeFrom.map((row) => [row.number, row.quantity]).sort()).toEqual([['C1', '4'], ['M1', '6'], ['M2', '6']]);
    expect(names(made.suppliers)).toEqual([['Dairy', '10'], ['Dairy', '10']]);
    expect(names(made.customers)).toEqual([['Chand', '2']]);
  });

  it('comes as a file, and hides parties from those who may not see them', async () => {
    const store = await addMember(maker.company.owner, maker.company.id, ['warehouse']);
    const seen = await get(milk, 'M1', store);
    const permitted = ((await store.get(`/companies/${maker.company.id}`)).body as { permissions: string[] }).permissions;
    expect(seen.customers === null).toBe(!permitted.includes('customers.view'));
    expect(seen.suppliers === null).toBe(!permitted.includes('suppliers.view'));
    const file = await maker.company.owner.get(`/companies/${maker.company.id}/trace/batches/${await maker.batchId(milk, 'M1')}/export`);
    expect([file.status, file.headers['content-disposition']]).toEqual([200, expect.stringContaining('batch-M1-')]);
    expect(await maker.company.try('get', `trace/batches/${await maker.batchId(milk, 'M1')}/export`, undefined, store)).toBe('forbidden');
  });
});

describe('what must always hold', () => {
  it('work in progress equals the open orders, whatever happens and is undone', async () => {
    const maker = await Maker.create();
    const materials = [await maker.goods('One', '100000', '3.33'), await maker.goods('Two', '100000', '0.07')];
    const extra = await maker.goods('Extra');
    const tin = await maker.goods('Tin');
    const recipeId = await maker.recipe(
      tin, '7', [...materials.map((goods, index) => maker.line(goods, String(index + 2))), maker.line(extra, '1', { role: 'byproduct', rate: '0.01' })], { workRate: '0.13' },
    );
    const step = fc.record({
      kind: fc.constantFrom('use', 'use', 'make', 'make', 'back', 'close', 'cancel', 'cancel'),
      which: fc.nat(1), quantity: fc.integer({ min: 1, max: 9 }), lost: fc.nat(3),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(fc.array(step, { minLength: 2, maxLength: 7 }), { minLength: 2, maxLength: 2 }), async (plans) => {
        const orders = await Promise.all(plans.map(() => maker.order(tin, recipeId, '20')));
        // Both orders at the same time, on the same items.
        await Promise.all(orders.map(async (id, index) => {
          for (const { kind, which, quantity, lost } of plans[index] ?? []) {
            const goods = materials[which] ?? tin;
            const n = String(quantity);
            if (kind === 'cancel') {
              const last = (await maker.get(id)).entries.filter((entry) => entry.state === 'posted').at(-1);
              if (last) expect(await maker.cancel(last.id)).toBe('ok');
              continue;
            }
            const result = await maker.tryAdd(id, {
              use: { used: [maker.use(goods, n)] },
              make: { made: maker.made(n), byproducts: which ? [{ itemId: extra.itemId, quantity: '1', batch: null }] : [] },
              back: { returned: [maker.use(goods, n)] },
              close: { close: true, made: which ? maker.made(n) : null, lost: lost ? String(lost) : null },
            }[kind]);
            // Nothing but these rules may stop it, and never a crash or a deadlock.
            expect(['ok', 'production_stage', 'more_than_used', 'production_no_materials', 'byproducts_too_high']).toContain(result);
          }
        }));
        const open = await Promise.all(orders.map((id) => maker.get(id)));
        for (const order of open) if (order.state !== 'started') expect(order.cost?.inWork).toBe('0.00');
        const { count } = (await asTenant<{ count: string }>(maker.company.id, null,
          `SELECT count(*) FROM (SELECT (SELECT coalesce(sum(debit - credit), 0) FROM journal_line l JOIN account_role r ON r.account_id = l.account_id AND r.role = 'work_in_progress') AS ledger,
            (SELECT coalesce(sum(material_value + work_value - goods_value - byproduct_value - loss_value), 0) FROM production_entry WHERE NOT is_cancelled) AS work) x WHERE ledger <> work`))[0] ?? { count: '' };
        expect(count).toBe('0');
        expect(await maker.differ()).toBe(0);
      }),
      { numRuns: 8 },
    );
  }, 90_000);

  it('50 people make different things from the same materials at once', async () => {
    const maker = await Maker.create();
    const shared = [await maker.goods('Sugar', '80', '1'), await maker.goods('Box', '1000', '1')];
    const products = await Promise.all(Array.from({ length: 10 }, (_, i) => maker.goods(`Sweet ${i}`)));
    const recipes = await Promise.all(products.map((goods, i) => {
      const lines = shared.map((material, index) => maker.line(material, index === 0 ? '2' : '1'));
      return maker.recipe(goods, '1', i % 2 ? lines.reverse() : lines);
    }));
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => maker.tryMake(products[i % 10] ?? shared[0]!, recipes[i % 10] ?? '', '1')));
    expect(results.filter((r) => r === 'ok')).toHaveLength(40);
    expect(results.filter((r) => r === 'not_enough_stock')).toHaveLength(10);
    expect(await maker.holds(shared[0]!)).toEqual(['0', '0.00']);
    const numbers = await asTenant<{ sequence: number }>(maker.company.id, null, `SELECT number AS sequence FROM document_number WHERE document_type = 'production_entry' ORDER BY 1`);
    expect(numbers.map((row) => Number(row.sequence))).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(await maker.differ()).toBe(0);
  }, 60_000);

  it('one order handles two people at once', async () => {
    const maker = await Maker.create();
    const [oil, tin] = [await maker.goods('Oil', '100'), await maker.goods('Tin')];
    const id = await maker.order(tin, await maker.recipe(tin, '1', [maker.line(oil, '1')]), '10');
    const results = await Promise.all(Array.from({ length: 6 }, () => maker.tryAdd(id, { used: [maker.use(oil, '5')], close: true })));
    expect(results.sort()).toEqual(['ok', ...Array<string>(5).fill('production_stage')]);
    expect(await maker.holds(oil)).toEqual(['95', '950.00']);
  });

  it('the database itself refuses to change what is posted', async () => {
    const maker = await Maker.create();
    const [oil, tin] = [await maker.goods('Oil', '100'), await maker.goods('Tin')];
    const recipeId = await maker.recipe(tin, '1', [maker.line(oil, '1')]);
    const id = await maker.order(tin, recipeId, '10');
    await maker.add(id, { used: [maker.use(oil, '5')] });
    const run = (sql: string) => asTenant(maker.company.id, maker.company.owner.userId, sql).then(() => 'ok', () => 'refused');
    expect(await run('UPDATE production_entry SET material_value = 1')).toBe('refused');
    expect(await run('UPDATE production_entry_line SET quantity = 1')).toBe('refused');
    expect(await run('DELETE FROM production_entry')).toBe('refused');
    expect(await run('UPDATE recipe_line SET quantity = 9')).toBe('refused');
    expect(await run('UPDATE production_order SET quantity = 99')).toBe('refused');
    expect(await run('DELETE FROM production_order_line')).toBe('refused');
    expect(await run(`UPDATE production_order SET status = 'cancelled'`)).toBe('refused');
    expect(await run(`UPDATE production_order SET status = 'closed'`)).toBe('refused');
    expect(decimal((await maker.get(id)).cost?.inWork ?? '0').toFixed()).toBe('50');
  });
});
