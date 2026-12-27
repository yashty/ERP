import { type Delivery, financialYearOf, type InvoicePreview, Money, type SalesInvoice, type SalesNote, type SalesOrder, type Uninvoiced } from '@erp/shared';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { printedHtml } from '../../src/modules/sales/print.ts';
import { asBuffer } from '../excel-helpers.ts';
import { addMember, app, asTenant, Company, Person, Seller } from '../helpers.ts';
import request from 'supertest';

const { TODAY } = Seller;
const START = `${financialYearOf(TODAY)}-04-01`;
type Item = Awaited<ReturnType<Company['item']>>;

const line = (item: Item, quantity: string, price: string, more: object = {}) => ({ itemId: item.itemId, unitId: item.unitId, quantity, price, ...more });
const readInvoice = (seller: Seller, id: string) => seller.company.get<SalesInvoice>(`invoices/${id}`);
const stockOf = (seller: Seller, item: Item) => seller.company.get<{ quantity: string; value: string }>(`stock/${item.itemId}`);
const balances = (seller: Seller) => seller.company.balances(START, TODAY);
const cancel = (seller: Seller, path: string, date = TODAY) => seller.company.try('post', `${path}/cancel`, { date, reason: 'Undo it' });
async function agrees({ company: { id, owner } }: Seller) {
  const ctx = { tenantId: id, actor: { userId: owner.userId }, permissions: new Set<never>() };
  expect(await withTenant(id, ctx.actor, (tx) => recordsThatDiffer({ ...ctx, tx }))).toBe(0);
}
async function receive(seller: Seller, partyId: string, amount: string, openItemId?: string) {
  const { cash } = await seller.company.accounts();
  await seller.company.send('post', 'vouchers', {
    kind: 'receipt', date: TODAY, moneyAccountId: cash, partyId, accountId: null, mode: 'cash', reference: null, amount, narration: null,
    settlements: openItemId ? [{ openItemId, amount }] : [],
  });
}

