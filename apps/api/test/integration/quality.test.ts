import { todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

const TODAY = todayInIndia();
type Item = { itemId: string; unitId: string };
type Check = { id: string; itemId: string; pending: string; rejected: string; supplier: string; number: string };

let seller: Seller;
let shop: string;
let maker: string;

const goods = (item: Item, quantity: string, price?: string) => ({ itemId: item.itemId, unitId: item.unitId, quantity, ...(price ? { price } : {}) });
const receive = (item: Item, quantity: string) =>
  seller.company.send<{ id: string }>('post', 'goods-receipts', {
    date: TODAY, partyId: maker, warehouseId: seller.warehouse, orderId: null, reference: null, notes: null,
    lines: [{ ...goods(item, quantity, '10'), orderLineId: null, batch: null }],
  });
const sell = (item: Item, quantity: string) => seller.company.try('post', 'invoices', seller.invoiceBody(shop, [goods(item, quantity, '20')]));
const checksOf = async (item: Item) => (await seller.company.get<Check[]>('quality-checks?show=all')).filter((c) => c.itemId === item.itemId);
const result = (check: Check, passed: string, rejected = '0', note: string | null = null) =>
  seller.company.try('post', `quality-checks/${check.id}/results`, { passed, rejected, note });
const free = async (item: Item) => (await seller.company.get<{ available: string }>(`sale-price?itemId=${item.itemId}&partyId=${shop}`)).available;
const sendBack = async (receiptId: string, quantity: string) => {
  const receipt = await seller.company.get<{ lines: { id: string }[] }>(`goods-receipts/${receiptId}`);
  return seller.company.try('post', 'purchase-returns', {
    date: TODAY, receiptId, billId: null, reason: 'Bad goods', lines: [{ lineId: receipt.lines[0]?.id, quantity }],
  });
};
const writeOff = (item: Item, quantity: string) =>
  seller.company.try('post', 'adjustments', { date: TODAY, warehouseId: seller.warehouse, reason: 'damaged', notes: null, lines: [goods(item, quantity)] });

beforeAll(async () => {
  seller = await Seller.create();
  shop = await seller.registered('Corner Shop');
  maker = await seller.company.party('Dairy', 'supplier');
});

describe('goods that are checked on arrival', () => {
  it('cannot be sold, moved or written off before they pass', async () => {
    const milk = await seller.goods('Milk powder', '0', '10', { checkOnArrival: true });
    const receipt = await receive(milk, '10');
    const [check] = await checksOf(milk);
    expect(check).toMatchObject({ pending: '10', rejected: '0', supplier: 'Dairy' });
    expect(await free(milk)).toBe('0');
    expect(await sell(milk, '1')).toBe('held_for_check');
    expect(await writeOff(milk, '1')).toBe('held_for_check');
    if (!check) return;
    expect(await result(check, '11')).toBe('validation_failed');
    expect(await result(check, '6', '1')).toBe('validation_failed');
    expect(await result(check, '6', '1', 'Torn bag')).toBe('ok');
    expect((await checksOf(milk))[0]).toMatchObject({ pending: '3', rejected: '1' });
    expect(await free(milk)).toBe('6');
    expect(await sell(milk, '7')).toBe('held_for_check');
    expect(await sell(milk, '6')).toBe('ok');
    // The bad one can be thrown away. The ones nobody looked at cannot.
    expect(await writeOff(milk, '2')).toBe('held_for_check');
    expect(await writeOff(milk, '1')).toBe('ok');
    expect((await checksOf(milk))[0]).toMatchObject({ pending: '3', rejected: '0' });
    expect(await seller.company.try('post', `goods-receipts/${receipt.id}/cancel`, { date: TODAY, reason: 'Wrong' })).not.toBe('ok');
  });

  it('go back to the supplier, bad ones first, and are held again if the return is cancelled', async () => {
    const ghee = await seller.goods('Ghee', '5', '10', { checkOnArrival: true });
    const receipt = await receive(ghee, '10');
    const [check] = await checksOf(ghee);
    if (!check) throw new Error('No check');
    await result(check, '0', '4', 'Leaking');
    expect(await sendBack(receipt.id, '4')).toBe('ok');
    expect((await checksOf(ghee))[0]).toMatchObject({ pending: '6', rejected: '0' });
    const [made] = (await seller.company.get<{ items: { id: string }[] }>('purchase-returns')).items;
    expect(await seller.company.try('post', `purchase-returns/${made?.id}/cancel`, { date: TODAY, reason: 'Wrong' })).toBe('ok');
    expect((await checksOf(ghee))[0]).toMatchObject({ pending: '6', rejected: '4' });
    // Older stock of the same item stays free all along.
    expect(await free(ghee)).toBe('5');
    expect(await sell(ghee, '5')).toBe('ok');
  });

  it('are let go when the receipt is cancelled, and other items are not held', async () => {
    const paneer = await seller.goods('Paneer', '0', '10', { checkOnArrival: true });
    const receipt = await receive(paneer, '8');
    expect(await seller.company.try('post', `goods-receipts/${receipt.id}/cancel`, { date: TODAY, reason: 'Wrong' })).toBe('ok');
    expect((await checksOf(paneer))[0]).toMatchObject({ pending: '0', rejected: '0' });
    const salt = await seller.goods('Salt', '0', '10');
    await receive(salt, '3');
    expect(await checksOf(salt)).toEqual([]);
    expect(await sell(salt, '3')).toBe('ok');
  });
});
