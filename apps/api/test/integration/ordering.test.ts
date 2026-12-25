import { randomUUID } from 'node:crypto';
import type { FieldCustomers, FieldOrders, Notification, Offers, OrderLink, PricedCart, SalesInvoice, SalesOrder, SalePrice, Shop } from '@erp/shared';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../../src/kernel/config.ts';
import { addMember, app, asTenant, Company, errorCode, ownerDb, type Person, Seller } from '../helpers.ts';

const { TODAY } = Seller;
type Item = Awaited<ReturnType<Company['item']>>;
let seller: Seller;
let company: Company;
let tea: Item;
let hidden: Item;
let sunil: Person;
let clerk: Person;
let salesperson: string;
let mine: string;
let other: string;
const want = (item: Item, quantity: string, unitId = item.unitId) => ({ itemId: item.itemId, unitId, quantity });

beforeAll(async () => {
  seller = await Seller.create();
  ({ company } = seller);
  tea = await seller.goods('Tea', '100', '60', { salePrice: '80' });
  hidden = await seller.goods('No price yet', '5', '1');
  const cup = await seller.goods('Cup', '0', '1', { salePrice: '30' });
  await company.send('post', 'schemes', {
    name: 'Ten and one', itemId: tea.itemId, buyQuantity: '10', freeItemId: tea.itemId, freeQuantity: '1', discount: null, priceListId: null,
    validFrom: '2026-01-01', validTo: null, isActive: true,
  });
  await company.send('post', 'schemes', {
    name: 'Cups', itemId: cup.itemId, buyQuantity: '5', freeItemId: null, freeQuantity: null, discount: '5', priceListId: null,
    validFrom: '2026-01-01', validTo: null, isActive: true,
  });
  sunil = await addMember(company.owner, company.id, ['field']);
  clerk = await addMember(company.owner, company.id, ['sales']);
  salesperson = (await company.send<{ id: string }>('post', 'salespeople', { name: 'Sunil', phone: null, userId: sunil.userId, commission: '1', isActive: true })).id;
  const { id: list } = await company.send<{ id: string }>('post', 'price-lists', { name: 'Shops', isActive: true });
  await company.owner.send('put', `/companies/${company.id}/price-lists/${list}/prices/${tea.itemId}`, { price: '75' }).expect(200);
  mine = await seller.registered('Local Shop', '27', { salespersonId: salesperson, priceListId: list });
  other = await seller.registered('Someone else’s Shop');
});

