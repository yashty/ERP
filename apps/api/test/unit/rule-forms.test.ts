import { readFileSync } from 'node:fs';
import type { TaxRules } from '@erp/shared';
import { describe, expect, it } from 'vitest';
import { changes, FIELDS, KINDS, readForm, SCHEMAS, valuesFrom } from '../../src/console/rule-forms.ts';

const fixture = (kind: 'tax' | 'payroll') =>
  SCHEMAS[kind].parse(JSON.parse(readFileSync(new URL(`../fixtures/fictional-${kind === 'tax' ? '' : 'payroll-'}rules.json`, import.meta.url), 'utf8')));
const own = { code: 'NEW-1', effectiveFrom: '2027-04-01', confirmedBy: 'A CA', confirmedOn: '2027-03-01' };

describe('the rule forms of the console', () => {
  it.each(KINDS)('asks for every entry of the %s rules, and loses none', (kind) => {
    const asked = new Set(FIELDS[kind].map(({ path }) => path.split('.')[0]));
    expect([...asked, 'fictional'].toSorted()).toEqual(Object.keys(SCHEMAS[kind].shape).toSorted());
    const rules = fixture(kind);
    const read = readForm(kind, { ...valuesFrom(kind, rules), ...own }, true);
    expect(read).toEqual({ problems: null, rules: { ...rules, ...own } });
    expect(changes(kind, rules, read.rules).map(({ label }) => label)).toEqual(['In force from']);
  });

  it('does not call a change what is only another order of keys', () => {
    const rules = fixture('tax') as TaxRules;
    const { noAddress, ...rest } = rules.placeOfSupply;
    expect(changes('tax', rules, { ...rules, placeOfSupply: { noAddress, ...rest } })).toEqual([]);
  });

  it('copies neither the name nor the confirmation of an earlier set', () => {
    const values = valuesFrom('tax', fixture('tax'));
    expect(Object.keys(values).filter((path) => path === 'code' || path.startsWith('confirmed') || path === 'effectiveFrom')).toEqual([]);
  });

  it('takes blank boxes as not decided', () => {
    const values = { ...valuesFrom('tax', fixture('tax')), ...own, 'jobWork.inputMonths': '', 'selfInvoice.withinDays': '', 'selfInvoice.eInvoiceFrom': '', creditNoteUntil: '' };
    expect(readForm('tax', values, false).rules).toMatchObject({ jobWork: null, selfInvoice: null, creditNoteUntil: null, creditBack: { afterDays: 180 } });
  });

  it('says in the words of the form what is wrong', () => {
    const values = { ...valuesFrom('payroll', fixture('payroll')), ...own, 'pf.employee': '', 'esi.periodStarts': '[4,', confirmedBy: '' };
    expect(readForm('payroll', values, false).problems?.map(({ label }) => label)).toEqual(
      expect.arrayContaining(['ESI: months in which cover is decided', 'PF: employee (%)', 'Confirmed by']),
    );
  });
});
