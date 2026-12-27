import { type CreditBack, type GstMonth, todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

/** GST credit on a bill left unpaid for more than 180 days goes back, and is claimed again once it is paid. */

const TODAY = todayInIndia();
const daysAgo = (days: number) => new Date(Date.parse(TODAY) - days * 86_400_000).toISOString().slice(0, 10);
const OLD = daysAgo(200);
const none = { cgst: '0.00', sgst: '0.00', igst: '0.00', cess: '0.00' };

describe('credit on bills left unpaid', () => {
  let seller: Seller;
  let supplier: string;
  let stuff: { itemId: string; unitId: string };
  const back = () => seller.company.get<CreditBack>('gst-credit-back');
  beforeAll(async () => {
    seller = await Seller.create();
    const { company } = seller;
    const { itemId, unitId } = await seller.goods('Stuff', '0', '0', { hsnCode: '1234' });
    stuff = { itemId, unitId };
    supplier = await company.party('Supply House', 'supplier', { gstTreatment: 'registered', gstin: '27SUPPL1234K1Z9' });
    await company.send('post', 'bills', {
      date: OLD, partyId: supplier, supplierNumber: 'SH/1', billDate: OLD, dueDate: OLD, warehouseId: seller.warehouse, notes: null,
      lines: [{ kind: 'goods', ...stuff, quantity: '1', price: '1000', batch: null }], cgst: '100', sgst: '100', total: '1200',
    });
  });

  it('gives back the unpaid share, and claims it again after payment', async () => {
    const { company } = seller;
    // Credit still waiting for the supplier's data was never taken.
    expect(await back()).toEqual({ confirmed: true, rows: [] });
    const items = (await company.get<{ items: { documentId: string }[] }>('gst-credit?show=open')).items;
    const documentId = items[0]?.documentId ?? '';
    await company.send('post', 'gst-credit/accept', { date: OLD, documents: [{ documentId, lineId: null, note: 'Checked by phone' }] });
    expect((await back()).rows).toMatchObject([{ supplierNumber: 'SH/1', unpaid: '1200.00', cgst: '100.00', sgst: '100.00' }]);
    await company.send('post', 'gst-credit-back', { documentId, date: TODAY });
    expect((await back()).rows).toEqual([]);
    expect(await company.try('post', 'gst-credit-back', { documentId, date: TODAY })).toBe('nothing_to_post');
    expect(await company.try('post', `gst-credit/${documentId}/undo`, { date: TODAY, reason: 'Mistake' })).toBe('has_later_documents');
    expect((await company.get<GstMonth>(`gst-month?month=${TODAY.slice(0, 7)}`)).givenBack).toEqual({ ...none, taxable: '0.00', cgst: '100.00', sgst: '100.00' });

    const accounts = await company.accounts();
    const [item] = await company.get<{ id: string }[]>(`parties/${supplier}/open-items`);
    await company.send('post', 'vouchers', {
      kind: 'payment', date: TODAY, moneyAccountId: accounts.bank, partyId: supplier, accountId: null, mode: 'bank_transfer', reference: 'UTR 1',
      amount: '900', narration: null, settlements: [{ openItemId: item?.id, amount: '900' }],
    });
    // Three quarters are paid, so three quarters come back.
    expect((await back()).rows).toMatchObject([{ unpaid: '300.00', cgst: '-75.00', sgst: '-75.00' }]);
    await company.send('post', 'gst-credit-back', { documentId, date: TODAY });
    expect((await back()).rows).toEqual([]);
    expect((await company.get<GstMonth>(`gst-month?month=${TODAY.slice(0, 7)}`)).givenBack).toMatchObject({ cgst: '25.00', sgst: '25.00' });
  });
});
