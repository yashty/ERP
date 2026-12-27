import { type PurchaseOrder, type SalesOrder, todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

/** Changing an order: one step saves the new one and takes the old one away. */

const TODAY = todayInIndia();
type Made = { id: string; number: string };

describe('changing an order', () => {
  let seller: Seller;
  let tea: { itemId: string; unitId: string };
  let customer: string;
  let supplier: string;
  beforeAll(async () => {
    seller = await Seller.create();
    tea = await seller.goods('Tea', '100', '50');
    customer = await seller.customer('Asha Stores');
    supplier = await seller.company.party('Bharat Mills', 'supplier', {});
  });
  const line = (quantity: string) => ({ itemId: tea.itemId, unitId: tea.unitId, quantity, price: '60' });
  const sale = (quantity: string, more: object = {}) => ({
    kind: 'order', date: TODAY, dueDate: null, partyId: customer, warehouseId: seller.warehouse, reference: null, notes: null, lines: [line(quantity)], ...more,
  });
  const purchase = (quantity: string, more: object = {}) => ({
    date: TODAY, expectedDate: null, partyId: supplier, warehouseId: seller.warehouse, notes: null, lines: [line(quantity)], ...more,
  });

  it('cancels a sales order nothing was sent for, and keeps its quotation', async () => {
    const { company } = seller;
    const quotation = await company.send<Made>('post', 'sales-orders', sale('5', { kind: 'quotation' }));
    const old = await company.send<Made>('post', 'sales-orders', sale('5', { quotationId: quotation.id }));
    const next = await company.send<Made>('post', 'sales-orders', sale('8', { replacesId: old.id }));
    expect((await company.get<SalesOrder>(`sales-orders/${old.id}`)).state).toBe('cancelled');
    expect(await company.get<SalesOrder>(`sales-orders/${next.id}`)).toMatchObject({ state: 'open', quotation: quotation.number });
    expect(await company.try('post', 'sales-orders', sale('1', { replacesId: old.id }))).toBe('already_reversed');
    expect(await company.try('post', 'sales-orders', sale('1', { replacesId: quotation.id }))).toBe('validation_failed');
  });

  it('closes a purchase order goods came for, and leaves the old one if saving fails', async () => {
    const { company } = seller;
    const old = await company.send<Made>('post', 'purchase-orders', purchase('10'));
    const [ordered] = (await company.get<PurchaseOrder>(`purchase-orders/${old.id}`)).lines;
    await company.send('post', 'goods-receipts', {
      date: TODAY, partyId: supplier, warehouseId: seller.warehouse, orderId: old.id, reference: null, notes: null,
      lines: [{ itemId: tea.itemId, unitId: tea.unitId, quantity: '4', orderLineId: ordered?.id, price: '', batch: null }],
    });
    // A line that cannot be read: nothing happens to the old order.
    expect(await company.try('post', 'purchase-orders', purchase('1', { replacesId: old.id, lines: [{ ...line('1'), unitId: tea.itemId }] }))).toBe('validation_failed');
    expect((await company.get<PurchaseOrder>(`purchase-orders/${old.id}`)).state).toBe('part');
    await company.send('post', 'purchase-orders', purchase('9', { replacesId: old.id }));
    expect((await company.get<PurchaseOrder>(`purchase-orders/${old.id}`)).state).toBe('closed');
  });
});
