import { z } from 'zod';
import { dateSchema, moneySchema, positiveMoneySchema } from './accounting.ts';
import { STATE_CODES } from './gst.ts';
import { decimal, Money } from './money.ts';
import { rateSchema } from './tax.ts';

/**
 * Employees, attendance, advances and the monthly pay run (docs/adr/0033-payroll.md).
 * Rates are data, never code: a rule file says who confirmed it (`npm run payroll:load`), and without
 * one nothing is worked out. What each entry means is explained in docs/payroll-rules.md.
 */

const id = z.uuid();
const rowVersion = z.number().int();
const text = (max: number) => z.string().trim().min(1).max(max);
const emptyIsNull = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? null : v), schema.nullable());
const optional = (max: number) => emptyIsNull(text(max)).default(null);
/** The first day of a month stands for the month. */
export const payMonthSchema = dateSchema.refine((date) => date.endsWith('-01'), 'The first day of a month');

// Rules ---------------------------------------------------------------------------------

export const GENDERS = ['female', 'male', 'other'] as const;
const taxGroup = z.strictObject({
  /** `null`: for everybody the groups before did not fit. */
  gender: z.enum(GENDERS).nullable().default(null),
  /** Months with an amount of their own, such as 2 for February. `null`: every month. */
  months: z.array(z.number().int().min(1).max(12)).min(1).nullable().default(null),
  /** Salary of the month above this. The highest one reached counts. */
  slabs: z.array(z.strictObject({ above: moneySchema, amount: moneySchema })).min(1),
});
export const professionalTaxSchema = z.discriminatedUnion('kind', [
  z.strictObject({ state: z.enum(STATE_CODES), kind: z.literal('none') }),
  /** For example worked out on half a year. The amount is typed for each person. */
  z.strictObject({ state: z.enum(STATE_CODES), kind: z.literal('by_hand') }),
  z.strictObject({ state: z.enum(STATE_CODES), kind: z.literal('monthly'), groups: z.array(taxGroup).min(1) }),
]);

export const payrollRulesSchema = z.strictObject({
  code: z.string().regex(/^[A-Z0-9-]{3,40}$/),
  /** Made up for testing. Refused in production, and printed on every payslip. */
  fictional: z.boolean(),
  /** Whole months only. */
  effectiveFrom: payMonthSchema,
  confirmedBy: text(200).min(3),
  confirmedOn: dateSchema,
  sources: z.array(z.strictObject({ rule: text(300), reference: text(300), url: z.url().optional() })).min(1),
  /** Pay other than basic and dearness allowance counts as wages above this share of all pay, in percent. */
  otherPayLimit: rateSchema,
  /** All deductions together, in percent of the wages. */
  deductionLimit: rateSchema,
  pf: z.strictObject({
    employee: rateSchema,
    employer: rateSchema,
    /** The part of the employer's share that goes to the pension fund. */
    pension: rateSchema,
    wageLimit: positiveMoneySchema,
    insurance: rateSchema,
    admin: rateSchema,
    /** The least the company pays for administration in a month. */
    adminMinimum: moneySchema,
  }),
  esi: z.strictObject({
    employee: rateSchema,
    employer: rateSchema,
    wageLimit: positiveMoneySchema,
    /** Months in which it is decided again who is covered. */
    periodStarts: z.array(z.number().int().min(1).max(12)).min(1),
  }),
  professionalTax: z
    .array(professionalTaxSchema)
    .refine((rows) => new Set(rows.map((row) => row.state)).size === rows.length, 'A state can be in the list once'),
  gratuity: z.strictObject({
    daysPerYear: z.number().int().min(1).max(60),
    /** Days that a month's wages are divided by. */
    daysInMonth: z.number().int().min(1).max(31),
    minYears: z.number().int().min(0).max(20),
    limit: positiveMoneySchema,
  }),
});
export type PayrollRules = z.infer<typeof payrollRulesSchema>;

// The calculation -------------------------------------------------------------------------

