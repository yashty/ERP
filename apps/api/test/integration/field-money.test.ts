import { randomUUID } from 'node:crypto';
import type { Collection, FieldDueList, FieldDues, Notification, OpenItem } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../src/kernel/context.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { remindCustomers } from '../../src/modules/accounting/reminders.ts';
import { addMember, Company, type Person, Seller } from '../helpers.ts';

const { TODAY } = Seller;
let seller: Seller;
let company: Company;
let sunil: Person;
let accountant: Person;
let mine: string;
let other: string;
let cash: string;
let bank: string;

const money = (partyId: string, more: object = {}) => ({
  id: randomUUID(), partyId, mode: 'cash', amount: '100', reference: null, bankName: null, chequeNumber: null, chequeDate: null, notes: null, ...more,
});
const collect = async (body: object, who = sunil) => company.send<{ id: string }>('post', 'field/collections', body, who);
const dues = (partyId = mine, who = sunil) => company.get<FieldDues>(`field/customers/${partyId}/dues`, who);
const list = () => company.get<Collection[]>('collections?show=all');
const accept = (id: string, body: object, who = accountant) => company.try('post', `collections/${id}/accept`, body, who);
const one = async (id: string) => (await list()).find((row) => row.id === id);

beforeAll(async () => {
  seller = await Seller.create();
  ({ company } = seller);
  sunil = await addMember(company.owner, company.id, ['field']);
  accountant = await addMember(company.owner, company.id, ['accountant']);
  const salespersonId = (await company.send<{ id: string }>('post', 'salespeople', { name: 'Sunil', phone: null, userId: sunil.userId, commission: '1', isActive: true })).id;
  mine = await seller.registered('Local Shop', '27', { salespersonId, email: 'shop@example.test' });
  other = await seller.registered('Someone else’s Shop');
  const accounts = await company.accounts();
  cash = accounts.cash ?? '';
  bank = accounts.bank ?? '';
  const due = '2020-03-01';
  await company.send('post', 'opening', {
    lines: [],
    bills: [mine, other].map((partyId) => ({ partyId, side: 'receivable', reference: partyId === mine ? 'Old 1' : 'Old 2', date: due, dueDate: due, amount: '1000' })),
  });
});

describe('dues on the phone', () => {
  it('shows what the salesperson’s own customers owe, and nobody else’s', async () => {
    expect(await dues()).toMatchObject({
      due: '1000.00', overdue: '1000.00', advance: '0.00', waiting: '0.00', chequesHeld: '0.00',
      bills: [{ reference: 'Old 1', daysLate: expect.any(Number) as number, outstanding: '1000.00' }],
    });
    expect(await company.get<FieldDueList>('field/dues', sunil)).toEqual([{ partyId: mine, due: '1000.00', overdue: '1000.00' }]);
    expect(await company.try('get', `field/customers/${other}/dues`, undefined, sunil)).toBe('not_found');
    expect(await company.try('post', 'field/collections', money(other), sunil)).toBe('not_found');
    for (const path of ['collections', `parties/${mine}/open-items`, 'vouchers?kind=receipt']) {
      expect([path, await company.try('get', path, undefined, sunil)]).toEqual([path, 'forbidden']);
    }
    const storeman = await addMember(company.owner, company.id, ['warehouse']);
    expect(await company.try('get', 'field/dues', undefined, storeman)).toBe('forbidden');
  });
});

