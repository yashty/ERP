import { financialYearOf, Money, todayInIndia } from '@erp/shared';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { runImport } from '../../src/modules/masters/index.ts';
import { makeExcel, upload } from '../excel-helpers.ts';
import { addMember, asTenant, Company, ownerDb } from '../helpers.ts';

const today = todayInIndia();
const START = `${financialYearOf(today)}-04-01`;
type Result = { status: string; id: string; approvalId?: string; number?: string };
interface Card {
  quantity: string;
  value: string | null;
  averageCost: string | null;
  places: { warehouse: string; batchId: string | null; number: string | null; quantity: string }[];
}

class Shop {
  private constructor(
    readonly company: Company,
    readonly supplier: string,
    readonly warehouse: string,
  ) {}
  static async create(): Promise<Shop> {
    const company = await Company.create();
    return new Shop(company, await company.party('Bharat Mills', 'supplier'), await company.warehouse());
  }
  receipt(lines: object[], more: object = {}) {
    return {
      date: today, partyId: this.supplier, warehouseId: this.warehouse, orderId: null, reference: null, notes: null,
      lines: lines.map((line) => ({ orderLineId: null, batch: null, price: null, ...line })), ...more,
    };
  }
  receive = (lines: object[], more: object = {}) =>
    this.company.send<{ id: string; number: string }>('post', 'goods-receipts', this.receipt(lines, more));
  adjustment = (reason: string, lines: object[], more: object = {}) => ({
    date: today, warehouseId: this.warehouse, reason, notes: null, lines, ...more,
  });
  adjust = (reason: string, lines: object[], more: object = {}) =>
    this.company.send<Result>('post', 'adjustments', this.adjustment(reason, lines, more));
  card = (itemId: string) => this.company.get<Card>(`stock/${itemId}`);
  balances = () => this.company.balances(START, today);
  /** Stock, dues and the ledger must agree after everything we do. */
  async agrees() {
    const { id, owner } = this.company;
    const count = await withTenant(id, { userId: owner.userId }, (tx) =>
      recordsThatDiffer({ tx, tenantId: id, actor: { userId: owner.userId }, permissions: new Set() }),
    );
    expect(count).toBe(0);
  }
}