export const SALARY_PARTS = ['basic', 'dearness', 'allowance'] as const;
export type SalaryPart = (typeof SALARY_PARTS)[number];
/** What can be added for one month, and how the wage rules see it. */
export const EXTRA_KINDS = {
  /** Basic salary of an earlier month. */
  back_pay: 'wages',
  commission: 'other',
  overtime: 'other',
  bonus: 'other',
  other_pay: 'other',
  /** Neither wages nor counted in the test of other pay. */
  gratuity: 'outside',
  leave_pay: 'outside',
  expenses: 'outside',
  other_deduction: 'deduction',
  /** Typed by hand. They replace what would have been taken. */
  income_tax: 'replace',
  professional_tax: 'replace',
} as const;
export type ExtraKind = keyof typeof EXTRA_KINDS;
export const EXTRA_KIND_LIST = Object.keys(EXTRA_KINDS) as [ExtraKind, ...ExtraKind[]];

export type PaySide = 'earning' | 'deduction' | 'employer';
export interface PayLine {
  side: PaySide;
  kind: SalaryPart | ExtraKind | 'pf' | 'pension' | 'esi' | 'salary_deduction' | 'advance';
  /** What a person called it. `null`: the kind says it all. */
  name: string | null;
  amount: string;
  advanceId?: string;
}
export interface PayInput {
  person: { pf: 'none' | 'ceiling' | 'full'; pension: boolean; esi: boolean; gender: string; professionalTax: boolean };
  /** Where the person works. */
  state: string | null;
  /** 1 to 12. */
  month: number;
  salary: { parts: { kind: SalaryPart; name: string | null; amount: string }[]; deductions: { name: string; amount: string }[]; tax: string };
  daysInMonth: number;
  paidDays: string;
  extras: { kind: ExtraKind; name: string | null; amount: string }[];
  /** Instalments due now. */
  advances: { id: string; due: string }[];
}
export interface PayResult {
  lines: PayLine[];
  gross: string;
  deductions: string;
  net: string;
  /** In the sense of the labour codes. */
  wages: string;
  pfWages: string;
  pensionWages: string;
  insuranceWages: string;
  esiWages: string;
  problems: ('state_missing' | 'state_unknown' | 'by_hand' | 'over_limit' | 'below_zero')[];
}

const ZERO = Money.ZERO;
const least = (a: Money, b: Money) => (a.compare(b) < 0 ? a : b);
const atLeastZero = (a: Money) => (a.compare(ZERO) < 0 ? ZERO : a);
/** 12.01 rupees become 13. */
const upToRupee = (amount: string, rate: string) => Money.of(decimal(amount).times(decimal(rate)).dividedBy(100).ceil());
const nearestRupee = (amount: Money, rate: string) => Money.of(decimal(amount.toString()).times(decimal(rate)).dividedBy(100).toDecimalPlaces(0));

/** Other pay above the allowed share of all pay is counted as wages too. */
export function wagesOf(rules: Pick<PayrollRules, 'otherPayLimit'>, core: Money, other: Money): Money {
  return core.plus(atLeastZero(other.minus(core.plus(other).percent(rules.otherPayLimit))));
}

/** Wages of a full month without anything added, which decide who is covered by ESI. */
export function monthlyWages(rules: PayrollRules, parts: readonly { kind: SalaryPart; amount: string }[]): Money {
  const sum = (other: boolean) => Money.sum(parts.filter((part) => (part.kind === 'allowance') === other).map((part) => Money.of(part.amount)));
  return wagesOf(rules, sum(false), sum(true));
}

/** The first month of the ESI contribution period that a month is in. */
export function esiPeriodStart(rules: PayrollRules, month: string): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  const starts = rules.esi.periodStarts.toSorted((a, b) => a - b);
  const start = starts.findLast((m) => m <= number);
  return `${start ? year : year - 1}-${String(start ?? starts.at(-1)).padStart(2, '0')}-01`;
}

