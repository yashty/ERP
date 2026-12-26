import type { BillDraft, PhotoLine, Unbilled } from '@erp/shared';
import { describe, expect, it } from 'vitest';
import { placeAll, unitOf } from '../lib/bill-draft.ts';

const rice = { id: 'rice', name: 'Rice', unitId: 'pcs', packs: [{ unitId: 'box', quantity: '12' }], trackBatch: false, trackExpiry: false };
const line = (more: Partial<PhotoLine> = {}): PhotoLine => ({
  name: 'RICE', item: rice, unitId: 'pcs', unit: 'PCS', quantity: '24', price: '10', discount: null, batch: null, expiryDate: null, mrp: null, ...more,
});
const received = (id: string, more: object = {}) =>
  ({ id, itemId: 'rice', unitId: 'pcs', left: '24', price: '9', discount: '0', ...more }) as Unbilled[number];
const place = (lines: PhotoLine[], unbilled: Unbilled) => placeAll({ lines } as BillDraft, unbilled);

describe('a bill read from a photo', () => {
  it('goes to goods that were received, so that they do not come into stock twice', () => {
    const { picked, goods, unknown } = place([line()], [received('a', { left: '5' }), received('b'), received('other', { itemId: 'oil' })]);
    expect(goods).toEqual([]);
    expect(unknown).toEqual([]);
    expect([...picked].filter(([, row]) => row.on)).toEqual([['b', { on: true, quantity: '24', price: '10', discount: '0' }]]);
  });

  it('counts in the unit of the receipt, or asks', () => {
    const inBoxes = line({ unitId: 'box', unit: 'BOX', quantity: '2', price: '120' });
    expect(place([inBoxes], [received('a')]).picked.get('a')).toMatchObject({ on: true, quantity: '24', price: '10' });
    expect(place([line({ quantity: '6' })], [received('a', { unitId: 'box', left: '1' })]).picked.get('a')).toMatchObject({ quantity: '0.5', price: '120' });
    expect(place([line({ quantity: '5' })], [received('a', { unitId: 'box', left: '1' })]).picked.get('a')).toMatchObject({ quantity: '' });
    expect(place([line({ unitId: null, unit: 'BUNDLE' })], [received('a')]).picked.get('a')).toMatchObject({ on: true, quantity: '', price: '' });
  });

  it('uses each receipt once, and keeps lines without an item apart', () => {
    const { picked, goods, unknown } = place([line(), line({ item: null }), line({ quantity: '1' })], [received('a')]);
    expect(picked.get('a')?.quantity).toBe('24');
    expect(goods.map((entry) => entry.line.quantity)).toEqual(['1']);
    expect(unknown).toEqual([1]);
  });

  it('knows no unit when the bill names a strange one', () => {
    expect(unitOf(line({ unitId: null, unit: 'BUNDLE' }), rice)).toBeNull();
    expect(unitOf(line({ unitId: null, unit: null }), rice)).toBe('pcs');
  });
});
