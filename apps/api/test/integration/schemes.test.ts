import type { Delivery, SalesInvoice, SalesOrder, SchemeResult, Uninvoiced } from '@erp/shared';
import { taxRulesSchema } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { addMember, asTenant, Company, ownerDb, type Person, Seller } from '../helpers.ts';
import rules from '../fixtures/fictional-rules.json' with { type: 'json' };

const { TODAY } = Seller;
const daysFromNow = (days: number) => new Date(Date.parse(TODAY) + days * 86_400_000).toISOString().slice(0, 10);
type Item = Awaited<ReturnType<Company['item']>>;
const line = (item: Item, quantity: string, price: string, more: object = {}) => ({ itemId: item.itemId, unitId: item.unitId, quantity, price, ...more });
const free = (item: Item, quantity: string, more: object = {}) => line(item, quantity, '0', { free: true, ...more });

let seller: Seller;
let company: Company;
let tea: Item;
let cup: Item;
let shop: string;
let clerk: Person;
const scheme = (more: object) => ({
  name: 'Offer', itemId: tea.itemId, buyQuantity: '10', freeItemId: tea.itemId, freeQuantity: '1', discount: null, priceListId: null,
  validFrom: '2026-01-01', validTo: null, isActive: true, ...more,
});
const apply = (partyId: string | null, lines: object[], date = TODAY) =>
  company.send<SchemeResult>('post', 'schemes/apply', { partyId, date, lines });
async function agrees() {
  const ctx = { tenantId: company.id, actor: { userId: company.owner.userId }, permissions: new Set<never>() };
  expect(await withTenant(company.id, ctx.actor, (tx) => recordsThatDiffer({ ...ctx, tx }))).toBe(0);
}

beforeAll(async () => {
  seller = await Seller.create();
  ({ company } = seller);
  tea = await seller.goods('Tea', '1000', '50', { hsnCode: '0902', salePrice: '100' });
  cup = await seller.goods('Cup', '100', '10', { salePrice: '30' });
  shop = await seller.registered('Local Shop');
  clerk = await addMember(company.owner, company.id, ['sales']);
  await company.send('post', 'schemes', scheme({ name: 'Ten and one' }));
});

