import type { ChequePage, CustomerTerms, Home } from '@erp/shared';
import { todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../src/kernel/context.ts';
import { addMember, Company } from '../helpers.ts';

const TODAY = todayInIndia();
let c: Company;
let customer: string;
let supplier: string;
let accounts: Record<string, string>;

const cheque = (number: string, date: string, amount = '500') => ({ number, date, amount });
const received = (cheques: object[], more: object = {}) => ({ direction: 'received', partyId: customer, bankName: 'SBI', notes: null, cheques, ...more });
const list = (query: string, who = c.owner) => c.get<ChequePage>(`cheques?${query}`, who);
const find = async (number: string, direction = 'received') => {
  const row = (await list(`direction=${direction}&show=all&q=${number}`)).items[0];
  if (!row) throw new Error(`No cheque ${number}`);
  return row;
};
const receipt = async (number: string, more: object = {}) => ({
  kind: 'receipt', date: TODAY, moneyAccountId: accounts.bank, partyId: customer, accountId: null, mode: 'cheque', reference: number,
  amount: '500', narration: null, chequeId: (await find(number)).id, ...more,
});
const balance = async () => (await c.get<Home>('home')).money?.bank;

beforeAll(async () => {
  c = await Company.create();
  customer = await c.party('Cheque customer', 'customer', { credit: { limit: '1000', days: 30 } });
  supplier = await c.party('Cheque supplier', 'supplier');
  accounts = await c.accounts();
  const books = await c.get<{ rowVersion: number }>('opening');
  await c.send('put', 'opening/start', { booksFrom: '2020-04-01', rowVersion: books.rowVersion });
});

describe('post-dated cheques', () => {
  it('are kept without posting anything, and seen in the to-do list and beside the credit', async () => {
    await c.send('post', 'cheques', received([cheque('000101', addDays(TODAY, -1)), cheque('000102', addDays(TODAY, 30)), cheque('000103', addDays(TODAY, -200))]));
    const { items, open } = await list('direction=received');
    expect(items.map((i) => [i.number, i.state, i.isDue, i.isTooOld])).toEqual([
      ['000103', 'held', true, true],
      ['000101', 'held', true, false],
      ['000102', 'held', false, false],
    ]);
    expect(open).toEqual({ count: 3, total: '1500.00', dueCount: 2, dueTotal: '1000.00' });
    expect(await balance()).toBe('0.00');
    expect((await c.get<Home>('home')).chequesToDeposit).toBe(2);
    // A promise does not free up credit.
    expect(await c.get<CustomerTerms>(`customers/${customer}/terms`)).toMatchObject({ cheques: '1500.00', creditLeft: '1000.00' });
  });

  it('are refused twice, from the wrong side, or without a proper number', async () => {
    expect(await c.try('post', 'cheques', received([cheque('000101', TODAY)]))).toBe('validation_failed');
    expect(await c.try('post', 'cheques', received([cheque('000109', TODAY), cheque('000109', TODAY)]))).toBe('validation_failed');
    expect(await c.try('post', 'cheques', received([cheque('12', TODAY)]))).toBe('validation_failed');
    expect(await c.try('post', 'cheques', received([cheque('000110', TODAY)], { partyId: supplier }))).toBe('validation_failed');
    expect(await c.try('post', 'cheques', { ...received([cheque('000110', TODAY)]), direction: 'issued', partyId: supplier })).toBe('validation_failed');
    // Another bank may have the same number.
    await c.send('post', 'cheques', received([cheque('000101', addDays(TODAY, 90))], { bankName: 'PNB', notes: 'Second' }));
    const other = (await list('direction=received&q=000101')).items.find((i) => i.bankName === 'PNB');
    await c.send('post', `cheques/${other?.id}/return`, { reason: 'Only a test' });
  });

  it('are used once, for exactly what they say, and not before their date', async () => {
    expect(await c.try('post', 'vouchers', await receipt('000102'))).toBe('validation_failed');
    expect(await c.try('post', 'vouchers', await receipt('000101', { amount: '400' }))).toBe('validation_failed');
    expect(await c.try('post', 'vouchers', await receipt('000101', { mode: 'upi' }))).toBe('validation_failed');
    expect(await c.try('post', 'vouchers', await receipt('000101', { kind: 'payment', partyId: supplier }))).toBe('validation_failed');
    const input = await receipt('000101', { chequeId: (await list('direction=received&q=000101')).items[0]?.id });
    const twice = await Promise.all([c.try('post', 'vouchers', input), c.try('post', 'vouchers', input)]);
    expect(twice.sort()).toEqual(['cheque_used', 'ok']);
    expect(await balance()).toBe('500.00');
    const used = (await list('direction=received&show=all&q=000101')).items.find((i) => i.bankName === 'SBI');
    expect(used).toMatchObject({ state: 'used' });
    expect(used?.voucherNumber).toBeTruthy();
    expect(await c.try('post', `cheques/${used?.id}/return`, { reason: 'Too late' })).toBe('cheque_used');
  });

  it('that bounce can be used again or given back', async () => {
    const [voucher] = (await c.get<{ items: { journalId: string }[] }>('vouchers?kind=receipt')).items;
    await c.send('post', `journals/${voucher?.journalId}/cancel`, { date: TODAY, reason: 'Cheque bounced' });
    expect(await balance()).toBe('0.00');
    const bounced = (await list('direction=received&q=000101')).items[0];
    expect(bounced?.state).toBe('bounced');
    await c.send('post', 'vouchers', { ...(await receipt('000103')), chequeId: bounced?.id });
    expect(await balance()).toBe('500.00');
    const back = await find('000102');
    await c.send('post', `cheques/${back.id}/return`, { reason: 'Paid by UPI' });
    expect(await find('000102')).toMatchObject({ state: 'returned', returnReason: 'Paid by UPI' });
    expect(await c.try('post', 'vouchers', { ...(await receipt('000103')), chequeId: back.id })).toBe('cheque_used');
  });

  it('that we give name our account, and wait for approval like any payment', async () => {
    await c.send('post', 'cheques', {
      direction: 'issued', partyId: supplier, bankName: null, moneyAccountId: accounts.bank, notes: null, cheques: [cheque('700001', TODAY), cheque('700002', addDays(TODAY, 5))],
    });
    expect((await c.get<Home>('home')).chequesFalling).toBe(2);
    const second = await addMember(c.owner, c.id, ['owner']);
    await c.send('put', 'approval-limits', { trigger: 'payment_amount', enabled: true, threshold: '1', rowVersion: 0 });
    const given = await find('700001', 'issued');
    const sent = await c.send<{ approvalId: string }>('post', 'vouchers', {
      kind: 'payment', date: TODAY, moneyAccountId: accounts.bank, partyId: supplier, accountId: null, mode: 'cheque', reference: '700001',
      amount: '500', narration: null, chequeId: given.id,
    });
    expect((await find('700001', 'issued')).state).toBe('held');
    await c.send('post', `approvals/${sent.approvalId}/decision`, { decision: 'approve', note: null }, second);
    expect((await find('700001', 'issued')).state).toBe('used');
  });

  it('are seen only by those who see receipts or payments', async () => {
    const seller = await addMember(c.owner, c.id, ['warehouse']);
    expect(await c.try('get', 'cheques?direction=received', undefined, seller)).toBe('forbidden');
    expect(await c.try('post', 'cheques', received([cheque('000999', TODAY)]), seller)).toBe('forbidden');
  });
});
