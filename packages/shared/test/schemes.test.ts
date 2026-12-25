import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applySchemes, createSchemeSchema, type SchemeRule } from '../src/index.ts';

const rule = (more: Partial<SchemeRule>): SchemeRule => ({
  name: 'Offer', itemId: 'tea', buyQuantity: '10', freeItemId: 'tea', freeQuantity: '1', discount: null, priceListId: null, ...more,
});
const goods = (quantity: string, itemId = 'tea') => ({ itemId, quantity });
const discount = (name: string, buyQuantity: string, percent: string, more: Partial<SchemeRule> = {}) =>
  rule({ name, buyQuantity, discount: percent, freeItemId: null, freeQuantity: null, ...more });

describe('schemes', () => {
  it('gives free goods for every full step, over all lines of the item', () => {
    const free = (...quantities: string[]) => applySchemes([rule({})], quantities.map((q) => goods(q))).free.map((f) => f.quantity);
    expect(free('9.999')).toEqual([]);
    expect(free('10')).toEqual(['1']);
    expect(free('6', '4')).toEqual(['1']);
    expect(free('39')).toEqual(['3']);
    expect(applySchemes([rule({})], [goods('50', 'rice')])).toEqual({ discounts: [], free: [] });
  });

  it('takes the highest step reached and does not add a lower one, with the own price list first', () => {
    const rules = [rule({ name: 'Small' }), rule({ name: 'Big', buyQuantity: '50', freeQuantity: '8' }), discount('Five', '10', '5'), discount('Seven', '100', '7'), discount('Own', '10', '6', { priceListId: 'list' })];
    expect(applySchemes(rules, [goods('60')])).toEqual({
      discounts: [{ itemId: 'tea', discount: '6', scheme: 'Own' }],
      free: [{ itemId: 'tea', quantity: '8', scheme: 'Big' }],
    });
    expect(applySchemes(rules, [goods('100')])).toMatchObject({ discounts: [{ discount: '7' }], free: [{ quantity: '16' }] });
  });

  it('adds up one free thing that comes with several items', () => {
    const rules = [rule({ name: 'A', freeItemId: 'cup' }), rule({ name: 'B', itemId: 'rice', buyQuantity: '5', freeItemId: 'cup', freeQuantity: '2' })];
    expect(applySchemes(rules, [goods('20'), goods('5', 'rice')]).free).toEqual([{ itemId: 'cup', quantity: '4', scheme: 'A, B' }]);
  });

  it('never gives a larger share than the offer, and never less for more', () => {
    void fc.assert(
      fc.property(fc.integer({ min: 1, max: 500 }), fc.integer({ min: 1, max: 50 }), fc.integer({ min: 1, max: 9 }), (bought, buy, free) => {
        const given = (quantity: number) => Number(applySchemes([rule({ buyQuantity: String(buy), freeQuantity: String(free) })], [goods(String(quantity))]).free[0]?.quantity ?? 0);
        expect(given(bought) * buy).toBeLessThanOrEqual(bought * free);
        expect(given(bought + 1)).toBeGreaterThanOrEqual(given(bought));
      }),
    );
  });

  it('a scheme gives either goods or a discount', () => {
    const id = '0190b7a0-0000-7000-8000-000000000001';
    const scheme = { name: 'Diwali', itemId: id, buyQuantity: '10', freeItemId: id, freeQuantity: '1', discount: null, priceListId: null, validFrom: '2026-10-01', validTo: null, isActive: true };
    const ok = (more: object) => createSchemeSchema.safeParse({ ...scheme, ...more }).success;
    expect(ok({})).toBe(true);
    expect(ok({ freeItemId: null, freeQuantity: null, discount: '5' })).toBe(true);
    expect(ok({ discount: '5' })).toBe(false);
    expect(ok({ freeQuantity: null })).toBe(false);
    expect(ok({ freeItemId: null, freeQuantity: null, discount: '100' })).toBe(false);
    expect(ok({ validTo: '2026-09-30' })).toBe(false);
  });
});
