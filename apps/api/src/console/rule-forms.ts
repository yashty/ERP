import { payrollRulesSchema, taxRulesSchema, todayInIndia } from '@erp/shared';
import { z } from 'zod';

/** What the console asks for, and how a filled form becomes a rule file. */

export const KINDS = ['tax', 'payroll'] as const;
export type Kind = (typeof KINDS)[number];
export const TITLES: Record<Kind, string> = { tax: 'GST rules', payroll: 'Payroll rules' };
export const SCHEMAS = { tax: taxRulesSchema, payroll: payrollRulesSchema };

/**
 * `text` and `number` are left out when blank, so the check says they are missing. `blank-null` means
 * something when blank. `list` is typed as JSON, for what does not fit a box.
 */
type Type = 'text' | 'number' | 'blank-null' | 'yes-no' | 'list' | 'date';
export interface Field {
  path: string;
  label: string;
  type: Type;
  hint?: string;
}
const field = (path: string, label: string, type: Type = 'text', hint?: string): Field => ({ path, label, type, ...(hint ? { hint } : {}) });

const ABOUT: Field[] = [
  field('code', 'Code', 'text', 'A new name, such as IN-2027-04. Capitals, digits and hyphens.'),
  field('effectiveFrom', 'In force from', 'date'),
  field('confirmedBy', 'Confirmed by', 'text', 'Name and membership number of who checked the official texts.'),
  field('confirmedOn', 'Confirmed on', 'date'),
  field('sources', 'Sources', 'list', '[{"rule": "rates", "reference": "Notification …", "url": "https://…"}]'),
];

export const FIELDS: Record<Kind, Field[]> = {
  tax: [
    ...ABOUT,
    field('rates', 'GST rates that items may have', 'list', '["5", "18"]'),
    field('sameState', 'Split within a state', 'list', '[{"part": "cgst", "share": "0.5"}, {"part": "sgst", "share": "0.5"}]'),
    field('otherState', 'Split between states', 'list', '[{"part": "igst", "share": "1"}]'),
    field('alwaysOtherState', 'Buyers who always pay IGST', 'list', '["sez"]'),
    field('placeOfSupply', 'Place of supply', 'list'),
    field('buyerAddressFrom', 'Unregistered buyer needs an address from (₹)', 'blank-null', 'Blank: never.'),
    field('chargesTaxedWithGoods', 'Freight carries the tax of the goods', 'yes-no'),
    field('freeGoodsWithSale', 'Free goods beside paid goods carry no GST', 'yes-no'),
    field('transfersBetweenGstins', 'Transfers between own GSTINs are taxed', 'yes-no'),
    field('jobWork.inputMonths', 'Months for goods to return from a job worker', 'number', 'Blank: not decided, and job work with GST is refused.'),
    field('selfInvoice.withinDays', 'Days to make a self-invoice', 'number', 'Blank: not decided, and none can be made.'),
    field('selfInvoice.eInvoiceFrom', 'Self-invoices need an e-invoice from', 'blank-null', 'YYYY-MM-DD. Blank: not decided.'),
    field('creditBack.afterDays', 'Days before unpaid credit goes back', 'number', 'Blank: not decided, and nothing is offered.'),
    field('creditNoteUntil', 'Last day for a credit note with GST (MM-DD)', 'blank-null', 'Of the next year. Blank: no limit.'),
    field('eInvoiceFor', 'Buyers whose invoices go to the portal', 'list', '["registered", "sez"]'),
    field('setOff', 'Order in which credit pays tax', 'list'),
  ],
  payroll: [
    ...ABOUT,
    field('otherPayLimit', 'Other pay counts as wages above (% of all pay)'),
    field('deductionLimit', 'Most that may be deducted (% of wages)'),
    field('pf.employee', 'PF: employee (%)'),
    field('pf.employer', 'PF: employer (%)'),
    field('pf.pension', 'PF: pension part of the employer share (%)'),
    field('pf.wageLimit', 'PF: wage limit (₹)'),
    field('pf.insurance', 'PF: insurance (%)'),
    field('pf.admin', 'PF: administration (%)'),
    field('pf.adminMinimum', 'PF: least administration charge a month (₹)'),
    field('esi.employee', 'ESI: employee (%)'),
    field('esi.employer', 'ESI: employer (%)'),
    field('esi.wageLimit', 'ESI: wage limit (₹)'),
    field('esi.periodStarts', 'ESI: months in which cover is decided', 'list', '[4, 10]'),
    field('professionalTax', 'Professional tax by state', 'list'),
    field('gratuity.daysPerYear', 'Gratuity: days of wages for a year', 'number'),
    field('gratuity.daysInMonth', 'Gratuity: days in a month', 'number'),
    field('gratuity.minYears', 'Gratuity: years of service needed', 'number'),
    field('gratuity.limit', 'Gratuity: most payable (₹)'),
  ],
};
/** Groups that are `null` as a whole when their first box is blank: nobody has decided. */
const UNDECIDED: Record<Kind, string[]> = { tax: ['jobWork', 'selfInvoice', 'creditBack'], payroll: [] };

