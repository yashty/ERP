import {
  type advanceSchema, decimal, type Employee, type EmployeeInput, type EmployeeList, type employeeQuerySchema, type EmployeeUpdate, gratuityFor, type leaveInputSchema, type Leaving, Money,
  monthlyWages, type Salary, type SalaryInput, type SalaryPart, todayInIndia,
} from '@erp/shared';
import type { z } from 'zod';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { encryptField } from '../../kernel/crypto.ts';
import { likeText } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { readWarehouse, stale } from '../masters/index.ts';
import { assertOn, rulesFor } from './settings.ts';

const today = () => toDate(todayInIndia());

export async function listEmployees({ tx, tenantId }: Ctx, { q, show }: z.output<typeof employeeQuerySchema>): Promise<EmployeeList> {
  return tx.$queryRaw<EmployeeList>`
    SELECT e.id, e.code, e.name, e.designation, w.name AS warehouse, e.joined_on::text AS "joinedOn", e.left_on::text AS "leftOn",
      (SELECT s.total::text FROM salary_structure s WHERE s.tenant_id = e.tenant_id AND s.employee_id = e.id AND s.from_month <= ${todayInIndia()}::date
        ORDER BY s.from_month DESC LIMIT 1) AS salary
    FROM employee e JOIN warehouse w ON w.tenant_id = e.tenant_id AND w.id = e.warehouse_id
    WHERE e.tenant_id = ${tenantId}::uuid
      AND (${show} = 'all' OR (e.left_on IS NOT NULL AND e.left_on < ${todayInIndia()}::date) = (${show} = 'left'))
      AND (${q} = '' OR e.name ILIKE ${likeText(q)} OR e.code ILIKE ${likeText(q)} OR e.designation ILIKE ${likeText(q)})
    ORDER BY lower(e.name), e.code LIMIT 1000`;
}

export async function readEmployee({ tx, tenantId }: Ctx, id: string) {
  const row = await tx.employee.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!row) throw notFound();
  return row;
}

export const readSalary = (row: { parts: unknown; deductions: unknown; tax: { toFixed: (digits: number) => string } }) => ({
  parts: row.parts as { kind: SalaryPart; name: string | null; amount: string }[],
  deductions: row.deductions as { name: string; amount: string }[],
  tax: row.tax.toFixed(2),
});

export async function leaveOf({ tx, tenantId }: Ctx, employeeIds: string[]): Promise<Map<string, { given: string; taken: string; left: string }>> {
  const rows = await tx.$queryRaw<{ id: string; given: string; taken: string; left: string }[]>`
    SELECT id, trim_scale(given)::text AS given, taken::text, trim_scale(given - taken)::text AS left FROM (
      SELECT e.id, coalesce((SELECT sum(l.days) FROM leave_entry l WHERE l.tenant_id = e.tenant_id AND l.employee_id = e.id), 0) AS given,
        coalesce((SELECT sum(length(a.marks) - length(replace(a.marks, 'L', ''))) FROM attendance a WHERE a.tenant_id = e.tenant_id AND a.employee_id = e.id), 0) AS taken
      FROM employee e WHERE e.tenant_id = ${tenantId}::uuid AND e.id = ANY (${employeeIds}::uuid[])) sums`;
  return new Map(rows.map(({ id, ...leave }) => [id, leave]));
}

export async function listAdvances({ tx, tenantId }: Ctx, employeeId: string): Promise<z.infer<typeof advanceSchema>[]> {
  return tx.$queryRaw`
    SELECT a.id, p.id AS "paymentId", n.formatted AS number, p.payment_date::text AS date, a.amount::text, a.instalment::text, a.first_month::text AS "firstMonth",
      advance_left(a.tenant_id, a.id)::text AS left, p.is_cancelled AS cancelled
    FROM staff_advance a JOIN staff_payment p ON p.tenant_id = a.tenant_id AND p.advance_id = a.id AND p.kind = 'advance'
    LEFT JOIN document_number n ON n.tenant_id = p.tenant_id AND n.document_id = p.id
    WHERE a.tenant_id = ${tenantId}::uuid AND a.employee_id = ${employeeId}::uuid ORDER BY p.payment_date DESC, a.id DESC`;
}