describe('GST on an invoice', () => {
  let seller: Seller;
  let tea: Item;
  let local: string;
  beforeAll(async () => {
    seller = await Seller.create();
    tea = await seller.goods('Tea', '100', '50', { hsnCode: '0902' });
    local = await seller.registered('Local Shop');
  });

  it('warns when something sells below cost, but not a person who may not see costs', async () => {
    const preview = (price: string, who = seller.company.owner) =>
      seller.company.send<InvoicePreview>('post', 'invoices/preview', seller.invoiceBody(local, [line(tea, '1', price)]), who);
    expect((await preview('49.99')).belowCost).toEqual(['Tea']);
    expect((await preview('50')).belowCost).toEqual([]);
    const salesperson = await addMember(seller.company.owner, seller.company.id, ['sales']);
    expect((await preview('1', salesperson)).belowCost).toEqual([]);
  });

  it('works out tax by state, spreads freight, rounds once, and books everything together', async () => {
    const lines = [line(tea, '10', '100', { discount: '5' })];
    const more = { charges: '47.55' };
    const preview = await seller.company.send<InvoicePreview>('post', 'invoices/preview', seller.invoiceBody(local, lines, more));
    // 20% of 997.55 in two halves, each rounded once.
    const amounts = { goodsTotal: '950.00', charges: '47.55', cgst: '99.76', sgst: '99.76', igst: '0.00', roundOff: '-0.07', total: '1197.00' };
    expect(preview).toMatchObject({ ...amounts, placeOfSupply: '27', fictional: true });
    const { id, number } = await seller.invoice(local, lines, more);
    expect(number).toMatch(/^INV/);
    expect(await readInvoice(seller, id)).toMatchObject({
      ...amounts, state: 'open', outstanding: '1197.00', profit: '497.55', ruleSet: 'FICTIONAL-1',
      seller: { gstin: '27ABCDE1234F1Z5' }, billTo: { name: 'Local Shop' }, lines: [{ hsnCode: '0902', gstRate: '20', returnable: '10', creditable: '997.55' }],
    });
    expect(await balances(seller)).toMatchObject({
      'Trade receivables': '1197.00', Sales: '-950.00', 'Freight recovered': '-47.55', 'Output CGST': '-99.76', 'Output SGST': '-99.76',
      'Round-off': '0.07', Inventory: '4500.00', 'Cost of goods sold': '500.00',
    });
    expect((await stockOf(seller, tea)).quantity).toBe('90');
    await agrees(seller);
  });

  it('charges IGST to another state and to SEZ buyers, and follows the rules for goods sent to someone else', async () => {
    const far = await seller.registered('Delhi Shop', '07');
    const sez = await seller.registered('SEZ Unit', '27', { gstTreatment: 'sez' });
    const two = await seller.registered('Two Places', '27', { addresses: [Seller.HOME, { ...Seller.HOME, label: 'Surat site', stateCode: '24' }] });
    const lines = [line(tea, '1', '100')];
    const preview = (party: string, more: object = {}) =>
      seller.company.send<InvoicePreview>('post', 'invoices/preview', seller.invoiceBody(party, lines, more));
    expect(await preview(far)).toMatchObject({ placeOfSupply: '07', cgst: '0.00', igst: '20.00', total: '120.00' });
    expect(await preview(sez)).toMatchObject({ placeOfSupply: '27', igst: '20.00' });
    expect(await preview(two, { shipTo: 1 })).toMatchObject({ placeOfSupply: '24', igst: '20.00' });
    // The buyer asks us to send it to their own customer: in these made-up rules their own state counts.
    expect(await preview(two, { shipTo: 1, sentToAnother: true })).toMatchObject({ placeOfSupply: '27', cgst: '10.00', sgst: '10.00' });
    expect(await seller.company.try('post', 'invoices/preview', seller.invoiceBody(two, lines, { shipTo: 5 }))).toBe('validation_failed');
  });

  it('needs the address of an unregistered buyer on a large invoice', async () => {
    const own = await Seller.create();
    const rice = await own.goods('Rice', '100', '10');
    const salt = await own.goods('Salt', '100', '10', {}, null);
    await own.rate(salt.itemId, '0', '0', 'exempt');
    const { company } = own;
    const walkIn = await own.customer('Walk-in', { addresses: [] });
    const noState = await own.customer('No state', { addresses: [{ ...Seller.HOME, stateCode: null }] });
    const onlyState = await own.customer('Only a state', { addresses: [{ ...Seller.HOME, line1: null, city: null, pincode: null }] });
    const known = await own.customer('Known');
    const twoPlaces = await own.customer('Two places', { addresses: [Seller.HOME, { ...Seller.HOME, label: 'Site', stateCode: null }] });
    const post = (party: string, amount: string, more: object = {}, item = rice) =>
      company.try('post', 'invoices', own.invoiceBody(party, [line(item, '1', amount)], more));
    // The made-up rules ask from 40000 on, before tax and with freight.
    expect(await post(walkIn, '39999.99')).toBe('ok');
    expect(await post(walkIn, '40000')).toBe('buyer_address_missing');
    expect(await post(walkIn, '39999', { charges: '1' })).toBe('buyer_address_missing');
    expect(await company.try('post', 'invoices/preview', own.invoiceBody(walkIn, [line(rice, '1', '40000')]))).toBe('buyer_address_missing');
    expect(await post(walkIn, '40000', {}, salt)).toBe('ok');
    expect(await post(noState, '40000')).toBe('buyer_address_missing');
    expect(await post(onlyState, '40000')).toBe('buyer_address_missing');
    expect(await post(twoPlaces, '40000', { shipTo: 1 })).toBe('buyer_address_missing');
    expect(await post(twoPlaces, '40000')).toBe('ok');
    expect(await post(known, '40000')).toBe('ok');
    expect(await post(await own.registered('Has a GSTIN', '27', { addresses: [] }), '40000')).toBe('ok');
  });

  it('names items without a rate, and accepts only rates of the loaded rules', async () => {
    const bare = await seller.goods('Bare item', '5', '10', {}, null);
    const res = await seller.company.owner.send('post', `/companies/${seller.company.id}/invoices`, seller.invoiceBody(local, [line(bare, '1', '20')]));
    expect(res.body).toMatchObject({ error: { code: 'gst_rate_missing', fields: [{ path: 'Bare item' }] } });
    expect((await seller.company.get<{ items: { name: string }[] }>('gst-rates?show=missing')).items.map((i) => i.name)).toEqual(['Bare item']);
    const rate = { itemIds: [bare.itemId], from: START, treatment: 'taxable', cessRate: '0' };
    expect(await seller.company.try('put', 'gst-rates', { ...rate, gstRate: '18' })).toBe('validation_failed');
    await seller.company.send('put', 'gst-rates', { ...rate, gstRate: '10', cessRate: '1.5' });
    const { id } = await seller.invoice(local, [line(bare, '1', '20')]);
    expect(await readInvoice(seller, id)).toMatchObject({ cgst: '1.00', sgst: '1.00', cess: '0.30', roundOff: '-0.30', total: '22.00' });
    await seller.company.send('put', 'gst-rates', { ...rate, treatment: 'exempt', gstRate: '0' });
    expect(await seller.company.send('post', 'invoices/preview', seller.invoiceBody(local, [line(bare, '1', '20')]))).toMatchObject({ total: '20.00' });
    // The invoice made before keeps its own tax.
    expect(await readInvoice(seller, id)).toMatchObject({ total: '22.00', lines: [{ gstRate: '10', treatment: 'taxable' }] });
  });

  it('refuses to invoice until the GST type is chosen, and sells without GST when not registered', async () => {
    const plain = await Company.create();
    const item = await plain.item('Rope', { kind: 'service' });
    const party = await plain.party('Someone');
    const body = { date: TODAY, dueDate: TODAY, partyId: party, warehouseId: await plain.warehouse(), orderId: null, reference: null, notes: null, shipTo: null, sentToAnother: false, charges: '0', lines: [line(item, '2', '10.25')] };
    expect(await plain.try('post', 'invoices', body)).toBe('company_incomplete');
    const small = await Seller.create('unregistered');
    const rope = await small.goods('Rope', '10', '5', {}, null);
    const { id } = await small.invoice(await small.customer('Walk in'), [line(rope, '2', '10')]);
    expect(await readInvoice(small, id)).toMatchObject({ total: '20.00', cgst: '0.00', ruleSet: null, placeOfSupply: null });
    await agrees(small);
  });

  it('cancels an invoice only in its month and before anything follows it', async () => {
    const before = await balances(seller);
    const { id } = await seller.invoice(local, [line(tea, '3', '100')]);
    const paid = await seller.invoice(local, [line(tea, '1', '100')]);
    expect(await cancel(seller, `invoices/${id}`)).toBe('ok');
    expect(await cancel(seller, `invoices/${id}`)).toBe('already_reversed');
    const dues = await seller.company.get<{ id: string; reference: string }[]>(`parties/${local}/open-items`);
    await receive(seller, local, '50', dues.find((d) => d.reference === paid.number)?.id);
    expect(await cancel(seller, `invoices/${paid.id}`)).toBe('already_settled');
    const last = new Date(Date.UTC(Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
    const old = await Seller.create();
    const item = await old.company.item('Old', { kind: 'service' });
    await old.rate(item.itemId);
    const sold = await old.invoice(await old.registered('Old Shop'), [line(item, '1', '10')], { date: last });
    expect(await cancel(old, `invoices/${sold.id}`)).toBe('use_credit_note');
    expect((await balances(seller)).Inventory).toBe(Money.of(before.Inventory ?? '0').minus(Money.of('50')).toString());
    await agrees(seller);
  });
});

describe('from quotation to invoice', () => {
  let seller: Seller;
  let soap: Item;
  let shop: string;
  beforeAll(async () => {
    seller = await Seller.create();
    soap = await seller.goods('Soap', '40', '10', { salePrice: '20' });
    shop = await seller.registered('Corner Shop');
  });
  const order = (kind: string, quantity: string, more: object = {}) =>
    seller.company.send<{ id: string }>('post', 'sales-orders', {
      kind, date: TODAY, partyId: shop, warehouseId: seller.warehouse, dueDate: null, reference: 'PO 7', notes: null,
      lines: [{ itemId: soap.itemId, unitId: soap.boxId, quantity, price: '240', discount: '10' }], ...more,
    });
  const free = async () => (await seller.company.get<{ available: string }>(`sale-price?itemId=${soap.itemId}&partyId=${shop}`)).available;

  it('a quotation becomes one order, which keeps goods for the customer', async () => {
    const quotation = await order('quotation', '2');
    expect(await free()).toBe('40');
    const made = await order('order', '2', { quotationId: quotation.id });
    expect(await free()).toBe('16');
    expect(await seller.company.get<SalesOrder>(`sales-orders/${quotation.id}`)).toMatchObject({ state: 'done' });
    await expect(order('order', '2', { quotationId: quotation.id })).rejects.toThrow('nothing_to_post');
    expect(await cancel(seller, `sales-orders/${quotation.id}`)).toBe('has_later_documents');
    expect(await cancel(seller, `sales-orders/${made.id}`)).toBe('ok');
    expect(await free()).toBe('40');
  });

  it('an order is delivered in parts, invoiced later at the cost it left with, and never beyond what was ordered', async () => {
    const { id: orderId } = await order('order', '2');
    const [ordered] = (await seller.company.get<SalesOrder>(`sales-orders/${orderId}`)).lines;
    const goods = line(soap, '18', '20', { discount: '10', orderLineId: ordered?.id });
    const deliver = (lines: object[]) =>
      ({ date: TODAY, partyId: shop, warehouseId: seller.warehouse, orderId, reason: 'Sent for approval', reference: null, lines });
    const sent = await seller.company.send<{ id: string }>('post', 'deliveries', deliver([goods]));
    expect(await seller.company.try('post', 'deliveries', deliver([goods]))).toBe('quantity_left');
    expect(await balances(seller)).toMatchObject({ 'Goods delivered, not invoiced': '180.00', Inventory: '220.00' });
    expect(await seller.company.get<SalesOrder>(`sales-orders/${orderId}`)).toMatchObject({ state: 'part', lines: [{ pending: '0.5' }] });
    await agrees(seller);

    // Prices change afterwards. The goods already left at 10.
    await seller.stock(soap, '22', '20');
    const [open] = await seller.company.get<Uninvoiced>(`uninvoiced?partyId=${shop}`);
    expect(open).toMatchObject({ left: '18', price: '20', discount: '10' });
    const bill = (quantity: string) => seller.invoice(shop, [line(soap, quantity, '20', { discount: '10', deliveryLineId: open?.id })]);
    const first = await bill('5');
    expect(await readInvoice(seller, first.id)).toMatchObject({ goodsTotal: '90.00', profit: '40.00', sentBy: 'delivery' });
    expect(await cancel(seller, `deliveries/${sent.id}`)).toBe('has_later_documents');
    const rest = await Promise.allSettled([bill('13'), bill('13')]);
    expect(rest.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await seller.company.get<Delivery>(`deliveries/${sent.id}`)).toMatchObject({ state: 'done' });
    expect(await balances(seller)).not.toHaveProperty(['Goods delivered, not invoiced']);
    await agrees(seller);

    // The last half box goes straight on an invoice.
    await seller.invoice(shop, [line(soap, '6', '20', { orderLineId: ordered?.id })], { orderId });
    expect(await seller.company.get<SalesOrder>(`sales-orders/${orderId}`)).toMatchObject({ state: 'done' });
    await agrees(seller);
  });

  it('a cancelled delivery puts goods and order back', async () => {
    const { value } = await stockOf(seller, soap);
    const sent = await seller.company.send<{ id: string }>('post', 'deliveries', {
      date: TODAY, partyId: shop, warehouseId: seller.warehouse, orderId: null, reason: 'Sample', reference: null, lines: [line(soap, '3', '20')],
    });
    expect((await stockOf(seller, soap)).value).not.toBe(value);
    expect(await cancel(seller, `deliveries/${sent.id}`)).toBe('ok');
    expect((await stockOf(seller, soap)).value).toBe(value);
    await agrees(seller);
  });
});

describe('credit and approvals', () => {
  it('stops sales over the limit for a second person, and two sales cannot share the last of the credit', async () => {
    const seller = await Seller.create();
    const { company } = seller;
    const item = await seller.goods('Lamp', '100', '50', { salePrice: '100' });
    const sales = await addMember(company.owner, company.id, ['sales']);
    const party = await seller.registered('Careful Shop', '27', { credit: { limit: '250', days: 30 } });
    const terms = () => company.get<{ creditLeft: string; due: string }>(`customers/${party}/terms`, sales);
    const both = await Promise.all([1, 2].map(() => seller.invoice(party, [line(item, '2', '100')], {}, sales)));
    expect(both.map((r) => r.status).sort()).toEqual(['posted', 'waiting']);
    expect(await terms()).toMatchObject({ due: '240.00', creditLeft: '10.00' });
    const waiting = both.find((r) => r.status === 'waiting')?.approvalId;
    expect(await company.try('post', `approvals/${waiting}/decision`, { decision: 'approve', note: null }, sales)).toBe('forbidden');
    await company.send('post', `approvals/${waiting}/decision`, { decision: 'approve', note: null });
    expect(await terms()).toMatchObject({ due: '480.00', creditLeft: '-230.00' });

    // A big discount waits too, whether typed as a discount or as a lower price.
    const cash = await seller.registered('Cash Shop');
    expect((await seller.invoice(cash, [line(item, '1', '100', { discount: '10' })], {}, sales)).status).toBe('posted');
    expect((await seller.invoice(cash, [line(item, '1', '89')], {}, sales)).status).toBe('waiting');
    expect((await seller.invoice(cash, [{ ...line(item, '1', '1080'), unitId: item.boxId }], {}, sales)).status).toBe('posted');

    // Old dues stop new sales once the company sets how old is too old.
    const setting = await company.get<{ rowVersion: number }>('sales-settings');
    await company.send('put', 'sales-settings', { roundTotal: true, overdueDays: 0, terms: null, bankDetails: null, eInvoice: false, rowVersion: setting.rowVersion });
    const late = await seller.registered('Late Shop');
    await company.send('post', 'opening', { lines: [], bills: [{ partyId: late, side: 'receivable', reference: 'Old', date: '2020-01-01', dueDate: '2020-02-01', amount: '10' }] });
    expect((await seller.invoice(late, [line(item, '1', '100')], {}, sales)).status).toBe('waiting');
    const delivery = { date: TODAY, partyId: late, warehouseId: seller.warehouse, orderId: null, reason: 'Urgent', reference: null, lines: [line(item, '1', '100')] };
    expect(await company.send('post', 'deliveries', delivery, await addMember(company.owner, company.id, ['warehouse']))).toMatchObject({ status: 'waiting' });
  });

  it('two sales at the same moment cannot sell the same last goods', async () => {
    const seller = await Seller.create();
    const item = await seller.goods('Last one', '5', '10');
    const parties = await Promise.all(['A Shop', 'B Shop', 'C Shop'].map((name) => seller.customer(name)));
    const tries = await Promise.all(parties.map((party) => seller.company.try('post', 'invoices', seller.invoiceBody(party, [line(item, '2', '20')]))));
    expect(tries.sort()).toEqual(['not_enough_stock', 'ok', 'ok']);
    const numbers = await asTenant<{ number: number }>(seller.company.id, null, `SELECT n.number::int AS number FROM document_number n JOIN sales_invoice i ON i.id = n.document_id ORDER BY 1`);
    expect(numbers.map((n) => n.number)).toEqual([1, 2]);
    await agrees(seller);
  });
});

describe('credit and debit notes', () => {
  let seller: Seller;
  let shop: string;
  beforeAll(async () => {
    seller = await Seller.create();
    shop = await seller.registered('Return Shop');
  });
  const readNote = (id: string) => seller.company.get<SalesNote>(`sales-notes/${id}`);

  it('returns come back in parts, at the price and cost they left with, and add up to the invoice', async () => {
    const pen = await seller.goods('Pen', '7', '3.3333', {});
    const { id } = await seller.invoice(shop, [line(pen, '3', '3.33')]);
    const [sold] = (await readInvoice(seller, id)).lines;
    const stock = await stockOf(seller, pen);
    const back = (quantity: string, more: object = {}) => ({ lineId: sold?.id, quantity, ...more });
    expect(await seller.company.try('post', 'sales-notes', seller.noteBody(id, 'return', [back('4')]))).toBe('quantity_left');
    const first = await seller.note(id, 'return', [back('1')]);
    const damaged = await seller.note(id, 'return', [back('2', { restock: false })]);
    const [a, b] = [await readNote(first.id), await readNote(damaged.id)];
    const invoice = await readInvoice(seller, id);
    for (const key of ['goodsTotal', 'cgst', 'sgst'] as const) {
      expect(Money.of(a[key]).plus(Money.of(b[key])).toString(), key).toBe(invoice[key]);
    }
    expect(invoice).toMatchObject({ lines: [{ returnable: '0', creditable: '0.00' }] });
    expect(await seller.company.try('post', 'sales-notes', seller.noteBody(id, 'price', [{ lineId: sold?.id, amount: '0.01' }]))).toBe('quantity_left');
    expect(Number((await stockOf(seller, pen)).quantity)).toBe(Number(stock.quantity) + 1);
    expect((await balances(seller))['Stock written off']).toBeDefined();
    expect(await cancel(seller, `invoices/${id}`)).toBe('has_later_documents');
    await agrees(seller);
  });

  it('batches go back to where they were sold from', async () => {
    const milk = await seller.goods('Milk', '0', '0', { trackBatch: true, trackExpiry: true });
    const batch = (number: string, day: string) => ({ number, expiryDate: `2099-01-${day}`, mrp: null });
    await seller.stock(milk, '5', '10', batch('B1', '01'));
    await seller.stock(milk, '5', '10', batch('B2', '02'));
    const { id } = await seller.invoice(shop, [line(milk, '7', '20')]);
    const invoice = await readInvoice(seller, id);
    expect(invoice.lines[0]?.batch).toBe('B1, B2');
    await seller.note(id, 'return', [{ lineId: invoice.lines[0]?.id, quantity: '6' }]);
    const card = await seller.company.get<{ places: { batch: { number: string } | string | null; quantity: string }[] }>(`stock/${milk.itemId}`);
    expect(card.places.map((p) => p.quantity).sort()).toEqual(['4', '5']);
    await agrees(seller);
  });

  it('price cuts, commercial discounts and extra charges go to the right accounts, and overpayments to the customer', async () => {
    const own = await Seller.create();
    const cup = await own.goods('Cup', '10', '10');
    const party = await own.registered('Cup Shop');
    const { id, number } = await own.invoice(party, [line(cup, '10', '100')]);
    const lineId = (await readInvoice(own, id)).lines[0]?.id;
    const dues = await own.company.get<{ id: string; reference: string }[]>(`parties/${party}/open-items`);
    await receive(own, party, '1000', dues.find((d) => d.reference === number)?.id);
    await own.note(id, 'price', [{ lineId, amount: '100' }]);
    expect(await readInvoice(own, id)).toMatchObject({ outstanding: '80.00' });
    await own.note(id, 'discount', [{ lineId, amount: '200' }]);
    await own.note(id, 'undercharged', [{ lineId, amount: '50' }]);
    expect(await balances(own)).toMatchObject({
      'Sales returns': '100.00', 'Discount allowed': '200.00', Sales: '-1050.00', 'Output CGST': '-95.00',
      'Trade receivables': '60.00', 'Advances from customers': '-120.00',
    });
    expect(await own.company.try('post', 'sales-notes', own.noteBody(id, 'price', [{ lineId, amount: '750.01' }]))).toBe('quantity_left');
    await agrees(own);
  });

  it('follows the last day the rules give for GST credit notes, and sends large ones for approval', async () => {
    const own = await Seller.create();
    const item = await own.company.item('Work', { kind: 'service' });
    await own.rate(item.itemId);
    const { id } = await own.invoice(await own.registered('Old Buyer'), [line(item, '1', '20000')], { date: '2020-05-01', dueDate: '2020-05-01' });
    const lineId = (await readInvoice(own, id)).lines[0]?.id;
    const note = (date: string, more: object = {}) => own.noteBody(id, 'price', [{ lineId, amount: '100' }], { date, ...more });
    expect(await own.company.try('post', 'sales-notes', note('2021-09-16'))).toBe('too_late_for_gst');
    expect(await own.company.try('post', 'sales-notes', note('2021-09-15'))).toBe('ok');
    expect(await own.company.try('post', 'sales-notes', note('2021-09-16', { reason: 'discount', withGst: false }))).toBe('ok');
    const accountant = await addMember(own.company.owner, own.company.id, ['accountant']);
    expect(await own.company.send('post', 'sales-notes', { ...note(TODAY), reason: 'discount', withGst: false, lines: [{ lineId, amount: '10001' }] }, accountant)).toMatchObject({ status: 'waiting' });
  });

  it('any mix of sales and notes keeps the books balanced and never credits more than was charged', async () => {
    const own = await Seller.create();
    const items = await Promise.all([own.goods('One', '100000', '7.77', {}, '20'), own.goods('Two', '100000', '0.13', {}, '10')]);
    const parties = [await own.registered('Near'), await own.registered('Far', '07')];
    const price = fc.integer({ min: 1, max: 99_999 }).map((n) => (n / 100).toFixed(2));
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ item: fc.nat(1), quantity: fc.integer({ min: 1, max: 9 }), price, discount: fc.integer({ min: 0, max: 100 }) }), { minLength: 1, maxLength: 4 }),
        fc.nat(1), price, fc.array(price, { maxLength: 2 }),
        async (lines, buyer, charges, cuts) => {
          // Less than half a paisa rounds to nothing, and a charge cannot be added to nothing.
          const free = lines.every((l) => l.quantity * Math.round(Number(l.price) * 100) * (100 - l.discount) < 50);
          const { id } = await own.invoice(parties[buyer] ?? '', lines.map((l) => line(items[l.item] ?? items[0], String(l.quantity), l.price, { discount: String(l.discount) })), { charges: free ? '0' : charges });
          let invoice = await readInvoice(own, id);
          const target = invoice.lines[0];
          for (const cut of cuts) await own.company.try('post', 'sales-notes', own.noteBody(id, 'price', [{ lineId: target?.id, amount: cut }]));
          for (const l of invoice.lines) for (let i = 0; i < Math.min(2, Number(l.quantity)); i++) {
            const left = (await readInvoice(own, id)).lines.find((x) => x.id === l.id)?.returnable ?? '0';
            const quantity = i === 0 && Number(left) > 1 ? '1' : left;
            if (left !== '0') await own.note(id, 'return', [{ lineId: l.id, quantity }]);
          }
          invoice = await readInvoice(own, id);
          for (const l of invoice.lines) if (l.creditable !== '0.00') await own.note(id, 'price', [{ lineId: l.id, amount: l.creditable }]);
          const { rows } = { rows: await asTenant<Record<string, string>>(own.company.id, null, `SELECT sum(taxable)::text AS taxable, sum(cgst)::text AS cgst, sum(igst)::text AS igst FROM tax_entry
            WHERE source_id = $1 OR source_id IN (SELECT id FROM sales_note WHERE invoice_id = $1)`, [id]) };
          expect(rows[0]).toEqual({ taxable: '0.00', cgst: '0.00', igst: '0.00' });
        },
      ),
      { numRuns: 12, examples: [[[{ item: 0, quantity: 1, price: '0.01', discount: 51 }], 0, '0.01', []]] },
    );
    expect(await balances(own)).not.toHaveProperty(['Output CGST']);
    await agrees(own);
  }, 60_000);
});