describe('stock at average cost', () => {
  let shop: Shop;
  let soap: Awaited<ReturnType<Company['item']>>;
  beforeAll(async () => {
    shop = await Shop.create();
    soap = await shop.company.item('Soap');
  });

  it('two receipts give one average, in pieces or boxes', async () => {
    const { itemId, unitId, boxId } = soap;
    await shop.receive([{ itemId, unitId, quantity: '16', price: '6.25' }]);
    await shop.receive([{ itemId, unitId: boxId, quantity: '2', price: '195' }]);
    expect(await shop.card(itemId)).toMatchObject({ quantity: '40', value: '490.00', averageCost: '12.25' });
    expect(await shop.balances()).toMatchObject({ Inventory: '490.00', 'Goods received, not billed': '-490.00' });
  });

  it('goods leave at the average, and the last piece takes every paisa', async () => {
    const { itemId, unitId } = soap;
    const lost = await shop.adjust('lost', [{ itemId, unitId, quantity: '3' }]);
    expect((await shop.card(itemId)).value).toBe('453.25');
    await shop.company.send('post', `adjustments/${lost.id}/cancel`, { date: today, reason: 'Found again' });
    expect(await shop.card(itemId)).toMatchObject({ quantity: '40', value: '490.00' });
    expect(await shop.company.try('post', `adjustments/${lost.id}/cancel`, { date: today, reason: 'Again' })).toBe('already_reversed');
    await shop.adjust('sample', [{ itemId, unitId, quantity: '40' }]);
    expect(await shop.card(itemId)).toMatchObject({ quantity: '0', value: '0.00', averageCost: '12.25' });
    await shop.adjust('found', [{ itemId, unitId, quantity: '1' }]);
    expect((await shop.card(itemId)).value).toBe('12.25');
    expect(await shop.balances()).toMatchObject({ 'Sales promotion': '490.00', 'Stock gain': '-12.25' });
    await shop.agrees();
  });

  it('refuses stock below zero and says what is there', async () => {
    const { itemId, unitId } = soap;
    const res = await shop.company.owner.send('post', `/companies/${shop.company.id}/adjustments`,
      shop.adjustment('lost', [{ itemId, unitId, quantity: '2' }]));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'not_enough_stock', fields: [{ path: 'Soap', message: '1 PCS' }] } });
  });

  it('twenty people taking the last pieces at once cannot take more than there is', async () => {
    const { itemId, unitId } = await shop.company.item('Rush');
    await shop.receive([{ itemId, unitId, quantity: '7', price: '3' }]);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => shop.company.try('post', 'adjustments', shop.adjustment('lost', [{ itemId, unitId, quantity: '1' }]))),
    );
    expect(results.filter((r) => r === 'ok')).toHaveLength(7);
    expect(new Set(results)).toEqual(new Set(['ok', 'not_enough_stock']));
    expect(await shop.card(itemId)).toMatchObject({ quantity: '0', value: '0.00' });
  });

  it('two documents that touch the same items in another order do not block each other for ever', async () => {
    const [a, b] = [await shop.company.item('Left'), await shop.company.item('Right')];
    const lines = [a, b].map(({ itemId, unitId }) => ({ itemId, unitId, quantity: '1', price: '1' }));
    await Promise.all(Array.from({ length: 12 }, (_, i) => shop.receive(i % 2 ? lines : lines.toReversed())));
    expect((await shop.card(a.itemId)).quantity).toBe('12');
  });

  it('a backdated issue may not take goods that came later', async () => {
    const company = shop.company;
    const { itemId, unitId } = await company.item('Late');
    const before = `${today.slice(0, 8)}01`;
    if (before === today) return;
    await shop.receive([{ itemId, unitId, quantity: '5', price: '1' }]);
    expect(await company.try('post', 'adjustments', shop.adjustment('lost', [{ itemId, unitId, quantity: '1' }], { date: before }))).toBe(
      'not_enough_stock_then',
    );
  });

  it('with stock below zero allowed, the next receipt corrects the cost', async () => {
    const other = await Shop.create();
    const { itemId, unitId } = await other.company.item('Ghee');
    await other.company.send('put', 'stock-settings', { allowNegativeStock: true, rowVersion: 1 });
    await other.receive([{ itemId, unitId, quantity: '10', price: '100' }]);
    await other.adjust('lost', [{ itemId, unitId, quantity: '15' }]);
    expect(await other.card(itemId)).toMatchObject({ quantity: '-5', value: '-500.00' });
    // Five were already gone at 100, and cost 120. The five left are worth 120 each.
    await other.receive([{ itemId, unitId, quantity: '10', price: '120' }]);
    expect(await other.card(itemId)).toMatchObject({ quantity: '5', value: '600.00' });
    expect(await other.balances()).toMatchObject({ 'Purchase price difference': '100.00', 'Stock written off': '1500.00' });
    await other.agrees();
  });

  it('the database keeps stock movements as they are', async () => {
    const { id, owner } = shop.company;
    await expect(asTenant(id, owner.userId, 'UPDATE stock_movement SET quantity = 1')).rejects.toThrow(/permission denied/);
    await expect(asTenant(id, owner.userId, 'DELETE FROM stock_movement')).rejects.toThrow(/permission denied/);
    await expect(asTenant(id, owner.userId, 'UPDATE item_cost SET value = 1')).rejects.toThrow(/permission denied/);
    await expect(asTenant(id, owner.userId, 'UPDATE goods_receipt SET total = 1')).rejects.toThrow(/permission denied|immutable|cannot/i);
    expect((await ownerDb.query('SELECT 1')).rowCount).toBe(1);
  });

  it('any mix of receipts, losses and cancellations keeps stock and ledger equal', async () => {
    const other = await Shop.create();
    await other.company.send('put', 'stock-settings', { allowNegativeStock: true, rowVersion: 1 });
    let n = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            kind: fc.constantFrom('receive', 'lose', 'cancel'),
            quantity: fc.integer({ min: 1, max: 30 }),
            price: fc.integer({ min: 1, max: 99_999 }),
            pick: fc.nat(),
          }),
          { minLength: 3, maxLength: 9 },
        ),
        async (steps) => {
          const { itemId, unitId } = await other.company.item(`Thing ${n++}`);
          const undo: string[] = [];
          for (const { kind, quantity, price, pick } of steps) {
            const line = { itemId, unitId, quantity: String(quantity) };
            if (kind === 'receive') {
              const { id } = await other.receive([{ ...line, price: (price / 1000).toFixed(3) }]);
              undo.push(`goods-receipts/${id}/cancel`);
            } else if (kind === 'lose') undo.push(`adjustments/${(await other.adjust('lost', [line])).id}/cancel`);
            else {
              const [path] = undo.splice(pick % (undo.length || 1), 1);
              if (path) await other.company.send('post', path, { date: today, reason: 'Undo it' });
            }
          }
          const card = await other.card(itemId);
          const [value, quantity] = [Money.of(card.value ?? ''), Number(card.quantity)];
          if (quantity === 0) expect(value.isZero()).toBe(true);
          if (quantity > 0) expect(value.compare(Money.ZERO)).toBeGreaterThanOrEqual(0);
          await other.agrees();
        },
      ),
      { numRuns: 12 },
    );
  });
});