describe('schemes', () => {
  it('apply by date, price list and box, and only while they run', async () => {
    const { id: list } = await company.send<{ id: string }>('post', 'price-lists', { name: 'Big shops', isActive: true });
    const big = await seller.registered('Big Shop', '27', { priceListId: list });
    await company.send('post', 'schemes', scheme({ name: 'Cups for big shops', freeItemId: cup.itemId, freeQuantity: '2', priceListId: list }));
    await company.send('post', 'schemes', scheme({ name: 'Next week', buyQuantity: '20', freeQuantity: '9', validFrom: daysFromNow(7) }));
    const over = await company.send<{ id: string; rowVersion: number }>('post', 'schemes', scheme({ name: 'Ended', buyQuantity: '20', freeQuantity: '9', validTo: daysFromNow(-1) }));
    // Two boxes of 12.
    const boxes = { itemId: tea.itemId, unitId: tea.boxId, quantity: '2' };
    expect((await apply(shop, [boxes])).free).toEqual([{ itemId: tea.itemId, quantity: '2', scheme: 'Ten and one' }]);
    expect((await apply(null, [boxes])).free).toHaveLength(1);
    expect((await apply(big, [boxes])).free).toEqual([{ itemId: cup.itemId, quantity: '4', scheme: 'Cups for big shops' }]);
    expect((await apply(shop, [boxes], daysFromNow(7))).free).toEqual([{ itemId: tea.itemId, quantity: '9', scheme: 'Next week' }]);
    expect(await company.try('put', `schemes/${over.id}`, { ...scheme({ name: 'ten AND one' }), rowVersion: over.rowVersion })).toBe('name_taken');
    expect(await company.try('put', `schemes/${over.id}`, { ...scheme({ name: 'Ended' }), rowVersion: 9 })).toBe('stale_version');
    // Pieces cannot be cut.
    expect(await company.try('post', 'schemes', scheme({ name: 'Half', freeQuantity: '0.5' }))).toBe('validation_failed');
    expect(await company.try('post', 'schemes', scheme({ name: 'Mine' }), clerk)).toBe('forbidden');
  });

  it('free goods carry no value and no tax, but leave the stock at their cost', async () => {
    const before = await company.get<{ quantity: string }>(`stock/${tea.itemId}`);
    const { id } = await seller.invoice(shop, [line(tea, '10', '100'), free(tea, '1')], { charges: '10' });
    const invoice = await company.get<SalesInvoice>(`invoices/${id}`);
    expect(invoice).toMatchObject({ goodsTotal: '1000.00', cgst: '101.00', sgst: '101.00', total: '1212.00', profit: '460.00' });
    expect(invoice.lines[1]).toMatchObject({ free: true, amount: '0.00', charge: '0.00', cgst: '0.00', quantity: '1', returnable: '1' });
    const after = await company.get<{ quantity: string }>(`stock/${tea.itemId}`);
    expect(Number(before.quantity) - Number(after.quantity)).toBe(11);
    // They come back like anything else, for no money.
    const [paid, gift] = invoice.lines;
    const { id: noteId } = await seller.note(id, 'return', [{ lineId: paid?.id, quantity: '10' }, { lineId: gift?.id, quantity: '1' }]);
    expect(await company.get(`sales-notes/${noteId}`)).toMatchObject({ goodsTotal: '1000.00' });
    expect((await company.get<{ quantity: string }>(`stock/${tea.itemId}`)).quantity).toBe(before.quantity);
    await agrees();
  });

  it('refuses a free line with a price, or free goods alone, also in the database', async () => {
    expect(await company.try('post', 'invoices', seller.invoiceBody(shop, [line(tea, '1', '5', { free: true }), line(tea, '1', '100')]))).toBe('validation_failed');
    expect(await company.try('post', 'invoices', seller.invoiceBody(shop, [free(tea, '1')]))).toBe('validation_failed');
    await expect(
      asTenant(company.id, company.owner.userId, `INSERT INTO sales_order_line (id, tenant_id, order_id, line_no, item_id, unit_id, unit_quantity, quantity, price, amount, is_free)
        SELECT gen_random_uuid(), tenant_id, gen_random_uuid(), 1, id, unit_id, 1, 1, 5, 5, true FROM item LIMIT 1`),
    ).rejects.toThrow(/sales_order_line_free/);
  });

  it('what a scheme gives needs no approval; anything more does', async () => {
    await addMember(company.owner, company.id, ['owner']);
    await company.send('put', 'approval-limits', { trigger: 'discount', enabled: true, threshold: '10', rowVersion: 0 });
    await company.send('post', 'schemes', scheme({ name: 'Fifteen off', buyQuantity: '50', discount: '15', freeItemId: null, freeQuantity: null }));
    const status = async (lines: object[]) => (await seller.invoice(shop, lines, {}, clerk)).status;
    expect(await status([line(tea, '20', '100'), free(tea, '2')])).toBe('posted');
    expect(await status([line(tea, '20', '100'), free(tea, '3')])).toBe('waiting');
    expect(await status([line(tea, '20', '100'), free(cup, '1')])).toBe('waiting');
    expect(await status([line(tea, '50', '100', { discount: '15' })])).toBe('posted');
    // Ten more on top of the scheme is within the limit, twelve is not.
    expect(await status([line(tea, '50', '100', { discount: '23.5' })])).toBe('posted');
    expect(await status([line(tea, '50', '100', { discount: '26' })])).toBe('waiting');
    expect(await status([line(tea, '49', '100', { discount: '15' })])).toBe('waiting');
  });

  it('goes from order to delivery to invoice, and an old order keeps its offer', async () => {
    await company.send('post', 'schemes', scheme({ name: 'Cup deal', itemId: cup.itemId, freeItemId: cup.itemId, buyQuantity: '5', validTo: daysFromNow(-3) }));
    const head = { date: TODAY, partyId: shop, warehouseId: seller.warehouse, reference: null };
    const { id: orderId } = await company.send<{ id: string }>('post', 'sales-orders', { ...head, date: daysFromNow(-5), kind: 'order', dueDate: null, notes: null, lines: [line(cup, '5', '30'), free(cup, '1')] });
    const order = await company.get<SalesOrder>(`sales-orders/${orderId}`);
    expect(order).toMatchObject({ total: '150.00', lines: [{ free: false }, { free: true, pending: '1' }] });
    const [paid, gift] = order.lines;
    // A free line of the order cannot be used up by a paid one, or the other way round.
    const swapped = seller.invoiceBody(shop, [line(cup, '1', '30', { orderLineId: gift?.id })], { orderId });
    expect(await company.try('post', 'invoices', swapped)).toBe('validation_failed');
    await company.send('post', 'deliveries', { ...head, orderId, reason: 'Van is leaving', lines: [free(cup, '1', { orderLineId: gift?.id })] });
    const [waiting] = await company.get<Uninvoiced>(`uninvoiced?partyId=${shop}`);
    expect(waiting).toMatchObject({ free: true, left: '1' });
    const rows = await company.get<{ items: { id: string }[] }>('deliveries');
    expect((await company.get<Delivery>(`deliveries/${rows.items[0]?.id}`)).lines[0]).toMatchObject({ free: true, amount: '0.00' });
    const bill = (lines: object[], more: object = {}) => company.try('post', 'invoices', seller.invoiceBody(shop, lines, more), clerk);
    expect(await bill([line(cup, '5', '30', { deliveryLineId: waiting?.id })])).toBe('validation_failed');
    const lines = [line(cup, '5', '30', { orderLineId: paid?.id }), free(cup, '1', { deliveryLineId: waiting?.id })];
    expect((await seller.invoice(shop, lines, { orderId }, clerk)).status).toBe('posted');
    expect(await company.get(`sales-orders/${orderId}`)).toMatchObject({ state: 'done' });
    await agrees();
  });

  it('are refused while the GST rules say nothing about them, unless the seller is not registered', async () => {
    const old = { ...taxRulesSchema.parse(rules), code: 'FICTIONAL-OLD', effectiveFrom: '2015-04-01', freeGoodsWithSale: undefined };
    await ownerDb.query(`INSERT INTO tax_rule_set (code, effective_from, is_fictional, rules) VALUES ($1, $2, true, $3)`, [old.code, old.effectiveFrom, JSON.stringify(old)]);
    try {
      const early = await Seller.create();
      const opening = await early.company.get<{ rowVersion: number }>('opening');
      await early.company.send('put', 'opening/start', { booksFrom: '2016-04-01', rowVersion: opening.rowVersion });
      const work = await early.company.item('Work', { kind: 'service' });
      await early.company.send('put', 'gst-rates', { itemIds: [work.itemId], from: '2016-04-01', treatment: 'taxable', gstRate: '20', cessRate: '0' });
      const body = (lines: object[]) => early.invoiceBody(party, lines, { date: '2016-05-02', dueDate: '2016-05-02' });
      const party = await early.registered('Early Shop');
      expect(await early.company.try('post', 'invoices/preview', body([line(work, '1', '10')]))).toBe('ok');
      expect(await early.company.try('post', 'invoices/preview', body([line(work, '1', '10'), free(work, '1')]))).toBe('free_goods_unconfirmed');
    } finally {
      await ownerDb.query(`DELETE FROM tax_rule_set WHERE code = $1`, [old.code]);
    }
    const small = await Seller.create('unregistered');
    const rope = await small.goods('Rope', '10', '5', {}, null);
    expect((await small.invoice(await small.customer('Walk in'), [line(rope, '2', '10'), free(rope, '1')])).status).toBe('posted');
  });

  it('free goods from a supplier lower the average cost', async () => {
    const supplier = await company.party('Maker', 'supplier');
    const soap = await company.item('Soap');
    await company.send('post', 'goods-receipts', {
      date: TODAY, partyId: supplier, warehouseId: seller.warehouse, orderId: null, reference: null, notes: null,
      lines: [{ ...line(soap, '10', '11'), orderLineId: null, batch: null }, { ...line(soap, '1', '0'), orderLineId: null, batch: null }],
    });
    expect(await company.get(`stock/${soap.itemId}`)).toMatchObject({ quantity: '11', value: '110.00' });
    await agrees();
  });
});