describe('paying by UPI', () => {
  const read = async (seller: Seller, id: string) => {
    const { company } = seller;
    const { html } = await withTenant(company.id, { userId: company.owner.userId }, (tx) =>
      printedHtml({ tx, tenantId: company.id, actor: { userId: company.owner.userId }, permissions: new Set() }, 'sales_invoice', id, 'en'));
    return html;
  };

  it('prints a code for exactly what is still owed, and none without need', async () => {
    const seller = await Seller.create();
    const { company } = seller;
    const item = await seller.goods('Soap', '100', '10');
    const buyer = await seller.registered('Buyer');
    const invoice = await seller.invoice(buyer, [line(item, '5', '20')]);
    expect(await read(seller, invoice.id)).not.toContain('Scan to pay');

    const save = async (upiId?: string | null) => {
      const { rowVersion } = await company.get<{ rowVersion: number }>('sales-settings');
      return company.try('put', 'sales-settings', { roundTotal: true, overdueDays: null, terms: null, bankDetails: null, eInvoice: false, rowVersion, ...(upiId === undefined ? {} : { upiId }) });
    };
    for (const bad of ['shop', 'shop@', '@bank', 'a b@bank', 'shop@bank&am=1']) expect(await save(bad), bad).toBe('validation_failed');
    expect(await save(' shop.1@okbank ')).toBe('ok');
    // A page from before this field existed does not erase it.
    expect(await save()).toBe('ok');
    expect(await company.get('sales-settings')).toMatchObject({ upiId: 'shop.1@okbank' });
    const full = await read(seller, invoice.id);
    expect(full).toMatch(/Scan to pay by UPI.*<svg.*₹ 120\.00.*shop\.1@okbank/s);

    const [open] = await company.get<{ id: string }[]>(`parties/${buyer}/open-items`);
    const pay = async (amount: string) => company.send('post', 'vouchers', {
      kind: 'receipt', date: TODAY, moneyAccountId: (await company.accounts()).cash, partyId: buyer, accountId: null, mode: 'cash', reference: null, amount, narration: null,
      settlements: [{ openItemId: open?.id, amount }],
    });
    await pay('20.50');
    expect(await read(seller, invoice.id)).toMatch(/Scan to pay by UPI.*₹ 99\.50/s);
    await pay('99.50');
    expect(await read(seller, invoice.id)).not.toContain('Scan to pay');

    const wrong = await seller.invoice(buyer, [line(item, '1', '20')]);
    await company.send('post', `invoices/${wrong.id}/cancel`, { date: TODAY, reason: 'Wrong' });
    expect(await read(seller, wrong.id)).not.toContain('Scan to pay');
  });
});