describe('batches, transfers and counts', () => {
  let shop: Shop;
  let company: Company;
  let drug: Awaited<ReturnType<Company['item']>>;
  let shelf: string;
  const batch = (number: string, expiryDate: string) => ({ number, expiryDate, mrp: '20' });
  beforeAll(async () => {
    shop = await Shop.create();
    company = shop.company;
    drug = await company.item('Syrup', { trackBatch: true, trackExpiry: true });
    shelf = await company.warehouse('Shop shelf');
    const { itemId, unitId } = drug;
    const line = { itemId, unitId, quantity: '10', price: '8' };
    expect(await company.try('post', 'goods-receipts', shop.receipt([line]))).toBe('validation_failed');
    await shop.receive([
      { ...line, batch: batch('OLD', '2020-01-31') },
      { ...line, batch: batch('LATER', '2098-01-31') },
      { ...line, batch: batch('SOON', '2097-01-31') },
    ]);
  });
  const held = async () => Object.fromEntries((await shop.card(drug.itemId)).places.map((p) => [`${p.warehouse} ${p.number}`, p.quantity]));

  it('takes the batch that expires first, and never an expired one', async () => {
    const { itemId, unitId } = drug;
    await shop.adjust('sample', [{ itemId, unitId, quantity: '12' }]);
    expect(await held()).toEqual({ 'Main Godown OLD': '10', 'Main Godown LATER': '8' });
    expect(await company.try('post', 'adjustments', shop.adjustment('sample', [{ itemId, unitId, quantity: '9' }]))).toBe('not_enough_stock');
    const old = (await shop.card(itemId)).places.find((p) => p.number === 'OLD');
    await shop.adjust('expired', [{ itemId, unitId, quantity: '4', batchId: old?.batchId }]);
    expect((await company.get<{ batch: string; quantity: string }[]>('stock/expiring?days=30')).map((e) => [e.batch, e.quantity])).toEqual([['OLD', '6']]);
  });

  it('refuses a known batch number with another expiry date', async () => {
    const { itemId, unitId } = drug;
    const body = shop.receipt([{ itemId, unitId, quantity: '1', price: '8', batch: batch('LATER', '2098-02-28') }]);
    expect(await company.try('post', 'goods-receipts', body)).toBe('validation_failed');
  });

  it('goods on the way are nobody else\'s, and arrive at the same value', async () => {
    const { itemId, unitId } = drug;
    const before = await shop.card(itemId);
    const body = { date: today, fromWarehouseId: shop.warehouse, toWarehouseId: shelf, received: false, notes: null, lines: [{ itemId, unitId, quantity: '3' }] };
    const { id } = await company.send<Result>('post', 'transfers', body);
    expect(await held()).toMatchObject({ 'On the way (system) LATER': '3', 'Main Godown LATER': '5' });
    expect(JSON.stringify(await company.get('warehouses'))).not.toContain('On the way');
    await company.send('post', `transfers/${id}/receive`, { date: today });
    expect(await held()).toMatchObject({ 'Shop shelf LATER': '3' });
    expect((await shop.card(itemId)).value).toBe(before.value);
    expect(await company.try('post', `transfers/${id}/receive`, { date: today })).toBe('nothing_to_post');
    expect(await company.try('post', `transfers/${id}/cancel`, { date: today, reason: 'Too late' })).toBe('has_later_documents');
    const second = await company.send<Result>('post', 'transfers', body);
    await company.send('post', `transfers/${second.id}/cancel`, { date: today, reason: 'Van broke down' });
    expect(await held()).toMatchObject({ 'Main Godown LATER': '5' });
    expect((await company.get<{ state: string; lines: unknown[] }>(`transfers/${id}`)).state).toBe('received');
    await shop.agrees();
  });

  it('a count posts only the difference, even when goods moved while counting', async () => {
    const { itemId, unitId } = await company.item('Rope');
    await shop.receive([{ itemId, unitId, quantity: '20', price: '5' }]);
    const count = await company.send<{ id: string; lines: { lineNo: number; item: string; expected: string }[] }>('post', 'counts', {
      date: today, warehouseId: shop.warehouse, groupId: null, notes: null,
    });
    const rope = count.lines.find((line) => line.item === 'Rope');
    expect(rope?.expected).toBe('20');
    await company.send('put', `counts/${count.id}`, { lines: [{ lineNo: rope?.lineNo, counted: '18' }] });
    await shop.adjust('lost', [{ itemId, unitId, quantity: '5' }]);
    const keeper = await addMember(company.owner, company.id, ['warehouse']);
    // The storekeeper counts, but someone else must accept the difference.
    const waiting = await company.send<Result>('post', `counts/${count.id}/post`, undefined, keeper);
    expect(waiting.status).toBe('waiting');
    await company.send('post', `approvals/${waiting.approvalId}/decision`, { decision: 'approve', note: null });
    expect((await shop.card(itemId)).quantity).toBe('13');
    expect(await company.try('post', `counts/${count.id}/post`)).toBe('already_decided');
    const [row] = (await company.get<{ items: { name: string }[] }>('stock?q=rope', keeper)).items;
    expect(row).toMatchObject({ quantity: '13', value: null });
  });

  it('a large write-off waits for a second person', async () => {
    const { itemId, unitId } = await company.item('Copper wire');
    await shop.receive([{ itemId, unitId, quantity: '10', price: '900' }]);
    await addMember(company.owner, company.id, ['manager']);
    expect((await shop.adjust('damaged', [{ itemId, unitId, quantity: '5' }])).status).toBe('posted');
    expect((await shop.adjust('damaged', [{ itemId, unitId, quantity: '5' }], { date: today })).status).toBe('posted');
    await shop.receive([{ itemId, unitId, quantity: '10', price: '900' }]);
    expect((await shop.adjust('damaged', [{ itemId, unitId, quantity: '6' }])).status).toBe('waiting');
    expect((await shop.card(itemId)).quantity).toBe('10');
  });
});

