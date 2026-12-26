import {
  countDays, daysInMonth, esiPeriodStart, type ExtraKind, lastDayOf, Money, monthlyWages, type PayProblem, type PayrollRules, type PayResult,
  workOutPay,
} from '@erp/shared';
import { type Ctx, fromDate, toDate } from '../../kernel/context.ts';
import { decryptField } from '../../kernel/crypto.ts';
import { AppError } from '../../kernel/errors.ts';
import { leaveOf, readSalary } from './employees.ts';

/** Works out what everybody in a pay run gets. Nothing is stored here: a draft is worked out again each time. */

export interface RunHead {
  id: string;
  kind: string;
  month: Date;
  employeeId: string | null;
}
type Employee = Awaited<ReturnType<typeof peopleOf>>[number];
export interface Pay {
  employee: Employee;
  state: string | null;
  days: ReturnType<typeof countDays>;
  result: PayResult;
  covered: { pf: boolean; esi: boolean };
  problems: PayProblem[];
  extras: { kind: ExtraKind; name: string | null; amount: string }[];
  before: { gross: string; net: string } | null;
}

/** Everybody who worked in the month and has no payslip for it yet. Someone with a run of their own is left to that. */
export async function peopleOf({ tx, tenantId }: Ctx, run: RunHead) {
  const month = run.month;
  const leaving = await tx.payRun.findMany({ where: { tenantId, kind: 'leaving', month, status: { in: ['draft', 'waiting'] } } });
  return tx.employee.findMany({
    where: {
      tenantId,
      joinedOn: { lte: toDate(lastDayOf(fromDate(month))) },
      payslip_employee: { none: { month, isCancelled: false } },
      ...(run.employeeId
        ? { id: run.employeeId }
        : { OR: [{ leftOn: null }, { leftOn: { gte: month } }], id: { notIn: leaving.flatMap((other) => other.employeeId ?? []) } }),
    },
    include: { warehouse: true },
    orderBy: [{ name: 'asc' }, { code: 'asc' }],
  });
}

function by<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) map.set(key(row), [...(map.get(key(row)) ?? []), row]);
  return map;
}
export const sameAccount = (tenantId: string, a: string | null, b: string | null) => (a && b ? decryptField(a, tenantId) === decryptField(b, tenantId) : a === b);

