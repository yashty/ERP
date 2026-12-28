import { todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

const TODAY = todayInIndia();
type Item = { itemId: string; unitId: string };
type Order = { id: string; state: string; lines: { id: string; pending: string }[]; salesOrder?: { customer: string } | null };

let seller: Seller;
let shop: string;
let maker: string;
let fan: Item;

beforeAll(async () => {
  seller = await Seller.create();
  shop = await seller.registered('Corner Shop');
  maker = await seller.company.party('Fan Works', 'supplier');
  // Its goods would be held if they came to us.
  const made = await seller.goods('Fan', '0', '10', { checkOnArrival: true });
  fan = { itemId: made.itemId, unitId: made.unitId };
});

const sale = async (quantity: string) => {
  const { id } = await seller.company.send<{ id: string }>('post', 'sales-orders', {
    kind: 'order', date: TODAY, partyId: shop, warehouseId: seller.warehouse, dueDate: null, reference: null, notes: null,
    lines: [{ ...fan, quantity, price: '150' }],
  });
  return seller.company.get<Order>(`sales-orders/${id}`);
};
const purchase = (order: Order, more: object = {}, line: object = {}) => ({
  date: TODAY, partyId: maker, warehouseId: seller.warehouse, expectedDate: null, notes: null, salesOrderId: order.id,
  lines: [{ ...fan, quantity: '4', price: '100', salesOrderLineId: order.lines[0]?.id, ...line }], ...more,
});
const send = (id: string, orderLineId: string | undefined, quantity: string) =>
  seller.company.try('post', `purchase-orders/${id}/direct-delivery`, { date: TODAY, reference: 'LR 5', lines: [{ orderLineId, quantity, batch: null }] });

describe('goods sent straight from the supplier to the customer', () => {
  it('come in and go out in one step, and the order is ready to invoice', async () => {
    const order = await sale('4');
    expect(await seller.company.try('post', 'purchase-orders', purchase(order, {}, { salesOrderLineId: null }))).toBe('validation_failed');
    await seller.company.send('post', 'purchase-orders', purchase(order));
    const [made] = (await seller.company.get<{ items: { id: string }[] }>('purchase-orders')).items;
    const bought = await seller.company.get<Order>(`purchase-orders/${made?.id}`);
    expect(bought.salesOrder).toMatchObject({ customer: 'Corner Shop' });

    expect(await send(bought.id, bought.lines[0]?.id, '5')).toBe('quantity_left');
    expect(await send(bought.id, bought.lines[0]?.id, '3')).toBe('ok');
    expect((await seller.company.get<Order>(`sales-orders/${order.id}`)).lines[0]?.pending).toBe('1');
    expect((await seller.company.get<Order>(`purchase-orders/${bought.id}`)).state).toBe('part');
    // Nothing rests in the warehouse, and nothing is held for a check nobody could do.
    expect(await seller.company.get('quality-checks')).toEqual([]);
    const stock = await seller.company.get<{ places: { quantity: string }[] }>(`stock/${fan.itemId}`);
    expect(stock.places.filter((place) => Number(place.quantity) !== 0)).toEqual([]);
    expect(await send(bought.id, bought.lines[0]?.id, '1')).toBe('ok');
    expect((await seller.company.get<Order>(`sales-orders/${order.id}`)).state).toBe('done');
    const waiting = await seller.company.get<unknown[]>(`uninvoiced?partyId=${shop}`);
    expect(waiting).toHaveLength(2);
  });

  it('is only for an order marked for it, and saves nothing when the delivery is refused', async () => {
    const order = await sale('2');
    await seller.company.send('post', 'purchase-orders', { ...purchase(order, { salesOrderId: null }, { quantity: '2', salesOrderLineId: null }) });
    const orders = await seller.company.get<{ items: { id: string; state: string }[] }>('purchase-orders?show=open');
    const plain = await seller.company.get<Order>(`purchase-orders/${orders.items[0]?.id}`);
    expect(await send(plain.id, plain.lines[0]?.id, '1')).toBe('nothing_to_post');

    await seller.company.send('post', 'purchase-orders', purchase(order, {}, { quantity: '2' }));
    const open = await seller.company.get<{ items: { id: string }[] }>('purchase-orders?show=open');
    const direct = await seller.company.get<Order>(`purchase-orders/${open.items[0]?.id}`);
    await seller.company.send('post', `sales-orders/${order.id}/close`);
    expect(await send(direct.id, direct.lines[0]?.id, '2')).toBe('nothing_to_post');
    expect((await seller.company.get<Order>(`purchase-orders/${direct.id}`)).state).toBe('open');
  });
});
