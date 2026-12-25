import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  countDays, decimal, esiPeriodStart, gratuityFor, Money, monthlyWages, type PayInput, payrollRulesSchema, pfCharges, professionalTax, wagesOf, workOutPay,
} from '../src/index.ts';

const rules = payrollRulesSchema.parse(
  JSON.parse(readFileSync(new URL('../../../apps/api/test/fixtures/fictional-payroll-rules.json', import.meta.url), 'utf8')),
);
const m = (amount: string) => Money.of(amount);
const input = (more: Partial<PayInput> = {}): PayInput => ({
  person: { pf: 'ceiling', pension: true, esi: true, gender: 'male', professionalTax: true },
  state: '27',
  month: 6,
  salary: { parts: [{ kind: 'basic', name: null, amount: '15000' }, { kind: 'allowance', name: 'House rent', amount: '10000' }], deductions: [], tax: '0.00' },
  daysInMonth: 30,
  paidDays: '30',
  extras: [],
  advances: [],
  ...more,
});
const basic = (amount: string): PayInput['salary'] => ({ parts: [{ kind: 'basic', name: null, amount }], deductions: [], tax: '0.00' });
const amounts = (result: ReturnType<typeof workOutPay>) => Object.fromEntries(result.lines.map((line) => [`${line.side} ${line.kind}`, line.amount]));

