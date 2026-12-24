import Decimal from 'decimal.js';

/**
 * Exact money. This file holds the only rounding rule in the system:
 * half away from zero, to 2 decimals (docs/design/03-posting-rules.md).
 */
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type DecimalInput = string | Decimal;

const DECIMAL_TEXT = /^-?\d+(\.\d+)?$/;

/** Accepts text or Decimal. JavaScript numbers are refused on purpose. */
export function decimal(value: DecimalInput): Decimal {
  if (typeof value === 'string') {
    if (!DECIMAL_TEXT.test(value)) throw new TypeError(`Not a decimal: "${value}"`);
    return new D(value);
  }
  if (!Decimal.isDecimal(value)) throw new TypeError('Money must be text or Decimal, not a number');
  return new D(value.toFixed());
}

export class Money {
  static readonly ZERO = new Money(new D(0));

  private constructor(private readonly value: Decimal) {}

  /** For amounts that are already exact paise. Throws rather than silently rounding. */
  static of(value: DecimalInput): Money {
    const d = decimal(value);
    if (d.decimalPlaces() > 2) throw new RangeError(`${d.toFixed()} has more than 2 decimals`);
    return new Money(d);
  }

  static round(value: DecimalInput): Money {
    return new Money(decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
  }

  static sum(items: readonly Money[]): Money {
    return items.reduce((total, item) => total.plus(item), Money.ZERO);
  }

  plus(other: Money): Money {
    return new Money(this.value.plus(other.value));
  }

  minus(other: Money): Money {
    return new Money(this.value.minus(other.value));
  }

  negate(): Money {
    return new Money(this.value.negated());
  }

  abs(): Money {
    return new Money(this.value.abs());
  }

  /** Multiply by a quantity or rate, then round. */
  times(factor: DecimalInput): Money {
    return Money.round(this.value.times(decimal(factor)));
  }

  percent(rate: DecimalInput): Money {
    return Money.round(this.value.times(decimal(rate)).dividedBy(100));
  }

  toNearestRupee(): Money {
    return new Money(this.value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP));
  }

  /**
   * Split by weight so the parts always add up to the whole. Leftover paise go to
   * the largest remainders; ties go to the earlier line.
   */
  allocate(weights: readonly DecimalInput[]): Money[] {
    const w = weights.map(decimal);
    const total = w.reduce((a, b) => a.plus(b), new D(0));
    if (w.some((x) => x.isNegative()) || !total.isPositive() || total.isZero()) {
      throw new RangeError('Weights must be zero or more, and not all zero');
    }
    const sign = this.value.isNegative() ? -1 : 1;
    const paise = this.value.abs().times(100);
    const parts = w.map((weight, index) => {
      const exact = paise.times(weight).dividedBy(total);
      const whole = exact.floor();
      return { index, whole, remainder: exact.minus(whole) };
    });
    let left = paise.minus(parts.reduce((a, p) => a.plus(p.whole), new D(0))).toNumber();
    const byRemainder = [...parts].sort(
      (a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index,
    );
    for (const part of byRemainder) {
      if (left <= 0) break;
      part.whole = part.whole.plus(1);
      left -= 1;
    }
    return parts.map((p) => new Money(p.whole.times(sign).dividedBy(100)));
  }

  equals(other: Money): boolean {
    return this.value.equals(other.value);
  }

  compare(other: Money): number {
    return this.value.comparedTo(other.value);
  }

  isZero(): boolean {
    return this.value.isZero();
  }

  /** The form used by the API and the database. */
  toString(): string {
    return this.value.isZero() ? '0.00' : this.value.toFixed(2);
  }

  toJSON(): string {
    return this.toString();
  }
}
