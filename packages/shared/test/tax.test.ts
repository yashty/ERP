import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { GST_PARTS, Money, needsBuyerAddress, placeOfSupply, setOff, sumOfTax, type TaxParts, taxOn, taxRulesSchema } from '../src/index.ts';

const file = JSON.parse(readFileSync(new URL('../../../apps/api/test/fixtures/fictional-rules.json', import.meta.url), 'utf8')) as object;
const rules = taxRulesSchema.parse(file);
const money = fc.integer({ min: 0, max: 10_000_000 }).map((n) => Money.of((n / 100).toFixed(2)));
const parts = fc.record({ cgst: money, sgst: money, igst: money, cess: money });

describe('GST from a rule file', () => {
  it('refuses a file whose shares do not add up, or that names no source', () => {
    expect(taxRulesSchema.safeParse({ ...file, sameState: [{ part: 'cgst', share: '0.6' }, { part: 'sgst', share: '0.5' }] }).success).toBe(false);
    expect(taxRulesSchema.safeParse({ ...file, sources: [] }).success).toBe(false);
  });

  it('asks for the state when the rules do not say what to do without one', () => {
    const sale = { treatment: 'unregistered' as const, seller: '27', billTo: null, shipTo: null, sentToAnother: false };
    expect(placeOfSupply(rules, sale)).toBe('27');
    expect(placeOfSupply({ ...rules, placeOfSupply: { ...rules.placeOfSupply, noAddress: 'refuse' } }, sale)).toBeNull();
  });

  it('asks for the address of unregistered buyers from the amount in the rules, and always when they are silent', () => {
    const needs = (taxable: string, buyerAddressFrom = rules.buyerAddressFrom, treatment = 'unregistered') =>
      needsBuyerAddress({ ...rules, buyerAddressFrom }, { treatment, taxable: Money.of(taxable) });
    expect([needs('39999.99'), needs('40000'), needs('40000', undefined, 'registered'), needs('40000', null)]).toEqual([false, true, false, false]);
    const silent = taxRulesSchema.parse({ ...file, buyerAddressFrom: undefined });
    expect([needs('0.01', silent.buyerAddressFrom), needs('0', silent.buyerAddressFrom)]).toEqual([true, false]);
  });

  it('tax inside the state and outside it never differ by more than a paisa', async () => {
    await fc.assert(
      fc.property(money, fc.constantFrom(...rules.rates), (taxable, gstRate) => {
        const rate = { treatment: 'taxable' as const, gstRate, cessRate: '0' };
        const near = sumOfTax(taxOn(rules, taxable, rate, false));
        const far = sumOfTax(taxOn(rules, taxable, rate, true));
        expect(near.minus(far).abs().compare(Money.of('0.01'))).toBeLessThanOrEqual(0);
      }),
    );
  });

  it('credit is used at most once and never pays more than is owed', async () => {
    await fc.assert(
      fc.property(parts, parts, (owed: TaxParts, credit: TaxParts) => {
        const { toPay, creditUsed } = setOff(rules, owed, credit);
        for (const part of GST_PARTS) {
          expect(toPay[part].compare(Money.ZERO)).toBeGreaterThanOrEqual(0);
          expect(creditUsed[part].compare(credit[part])).toBeLessThanOrEqual(0);
        }
        expect(sumOfTax(owed).minus(sumOfTax(creditUsed)).toString()).toBe(sumOfTax(toPay).toString());
        // Cess and GST do not pay each other.
        expect(creditUsed.cess.equals(owed.cess.minus(toPay.cess))).toBe(true);
      }),
    );
  });
});