describe('printing and sharing', () => {
  it('makes a PDF, and a link that opens only that document until it expires', async () => {
    const seller = await Seller.create();
    const item = await seller.goods('Tea <b>& "more"</b>', '5', '10');
    const { id } = await seller.invoice(await seller.registered('Print Shop'), [line(item, '1', '100')]);
    const path = `/companies/${seller.company.id}/invoices/${id}`;
    const pdf = await seller.company.owner.get(`${path}/pdf?language=hi`).buffer(true).parse(asBuffer).expect(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.headers['content-disposition']).toMatch(/INV-.*\.pdf/);
    const pagesOf = async (query: string, invoice = path) => {
      const file = await seller.company.owner.get(`${invoice}/pdf?${query}`).buffer(true).parse(asBuffer).expect(200);
      return Number(/\/Count (\d+)/.exec((file.body as Buffer).toString('latin1'))?.[1]);
    };
    expect([await pagesOf('language=en'), await pagesOf('copies=all')]).toEqual([1, 3]);
    // A bill without tax has no copies with a name.
    await seller.rate(item.itemId, '0', '0', 'exempt');
    const exempt = await seller.invoice(await seller.customer('Exempt Shop'), [line(item, '1', '100')]);
    expect(await pagesOf('copies=all', path.replace(id, exempt.id))).toBe(1);
    const { url } = await seller.company.send<{ url: string }>('post', `invoices/${id}/link`);
    const route = new URL(url).pathname;
    const open = (to: string) => request(app).get(to).buffer(true).parse(asBuffer);
    expect((await open(route)).status).toBe(200);
    expect((await open(`${route.slice(0, -2)}xx`)).status).toBe(404);
    const other = await Seller.create();
    expect((await open(route.replace(seller.company.id, other.company.id))).status).toBe(404);
    const stranger = await Person.create();
    await stranger.get(`${path}/pdf`).expect(404);
  });
});