export async function getEmployee(ctx: Ctx, id: string): Promise<Employee> {
  const { tx, tenantId } = ctx;
  const row = await readEmployee(ctx, id);
  const where = { tenantId, employeeId: id };
  const warehouse = await tx.warehouse.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: row.warehouseId } } });
  const salaries = await tx.salaryStructure.findMany({ where, orderBy: { fromMonth: 'desc' } });
  const slips = await tx.payslip.findMany({ where: { ...where, isCancelled: false }, orderBy: { month: 'desc' } });
  const entries = await tx.leaveEntry.findMany({ where, orderBy: [{ entryDate: 'desc' }, { createdAt: 'desc' }] });
  const last = slips[0];
  return {
    id, code: row.code, name: row.name, designation: row.designation, warehouse: warehouse.name, joinedOn: fromDate(row.joinedOn),
    leftOn: row.leftOn && fromDate(row.leftOn), salary: salaries.find((s) => s.fromMonth <= today())?.total.toFixed(2) ?? null,
    phone: row.phone, gender: row.gender as Employee['gender'], warehouseId: row.warehouseId, weeklyOff: row.weeklyOff, salespersonId: row.salespersonId,
    pf: row.pf as Employee['pf'], pension: row.pension, uan: row.uan, esi: row.esi as Employee['esi'], esiNumber: row.esiNumber,
    professionalTax: row.professionalTax, payBy: row.payBy as Employee['payBy'],
    bank: row.bankHolder && row.bankIfsc && row.bankLast4 ? { holderName: row.bankHolder, ifsc: row.bankIfsc, last4: row.bankLast4 } : null,
    panLast4: row.panLast4, rowVersion: row.rowVersion,
    salaries: salaries.map((s): Salary => ({
      id: s.id, from: fromDate(s.fromMonth), ...readSalary(s), total: s.total.toFixed(2), fixed: last !== undefined && last.month >= s.fromMonth,
    })),
    leave: {
      ...((await leaveOf(ctx, [id])).get(id) ?? { given: '0', taken: '0', left: '0' }),
      entries: entries.map((e) => ({ id: e.id, date: fromDate(e.entryDate), days: e.days.toFixed(), note: e.note })),
    },
    advances: await listAdvances(ctx, id),
    payslips: slips.map((s) => ({ id: s.id, payRunId: s.payRunId, month: fromDate(s.month), net: s.net.toFixed(2), paid: s.paymentId !== null || s.net.isZero() })),
  };
}

const bankFields = (tenantId: string, bank: NonNullable<EmployeeInput['bank']> | null) => ({
  bankHolder: bank?.holderName ?? null,
  bankIfsc: bank?.ifsc ?? null,
  bankLast4: bank?.accountNumber.slice(-4) ?? null,
  bankAccountEncrypted: bank && encryptField(bank.accountNumber, tenantId),
});
const panFields = (tenantId: string, pan: string | null) => ({ panLast4: pan?.slice(-4) ?? null, panEncrypted: pan && encryptField(pan, tenantId) });

/** Checks what the database would refuse with a message that nobody understands. */
async function checkEmployee(ctx: Ctx, input: Omit<EmployeeInput, 'bank' | 'pan'>, id: string | null) {
  const { tx, tenantId } = ctx;
  const others = { tenantId, ...(id ? { id: { not: id } } : {}) };
  if ((await tx.employee.count({ where: { ...others, code: input.code } })) > 0) throw new AppError('code_taken', 'Another employee has this code');
  if (input.uan && (await tx.employee.count({ where: { ...others, uan: input.uan } })) > 0) throw invalid('uan', 'Another employee has this number');
  if (input.esiNumber && (await tx.employee.count({ where: { ...others, esiNumber: input.esiNumber } })) > 0) {
    throw invalid('esiNumber', 'Another employee has this number');
  }
  const before = id ? await readEmployee(ctx, id) : null;
  if (before?.warehouseId !== input.warehouseId) await readWarehouse(ctx, input.warehouseId);
  if (input.salespersonId && (await tx.salesperson.count({ where: { tenantId, id: input.salespersonId } })) === 0) {
    throw invalid('salespersonId', 'Choose a salesperson');
  }
}