/** `null`: the rules know nothing about this state. */
export function professionalTax(
  rules: PayrollRules,
  person: { state: string; gender: string; month: number; salary: Money },
): Money | 'by_hand' | null {
  const rule = rules.professionalTax.find((row) => row.state === person.state);
  if (!rule) return null;
  if (rule.kind === 'none') return ZERO;
  if (rule.kind === 'by_hand') return 'by_hand';
  const group = rule.groups.find((g) => (!g.gender || g.gender === person.gender) && (!g.months || g.months.includes(person.month)));
  const slab = group?.slabs
    .filter(({ above }) => person.salary.compare(Money.of(above)) > 0)
    .toSorted((a, b) => Money.of(b.above).compare(Money.of(a.above)))[0];
  return Money.of(slab?.amount ?? '0');
}

/** One person, one month. Everything here is exact, and each amount is rounded once. */
export function workOutPay(rules: PayrollRules, input: PayInput): PayResult {
  const { person, salary, extras } = input;
  const problems: PayResult['problems'] = [];
  const lines: PayLine[] = [];
  const add = (side: PaySide, kind: PayLine['kind'], amount: Money, more: { name?: string | null; advanceId?: string } = {}) => {
    if (!amount.isZero()) lines.push({ side, kind, name: more.name ?? null, amount: amount.toString(), ...(more.advanceId ? { advanceId: more.advanceId } : {}) });
  };
  let core = ZERO;
  let other = ZERO;
  let outside = ZERO;
  for (const part of salary.parts) {
    const amount = Money.round(decimal(part.amount).times(decimal(input.paidDays)).dividedBy(input.daysInMonth));
    if (part.kind === 'allowance') other = other.plus(amount);
    else core = core.plus(amount);
    add('earning', part.kind, amount, { name: part.name });
  }
  for (const extra of extras) {
    const amount = Money.of(extra.amount);
    const seen = EXTRA_KINDS[extra.kind];
    if (seen === 'deduction' || seen === 'replace') continue;
    if (seen === 'wages') core = core.plus(amount);
    else if (seen === 'other') other = other.plus(amount);
    else outside = outside.plus(amount);
    add('earning', extra.kind, amount, { name: extra.name });
  }
  const pay = core.plus(other);
  const gross = pay.plus(outside);
  const wages = wagesOf(rules, core, other);

  // Provident fund. The office takes whole rupees only, wages included.
  const { pf, esi } = rules;
  const limit = Money.of(pf.wageLimit);
  const whole = wages.toNearestRupee();
  const pfWages = person.pf === 'none' ? ZERO : person.pf === 'ceiling' ? least(whole, limit) : whole;
  const insuranceWages = least(pfWages, limit);
  const pensionWages = person.pension ? insuranceWages : ZERO;
  const pension = nearestRupee(pensionWages, pf.pension);
  add('employer', 'pf', nearestRupee(pfWages, pf.employer).minus(pension));
  add('employer', 'pension', pension);
  const taken = [nearestRupee(pfWages, pf.employee)];
  add('deduction', 'pf', taken[0] ?? ZERO);

  const esiWages = person.esi ? wages : ZERO;
  if (!esiWages.isZero()) {
    const own = upToRupee(esiWages.toString(), esi.employee);
    taken.push(own);
    add('deduction', 'esi', own);
    add('employer', 'esi', upToRupee(esiWages.toString(), esi.employer));
  }

  const typed = (kind: 'income_tax' | 'professional_tax') => {
    const rows = extras.filter((extra) => extra.kind === kind);
    return rows.length === 0 ? null : Money.sum(rows.map((row) => Money.of(row.amount)));
  };
  let local = typed('professional_tax');
  if (!local && person.professionalTax && !pay.isZero()) {
    const found = input.state ? professionalTax(rules, { state: input.state, gender: person.gender, month: input.month, salary: pay }) : null;
    if (!input.state) problems.push('state_missing');
    else if (found === null) problems.push('state_unknown');
    else if (found === 'by_hand') problems.push('by_hand');
    else local = found;
  }
  taken.push(local ?? ZERO);
  add('deduction', 'professional_tax', local ?? ZERO);
  const tax = typed('income_tax') ?? (pay.isZero() ? ZERO : Money.of(salary.tax));
  taken.push(tax);
  add('deduction', 'income_tax', tax);
  // What was agreed for every month is not taken from someone who earned nothing.
  for (const row of pay.isZero() ? [] : salary.deductions) {
    taken.push(Money.of(row.amount));
    add('deduction', 'salary_deduction', Money.of(row.amount), { name: row.name });
  }
  for (const row of extras.filter((extra) => extra.kind === 'other_deduction')) {
    taken.push(Money.of(row.amount));
    add('deduction', 'other_deduction', Money.of(row.amount), { name: row.name });
  }

  // Never more than the allowed part of the wages. An advance waits for the next month.
  const most = Money.of(decimal(wages.toString()).times(decimal(rules.deductionLimit)).dividedBy(100).toDecimalPlaces(2, 1));
  let sum = Money.sum(taken);
  if (sum.compare(most) > 0) problems.push('over_limit');
  let room = atLeastZero(most.minus(sum));
  for (const advance of input.advances) {
    const amount = least(Money.of(advance.due), room);
    room = room.minus(amount);
    sum = sum.plus(amount);
    add('deduction', 'advance', amount, { advanceId: advance.id });
  }
  const net = gross.minus(sum);
  if (net.compare(ZERO) < 0) problems.push('below_zero');
  return {
    lines, gross: gross.toString(), deductions: sum.toString(), net: net.toString(), wages: wages.toString(), pfWages: pfWages.toString(),
    pensionWages: pensionWages.toString(), insuranceWages: insuranceWages.toString(), esiWages: esiWages.toString(), problems,
  };
}

