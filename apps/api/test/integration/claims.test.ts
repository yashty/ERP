import { type ClaimDetail, type ClaimList } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

/** Claims on suppliers: what was claimed, accepted, and is still to come. */

const { TODAY } = Seller;

describe('claims on suppliers', () => {
  let seller: Seller;
  let supplier: string;
  beforeAll(async () => {
    seller = await Seller.create();
    supplier = await seller.company.party('Bharat Mills', 'supplier', {});
  });

  it('follows a claim until the money has come', async () => {
    const { company } = seller;
    const { id, number } = await company.send<{ id: string; number: string }>('post', 'claims', {
      partyId: supplier, kind: 'expiry', date: TODAY, amount: '500', details: '20 packs past date',
    });
    expect(number).toMatch(/^CLM/);
    const entry = (kind: string, amount: string) => company.try('post', `claims/${id}/entries`, { kind, date: TODAY, amount, reference: 'CN 7' });
    expect((await company.get<ClaimList>('claims')).open).toBe('500.00');
    expect(await entry('received', '600')).toBe('validation_failed');
    expect(await entry('decided', '400')).toBe('ok');
    expect(await entry('received', '150')).toBe('ok');
    expect(await company.get<ClaimDetail>(`claims/${id}`)).toMatchObject({ state: 'accepted', accepted: '400.00', received: '150.00', open: '250.00' });
    expect(await entry('decided', '100')).toBe('validation_failed');
    expect(await entry('received', '-200')).toBe('validation_failed');
    expect(await entry('received', '250')).toBe('ok');
    expect(await company.get<ClaimList>('claims')).toEqual({ items: [], open: '0.00' });
    expect((await company.get<ClaimList>('claims?show=all')).items).toMatchObject([{ state: 'settled' }]);
  });
});