export async function createEmployee(ctx: Ctx, { bank, pan, joinedOn, ...input }: EmployeeInput): Promise<{ id: string }> {
  const { tx, tenantId, actor } = ctx;
  await assertOn(ctx);
  await checkEmployee(ctx, { ...input, joinedOn }, null);
  const { id } = await tx.employee.create({
    data: { ...input, joinedOn: toDate(joinedOn), ...bankFields(tenantId, bank), ...panFields(tenantId, pan), tenantId, createdBy: actor.userId },
  });
  return { id };
}

export async function updateEmployee(ctx: Ctx, id: string, { bank, pan, joinedOn, leftOn, rowVersion, ...input }: EmployeeUpdate): Promise<void> {
  const { tx, tenantId } = ctx;
  await checkEmployee(ctx, { ...input, joinedOn }, id);
  if (leftOn && leftOn < joinedOn) throw invalid('leftOn', 'Before the day of joining');
  const { count } = await tx.employee.updateMany({
    where: { tenantId, id, rowVersion },
    data: {
      ...input, joinedOn: toDate(joinedOn), leftOn: leftOn ? toDate(leftOn) : null, ...(bank === undefined ? {} : bankFields(tenantId, bank)),
      ...(pan === undefined ? {} : panFields(tenantId, pan)), rowVersion: { increment: 1 },
    },
  });
  if (count === 0) throw stale();
}

/** A raise is a new row. The same month again replaces it, as long as nobody was paid with it. */
export async function addSalary(ctx: Ctx, employeeId: string, input: SalaryInput): Promise<{ id: string }> {
  const { tx, tenantId, actor } = ctx;
  await readEmployee(ctx, employeeId);
  await assertOn(ctx);
  const month = { tenantId, employeeId, fromMonth: toDate(input.from) };
  await tx.salaryStructure.deleteMany({ where: month });
  const total = Money.sum(input.parts.map((part) => Money.of(part.amount))).toString();
  const { id } = await tx.salaryStructure.create({ data: { ...month, parts: input.parts, deductions: input.deductions, tax: input.tax, total, createdBy: actor.userId } });
  return { id };
}
export async function removeSalary({ tx, tenantId }: Ctx, employeeId: string, id: string): Promise<void> {
  const { count } = await tx.salaryStructure.deleteMany({ where: { tenantId, employeeId, id } });
  if (count === 0) throw notFound();
}

export async function addLeave(ctx: Ctx, employeeId: string, input: z.output<typeof leaveInputSchema>): Promise<{ id: string }> {
  await readEmployee(ctx, employeeId);
  await assertOn(ctx);
  const { id } = await ctx.tx.leaveEntry.create({
    data: { tenantId: ctx.tenantId, employeeId, entryDate: toDate(input.date), days: input.days, note: input.note, createdBy: ctx.actor.userId },
  });
  return { id };
}

/** What someone who leaves may be owed, as a help for the last salary. A person decides. */
export async function leavingOf(ctx: Ctx, id: string): Promise<Leaving> {
  const { tx, tenantId } = ctx;
  const row = await readEmployee(ctx, id);
  if (!row.leftOn) throw new AppError('not_leaving', 'Enter the last day of this person first');
  const leftOn = fromDate(row.leftOn);
  const rules = await rulesFor(ctx, `${leftOn.slice(0, 8)}01`);
  const salary = await tx.salaryStructure.findFirst({ where: { tenantId, employeeId: id, fromMonth: { lte: row.leftOn } }, orderBy: { fromMonth: 'desc' } });
  const wages = salary ? monthlyWages(rules, readSalary(salary).parts) : Money.ZERO;
  return {
    leftOn,
    gratuity: { ...gratuityFor(rules, { joinedOn: fromDate(row.joinedOn), leftOn, wages }), wages: wages.toString() },
    leaveLeft: (await leaveOf(ctx, [id])).get(id)?.left ?? '0',
    dayOfWages: Money.round(decimal(wages.toString()).dividedBy(rules.gratuity.daysInMonth)).toString(),
    advancesLeft: Money.sum((await listAdvances(ctx, id)).map((advance) => Money.of(advance.left))).toString(),
  };
}
