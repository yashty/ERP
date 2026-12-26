import { todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { asTenant, type Company, Seller } from '../helpers.ts';

/** Freight billed later by someone else, moved into the cost of goods. */

const TODAY = todayInIndia();
type Made = { id: string; number: string };

describe('freight billed later', () => {
  let company: Company;
  let warehouse = '';
  let tea: { itemId: string; unitId: string };
  let goods: Made;
  let sourceLineId = '';
  let freightBill: Made;
  const card = () => company.get<{ quantity: string; value: string }>(`stock/${tea.itemId}`);
  const balances = () => company.balances('2020-04-01', '2039-03-31');
  const body = (amount: string, more: object = {}) => ({ date: TODAY, sourceLineId, receiptId: null, billId: goods.id, amount, notes: null, ...more });

  beforeAll(async () => {
    company = (await Seller.create()).company;
    warehouse = await company.warehouse();
    tea = await company.item('Tea', { hsnCode: '0902' });
    const accounts = await company.accounts();
    const supplier = await company.party('Bharat Mills', 'supplier', {});
    const transport = await company.party('Ramu Transport', 'supplier', {});
    const bill = (partyId: string, number: string, lines: object[], total: string, more: object = {}) =>
      company.send<Made>('post', 'bills', {
        date: TODAY, partyId, supplierNumber: number, billDate: TODAY, dueDate: TODAY, warehouseId: warehouse, notes: null, lines, total, ...more,
      });
    goods = await bill(supplier, 'G1', [{ kind: 'goods', itemId: tea.itemId, unitId: tea.unitId, quantity: '10', price: '50', batch: null }], '500');
    freightBill = await bill(transport, 'LR1', [{ kind: 'expense', accountId: accounts.Rent, description: 'Lorry hire', amount: '100' }], '100', { warehouseId: null });
    const { lines } = await company.get<{ lines: { id: string }[] }>(`bills/${freightBill.id}`);
    sourceLineId = lines[0]?.id ?? '';
  });

  it('adds to the cost what is still in stock, and keeps the rest apart', async () => {
    // Four of the ten are written off before the freight bill is dealt with.
    await company.send('post', 'adjustments', { date: TODAY, warehouseId: warehouse, reason: 'damaged', notes: null, lines: [{ itemId: tea.itemId, unitId: tea.unitId, quantity: '4' }] });
    expect((await card()).value).toBe('300.00');
    const choices = await company.get<{ sources: { left: string }[]; targets: { id: string }[] }>('freight-choices');
    expect(choices.sources).toMatchObject([{ left: '100.00' }]);
    expect(choices.targets).toMatchObject([{ id: goods.id }]);
    const made = await company.send<Made>('post', 'freight-charges', body('100'));
    expect(made.number).toMatch(/^FC/);
    expect((await card()).value).toBe('360.00');
    const after = await balances();
    expect(after.Rent ?? '0.00').toBe('0.00');
    expect(after['Purchase price difference']).toBe('40.00');
    expect(await company.try('post', 'freight-charges', body('1'))).toBe('quantity_left');
    expect(await company.try('post', `bills/${freightBill.id}/cancel`, { date: TODAY, reason: 'Undo' })).toBe('has_later_documents');

    expect(await company.try('post', `freight-charges/${made.id}/cancel`, { date: TODAY, reason: 'Wrong goods' })).toBe('ok');
    expect((await card()).value).toBe('300.00');
    const undone = await balances();
    expect(undone.Rent).toBe('100.00');
    expect(undone['Purchase price difference'] ?? '0.00').toBe('0.00');
    expect(await asTenant(company.id, company.owner.userId, 'SELECT 1 FROM freight_charge_line')).toHaveLength(1);
  });

  it('holds the goods bill, and refuses what is not an expense or has no goods', async () => {
    const supplier = await company.party('Second Mills', 'supplier', {});
    const fresh = await company.send<Made>('post', 'bills', {
      date: TODAY, partyId: supplier, supplierNumber: 'G2', billDate: TODAY, dueDate: TODAY, warehouseId: warehouse, notes: null,
      lines: [{ kind: 'goods', itemId: tea.itemId, unitId: tea.unitId, quantity: '1', price: '50', batch: null }], total: '50',
    });
    await company.send('post', 'freight-charges', body('1', { billId: fresh.id }));
    expect(await company.try('post', `bills/${fresh.id}/cancel`, { date: TODAY, reason: 'Undo' })).toBe('has_later_documents');
    const { lines } = await company.get<{ lines: { id: string }[] }>(`bills/${goods.id}`);
    expect(await company.try('post', 'freight-charges', body('1', { sourceLineId: lines[0]?.id }))).toBe('validation_failed');
    expect(await company.try('post', 'freight-charges', body('1', { billId: freightBill.id }))).toBe('validation_failed');
    expect(await company.try('post', 'freight-charges', body('1', { receiptId: goods.id }))).toBe('validation_failed');
  });
});