describe('opening stock', () => {
  it('comes in from Excel, once, and shows in the opening balances', async () => {
    const shop = await Shop.create();
    const { company } = shop;
    const { itemId } = await company.item('Rice', { sku: 'R1' });
    const file = await makeExcel([['Item', 'Godown', 'Qty', 'Rate'], ['r1', '', 25, 40.5], ['Nothing', '', 1, 1]]);
    const res = await upload(company.owner, company.id, 'opening_stock', file).expect(201);
    const { id, mapping } = res.body as { id: string; mapping: object };
    const path = `imports/${id}`;
    await company.send('put', `${path}/mapping`, { mapping, updateExisting: false });
    expect(await company.try('post', `${path}/confirm`)).toBe('import_has_errors');
    await company.send('put', `${path}/rows/3`, { values: {}, skip: true });
    await company.send('post', `${path}/confirm`);
    const { owner } = company;
    await withTenant(company.id, { userId: owner.userId }, (tx) => runImport(tx, company.id, { importId: id }, { userId: owner.userId }));
    expect(await shop.card(itemId)).toMatchObject({ quantity: '25', value: '1012.50' });
    expect(await shop.balances()).toMatchObject({ Inventory: '1012.50' });
    await shop.agrees();
    const again = (await upload(owner, company.id, 'opening_stock', file).expect(201)).body as { id: string };
    await company.send('put', `imports/${again.id}/mapping`, { mapping, updateExisting: false });
    expect(JSON.stringify(await company.get(`imports/${again.id}/rows`))).toContain('duplicate');
  });
});
