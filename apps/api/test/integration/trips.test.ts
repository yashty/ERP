import { type Dispatch, type DispatchList, type DispatchWaiting } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

/** Trips: which invoices went out, whether they arrived, and the money that came back with them. */

const { TODAY } = Seller;

describe('sending goods out', () => {
  let seller: Seller;
  let customer: string;
  let invoice: { id: string };
  beforeAll(async () => {
    seller = await Seller.create();
    const tea = await seller.goods('Tea', '100', '50');
    customer = await seller.customer('Asha Stores');
    invoice = await seller.invoice(customer, [{ itemId: tea.itemId, unitId: tea.unitId, quantity: '2', price: '60' }]);
  });

  it('follows an invoice out, back, and out again', async () => {
    const { company } = seller;
    const waiting = () => company.get<DispatchWaiting>('dispatches-waiting');
    const trip = (more: object = {}) => ({ date: TODAY, invoiceIds: [invoice.id], vehicle: 'MH12AB1234', driver: 'Ravi', ...more });
    const outcome = (id: string, what: string) => company.try('put', `dispatches/${id}/invoices/${invoice.id}`, { outcome: what, date: TODAY, note: 'Shop shut' });
    expect((await waiting()).map((row) => row.invoiceId)).toEqual([invoice.id]);
    const first = await company.send<{ id: string; number: string }>('post', 'dispatches', trip());
    expect(first.number).toMatch(/^TRP/);
    expect(await waiting()).toEqual([]);
    expect(await company.try('post', 'dispatches', trip())).toBe('conflict');
    expect(await outcome(first.id, 'not_delivered')).toBe('ok');
    expect(await company.try('post', `dispatches/${first.id}/cancel`, {})).toBe('has_later_documents');
    expect((await waiting()).map((row) => row.invoiceId)).toEqual([invoice.id]);

    const second = await company.send<{ id: string; number: string }>('post', 'dispatches', trip());
    expect(await outcome(first.id, 'delivered')).toBe('has_later_documents');
    await company.send('put', `dispatches/${second.id}`, { transporter: 'City Carriers', lrNumber: 'LR-9' });
    expect(await outcome(second.id, 'delivered')).toBe('ok');

    const accounts = await company.accounts();
    const [item] = await company.get<{ id: string }[]>(`parties/${customer}/open-items`);
    await company.send('post', 'vouchers', {
      kind: 'receipt', date: TODAY, moneyAccountId: accounts.cash ?? accounts.bank, partyId: customer, accountId: null, mode: 'cash',
      reference: second.number, amount: '100', narration: null, settlements: [{ openItemId: item?.id, amount: '100' }],
    });
    expect(await company.get<Dispatch>(`dispatches/${second.id}`)).toMatchObject({
      lrNumber: 'LR-9', collected: '100.00', lines: [{ outcome: 'delivered', outstanding: expect.stringMatching(/^\d/) as unknown }],
    });
    expect(await company.get<DispatchList>('dispatches')).toEqual([]);
    expect(await company.get<DispatchList>('dispatches?show=all')).toHaveLength(2);
  });
});