describe('money taken in a shop', () => {
  it('posts nothing until the office accepts it, and is there once however often it is sent', async () => {
    const before = await company.balances(TODAY, TODAY);
    const body = money(mine, { amount: '300', notes: 'At the counter' });
    await collect(body);
    await collect(body);
    expect(await company.balances(TODAY, TODAY)).toEqual(before);
    expect((await list()).filter((row) => row.id === body.id)).toMatchObject([{ state: 'waiting', takenBy: 'Sunil', amount: '300.00', number: null }]);
    expect(await dues()).toMatchObject({ due: '1000.00', waiting: '300.00' });
    const told = await company.get<{ items: Notification[] }>('notifications', accountant);
    expect(told.items[0]).toMatchObject({ type: 'collection_waiting', name: 'Local Shop', amount: '300.00' });
    expect(await accept(body.id, { date: TODAY, moneyAccountId: cash }, sunil)).toBe('forbidden');

    const [bill] = await company.get<OpenItem[]>(`parties/${mine}/open-items`);
    const results = await Promise.all([1, 2].map(() => accept(body.id, { date: TODAY, moneyAccountId: cash, settlements: [{ openItemId: bill?.id, amount: '300' }] })));
    expect(results.toSorted()).toEqual(['conflict', 'ok']);
    expect(await one(body.id)).toMatchObject({ state: 'accepted', number: expect.stringMatching(/^RC/) as string });
    expect(await dues()).toMatchObject({ due: '700.00', waiting: '0.00' });
  });

  it('takes a UPI payment into the bank, only with its reference', async () => {
    expect(await company.try('post', 'field/collections', money(mine, { mode: 'upi' }), sunil)).toBe('validation_failed');
    const body = money(mine, { mode: 'upi', reference: 'UTR123', amount: '50' });
    await collect(body);
    expect(await accept(body.id, { date: TODAY, moneyAccountId: null })).toBe('validation_failed');
    expect(await accept(body.id, { date: addDays(TODAY, -1), moneyAccountId: bank })).toBe('validation_failed');
    expect(await accept(body.id, { date: TODAY, moneyAccountId: bank })).toBe('ok');
    expect(await dues()).toMatchObject({ advance: '50.00' });
  });

  it('puts a cheque with a later date into the register, not into the books', async () => {
    const cheque = { mode: 'cheque', bankName: 'Town Bank', chequeNumber: '000123', chequeDate: addDays(TODAY, 20), amount: '200' };
    const body = money(mine, cheque);
    await collect(body);
    expect(await company.try('post', 'field/collections', money(mine, cheque), sunil)).toBe('validation_failed');
    expect(await company.try('post', 'field/collections', money(mine, { ...cheque, chequeNumber: '000124', chequeDate: addDays(TODAY, -120) }), sunil)).toBe('validation_failed');
    expect(await accept(body.id, { date: TODAY, moneyAccountId: null })).toBe('ok');
    expect(await one(body.id)).toMatchObject({ state: 'accepted', number: null });
    expect(await dues()).toMatchObject({ due: '700.00', chequesHeld: '200.00', waiting: '0.00' });
  });

  it('can be refused with a reason, once', async () => {
    const body = money(mine, { amount: '10' });
    await collect(body);
    expect(await company.try('post', `collections/${body.id}/refuse`, { reason: 'Counted again' }, accountant)).toBe('ok');
    expect(await company.try('post', `collections/${body.id}/refuse`, { reason: 'Again' }, accountant)).toBe('conflict');
    expect(await accept(body.id, { date: TODAY, moneyAccountId: cash })).toBe('conflict');
    expect((await company.get<Collection[]>('field/collections', sunil)).find((row) => row.id === body.id)).toMatchObject({ state: 'refused', refusedReason: 'Counted again' });
  });

  it('is taken off what a reminder asks for', async () => {
    await company.send('put', 'reminder-settings', { isEnabled: true, byEmail: true, byWhatsapp: false, afterDays: 1, everyDays: 1, minimum: '0', language: 'en', rowVersion: 0 });
    // 700 is overdue and 50 is on account.
    await collect(money(mine, { amount: '650' }));
    expect(await withTenant(company.id, { userId: company.owner.userId }, (tx) => remindCustomers(tx, company.id))).toBe(0);
    expect(await company.try('post', `parties/${mine}/reminders`, { channel: 'email' })).toBe('nothing_overdue');
  });

  it('stays in its own company', async () => {
    const stranger = await Company.create();
    const { id } = (await list())[0] ?? { id: '' };
    expect(await stranger.try('post', `collections/${id}/refuse`, { reason: 'Not yours' })).toBe('not_found');
    expect(await stranger.get('collections?show=all')).toEqual([]);
  });
});
