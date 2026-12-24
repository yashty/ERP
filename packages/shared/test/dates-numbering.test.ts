import { describe, expect, it } from 'vitest';
import {
  createNumberSeriesSchema,
  DEFAULT_PREFIXES,
  financialYearLabel,
  financialYearOf,
  formatDocumentNumber,
  isCalendarDate,
  seriesFits,
  todayInIndia,
} from '../src/index.ts';

describe('financial year', () => {
  it('changes on 1 April', () => {
    expect(financialYearOf('2027-03-31')).toBe(2026);
    expect(financialYearOf('2027-04-01')).toBe(2027);
    expect(financialYearLabel(2026)).toBe('26-27');
    expect(financialYearLabel(2099)).toBe('99-00');
  });
  it('rejects dates that do not exist', () => {
    expect(isCalendarDate('2027-02-29')).toBe(false);
    expect(() => financialYearOf('2027-13-01')).toThrow(RangeError);
  });
  it('uses the Indian date late in the UTC evening', () => {
    expect(todayInIndia(new Date('2027-03-31T18:29:59Z'))).toBe('2027-03-31');
    expect(todayInIndia(new Date('2027-03-31T18:30:00Z'))).toBe('2027-04-01');
  });
});

describe('document numbers', () => {
  it('formats with prefix, year and padding', () => {
    expect(formatDocumentNumber({ prefix: 'INV', padWidth: 5 }, 2026, 42n)).toBe('INV/26-27/00042');
  });
  it('keeps every default series within 16 characters', () => {
    for (const prefix of Object.values(DEFAULT_PREFIXES)) {
      expect(seriesFits({ prefix, padWidth: 5 })).toBe(true);
    }
  });
  it('rejects a series that would be too long or badly formed', () => {
    const base = { documentType: 'sales_invoice', isDefault: false };
    const ok = (prefix: string, padWidth: number) =>
      createNumberSeriesSchema.safeParse({ ...base, prefix, padWidth }).success;
    expect(ok('INVA', 5)).toBe(true);
    expect(ok('INVAB', 5)).toBe(false);
    expect(ok('1A', 4)).toBe(false);
    expect(ok('A/B', 4)).toBe(false);
  });
});