export async function workOut(ctx: Ctx, run: RunHead, rules: PayrollRules): Promise<Pay[]> {
  const { tx, tenantId } = ctx;
  const month = fromDate(run.month);
  const people = await peopleOf(ctx, run);
  const ids = people.map((person) => person.id);
  const theirs = { tenantId, employeeId: { in: ids } };
  const setting = await tx.payrollSetting.findUniqueOrThrow({ where: { tenantId } });
  const salaries = by(await tx.salaryStructure.findMany({ where: { ...theirs, fromMonth: { lte: run.month } }, orderBy: { fromMonth: 'desc' } }), (s) => s.employeeId);
  const attendance = by(await tx.attendance.findMany({ where: { ...theirs, month: run.month } }), (a) => a.employeeId);
  const extras = by(await tx.payrollExtra.findMany({ where: { tenantId, payRunId: run.id }, orderBy: { lineNo: 'asc' } }), (e) => e.employeeId);
  const leave = await leaveOf(ctx, ids);
  const advances = by(
    await tx.$queryRaw<{ id: string; person: string; left: string; instalment: string; due: boolean }[]>`
      SELECT a.id, a.employee_id AS person, advance_left(a.tenant_id, a.id)::text AS left, a.instalment::text, a.first_month <= ${month}::date AS due
      FROM staff_advance a WHERE a.tenant_id = ${tenantId}::uuid AND a.employee_id = ANY (${ids}::uuid[]) AND advance_left(a.tenant_id, a.id) > 0
      ORDER BY a.first_month, a.id`,
    (a) => a.person,
  );
  const before = by(
    await tx.payslip.findMany({ where: { ...theirs, isCancelled: false, month: { lt: run.month } }, orderBy: { month: 'desc' }, distinct: ['employeeId'] }),
    (p) => p.employeeId,
  );
  return people.map((employee): Pay => {
    const problems: PayProblem[] = [];
    const employed = { joinedOn: fromDate(employee.joinedOn), leftOn: employee.leftOn && fromDate(employee.leftOn) };
    if (run.kind === 'leaving' && !(employed.leftOn && employed.leftOn >= month && employed.leftOn <= lastDayOf(month))) {
      throw new AppError('not_leaving', 'The last day of this person is not in this month');
    }
    const rows = salaries.get(employee.id) ?? [];
    const salary = rows[0] && readSalary(rows[0]);
    if (!salary) problems.push('no_salary');
    const days = countDays(attendance.get(employee.id)?.[0]?.marks ?? '', employed, month);
    if (days.missing > 0) problems.push('attendance_missing');
    if (employee.payBy === 'bank' && !employee.bankAccountEncrypted) problems.push('bank_missing');

    // Who is covered is decided at the start of a contribution period, or on joining, and then stays.
    const start = [esiPeriodStart(rules, month), `${employed.joinedOn.slice(0, 8)}01`].toSorted().at(-1) ?? month;
    const first = rows.find((row) => fromDate(row.fromMonth) <= start) ?? rows.at(-1);
    const wages = first && monthlyWages(rules, readSalary(first).parts);
    const covered = {
      pf: setting.pf && employee.pf !== 'none',
      esi: setting.esi && (employee.esi === 'covered' || (employee.esi === 'auto' && wages !== undefined && wages.compare(Money.of(rules.esi.wageLimit)) <= 0)),
    };
    if (covered.pf && !employee.uan) problems.push('uan_missing');
    if (covered.esi && !employee.esiNumber) problems.push('esi_number_missing');

    const own = (extras.get(employee.id) ?? []).map((e) => ({ kind: e.kind as ExtraKind, name: e.name, amount: e.amount.toFixed(2) }));
    const due = (advances.get(employee.id) ?? []).filter((a) => a.due || run.kind === 'leaving');
    const result = workOutPay(rules, {
      person: {
        pf: covered.pf ? (employee.pf as 'ceiling' | 'full') : 'none', pension: employee.pension, esi: covered.esi, gender: employee.gender,
        professionalTax: setting.professionalTax && employee.professionalTax,
      },
      state: employee.warehouse.stateCode,
      month: Number(month.slice(5, 7)),
      salary: salary ?? { parts: [], deductions: [], tax: '0.00' },
      daysInMonth: daysInMonth(month),
      paidDays: days.paid,
      extras: own,
      // Everything that is left is due when someone leaves.
      advances: due.map((a) => ({ id: a.id, due: run.kind === 'leaving' || Money.of(a.left).compare(Money.of(a.instalment)) < 0 ? a.left : a.instalment })),
    });
    problems.push(...result.problems);
    if (Number(leave.get(employee.id)?.left ?? 0) < 0) problems.push('leave_below_zero');
    const taken = Money.sum(result.lines.filter((line) => line.kind === 'advance').map((line) => Money.of(line.amount)));
    if (run.kind === 'leaving' && !taken.equals(Money.sum(due.map((a) => Money.of(a.left))))) problems.push('advance_left');
    const last = before.get(employee.id)?.[0];
    if (last?.payBy === 'bank' && employee.payBy === 'bank' && !sameAccount(tenantId, last.bankAccountEncrypted, employee.bankAccountEncrypted)) {
      problems.push('bank_changed');
    }
    return {
      employee, state: employee.warehouse.stateCode, days, result, covered, problems, extras: own,
      before: last ? { gross: last.gross.toFixed(2), net: last.net.toFixed(2) } : null,
    };
  });
}

