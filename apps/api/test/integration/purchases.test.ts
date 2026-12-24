import { financialYearOf, todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { addMember, Company, type Person } from '../helpers.ts';

const today = todayInIndia();
const START = `${financialYearOf(today)}-04-01`;
type Made = { id: string; status?: string; approvalId?: string };
interface Doc {
  state: string;
  total: string;
  outstanding: string;
  lines: { id: string; pending: string; left: string; returnable: string; difference: string; amount: string }[];
}

class Buyer {
  company!: Company;
  supplier = '';
  warehouse = '';
  static async create(): Promise<Buyer> {
    const buyer = new Buyer();
    buyer.company = await Company.create();
    buyer.supplier = await buyer.company.party('Bharat Mills', 'supplier');
    buyer.warehouse = await buyer.company.warehouse();
    return buyer;
  }
  order = (lines: object[]) =>
    this.company.send<Made>('post', 'purchase-orders', {
      date: today, partyId: this.supplier, warehouseId: this.warehouse, expectedDate: null, notes: null, lines,
    });
  receiptBody = (lines: object[], orderId: string | null = null) => ({
    date: today, partyId: this.supplier, warehouseId: this.warehouse, orderId, reference: null, notes: null,
    lines: lines.map((line) => ({ orderLineId: null, batch: null, price: null, ...line })),
  });
  receive = (lines: object[], orderId?: string) =>
    this.company.send<Made>('post', 'goods-receipts', this.receiptBody(lines, orderId));
  private bills = 0;
  billBody = (lines: object[], total: string, more: object = {}) => ({
    date: today, partyId: this.supplier, supplierNumber: `B/${++this.bills}`, billDate: today, dueDate: today,
    warehouseId: this.warehouse, notes: null, lines, total, ...more,
  });
  bill = (lines: object[], total: string, more: object = {}, who?: Person) =>
    this.company.send<Made>('post', 'bills', this.billBody(lines, total, more), who);
  doc = (kind: string, id: string) => this.company.get<Doc>(`${kind}/${id}`);
  card = (itemId: string) => this.company.get<{ quantity: string; value: string }>(`stock/${itemId}`);
  balances = () => this.company.balances(START, today);
  cancel = (kind: string, id: string) => this.company.try('post', `${kind}/${id}/cancel`, { date: today, reason: 'Undo it' });
  async agrees() {
    const { id, owner } = this.company;
    expect(
      await withTenant(id, { userId: owner.userId }, (tx) =>
        recordsThatDiffer({ tx, tenantId: id, actor: { userId: owner.userId }, permissions: new Set() }),
      ),
    ).toBe(0);
  }
}

describe('from order to payment', () => {
  let buyer: Buyer;
  let tea: Awaited<ReturnType<Company['item']>>;
  let orderId: string;
  let receiptId: string;
  let billId: string;

  beforeAll(async () => {
    buyer = await Buyer.create();
    tea = await buyer.company.item('Tea');
  });

  it('an order receives in parts, in any unit, and never more than ordered', async () => {
    ({ id: orderId } = await buyer.order([{ itemId: tea.itemId, unitId: tea.boxId, quantity: '10', price: '120', discount: '10' }]));
    const [line] = (await buyer.doc('purchase-orders', orderId)).lines;
    const pieces = { orderLineId: line?.id, itemId: tea.itemId, unitId: tea.unitId };
    ({ id: receiptId } = await buyer.receive([{ ...pieces, quantity: '30' }], orderId));
    expect(await buyer.doc('purchase-orders', orderId)).toMatchObject({ state: 'part', total: '1080.00', lines: [{ pending: '7.5' }] });
    // Ten boxes at 120 less 10% is 9 a piece.
    expect(await buyer.card(tea.itemId)).toMatchObject({ quantity: '30', value: '270.00' });
    expect(await buyer.company.try('post', 'goods-receipts', buyer.receiptBody([{ ...pieces, quantity: '91' }], orderId))).toBe('quantity_left');
    const both = await Promise.all(
      [1, 2].map(() => buyer.company.try('post', 'goods-receipts', buyer.receiptBody([{ ...pieces, quantity: '60' }], orderId))),
    );
    expect(both.sort()).toEqual(['ok', 'quantity_left']);
    expect(await buyer.cancel('purchase-orders', orderId)).toBe('has_later_documents');
    await buyer.company.send('post', `purchase-orders/${orderId}/close`);
    expect(await buyer.company.try('post', 'goods-receipts', buyer.receiptBody([{ ...pieces, quantity: '1' }], orderId))).toBe('nothing_to_post');
  });

  it('a bill clears the receipt, books GST, charges and TDS, and makes the supplier due', async () => {
    const receipt = await buyer.doc('goods-receipts', receiptId);
    const line = { kind: 'receipt', receiptLineId: receipt.lines[0]?.id, quantity: '30', price: '9' };
    const gst = { cgst: '6.75', sgst: '6.75' };
    const over = buyer.billBody([{ ...line, quantity: '31' }], '279', {});
    expect(await buyer.company.try('post', 'bills', over)).toBe('quantity_left');
    expect(await buyer.company.try('post', 'bills', buyer.billBody([line], '320', gst))).toBe('total_differs');
    ({ id: billId } = await buyer.bill([line], '314', { ...gst, charges: '30', tds: '3', supplierNumber: 'INV-7' }));
    expect(await buyer.doc('bills', billId)).toMatchObject({ state: 'open', roundOff: '0.50', outstanding: '311.00' });
    expect((await buyer.doc('goods-receipts', receiptId)).state).toBe('done');
    // 90 pieces in stock at 9, and 30 of freight on them.
    expect((await buyer.card(tea.itemId)).value).toBe('840.00');
    expect(await buyer.balances()).toEqual({
      Inventory: '840.00',
      'Goods received, not billed': '-540.00',
      'Trade payables': '-311.00',
      'TDS payable': '-3.00',
      'Round-off': '0.50',
      'CGST credit awaiting 2B': '6.75',
      'SGST credit awaiting 2B': '6.75',
    });
    expect(await buyer.company.try('post', 'bills', { ...buyer.billBody([line], '270'), supplierNumber: 'inv-7' })).toBe('duplicate_bill');
    expect(await buyer.cancel('goods-receipts', receiptId)).toBe('has_later_documents');
    await buyer.agrees();
  });

  it('a return lowers the bill, and what is over becomes money the supplier owes', async () => {
    const [line] = (await buyer.doc('bills', billId)).lines;
    const body = (quantity: string, more: object = {}) => ({
      date: today, receiptId: null, billId, reason: 'Damp', lines: [{ lineId: line?.id, quantity }], ...more,
    });
    expect(await buyer.company.try('post', 'purchase-returns', body('31'))).toBe('quantity_left');
    expect(await buyer.company.try('post', 'purchase-returns', body('10', { cgst: '7' }))).toBe('validation_failed');
    const first = await buyer.company.send<Made>('post', 'purchase-returns', body('10', { cgst: '2.25', sgst: '2.25' }));
    expect(await buyer.doc('bills', billId)).toMatchObject({ state: 'part', outstanding: '216.50', lines: [{ returnable: '20' }] });
    expect(await buyer.cancel('bills', billId)).toBe('has_later_documents');
    const accounts = await buyer.company.accounts();
    const items = await buyer.company.get<{ id: string }[]>(`parties/${buyer.supplier}/open-items`);
    await buyer.company.send('post', 'vouchers', {
      kind: 'payment', date: today, moneyAccountId: accounts.cash, partyId: buyer.supplier, accountId: null, mode: 'cash', reference: null,
      amount: '200', narration: null, settlements: [{ openItemId: items[0]?.id, amount: '200' }],
    });
    await buyer.company.send('post', 'purchase-returns', body('10', { cgst: '2.25', sgst: '2.25' }));
    expect(await buyer.doc('bills', billId)).toMatchObject({ state: 'done' });
    const open = await buyer.company.get<{ side: string; outstanding: string }[]>(`parties/${buyer.supplier}/open-items`);
    expect(open.map((i) => [i.side, i.outstanding])).toEqual([['supplier_advance', '78.00']]);
    await buyer.agrees();
    expect(await buyer.cancel('purchase-returns', first.id)).toBe('ok');
    expect(await buyer.doc('bills', billId)).toMatchObject({ lines: [{ returnable: '20' }] });
    await buyer.agrees();
  });
});

describe('bills that differ from the receipt', () => {
  let buyer: Buyer;
  beforeAll(async () => {
    buyer = await Buyer.create();
  });
  const received = async (name: string, quantity: string, price: string) => {
    const { itemId, unitId } = await buyer.company.item(name);
    const { id } = await buyer.receive([{ itemId, unitId, quantity, price }]);
    return { itemId, unitId, receiptId: id, receiptLineId: (await buyer.doc('goods-receipts', id)).lines[0]?.id };
  };
  const lose = (itemId: string, unitId: string, quantity: string) =>
    buyer.company.send('post', 'adjustments', {
      date: today, warehouseId: buyer.warehouse, reason: 'sample', notes: null, lines: [{ itemId, unitId, quantity }],
    });

  it('three bills for one receipt lose no paisa', async () => {
    const { receiptLineId } = await received('Thirds', '3', '3.3333');
    for (let i = 0; i < 3; i++) {
      await buyer.bill([{ kind: 'receipt', receiptLineId, quantity: '1', price: '3.3333' }], '3.33');
    }
    expect((await buyer.balances())['Goods received, not billed']).toBeUndefined();
    await buyer.agrees();
  });

  it('a new price reaches only the goods still in stock, and cancelling puts it back', async () => {
    const { itemId, unitId, receiptLineId } = await received('Sugar', '10', '100');
    await lose(itemId, unitId, '6');
    const before = await buyer.balances();
    const { id } = await buyer.bill([{ kind: 'receipt', receiptLineId, quantity: '10', price: '110' }], '1100');
    expect((await buyer.card(itemId)).value).toBe('440.00');
    expect((await buyer.balances())['Purchase price difference']).toBe('60.00');
    await lose(itemId, unitId, '3');
    expect(await buyer.cancel('bills', id)).toBe('ok');
    // One piece is left. Of the 100 taken back, 10 belong to it.
    expect((await buyer.card(itemId)).value).toBe('100.00');
    expect((await buyer.balances())['Goods received, not billed']).toBe(before['Goods received, not billed']);
    await buyer.agrees();
  });

  it('GST without credit becomes part of the cost', async () => {
    const { itemId, unitId } = await buyer.company.item('Fan');
    const accounts = await buyer.company.accounts();
    await buyer.bill(
      [
        { kind: 'goods', itemId, unitId, quantity: '2', price: '100', batch: null },
        { kind: 'expense', accountId: accounts.Rent, description: 'Fitting', amount: '100' },
      ],
      '354',
      { igst: '54', creditAllowed: false },
    );
    expect((await buyer.card(itemId)).value).toBe('236.00');
    expect((await buyer.balances()).Rent).toBe('118.00');
    await buyer.agrees();
  });

  it('with reverse charge the supplier is not paid the GST', async () => {
    const accounts = await buyer.company.accounts();
    const { id } = await buyer.bill([{ kind: 'expense', accountId: accounts.freight_expense, description: 'Truck', amount: '1000' }], '1000', {
      cgst: '25', sgst: '25', reverseCharge: true,
    });
    expect((await buyer.doc('bills', id)).outstanding).toBe('1000.00');
    expect((await buyer.balances())['Reverse-charge GST payable']).toBe('-50.00');
    await buyer.agrees();
  });

  it('goods go back before the bill comes, against the receipt', async () => {
    const { itemId, receiptId, receiptLineId } = await received('Plates', '10', '20');
    await buyer.company.send('post', 'purchase-returns', {
      date: today, receiptId, billId: null, reason: 'Broken', lines: [{ lineId: receiptLineId, quantity: '4' }],
    });
    expect(await buyer.card(itemId)).toMatchObject({ quantity: '6', value: '120.00' });
    const unbilled = await buyer.company.get<{ id: string; left: string }[]>(`unbilled?partyId=${buyer.supplier}`);
    expect(unbilled.find((row) => row.id === receiptLineId)?.left).toBe('6');
    await buyer.agrees();
  });

  it('a bill above the receipt waits for approval, and the approver posts exactly that bill', async () => {
    const { receiptLineId } = await received('Chairs', '10', '1000');
    const manager = await addMember(buyer.company.owner, buyer.company.id, ['manager']);
    const clerk = await addMember(buyer.company.owner, buyer.company.id, ['purchase']);
    const line = { kind: 'receipt', receiptLineId, quantity: '10', price: '1020' };
    const waiting = await buyer.bill([line], '10200', {}, clerk);
    expect(waiting.status).toBe('waiting');
    expect(await buyer.company.try('post', `approvals/${waiting.approvalId}/decision`, { decision: 'approve', note: null }, clerk)).toBe('forbidden');
    await buyer.company.send('post', `approvals/${waiting.approvalId}/decision`, { decision: 'approve', note: null }, manager);
    expect(await buyer.company.try('post', 'bills', buyer.billBody([line], '10200'))).toBe('quantity_left');
    // Within the limit, someone who may post is not held up.
    const small = await received('Stools', '10', '100');
    expect((await buyer.bill([{ kind: 'receipt', receiptLineId: small.receiptLineId, quantity: '10', price: '100.5' }], '1005')).status).toBe('posted');
  });

  it('the storekeeper sees quantities and no costs', async () => {
    const keeper = await addMember(buyer.company.owner, buyer.company.id, ['warehouse']);
    const { receiptId } = await received('Lamp', '4', '77.77');
    for (const path of ['goods-receipts', `goods-receipts/${receiptId}`, 'purchase-orders', 'stock', 'adjustments']) {
      expect(JSON.stringify(await buyer.company.get(path, keeper)), path).not.toMatch(/77\.77|311\.08/);
    }
    const line = { kind: 'expense', accountId: buyer.supplier, description: 'x', amount: '1' };
    expect(await buyer.company.try('post', 'bills', buyer.billBody([line], '1'), keeper)).toBe('forbidden');
  });
});

describe('what to buy next', () => {
  it('lists items under their level, less what is on order', async () => {
    const buyer = await Buyer.create();
    const { itemId, unitId, boxId } = await buyer.company.item('Matches');
    await buyer.company.send('put', `stock/${itemId}/reorder`, { rule: { level: '30', orderQuantity: '50' } });
    const list = () => buyer.company.get<object[]>('reorder');
    expect(await list()).toMatchObject([{ name: 'Matches', inStock: '0', onOrder: '0', level: '30', lastSupplier: null }]);
    const { id } = await buyer.order([{ itemId, unitId: boxId, quantity: '2', price: '24' }]);
    expect(await list()).toMatchObject([{ onOrder: '24', lastSupplier: { name: 'Bharat Mills', price: '2' } }]);
    await buyer.receive([{ itemId, unitId, quantity: '10', price: '2' }]);
    expect(await list()).toEqual([]);
    await buyer.cancel('purchase-orders', id);
    expect(await list()).toMatchObject([{ inStock: '10', onOrder: '0' }]);
    expect((await buyer.company.get<{ items: object[] }>('stock?show=low')).items).toHaveLength(1);
  });
});