describe('a salesperson with a phone', () => {
  const customers = async (who: Person) => company.get<FieldCustomers>('field/customers', who);

  it('sees their own customers, and nothing else of the company', async () => {
    expect(await customers(sunil)).toEqual({
      salesperson: 'Sunil', more: false, customers: [{ id: mine, name: 'Local Shop', city: 'Pune', phone: null, route: null }],
    });
    // The right alone is not enough: the login must belong to a salesperson.
    expect(await customers(clerk)).toEqual({ salesperson: null, customers: [], more: false });
    for (const path of ['parties?kind=customer&status=all', 'invoices', 'sales-orders?kind=order', 'items', 'stock', 'salespeople', `customers/${mine}/terms`]) {
      expect([path, await company.try('get', path, undefined, sunil)]).toEqual([path, 'forbidden']);
    }
    for (const partyId of [other, randomUUID()]) {
      expect(await company.try('get', `field/customers/${partyId}/items`, undefined, sunil)).toBe('not_found');
      expect(await company.try('post', 'field/price', { partyId, lines: [want(tea, '1')] }, sunil)).toBe('not_found');
      expect(await company.try('post', 'field/orders', { partyId, notes: null, lines: [want(tea, '1')] }, sunil)).toBe('not_found');
    }
  });

  it('orders at the customer’s price with the schemes, whatever the phone says', async () => {
    const { items } = await company.get<Offers>(`field/customers/${mine}/items`, sunil);
    expect(items.map((item) => [item.name, item.inStock, item.units[0]?.price])).toEqual([['Cup', false, '30'], ['Tea', true, '75']]);
    expect(items[1]).toMatchObject({ units: [{ price: '75' }, { price: '900' }], schemes: [{ buyQuantity: '10', freeQuantity: '1', freeItem: null, discount: null }] });
    // No cost and no stock figures.
    expect(Object.keys(items[1] ?? {})).toEqual(['itemId', 'name', 'units', 'inStock', 'schemes']);
    const lines = [want(tea, '2', tea.boxId)];
    const priced = await company.send<PricedCart>('post', 'field/price', { partyId: mine, lines }, sunil);
    expect(priced).toMatchObject({ total: '1800.00', lines: [{ quantity: '2', price: '900', amount: '1800.00', free: false }, { quantity: '2', free: true }] });
    expect(await company.try('post', 'field/price', { partyId: mine, lines: [want(hidden, '1')] }, sunil)).toBe('validation_failed');
    expect(await company.try('post', 'field/orders', { partyId: mine, notes: null, lines: [{ ...want(tea, '1'), price: '1' }] }, sunil)).toBe('validation_failed');

    const made = await company.send<{ id: string; number: string }>('post', 'field/orders', { partyId: mine, notes: 'After 4', lines }, sunil);
    expect(made.number).toMatch(/^SO\//);
    const order = await company.get<SalesOrder>(`sales-orders/${made.id}`);
    expect(order).toMatchObject({ kind: 'order', salesperson: 'Sunil', notes: 'After 4', total: '1800.00', lines: [{ free: false }, { free: true, quantity: '2' }] });
    // The goods are kept for it: 24 paid for and 2 free.
    expect((await company.get<SalePrice>(`sale-price?itemId=${tea.itemId}`)).available).toBe('74');
    expect(await company.get<FieldOrders>('field/orders', sunil)).toMatchObject([{ number: made.number, customer: 'Local Shop', total: '1800.00', state: 'open' }]);
    expect(await company.get<FieldOrders>('field/orders', clerk)).toEqual([]);
  });

  it('is out once switched off as a salesperson', async () => {
    const row = (await company.get<{ id: string; rowVersion: number }[]>('salespeople'))[0];
    const body = { name: 'Sunil', phone: null, userId: sunil.userId, commission: '1' };
    await company.send('put', `salespeople/${salesperson}`, { ...body, isActive: false, rowVersion: row?.rowVersion });
    expect(await company.try('post', 'field/orders', { partyId: mine, notes: null, lines: [want(tea, '1')] }, sunil)).toBe('not_found');
    await company.send('put', `salespeople/${salesperson}`, { ...body, isActive: true, rowVersion: (row?.rowVersion ?? 0) + 1 });
  });
});

describe('a customer with a link', () => {
  const shop = (path: string, body: object, origin = config.WEB_ORIGIN) => request(app).post(`/api/v1/shop/${path}`).set('Origin', origin).send(body);
  const link = async (partyId: string) => (await company.send<OrderLink>('post', `parties/${partyId}/order-link`)).url ?? '';
  const tokenOf = (url: string) => url.split('#')[1] ?? '';
  let token: string;
  const order = (more: object = {}) => ({ token, id: randomUUID(), notes: null, lines: [want(tea, '10')], ...more });
  const open = async () => (await shop('open', { token }).expect(200)).body as Shop;

  it('only the right person makes it, and it is the same until it is switched off', async () => {
    expect(await company.try('post', `parties/${mine}/order-link`, undefined, sunil)).toBe('forbidden');
    expect(await company.get<OrderLink>(`parties/${mine}/order-link`)).toEqual({ url: null });
    const [first, second] = await Promise.all([link(mine), link(mine)]);
    expect(first).toBe(second);
    expect(first.startsWith(`${config.WEB_ORIGIN}/shop#`)).toBe(true);
    token = tokenOf(first);
    const stored = await asTenant(company.id, null, 'SELECT * FROM order_link');
    expect(JSON.stringify(stored)).not.toContain(token.split('.')[2]);
  });

  it('opens nothing without the exact link, and only from our own page', async () => {
    const [tenantId, linkId, signature] = token.split('.');
    const elsewhere = await Company.create();
    const wrong = ['x', `${tenantId}.${linkId}.${signature}x`, `${tenantId}.${linkId}.${'a'.repeat(43)}`, `${elsewhere.id}.${linkId}.${signature}`, `${tenantId}.${randomUUID()}.${signature}`];
    for (const bad of wrong) {
      for (const [path, body] of Object.entries({ open: {}, items: { q: '' }, price: { lines: [want(tea, '1')] }, order: { id: randomUUID(), notes: null, lines: [want(tea, '1')] } })) {
        expect([path, errorCode(await shop(path, { ...body, token: bad }))]).toEqual([path, 'link_invalid']);
      }
    }
    expect(errorCode(await shop('open', { token }, 'https://evil.test'))).toBe('csrf_failed');
  });

  it('shows their prices and schemes, not costs, stock figures or dues', async () => {
    const page = await open();
    expect(page).toEqual({ seller: { name: 'Pune Traders', phone: null }, customer: 'Local Shop', orders: [] });
    const { items } = (await shop('items', { token, q: 'te' }).expect(200)).body as Offers;
    expect(items).toMatchObject([{ name: 'Tea', inStock: true, units: [{ price: '75' }, { price: '900' }] }]);
    expect(Object.keys(items[0] ?? {})).toEqual(['itemId', 'name', 'units', 'inStock', 'schemes']);
    expect((await shop('price', { token, lines: [want(tea, '10')] }).expect(200)).body).toMatchObject({ total: '750.00', lines: [{ free: false }, { free: true, quantity: '1' }] });
  });

  it('sends one request however often it is tapped; staff make it an order', async () => {
    const free = (await company.get<SalePrice>(`sale-price?itemId=${tea.itemId}`)).available;
    const body = order({ notes: 'Please send tomorrow' });
    const answers = await Promise.all([shop('order', body), shop('order', body), shop('order', body)]);
    expect(answers.map((res) => res.status)).toEqual([200, 200, 200]);
    expect((await open()).orders).toMatchObject([{ id: body.id, number: null, state: 'waiting', total: '750.00', date: TODAY }]);
    const waiting = await company.get<SalesOrder>(`sales-orders/${body.id}`);
    expect(waiting).toMatchObject({ kind: 'request', number: null, state: 'open', salesperson: 'Sunil', notes: 'Please send tomorrow' });
    // A wish keeps no stock back.
    expect((await company.get<SalePrice>(`sale-price?itemId=${tea.itemId}`)).available).toBe(free);
    const told = await company.get<{ items: Notification[] }>('notifications', clerk);
    expect(told.items.filter((n) => n.type === 'order_request')).toMatchObject([{ name: 'Local Shop', amount: '750.00' }]);
    // Not an invoice before it is an order.
    expect(await company.try('post', 'invoices', seller.invoiceBody(mine, [{ ...want(tea, '10'), price: '75', orderLineId: waiting.lines[0]?.id }], { orderId: body.id }))).toBe('validation_failed');

    const accept = {
      kind: 'order', quotationId: body.id, date: TODAY, partyId: mine, warehouseId: seller.warehouse, dueDate: null, reference: null, notes: null,
      lines: [{ ...want(tea, '8'), price: '75' }],
    };
    const { id, number } = await company.send<{ id: string; number: string }>('post', 'sales-orders', accept, clerk);
    expect(await company.try('post', 'sales-orders', accept, clerk)).toBe('nothing_to_post');
    // They see what was agreed, and when it left.
    expect((await open()).orders).toMatchObject([{ number, state: 'accepted', total: '600.00', lines: [{ quantity: '8' }] }]);
    const { lines } = await company.get<SalesOrder>(`sales-orders/${id}`);
    const invoice = await seller.invoice(mine, [{ ...want(tea, '8'), price: '75', orderLineId: lines[0]?.id }], { orderId: id });
    expect(await company.get<SalesInvoice>(`invoices/${invoice.id}`)).toMatchObject({ salesperson: 'Sunil' });
    expect((await open()).orders[0]?.state).toBe('sent');
  });

  it('a request can be declined, belongs to one customer, and there are not too many', async () => {
    const declined = order();
    await shop('order', declined).expect(200);
    await company.send('post', `sales-orders/${declined.id}/close`);
    expect((await open()).orders[0]).toMatchObject({ id: declined.id, state: 'declined' });
    // Another customer's link sees none of it, and cannot take over the id.
    const theirs = tokenOf(await link(other));
    expect(((await shop('open', { token: theirs })).body as Shop).orders).toEqual([]);
    expect((await shop('order', { ...declined, token: theirs })).status).toBeGreaterThanOrEqual(400);
    expect(errorCode(await shop('order', order({ lines: [want(hidden, '1')] })))).toBe('validation_failed');
    for (let sent = 0; sent < 20; sent++) await asTenant(company.id, company.owner.userId, `INSERT INTO sales_order (id, tenant_id, kind, party_id, warehouse_id, order_date, total, created_by)
      VALUES (gen_random_uuid(), $1, 'request', $2, $3, current_date, 1, $4)`, [company.id, mine, seller.warehouse, company.owner.userId]);
    expect(errorCode(await shop('order', order()))).toBe('too_many_waiting');
  });

  it('works no more once the seller has not paid, or the link is off', async () => {
    const theirs = tokenOf(await link(other));
    const db = await ownerDb.connect();
    const trial = async (end: string) => {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [company.id, company.owner.userId]);
      await db.query(`UPDATE subscription SET trial_ends_at = now() + $1::interval`, [end]);
      await db.query('COMMIT');
    };
    await trial('-60 days');
    expect(errorCode(await shop('order', order({ token: theirs })))).toBe('shop_closed');
    await trial('20 days');
    db.release();
    await company.send('delete', `parties/${mine}/order-link`);
    expect(errorCode(await shop('open', { token }))).toBe('link_invalid');
    const next = await link(mine);
    expect(tokenOf(next)).not.toBe(token);
    await shop('open', { token: tokenOf(next) }).expect(200);
  });
});