export type Values = Record<string, string>;
const at = (rules: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | null | undefined)?.[key], rules);

/** The database keeps keys in an order of its own, so they are sorted before anything is shown or compared. */
const sorted = (_key: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b))) : value;
const shown = (value: unknown, type: Type): string => {
  if (value === undefined) return '';
  if (type === 'list') return JSON.stringify(value, sorted, 2);
  // Blank for `null`, and for a box that should hold a list.
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
};

/** The boxes, filled from an earlier set. What names and confirms a set is never copied. */
export function valuesFrom(kind: Kind, rules: unknown): Values {
  const own = new Set(['code', 'effectiveFrom', 'confirmedBy', 'confirmedOn']);
  return Object.fromEntries(FIELDS[kind].filter(({ path }) => !own.has(path)).map(({ path, type }) => [path, shown(at(rules, path), type)]));
}

export interface Problem {
  label: string;
  message: string;
}
export type Read<T> = { rules: T; problems: null } | { rules: null; problems: Problem[] };

/** A filled form as a rule file, checked with the same rules as a loaded file. */
export function readForm(kind: Kind, values: Values, fictional: boolean): Read<z.infer<(typeof SCHEMAS)[Kind]>> {
  const rules: Record<string, unknown> = { fictional };
  const problems: Problem[] = [];
  for (const { path, label, type } of FIELDS[kind]) {
    const text = (values[path] ?? '').trim();
    let value: unknown;
    if (type === 'blank-null') value = text || null;
    else if (!text) continue;
    else if (type === 'number') value = /^\d+$/.test(text) ? Number(text) : text;
    else if (type === 'yes-no') value = text === 'true';
    else if (type === 'list') {
      try {
        value = JSON.parse(text);
      } catch {
        problems.push({ label, message: 'This is not valid JSON. Check the brackets, commas and quotes.' });
        continue;
      }
    } else value = text;
    const [group = '', key] = path.split('.');
    if (key === undefined) rules[group] = value;
    else ((rules[group] ??= {}) as Record<string, unknown>)[key] = value;
  }
  for (const group of UNDECIDED[kind]) {
    const inside = rules[group] as Record<string, unknown> | undefined;
    if (!inside || Object.values(inside).every((value) => value === null)) rules[group] = null;
  }
  const result = SCHEMAS[kind].safeParse(rules);
  if (result.success && problems.length === 0) return { rules: result.data, problems: null };
  const label = (path: string) => FIELDS[kind].find((f) => path === f.path || path.startsWith(`${f.path}.`))?.label ?? path;
  const found = result.success ? [] : result.error.issues.map((issue) => ({ label: label(issue.path.map(String).join('.')), message: issue.message }));
  return { rules: null, problems: [...problems, ...found] };
}

export interface Change {
  label: string;
  before: string;
  after: string;
}
/** What differs from the set in force until then. */
export function changes(kind: Kind, before: unknown, after: unknown): Change[] {
  return FIELDS[kind]
    .filter(({ path }) => !['code', 'confirmedBy', 'confirmedOn'].includes(path))
    .map(({ path, label, type }) => ({ label, before: shown(at(before, path), type), after: shown(at(after, path), type) }))
    .filter((change) => change.before !== change.after);
}

export const isPast = (date: string) => date < todayInIndia();
