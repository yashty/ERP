import { todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

const TODAY = todayInIndia();
type Piece = { serial: string; state: string; supplier: string | null; customer: string | null; warrantyUntil: string | null };
type Row = { itemId: string; expected: number; serials: string[] };

let seller: Seller;
let shop: string;
let maker: string;
let tv: { itemId: string; unitId: string };

beforeAll(async () => {
  seller = await Seller.create();
  shop = await seller.registered('Corner Shop');
  maker = await seller.company.party('TV Works', 'supplier');
  const made = await seller.goods('Television', '0', '10', { trackSerial: true, warrantyMonths: 12 });
  tv = { itemId: made.itemId, unitId: made.unitId };
});

const receive = async (quantity: string) =>
  (await seller.company.send<{ id: string }>('post', 'goods-receipts', {
    date: TODAY, partyId: maker, warehouseId: seller.warehouse, orderId: null, reference: null, notes: null,
    lines: [{ ...tv, quantity, price: '100', orderLineId: null, batch: null }],
  })).id;
const sell = async (quantity: string) => (await seller.invoice(shop, [{ ...tv, quantity, price: '200' }])).id;
const save = (type: string, id: string, serials: string[], itemId = tv.itemId) =>
  seller.company.try('put', `serials/${type}/${id}`, { itemId, serials });
const rows = (type: string, id: string) => seller.company.get<Row[]>(`serials/${type}/${id}`);
const find = (q: string) => seller.company.get<Piece[]>(`serials?q=${q}`);
const nextYear = `${Number(TODAY.slice(0, 4)) + 1}${TODAY.slice(4)}`.replace('-02-29', '-02-28');

describe('serial numbers', () => {
  it('follow a piece from the supplier to the customer, with its warranty', async () => {
    const receipt = await receive('3');
    const missing = () => seller.company.get<{ recordId: string; missing: number }[]>('serials/missing');
    expect(await missing()).toMatchObject([{ recordId: receipt, missing: 3 }]);
    expect(await rows('goods_receipt', receipt)).toMatchObject([{ expected: 3, serials: [] }]);
    expect(await save('goods_receipt', receipt, ['a1', 'a2', 'a3', 'a4'])).toBe('validation_failed');
    expect(await save('goods_receipt', receipt, ['a1', 'A1'])).toBe('validation_failed');
    expect(await save('goods_receipt', receipt, ['a1', 'a2', 'a3'])).toBe('ok');
    expect(await missing()).toEqual([]);

    const invoice = await sell('1');
    // Never received.
    expect(await save('sales_invoice', invoice, ['ZZ'])).toBe('serial_wrong');
    expect(await save('sales_invoice', invoice, ['A1'])).toBe('ok');
    expect(await find('a1')).toMatchObject([{ serial: 'A1', state: 'sold', supplier: 'TV Works', customer: 'Corner Shop', warrantyUntil: nextYear }]);
    expect(await find('a2')).toMatchObject([{ state: 'here', customer: null, warrantyUntil: null }]);

    // Sold once. And a number that was sold cannot vanish from the receipt.
    const second = await sell('1');
    expect(await save('sales_invoice', second, ['A1'])).toBe('serial_wrong');
    expect(await save('goods_receipt', receipt, ['A2', 'A3'])).toBe('serial_wrong');
    // A typing mistake can be put right.
    expect(await save('goods_receipt', receipt, ['A1', 'A2', 'B3'])).toBe('ok');
    expect(await save('sales_invoice', second, ['B3'])).toBe('ok');

    // A cancelled invoice gives the piece back.
    await seller.company.send('post', `invoices/${second}/cancel`, { date: TODAY, reason: 'Wrong' });
    expect(await find('B3')).toMatchObject([{ state: 'here', customer: null }]);
    expect(await save('sales_invoice', second, ['B3'])).toBe('validation_failed');

    const { lines } = await seller.company.get<{ lines: { id: string }[] }>(`invoices/${invoice}`);
    const note = await seller.note(invoice, 'return', [{ lineId: lines[0]?.id, quantity: '1', restock: true }]);
    expect(await save('sales_note', note.id, ['A2'])).toBe('serial_wrong');
    expect(await save('sales_note', note.id, ['A1'])).toBe('ok');
    expect(await find('A1')).toMatchObject([{ state: 'here', customer: null, warrantyUntil: null }]);
  });

  it('can be recorded for stock that was there before, but no more than there is', async () => {
    const made = await seller.goods('Radio', '2', '50', { trackSerial: true });
    const opening = (serials: string[]) => seller.company.try('post', 'serials/opening', { itemId: made.itemId, serials });
    expect(await opening(['R1', 'R2', 'R3'])).toBe('validation_failed');
    expect(await opening(['R1'])).toBe('ok');
    expect(await opening(['R1'])).toBe('serial_wrong');
    expect(await opening(['R2', 'R3'])).toBe('validation_failed');
    const invoice = (await seller.invoice(shop, [{ itemId: made.itemId, unitId: made.unitId, quantity: '1', price: '80' }])).id;
    expect(await save('sales_invoice', invoice, ['R1'], made.itemId)).toBe('ok');
    expect(await find('R1')).toMatchObject([{ state: 'sold', supplier: null, warrantyUntil: null }]);
  });
});