/** What the company pays the PF office on top of the shares, worked out on everybody together. */
export function pfCharges(rules: PayrollRules, wages: { pf: Money; insurance: Money }): { insurance: Money; admin: Money } {
  if (wages.pf.isZero()) return { insurance: ZERO, admin: ZERO };
  const admin = nearestRupee(wages.pf, rules.pf.admin);
  const minimum = Money.of(rules.pf.adminMinimum);
  return { insurance: nearestRupee(wages.insurance, rules.pf.insurance), admin: admin.compare(minimum) < 0 ? minimum : admin };
}

const partsOfDate = (date: string) => date.split('-').map(Number) as [number, number, number];
/** Whole months from one day to another, both included. */
function monthsBetween(from: string, to: string): { months: number; rest: boolean } {
  const next = new Date(`${to}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const [y1, m1, d1] = partsOfDate(from);
  const [y2, m2, d2] = partsOfDate(next.toISOString().slice(0, 10));
  const months = (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
  return { months, rest: d2 !== d1 };
}
/** `enough` is false when the person left before the years it takes. Death, disablement and fixed terms are for a person to judge. */
export function gratuityFor(rules: PayrollRules, person: { joinedOn: string; leftOn: string; wages: Money }): { years: number; amount: string; enough: boolean } {
  const { daysPerYear, daysInMonth, minYears, limit } = rules.gratuity;
  const { months, rest } = monthsBetween(person.joinedOn, person.leftOn);
  const over = months % 12;
  // More than six months count as a year.
  const years = Math.floor(months / 12) + (over > 6 || (over === 6 && rest) ? 1 : 0);
  const amount = Money.round(decimal(person.wages.toString()).times(daysPerYear).times(years).dividedBy(daysInMonth));
  return { years, amount: least(amount, Money.of(limit)).toString(), enough: Math.floor(months / 12) >= minYears };
}

// Attendance --------------------------------------------------------------------------------

/** One letter for each day of the month. */
export const MARKS = { P: 'present', H: 'half', A: 'absent', L: 'leave', W: 'week_off', F: 'holiday', '-': 'none' } as const;
export type Mark = keyof typeof MARKS;
export const lastDayOf = (month: string): string => {
  const [year, number] = partsOfDate(month);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
};
export const daysInMonth = (month: string): number => Number(lastDayOf(month).slice(8));
export const nextMonth = (month: string, by = 1): string => {
  const [year, number] = partsOfDate(month);
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 10);
};
/** Whether the person was with the company on a day of the month. */
export const isEmployed = (person: { joinedOn: string; leftOn: string | null }, date: string): boolean =>
  person.joinedOn <= date && (person.leftOn === null || date <= person.leftOn);

export function countDays(marks: string, person: { joinedOn: string; leftOn: string | null }, month: string) {
  let halves = 0;
  let employed = 0;
  let missing = 0;
  let leave = 0;
  for (let day = 1; day <= daysInMonth(month); day++) {
    if (!isEmployed(person, `${month.slice(0, 8)}${String(day).padStart(2, '0')}`)) continue;
    employed += 1;
    const mark = marks[day - 1] ?? '-';
    if (mark === '-') missing += 1;
    else if (mark === 'H') halves += 1;
    else if (mark !== 'A') halves += 2;
    if (mark === 'L') leave += 1;
  }
  const paid = decimal(String(halves)).dividedBy(2);
  return { employed, paid: paid.toFixed(), unpaid: decimal(String(employed - missing)).minus(paid).toFixed(), missing, leave };
}

const marksSchema = z.string().regex(/^[PHALWF-]{28,31}$/);
export const attendanceQuerySchema = z.object({ month: payMonthSchema });
export const attendanceSchema = z.object({
  month: dateSchema,
  rows: z.array(
    z.object({
      employeeId: id, code: z.string(), name: z.string(), joinedOn: dateSchema, leftOn: dateSchema.nullable(), weeklyOff: z.number().int().nullable(),
      marks: z.string(),
      /** In a pay run that is waiting or posted. */
      fixed: z.boolean(),
      rowVersion,
    }),
  ),
});
export type Attendance = z.infer<typeof attendanceSchema>;
export const saveAttendanceSchema = z
  .strictObject({ month: payMonthSchema, rows: z.array(z.strictObject({ employeeId: id, marks: marksSchema, rowVersion })).min(1).max(1000) })
  .superRefine(({ month, rows }, ctx) => {
    for (const [index, row] of rows.entries()) {
      if (row.marks.length !== daysInMonth(month)) ctx.addIssue({ code: 'custom', path: ['rows', index, 'marks'], message: 'One letter for each day' });
    }
  });
export const attendanceUploadSchema = z.object({ month: payMonthSchema, fileName: text(200) });
/** `wrong`: rows that were not taken over, with the number Excel shows. Nothing is saved while there are any. */
export const attendanceUploadResultSchema = z.object({
  saved: z.number().int(),
  wrong: z.array(z.object({ row: z.number().int(), reason: z.enum(['unknown_code', 'twice', 'marks', 'fixed']) })),
});
export type AttendanceUploadResult = z.infer<typeof attendanceUploadResultSchema>;

// Settings ------------------------------------------------------------------------------------

const payrollSwitches = {
  on: z.boolean(),
  /** Whether the company pays into the provident fund, and its number there. */
  pf: z.boolean(),
  pfCode: optional(30),
  esi: z.boolean(),
  esiCode: optional(30),
  professionalTax: z.boolean(),
  rowVersion,
};
export const changePayrollSettingSchema = z.strictObject(payrollSwitches);
export type PayrollSettingInput = z.output<typeof changePayrollSettingSchema>;
export const payrollSettingSchema = z.object({
  ...payrollSwitches,
  pfCode: z.string().nullable(),
  esiCode: z.string().nullable(),
  /** `null`: no confirmed rates for this month, so no salary can be worked out. */
  rules: z.object({ code: z.string(), fictional: z.boolean(), confirmedBy: z.string(), confirmedOn: dateSchema }).nullable(),
});
export type PayrollSetting = z.infer<typeof payrollSettingSchema>;

/** What the forms offer, for people who may not see these lists elsewhere. */
export const payrollChoicesSchema = z.object({
  warehouses: z.array(z.object({ id, name: z.string() })),
  salespeople: z.array(z.object({ id, name: z.string() })),
  moneyAccounts: z.array(z.object({ id, name: z.string(), kind: z.enum(['cash', 'bank']) })),
});
export type PayrollChoices = z.infer<typeof payrollChoicesSchema>;

// Employees ------------------------------------------------------------------------------------

const employeeFields = {
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9/-]{0,19}$/),
  name: text(100),
  designation: optional(60),
  phone: optional(20),
  gender: z.enum(GENDERS),
  joinedOn: dateSchema,
  warehouseId: id,
  /** 0 is Sunday. `null`: no fixed day. */
  weeklyOff: z.number().int().min(0).max(6).nullable().default(null),
  salespersonId: id.nullable().default(null),
  pf: z.enum(['none', 'ceiling', 'full']),
  /** Whether part of the company's share goes to the pension fund. */
  pension: z.boolean(),
  uan: emptyIsNull(z.string().trim().regex(/^\d{12}$/)).default(null),
  /** `auto`: by the wages at the start of each contribution period. */
  esi: z.enum(['auto', 'covered', 'none']),
  esiNumber: emptyIsNull(z.string().trim().regex(/^\d{10}$/)).default(null),
  professionalTax: z.boolean(),
  payBy: z.enum(['bank', 'cash']),
};
const bankInput = z
  .strictObject({
    holderName: text(100),
    ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/),
    accountNumber: z.string().trim().regex(/^\d{6,18}$/),
  })
  .nullable();
const pan = z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/).nullable();
export const createEmployeeSchema = z.strictObject({ ...employeeFields, bank: bankInput.default(null), pan: pan.default(null) });
export type EmployeeInput = z.output<typeof createEmployeeSchema>;
export const updateEmployeeSchema = z.strictObject({
  ...employeeFields,
  leftOn: emptyIsNull(dateSchema).default(null),
  /** Leave out what stays as it is. `null` takes it away. */
  bank: bankInput.optional(),
  pan: pan.optional(),
  rowVersion,
});
export type EmployeeUpdate = z.output<typeof updateEmployeeSchema>;

const salaryPart = z
  .strictObject({ kind: z.enum(SALARY_PARTS), name: optional(60), amount: positiveMoneySchema })
  .refine((part) => part.kind !== 'allowance' || part.name !== null, { path: ['name'], message: 'Name the allowance' });
export const salaryInputSchema = z
  .strictObject({
    /** The first month with this salary. A raise is a new one, so that old months stay. */
    from: payMonthSchema,
    parts: z.array(salaryPart).min(1).max(20),
    deductions: z.array(z.strictObject({ name: text(60), amount: positiveMoneySchema })).max(10).default([]),
    /** Income tax each month, as the accountant worked it out. */
    tax: moneySchema.default('0.00'),
  })
  .refine((salary) => salary.parts.filter((part) => part.kind === 'basic').length === 1, { path: ['parts'], message: 'One basic salary' });
export type SalaryInput = z.output<typeof salaryInputSchema>;
export const salarySchema = z.object({
  id, from: dateSchema,
  parts: z.array(z.object({ kind: z.enum(SALARY_PARTS), name: z.string().nullable(), amount: z.string() })),
  deductions: z.array(z.object({ name: z.string(), amount: z.string() })),
  tax: z.string(), total: z.string(),
  /** A payslip was made with it. */
  fixed: z.boolean(),
});
export type Salary = z.infer<typeof salarySchema>;

const employeeRow = {
  id, code: z.string(), name: z.string(), designation: z.string().nullable(), warehouse: z.string(), joinedOn: dateSchema, leftOn: dateSchema.nullable(),
  /** Basic and allowances now. `null`: none entered yet. */
  salary: z.string().nullable(),
};
export const employeeQuerySchema = z.object({ q: z.string().trim().max(100).default(''), show: z.enum(['here', 'left', 'all']).default('here') });
export const employeeListSchema = z.array(z.object(employeeRow));
export type EmployeeList = z.infer<typeof employeeListSchema>;

export const leaveInputSchema = z.strictObject({
  date: dateSchema,
  /** Paid leave given, or taken off with a minus. Leave taken is counted from the attendance. */
  days: z.string().trim().regex(/^-?\d{1,3}(\.5)?$/).refine((v) => !/^-?0+$/.test(v), 'Enter the days'),
  note: optional(200),
});
export const advanceInputSchema = z.strictObject({
  date: dateSchema,
  amount: positiveMoneySchema,
  instalment: positiveMoneySchema,
  firstMonth: payMonthSchema,
  /** `null`: given before this software was used. No money moves now. */
  moneyAccountId: id.nullable(),
  reference: optional(50),
});
export type AdvanceInput = z.output<typeof advanceInputSchema>;
export const advanceReturnSchema = z.strictObject({ date: dateSchema, amount: positiveMoneySchema, moneyAccountId: id, reference: optional(50) });

export const advanceSchema = z.object({
  id, paymentId: id, number: z.string().nullable(), date: dateSchema, amount: z.string(), instalment: z.string(), firstMonth: dateSchema, left: z.string(), cancelled: z.boolean(),
});
export type Advance = z.infer<typeof advanceSchema>;
export const employeeSchema = z.object({
  ...employeeRow,
  phone: z.string().nullable(), gender: z.enum(GENDERS), warehouseId: id, weeklyOff: z.number().int().nullable(), salespersonId: id.nullable(),
  pf: employeeFields.pf, pension: z.boolean(), uan: z.string().nullable(), esi: employeeFields.esi, esiNumber: z.string().nullable(), professionalTax: z.boolean(),
  payBy: employeeFields.payBy,
  /** Only the last digits, once it is saved. */
  bank: z.object({ holderName: z.string(), ifsc: z.string(), last4: z.string() }).nullable(),
  panLast4: z.string().nullable(),
  rowVersion,
  salaries: z.array(salarySchema),
  leave: z.object({ given: z.string(), taken: z.string(), left: z.string(), entries: z.array(z.object({ id, date: dateSchema, days: z.string(), note: z.string().nullable() })) }),
  advances: z.array(advanceSchema),
  payslips: z.array(z.object({ id, payRunId: id, month: dateSchema, net: z.string(), paid: z.boolean() })),
});
export type Employee = z.infer<typeof employeeSchema>;

/** What someone who leaves may be owed. A person decides what of it goes into the last salary. */
export const leavingSchema = z.object({
  leftOn: dateSchema,
  gratuity: z.object({ years: z.number().int(), amount: z.string(), enough: z.boolean(), wages: z.string() }),
  leaveLeft: z.string(),
  /** A day of basic and dearness allowance. */
  dayOfWages: z.string(),
  advancesLeft: z.string(),
});
export type Leaving = z.infer<typeof leavingSchema>;

// Pay runs ----------------------------------------------------------------------------------------

export const PAY_RUN_STATUSES = ['draft', 'waiting', 'posted', 'cancelled'] as const;
/** `month`: everybody who is not paid yet. `leaving`: one person who leaves. */
export const createPayRunSchema = z
  .strictObject({ month: payMonthSchema, kind: z.enum(['month', 'leaving']), employeeId: id.nullable().default(null) })
  .refine((run) => (run.kind === 'leaving') === (run.employeeId !== null), { path: ['employeeId'], message: 'Choose who leaves' });
export type PayRunInput = z.output<typeof createPayRunSchema>;
export const payExtrasSchema = z.strictObject({
  employeeId: id,
  lines: z.array(z.strictObject({ kind: z.enum(EXTRA_KIND_LIST), name: optional(60), amount: moneySchema })).max(20),
  rowVersion,
});
export type PayExtras = z.output<typeof payExtrasSchema>;
export const payCommissionSchema = z.strictObject({ from: dateSchema, to: dateSchema, rowVersion }).refine((q) => q.from <= q.to, { path: ['to'], message: 'The end is before the start' });
export const sendPayRunSchema = z.strictObject({ date: dateSchema, rowVersion });
export const decidePayRunSchema = z
  .strictObject({ decision: z.enum(['approve', 'reject', 'withdraw']), note: optional(300) })
  .refine((d) => d.decision !== 'reject' || d.note !== null, { path: ['note'], message: 'Say why' });
export const payRunQuerySchema = z.object({ after: z.string().regex(/^\d{1,9}$/).optional() });

/** These stop a pay run from being sent. The others are only shown. */
export const PAY_STOPPERS = ['no_salary', 'attendance_missing', 'bank_missing', 'state_missing', 'state_unknown', 'by_hand', 'below_zero'] as const;
export const PAY_PROBLEMS = [...PAY_STOPPERS, 'over_limit', 'uan_missing', 'esi_number_missing', 'leave_below_zero', 'bank_changed', 'advance_left'] as const;
export type PayProblem = (typeof PAY_PROBLEMS)[number];

const payRunRow = {
  id, number: z.string().nullable(), kind: z.enum(['month', 'leaving']), month: dateSchema, status: z.enum(PAY_RUN_STATUSES),
  people: z.number().int(), net: z.string().nullable(), unpaid: z.string().nullable(), name: z.string().nullable(),
};
export const payRunPageSchema = z.object({ items: z.array(z.object(payRunRow)), nextAfter: z.string().nullable() });
export type PayRunPage = z.infer<typeof payRunPageSchema>;
export const payLineSchema = z.object({ side: z.enum(['earning', 'deduction', 'employer']), kind: z.string(), name: z.string().nullable(), amount: z.string() });
export const payslipSchema = z.object({
  /** `null` while the run is a draft: it is worked out again each time. */
  id: id.nullable(),
  employeeId: id, code: z.string(), name: z.string(), payBy: z.enum(['bank', 'cash']),
  paidDays: z.string(), unpaidDays: z.string(), daysInMonth: z.number().int(),
  lines: z.array(payLineSchema),
  gross: z.string(), deductions: z.string(), net: z.string(), wages: z.string(), pfWages: z.string(), esiWages: z.string(),
  before: z.object({ gross: z.string(), net: z.string() }).nullable(),
  problems: z.array(z.enum(PAY_PROBLEMS)),
  extras: z.array(z.object({ kind: z.enum(EXTRA_KIND_LIST), name: z.string().nullable(), amount: z.string() })),
  paid: z.boolean(),
});
export type Payslip = z.infer<typeof payslipSchema>;
export const payRunSchema = z.object({
  ...payRunRow,
  employeeId: id.nullable(),
  rules: z.object({ code: z.string(), fictional: z.boolean() }),
  date: dateSchema.nullable(),
  preparedBy: z.string().nullable(), decidedBy: z.string().nullable(), note: z.string().nullable(),
  canDecide: z.boolean(), canWithdraw: z.boolean(),
  /** Whether anybody but this person could approve. */
  hasApprover: z.boolean(),
  slips: z.array(payslipSchema),
  /** What the company pays, by kind: the entry in the accounts. */
  totals: z.object({ gross: z.string(), deductions: z.string(), net: z.string(), employer: z.string(), charges: z.string() }),
  rowVersion,
});
export type PayRun = z.infer<typeof payRunSchema>;

const payment = { date: dateSchema, moneyAccountId: id, reference: optional(50) };
export const paySalariesSchema = z.strictObject({ ...payment, payslipIds: z.array(id).min(1).max(1000) });
export type PaySalaries = z.output<typeof paySalariesSchema>;

export const PAY_OFFICES = ['pf', 'esi', 'professional_tax', 'income_tax'] as const;
export type PayOffice = (typeof PAY_OFFICES)[number];
export const payOfficeSchema = z.strictObject({ ...payment, office: z.enum(PAY_OFFICES), amount: positiveMoneySchema });
export const payrollDuesSchema = z.array(
  z.object({ office: z.enum(PAY_OFFICES), left: z.string(), months: z.array(z.object({ month: dateSchema, amount: z.string() })) }),
);
export type PayrollDues = z.infer<typeof payrollDuesSchema>;

export const STAFF_PAYMENT_KINDS = ['salary', 'advance', 'advance_return', 'office'] as const;
export const staffPaymentPageSchema = z.object({
  items: z.array(
    z.object({
      id, number: z.string().nullable(), kind: z.enum(STAFF_PAYMENT_KINDS), date: dateSchema, account: z.string().nullable(), reference: z.string().nullable(),
      amount: z.string(), name: z.string().nullable(), office: z.enum(PAY_OFFICES).nullable(), month: dateSchema.nullable(), cancelled: z.boolean(),
    }),
  ),
  nextAfter: z.string().nullable(),
});
export type StaffPaymentPage = z.infer<typeof staffPaymentPageSchema>;

export const payslipPrintSchema = z.object({ language: z.enum(['en', 'hi']).default('en'), employeeId: id.optional() });
export const payMonthQuerySchema = z.object({ month: payMonthSchema });