describe('Salaries', () => {
  it('counts other pay above the allowed share as wages, as in the example of the Labour Ministry', () => {
    // Labour Ministry FAQ 2: 60,000 in all, 20,000 basic and 40,000 allowances. 10,000 is above half.
    expect(wagesOf({ otherPayLimit: '50' }, m('20000'), m('40000')).toString()).toBe('30000.00');
    expect(wagesOf({ otherPayLimit: '50' }, m('30000'), m('30000')).toString()).toBe('30000.00');
    expect(monthlyWages(rules, input().salary.parts).toString()).toBe('15000.00');
  });

  it('works out a month to the paisa', () => {
    // Other pay is 10,000 of 25,000, exactly the 40% of these made-up rules: wages are the basic salary.
    const result = workOutPay(rules, input());
    expect(amounts(result)).toEqual({
      'earning basic': '15000.00', 'earning allowance': '10000.00',
      'deduction pf': '1500.00', 'deduction esi': '150.00', 'deduction professional_tax': '150.00',
      'employer pf': '300.00', 'employer pension': '1200.00', 'employer esi': '600.00',
    });
    expect(result).toMatchObject({ gross: '25000.00', deductions: '1800.00', net: '23200.00', wages: '15000.00', problems: [] });
  });

  it('pays part of a month by its days, PF to the nearest rupee and ESI up to the next one', () => {
    // 10,000.50 × 15 / 31 = 4,838.9516. PF on 4,839: 483.90. Pension 387.12. ESI on 4,838.95: 48.39 and 193.56.
    const result = workOutPay(rules, input({ salary: basic('10000.50'), daysInMonth: 31, paidDays: '15' }));
    expect(amounts(result)).toEqual({
      'earning basic': '4838.95', 'deduction pf': '484.00', 'deduction esi': '49.00', 'employer pf': '97.00', 'employer pension': '387.00', 'employer esi': '194.00',
    });
    // A whole rupee is not pushed up.
    expect(amounts(workOutPay(rules, input({ salary: basic('5000') })))).toMatchObject({ 'deduction esi': '50.00', 'employer esi': '200.00' });
  });

  it('stops PF at the limit, unless the person pays on everything', () => {
    const salary = basic('30000');
    expect(amounts(workOutPay(rules, input({ salary })))).toMatchObject({ 'deduction pf': '1800.00', 'employer pf': '360.00', 'employer pension': '1440.00' });
    const full = workOutPay(rules, input({ salary, person: { ...input().person, pf: 'full' } }));
    expect(amounts(full)).toMatchObject({ 'deduction pf': '3000.00', 'employer pf': '1560.00', 'employer pension': '1440.00' });
    expect(full).toMatchObject({ pfWages: '30000.00', insuranceWages: '18000.00', pensionWages: '18000.00' });
    const none = amounts(workOutPay(rules, input({ salary, person: { ...input().person, pf: 'none', esi: false } })));
    expect(Object.keys(none).some((key) => /pf|pension|esi/.test(key))).toBe(false);
  });

  it('sees each extra as the wage rules do', () => {
    const with_ = (kind: PayInput['extras'][number]['kind']) => workOutPay(rules, input({ salary: basic('12000'), extras: [{ kind, name: null, amount: '12000' }] }));
    expect(with_('back_pay').wages).toBe('24000.00');
    // 12,000 of 24,000 is other pay, and 9,600 is allowed: 2,400 more are wages.
    for (const kind of ['commission', 'overtime', 'bonus', 'other_pay'] as const) expect(with_(kind).wages).toBe('14400.00');
    for (const kind of ['gratuity', 'leave_pay', 'expenses'] as const) expect(with_(kind)).toMatchObject({ wages: '12000.00', gross: '24000.00' });
    expect(with_('other_deduction')).toMatchObject({ gross: '12000.00', problems: ['over_limit', 'below_zero'] });
    const typed = workOutPay(rules, input({ extras: [{ kind: 'income_tax', name: null, amount: '500' }, { kind: 'professional_tax', name: null, amount: '0' }] }));
    expect(amounts(typed)).toMatchObject({ 'deduction income_tax': '500.00' });
    expect(amounts(typed)).not.toHaveProperty(['deduction professional_tax']);
  });

  it('never takes more than the law allows: an advance waits', () => {
    // 60% of 1,000 is 600. PF takes 100, so 500 are left for two advances.
    const result = workOutPay(rules, input({
      salary: basic('1000'), person: { ...input().person, esi: false, professionalTax: false }, advances: [{ id: 'a', due: '300' }, { id: 'b', due: '900' }],
    }));
    expect(result.lines.filter((line) => line.kind === 'advance').map((line) => [line.advanceId, line.amount])).toEqual([['a', '300.00'], ['b', '200.00']]);
    expect(result).toMatchObject({ deductions: '600.00', net: '400.00', problems: [] });
  });

  it('takes nothing that was agreed for each month from someone who was not there', () => {
    const salary = { ...basic('15000'), deductions: [{ name: 'Room', amount: '1000' }], tax: '700' };
    expect(workOutPay(rules, input({ salary, paidDays: '0' }))).toMatchObject({ lines: [], gross: '0.00', net: '0.00', problems: [] });
    expect(amounts(workOutPay(rules, input({ salary })))).toMatchObject({ 'deduction salary_deduction': '1000.00', 'deduction income_tax': '700.00' });
  });

  it('knows professional tax by state, person and month, and never guesses', () => {
    const tax = (more: object) => String(professionalTax(rules, { state: '27', gender: 'male', month: 6, salary: m('25000'), ...more }));
    expect(tax({})).toBe('150.00');
    expect(tax({ month: 2 })).toBe('250.00');
    expect(tax({ salary: m('12000') })).toBe('110.00');
    expect(tax({ salary: m('9000') })).toBe('0.00');
    expect(tax({ gender: 'female', salary: m('22000') })).toBe('0.00');
    expect(tax({ state: '07' })).toBe('0.00');
    expect(tax({ state: '33' })).toBe('by_hand');
    expect(tax({ state: '29' })).toBe('null');
    expect(workOutPay(rules, input({ state: '29' })).problems).toEqual(['state_unknown']);
    expect(workOutPay(rules, input({ state: null })).problems).toEqual(['state_missing']);
    expect(workOutPay(rules, input({ state: '33' })).problems).toEqual(['by_hand']);
    expect(workOutPay(rules, input({ state: '33', extras: [{ kind: 'professional_tax', name: null, amount: '208' }] })).problems).toEqual([]);
  });

  it('adds what the company owes the PF office on top, at least the minimum', () => {
    const charges = (pf: string, insurance: string) => Object.values(pfCharges(rules, { pf: m(pf), insurance: m(insurance) })).map(String);
    expect(charges('100000', '90000')).toEqual(['360.00', '600.00']);
    expect(charges('10000', '10000')).toEqual(['40.00', '300.00']);
    expect(charges('0', '0')).toEqual(['0.00', '0.00']);
  });

  it('counts years for gratuity: more than six months are a year', () => {
    const of = (leftOn: string) => gratuityFor(rules, { joinedOn: '2015-01-01', leftOn, wages: m('26000') });
    expect(of('2020-06-30')).toEqual({ years: 5, amount: '75000.00', enough: true });
    expect(of('2020-07-01')).toEqual({ years: 6, amount: '90000.00', enough: true });
    expect(of('2019-12-30')).toEqual({ years: 5, amount: '75000.00', enough: false });
    expect(gratuityFor(rules, { joinedOn: '1980-01-01', leftOn: '2025-01-01', wages: m('90000') }).amount).toBe('1500000.00');
  });

  it('finds the start of an ESI period and counts days', () => {
    expect(['2026-04-01', '2026-12-01', '2026-02-01'].map((month) => esiPeriodStart(rules, month))).toEqual(['2026-04-01', '2026-10-01', '2025-10-01']);
    const marks = `${'P'.repeat(10)}HHAALWF${'-'.repeat(14)}`;
    expect(countDays(marks, { joinedOn: '2020-01-01', leftOn: null }, '2026-01-01')).toEqual({ employed: 31, paid: '14', unpaid: '3', missing: 14, leave: 1 });
    expect(countDays(marks, { joinedOn: '2026-01-10', leftOn: '2026-01-17' }, '2026-01-01')).toMatchObject({ employed: 8, paid: '5', unpaid: '3', missing: 0 });
  });

  it('always adds up, whatever goes in', () => {
    const amount = fc.integer({ min: 1, max: 20_000_000 }).map((paise) => decimal(String(paise)).dividedBy(100).toFixed(2));
    const extra = fc.record({ kind: fc.constantFrom('back_pay', 'commission', 'bonus', 'gratuity', 'expenses', 'other_deduction', 'income_tax' as const), name: fc.constant(null), amount });
    void fc.assert(
      fc.property(amount, fc.array(amount, { maxLength: 4 }), fc.integer({ min: 0, max: 62 }), fc.array(extra, { maxLength: 4 }), fc.array(amount, { maxLength: 3 }), fc.constantFrom('none', 'ceiling', 'full'), fc.boolean(),
        (core, allowances, halves, extras, dues, pf, esi) => {
          const result = workOutPay(rules, input({
            salary: { parts: [{ kind: 'basic', name: null, amount: core }, ...allowances.map((a) => ({ kind: 'allowance' as const, name: 'x', amount: a }))], deductions: [], tax: '0' },
            daysInMonth: 31, paidDays: String(halves / 2), extras: extras, advances: dues.map((due, i) => ({ id: String(i), due })),
            person: { pf: pf as 'none', pension: true, esi, gender: 'male', professionalTax: true },
          }));
          const sum = (side: string) => Money.sum(result.lines.filter((line) => line.side === side).map((line) => m(line.amount)));
          expect(sum('earning').toString()).toBe(result.gross);
          expect(sum('deduction').toString()).toBe(result.deductions);
          expect(m(result.gross).minus(m(result.deductions)).toString()).toBe(result.net);
          expect(result.lines.every((line) => m(line.amount).compare(Money.ZERO) > 0)).toBe(true);
          if (!result.problems.includes('over_limit')) expect(decimal(result.deductions).lte(decimal(result.wages).times('0.6'))).toBe(true);
          else expect(result.lines.some((line) => line.kind === 'advance')).toBe(false);
        }),
    );
  });
});
