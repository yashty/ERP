import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Money } from '../src/index.ts';

const paise = fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n });
const toMoney = (p: bigint) => {
  const abs = (p < 0n ? -p : p).toString().padStart(3, '0');
  return Money.of(`${p < 0n ? '-' : ''}${abs.slice(0, -2)}.${abs.slice(-2)}`);
};

describe('Money', () => {
  it('rounds half away from zero', () => {
    expect(Money.round('1.005').toString()).toBe('1.01');
    expect(Money.round('-1.005').toString()).toBe('-1.01');
    expect(Money.round('1.0049').toString()).toBe('1.00');
    expect(Money.of('10.50').toNearestRupee().toString()).toBe('11.00');
    expect(Money.round('-0.001').toString()).toBe('0.00');
  });

  it('refuses JavaScript numbers, junk and hidden precision', () => {
    expect(() => Money.of(0.1 as never)).toThrow(TypeError);
    expect(() => Money.of('1e3')).toThrow(TypeError);
    expect(() => Money.of('1.001')).toThrow(RangeError);
  });

  it('matches the worked example in the posting rules', () => {
    const taxable = Money.of('80').times('40');
    expect(taxable.toString()).toBe('3200.00');
    expect(taxable.percent('9').toString()).toBe('288.00');
  });

  it('addition is exact (property)', async () => {
    await fc.assert(
      fc.property(paise, paise, (a, b) => {
        expect(toMoney(a).plus(toMoney(b)).toString()).toBe(toMoney(a + b).toString());
      }),
    );
  });

  it('split amounts always add up to the original (property)', async () => {
    const weight = fc.integer({ min: 0, max: 1_000_000 });
    await fc.assert(
      fc.property(paise, fc.array(weight, { minLength: 1, maxLength: 40 }), (p, weights) => {
        fc.pre(weights.some((w) => w > 0));
        const parts = toMoney(p).allocate(weights.map(String));
        expect(Money.sum(parts).toString()).toBe(toMoney(p).toString());
        parts.forEach((part, i) => {
          if (weights[i] === 0) expect(part.isZero()).toBe(true);
        });
      }),
    );
  });
});
