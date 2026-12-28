import type { CustomerTerms, Party, SalesSetting } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

const { TODAY, HOME } = Seller;
const GSTIN = '27PQRST5678K1Z1';

describe('GST checks on parties and invoices', () => {
  let seller: Seller;
  beforeAll(async () => {
    seller = await Seller.create();
  });
  const read = (id: string) => seller.company.get<Party>(`parties/${id}`);
  const save = async (id: string, change: object) => {
    const party: Record<string, unknown> = await read(id);
    for (const key of ['id', 'credit', 'gstinCheck']) delete party[key];
    return seller.company.try('put', `parties/${id}`, { ...party, ...change });
  };
  const body = (name: string, more: object) => ({
    name, isCustomer: true, isSupplier: false, gstTreatment: 'registered', gstin: GSTIN, contactName: null, phone: null, email: null,
    priceListId: null, addresses: [HOME], isActive: true, ...more,
  });

  it('wants the billing address in the state of the GSTIN, and lets goods go anywhere', async () => {
    const elsewhere = { ...HOME, label: 'Site', stateCode: '24' };
    expect(await seller.company.try('post', 'parties', body('Wrong', { addresses: [elsewhere] }))).toBe('validation_failed');
    expect(await seller.company.try('post', 'parties', body('Two places', { addresses: [HOME, elsewhere] }))).toBe('ok');
  });

  it('keeps what was seen on the portal until the GSTIN changes', async () => {
    const id = await seller.registered('Checked Shop');
    const check = { status: 'cancelled', checkedOn: TODAY, legalName: 'Checked Shop LLP' };
    expect(await save(id, { gstinCheck: check })).toBe('ok');
    expect((await read(id)).gstinCheck).toEqual(check);
    expect((await seller.company.get<CustomerTerms>(`customers/${id}/terms`)).gstinStatus).toBe('cancelled');
    // Left out, it stays.
    expect(await save(id, { phone: '9876543210' })).toBe('ok');
    expect((await read(id)).gstinCheck).toEqual(check);
    expect(await save(id, { gstinCheck: { ...check, checkedOn: '2999-01-01' } })).toBe('validation_failed');
    expect(await save(id, { gstin: '27ABCDE1234F1Z5' })).toBe('ok');
    expect((await read(id)).gstinCheck).toBeNull();
  });

  it('refuses an invoice whose HSN is shorter than the company asks', async () => {
    const customer = await seller.registered('HSN Shop');
    const tea = await seller.goods('Tea', '10', '50', { hsnCode: '0902' });
    const invoice = () => seller.company.try('post', 'invoices', seller.invoiceBody(customer, [{ itemId: tea.itemId, unitId: tea.unitId, quantity: '1', price: '100' }]));
    const digits = async (hsnDigits: 4 | 6 | null) => {
      const { rowVersion, roundTotal, overdueDays, terms, bankDetails, eInvoice } = await seller.company.get<SalesSetting>('sales-settings');
      await seller.company.send('put', 'sales-settings', { rowVersion, roundTotal, overdueDays, terms, bankDetails, eInvoice, hsnDigits });
    };
    expect(await invoice()).toBe('ok');
    await digits(6);
    expect(await invoice()).toBe('hsn_too_short');
    await digits(4);
    expect(await invoice()).toBe('ok');
  });
});
