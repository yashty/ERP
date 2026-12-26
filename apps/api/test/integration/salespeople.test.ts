import type { Party, ReportResult, SalesInvoice, SalesOrder, Salesperson } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { addMember, asTenant, Company, type Person, Seller } from '../helpers.ts';

const { TODAY } = Seller;
const RANGE = `from=${TODAY}&to=${TODAY}`;
type Item = Awaited<ReturnType<Company['item']>>;
let seller: Seller;
let company: Company;
let tea: Item;
let asha: string;
let ravi: string;
let north: string;
let shop: string;
let clerk: Person;
const person = (more: object) => ({ name: 'Asha', phone: null, userId: null, commission: '0', isActive: true, ...more });
const lines = (quantity: string) => [{ itemId: tea.itemId, unitId: tea.unitId, quantity, price: '100' }];
const made = async (path: string, body: object) => (await company.send<{ id: string }>('post', path, body)).id;
const table = async (key: string, who = company.owner) => {
  const result = await company.get<ReportResult>(`reports/${key}?${RANGE}`, who);
  return result.rows.map(({ cells }) => Object.fromEntries(result.columns.map((column, at) => [column.key, cells[at]])));
};

beforeAll(async () => {
  seller = await Seller.create();
  ({ company } = seller);
  tea = await seller.goods('Tea', '100', '60');
  clerk = await addMember(company.owner, company.id, ['sales']);
  asha = await made('salespeople', person({ userId: clerk.userId, commission: '2.5' }));
  ravi = await made('salespeople', person({ name: 'Ravi', commission: '1' }));
  north = await made('routes', { name: 'North', isActive: true });
  shop = await seller.registered('Local Shop', '27', { salespersonId: asha, routeId: north });
});

describe('salespeople', () => {
  it('have their own name and login, and only some people see commission', async () => {
    expect(await company.try('post', 'salespeople', person({ name: 'ASHA' }))).toBe('name_taken');
    expect(await company.try('post', 'salespeople', person({ name: 'Other', userId: clerk.userId }))).toBe('validation_failed');
    expect(await company.try('post', 'salespeople', person({ name: 'Other', userId: crypto.randomUUID() }))).toBe('validation_failed');
    expect(await company.try('post', 'salespeople', person({ name: 'Other', commission: '101' }))).toBe('validation_failed');
    expect(await company.try('post', 'salespeople', person({ name: 'Mine' }), clerk)).toBe('forbidden');
    expect((await company.get<Salesperson[]>('salespeople')).map((row) => row.commission)).toEqual(['2.5', '1']);
    expect((await company.get<Salesperson[]>('salespeople', clerk)).map((row) => row.commission)).toEqual([null, null]);
    await expect(
      asTenant(company.id, company.owner.userId, `UPDATE salesperson SET user_id = $1 WHERE id = $2`, [crypto.randomUUID(), asha]),
    ).rejects.toThrow(/foreign key/);
  });

  it('a change of the customer that does not mention them keeps them', async () => {
    const { id, credit, ...party } = await company.get<Party>(`parties/${shop}`);
    expect(credit).not.toBeNull();
    const { salespersonId, routeId, ...rest } = party;
    expect([salespersonId, routeId]).toEqual([asha, north]);
    const after = await company.send<Party>('put', `parties/${id}`, { ...rest, phone: '9876543210' });
    expect([after.salespersonId, after.routeId]).toEqual([asha, north]);
  });

  it('a sale counts for the customer’s salesperson, the order’s, or the one chosen', async () => {
    const usual = await seller.invoice(shop, lines('10'));
    expect(await company.get<SalesInvoice>(`invoices/${usual.id}`)).toMatchObject({ salesperson: 'Asha' });
    const order = await company.send<{ id: string }>('post', 'sales-orders', {
      kind: 'order', quotationId: null, date: TODAY, partyId: shop, warehouseId: seller.warehouse, dueDate: null, reference: null, notes: null,
      salespersonId: ravi, lines: lines('5'),
    });
    const { lines: ordered, salesperson } = await company.get<SalesOrder>(`sales-orders/${order.id}`);
    expect(salesperson).toBe('Ravi');
    const fromOrder = await seller.invoice(shop, lines('5').map((line) => ({ ...line, orderLineId: ordered[0]?.id })), { orderId: order.id });
    expect(await company.get<SalesInvoice>(`invoices/${fromOrder.id}`)).toMatchObject({ salesperson: 'Ravi' });
    const nobody = await seller.invoice(shop, lines('1'), { salespersonId: null });
    expect(await company.get<SalesInvoice>(`invoices/${nobody.id}`)).toMatchObject({ salesperson: null });
    expect(await company.try('post', 'invoices', seller.invoiceBody(shop, lines('1'), { salespersonId: crypto.randomUUID() }))).toBe('validation_failed');

    // 2 of 10 come back, and 600 is received.
    const { lines: sold } = await company.get<SalesInvoice>(`invoices/${usual.id}`);
    await seller.note(usual.id, 'return', [{ lineId: sold[0]?.id, quantity: '2' }]);
    const open = await company.get<{ id: string; reference: string }[]>(`parties/${shop}/open-items`);
    const accounts = await company.accounts();
    const receipt = await company.send<{ id: string }>('post', 'vouchers', {
      kind: 'receipt', date: TODAY, moneyAccountId: accounts.bank, partyId: shop, accountId: null, mode: 'cash', reference: null, amount: '600', narration: null,
      settlements: [{ openItemId: open.find((item) => item.reference === usual.number)?.id, amount: '600' }],
    });
    const rows = await table('sales_by_salesperson');
    expect(rows).toMatchObject([
      { salesperson: 'Asha', invoices: '1', taxable: '800.00', collected: '600.00', commission: '20.00', cost: '480.00', profit: '320.00' },
      { salesperson: 'Ravi', invoices: '1', taxable: '500.00', collected: '0.00', commission: '5.00' },
      { salesperson: null, invoices: '1', taxable: '100.00', collected: '0.00', commission: '0.00' },
    ]);
    expect(Object.keys((await table('sales_by_salesperson', clerk))[0] ?? {})).toEqual(['salesperson', 'invoices', 'taxable', 'collected']);
    expect(await table('sales_by_route')).toMatchObject([{ route: 'North', customers: '1', invoices: '3', taxable: '1400.00' }]);

    // Moving the customer changes no old sale. A bounced cheque takes the money back.
    const { id, credit, ...party } = await company.get<Party>(`parties/${shop}`);
    await company.send('put', `parties/${id}`, { ...party, credit: credit ?? undefined, salespersonId: ravi });
    const journals = await asTenant<{ id: string }>(company.id, company.owner.userId, 'SELECT id FROM journal WHERE source_id = $1', [receipt.id]);
    await company.send('post', `journals/${journals[0]?.id}/cancel`, { date: TODAY, reason: 'Bounced' });
    expect((await table('sales_by_salesperson'))[0]).toMatchObject({ salesperson: 'Asha', taxable: '800.00', collected: '0.00' });
  });
});
