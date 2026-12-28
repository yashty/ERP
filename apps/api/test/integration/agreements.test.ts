import { todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

const TODAY = todayInIndia();
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
type Item = { itemId: string; unitId: string };
type Lines = { lines: { id: string; drawn: string; left: string; price: string }[]; state: string };

let seller: Seller;
let soap: Item;
let oil: Item;
let shop: string;
let maker: string;

const agreed = (item: Item, quantity: string, price: string, discount = '0') => ({ itemId: item.itemId, unitId: item.unitId, quantity, price, discount });
const agreement = async (side: 'sales' | 'purchase', lines: object[], more: object = {}) =>
  (await seller.company.send<{ id: string; number: string }>('post', `${side}-agreements`, {
    date: TODAY, partyId: side === 'sales' ? shop : maker, validFrom: TODAY, validTo: addDays(TODAY, 90), reference: null, notes: null, lines, ...more,
  }));
const orderBody = (agreementId: string, lines: object[], more: object = {}) => ({
  kind: 'order', date: TODAY, partyId: shop, warehouseId: seller.warehouse, dueDate: null, reference: null, notes: null, agreementId, lines, ...more,
});
const read = (side: 'sales' | 'purchase', id: string) => seller.company.get<Lines>(`${side}-agreements/${id}`);

beforeAll(async () => {
  seller = await Seller.create();
  soap = await seller.goods('Soap', '100', '10');
  oil = await seller.goods('Oil', '100', '50');
  shop = await seller.registered('Corner Shop');
  maker = await seller.company.party('Soap Works', 'supplier');
});

describe('a sales agreement', () => {
  it('lets orders draw what was agreed, at the agreed price, and no more', async () => {
    const made = await agreement('sales', [agreed(soap, '50', '20', '5')]);
    expect(made.number).toMatch(/^SAG\//);
    const tryOrder = (lines: object[], more: object = {}) => seller.company.try('post', 'sales-orders', orderBody(made.id, lines, more));

    expect(await tryOrder([agreed(soap, '10', '21', '5')])).toBe('validation_failed');
    expect(await tryOrder([agreed(soap, '10', '20', '0')])).toBe('validation_failed');
    expect(await tryOrder([agreed(oil, '1', '20', '5')])).toBe('validation_failed');
    expect(await tryOrder([agreed(soap, '10', '20', '5')], { date: addDays(TODAY, -1) })).toBe('validation_failed');
    expect(await tryOrder([agreed(soap, '10', '20', '5')], { partyId: await seller.registered('Other Shop') })).toBe('validation_failed');

    const first = await seller.company.send<{ id: string }>('post', 'sales-orders', orderBody(made.id, [agreed(soap, '30', '20', '5')]));
    expect((await read('sales', made.id)).lines).toMatchObject([{ drawn: '30', left: '20' }]);
    expect(await tryOrder([agreed(soap, '21', '20', '5')])).toBe('quantity_left');
    // Two lines of one item count together.
    expect(await tryOrder([agreed(soap, '11', '20', '5'), agreed(soap, '11', '20', '5')])).toBe('quantity_left');
    expect(await seller.company.try('post', `sales-agreements/${made.id}/cancel`)).toBe('has_later_documents');

    // A cancelled order gives everything back.
    await seller.company.send('post', `sales-orders/${first.id}/cancel`);
    expect((await read('sales', made.id)).lines).toMatchObject([{ drawn: '0', left: '50' }]);
    expect(await seller.company.try('post', `sales-agreements/${made.id}/cancel`)).toBe('ok');
    expect(await tryOrder([agreed(soap, '1', '20', '5')])).toBe('already_reversed');
  });

  it('counts only what really went on a closed order, and takes no order once closed itself', async () => {
    const made = await agreement('sales', [agreed(soap, '50', '20')]);
    const order = await seller.company.send<{ id: string }>('post', 'sales-orders', orderBody(made.id, [agreed(soap, '40', '20')]));
    const { lines } = await seller.company.get<{ lines: { id: string }[] }>(`sales-orders/${order.id}`);
    await seller.company.send('post', 'deliveries', {
      date: TODAY, partyId: shop, warehouseId: seller.warehouse, orderId: order.id, reason: 'First lot', reference: null,
      lines: [{ ...agreed(soap, '15', '20'), orderLineId: lines[0]?.id }],
    });
    await seller.company.send('post', `sales-orders/${order.id}/close`);
    expect((await read('sales', made.id)).lines).toMatchObject([{ drawn: '15', left: '35' }]);
    await seller.company.send('post', `sales-agreements/${made.id}/close`);
    expect((await read('sales', made.id)).state).toBe('closed');
    expect(await seller.company.try('post', 'sales-orders', orderBody(made.id, [agreed(soap, '1', '20')]))).toBe('nothing_to_post');
  });
});

describe('a purchase agreement', () => {
  it('is drawn by purchase orders in the same way', async () => {
    const made = await agreement('purchase', [agreed(soap, '100', '9')]);
    expect(made.number).toMatch(/^PAG\//);
    const order = (quantity: string, price = '9') => ({
      date: TODAY, partyId: maker, warehouseId: seller.warehouse, expectedDate: null, notes: null, agreementId: made.id,
      lines: [agreed(soap, quantity, price)],
    });
    await seller.company.send('post', 'purchase-orders', order('60'));
    expect(await seller.company.try('post', 'purchase-orders', order('41'))).toBe('quantity_left');
    expect(await seller.company.try('post', 'purchase-orders', order('1', '8'))).toBe('validation_failed');
    expect((await read('purchase', made.id)).lines).toMatchObject([{ drawn: '60', left: '40' }]);
    // It is not a sales agreement.
    expect(await seller.company.try('get', `sales-agreements/${made.id}`)).toBe('not_found');
    const list = await seller.company.get<{ items: { id: string; state: string }[] }>('purchase-agreements');
    expect(list.items).toMatchObject([{ id: made.id, state: 'open' }]);
  });
});
