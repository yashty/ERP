import {
  type AdvanceInput, type advanceReturnSchema, type cancelSchema, Money, PAY_OFFICES, type PayOffice, type payOfficeSchema, type PayrollDues,
  type PaySalaries, type StaffPaymentPage,
} from '@erp/shared';
import type { z } from 'zod';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { PAGE, pageOf } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { type AccountRole, onRecordCheck, postJournal, reverseJournal } from '../accounting/index.ts';
import { stale } from '../masters/index.ts';
import { readEmployee } from './employees.ts';
import { assertOn } from './settings.ts';

/** Money to and from staff, and to the offices. The entries never name a person. */

const OFFICE_ROLE: Record<PayOffice, AccountRole> = {
  pf: 'pf_payable', esi: 'esi_payable', professional_tax: 'professional_tax_payable', income_tax: 'salary_tax_payable',
};

async function moneyAccount({ tx, tenantId }: Ctx, id: string): Promise<{ id: string }> {
  const account = await tx.account.findFirst({ where: { tenantId, id, isActive: true, moneyKind: { not: null } } });
  if (!account) throw invalid('moneyAccountId', 'Choose cash or a bank account');
  return { id };
}

interface Paid {
  date: string;
  moneyAccountId: string | null;
  reference: string | null;
  amount: string;
}
type Kind =
  | { kind: 'salary'; payRunId: string }
  | { kind: 'advance' | 'advance_return'; advanceId: string }
  | { kind: 'office'; office: PayOffice };

/** Writes the record, its entry in the accounts and, last of all, its number. */
async function record(ctx: Ctx, what: Kind, paid: Paid, narration: string, between?: (id: string) => Promise<void>): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const money = paid.moneyAccountId ? await moneyAccount(ctx, paid.moneyAccountId) : 'opening_difference';
  const { date, ...rest } = paid;
  const { id } = await tx.staffPayment.create({ data: { ...what, ...rest, paymentDate: toDate(date), tenantId, createdBy: actor.userId } });
  await between?.(id);
  const amount = Money.of(paid.amount);
  const other: AccountRole = what.kind === 'salary' ? 'salaries_payable' : what.kind === 'office' ? OFFICE_ROLE[what.office] : 'staff_advances';
  const back = what.kind === 'advance_return';
  await postJournal(ctx, {
    date,
    source: { type: 'staff_payment', id },
    narration: paid.reference ? `${narration}. ${paid.reference}` : narration,
    lines: [{ account: back ? money : other, debit: amount }, { account: back ? other : money, credit: amount }],
  });
  return { id, number: (await issueNumber(tx, tenantId, { type: 'staff_payment', id, date })).formatted };
}

// Advances ----------------------------------------------------------------------------

export async function giveAdvance(ctx: Ctx, employeeId: string, { date, amount, instalment, firstMonth, moneyAccountId, reference }: AdvanceInput) {
  const { tx, tenantId, actor } = ctx;
  await readEmployee(ctx, employeeId);
  await assertOn(ctx);
  const advance = await tx.staffAdvance.create({ data: { tenantId, employeeId, amount, instalment, firstMonth: toDate(firstMonth), createdBy: actor.userId } });
  return record(ctx, { kind: 'advance', advanceId: advance.id }, { date, moneyAccountId, reference, amount }, 'Advance to staff');
}

async function readAdvance({ tx, tenantId }: Ctx, id: string) {
  const rows = await tx.$queryRaw<{ left: string; date: string }[]>`
    SELECT advance_left(a.tenant_id, a.id)::text AS left, p.payment_date::text AS date
    FROM staff_advance a JOIN staff_payment p ON p.tenant_id = a.tenant_id AND p.advance_id = a.id AND p.kind = 'advance' AND NOT p.is_cancelled
    WHERE a.tenant_id = ${tenantId}::uuid AND a.id = ${id}::uuid FOR UPDATE OF a`;
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** How much is taken back each month, and from when. What was taken stays. */
export async function changeAdvance(ctx: Ctx, id: string, { instalment, firstMonth }: { instalment: string; firstMonth: string }): Promise<void> {
  await readAdvance(ctx, id);
  await ctx.tx.staffAdvance.updateMany({ where: { tenantId: ctx.tenantId, id }, data: { instalment, firstMonth: toDate(firstMonth) } });
}

export async function returnAdvance(ctx: Ctx, id: string, input: z.output<typeof advanceReturnSchema>) {
  const { left, date } = await readAdvance(ctx, id);
  if (Money.of(input.amount).compare(Money.of(left)) > 0) throw invalid('amount', 'More than is left');
  if (input.date < date) throw invalid('date', 'Before the advance');
  return record(ctx, { kind: 'advance_return', advanceId: id }, input, 'Advance paid back');
}

// Salaries and dues ---------------------------------------------------------------------

export async function paySalaries(ctx: Ctx, payRunId: string, { payslipIds, ...paid }: PaySalaries) {
  const { tx, tenantId } = ctx;
  await tx.$queryRaw`SELECT 1 FROM pay_run WHERE tenant_id = ${tenantId}::uuid AND id = ${payRunId}::uuid FOR UPDATE`;
  const run = await tx.payRun.findUnique({ where: { tenantId_id: { tenantId, id: payRunId } } });
  if (!run) throw notFound();
  if (run.status !== 'posted' || !run.postingDate) throw new AppError('pay_run_stage', 'This pay run is not approved');
  if (paid.date < fromDate(run.postingDate)) throw invalid('date', 'Before the date of the pay run');
  const where = { tenantId, payRunId, id: { in: [...new Set(payslipIds)] } };
  const slips = await tx.payslip.findMany({ where });
  if (slips.length !== where.id.in.length) throw notFound();
  if (slips.some((slip) => slip.paymentId)) throw new AppError('salary_paid', 'Some of these are paid already');
  const amount = Money.sum(slips.map((slip) => Money.of(slip.net.toFixed(2))));
  if (amount.isZero()) throw new AppError('pay_run_empty', 'There is nothing to pay');
  return record(ctx, { kind: 'salary', payRunId }, { ...paid, amount: amount.toString() }, `Salaries for ${fromDate(run.month).slice(0, 7)}`, async (paymentId) => {
    const { count } = await tx.payslip.updateMany({ where: { ...where, paymentId: null, net: { gt: 0 } }, data: { paymentId } });
    if (count !== slips.filter((slip) => !slip.net.isZero()).length) throw stale();
  });
}

/** What the ledger still owes each office, and what the last months added to it. */
export async function payrollDues({ tx, tenantId }: Ctx): Promise<PayrollDues> {
  const balances = await tx.$queryRaw<{ role: string; left: string }[]>`
    SELECT r.role, coalesce((SELECT sum(l.credit - l.debit) FROM journal_line l WHERE l.tenant_id = r.tenant_id AND l.account_id = r.account_id), 0)::numeric(18,2)::text AS left
    FROM account_role r WHERE r.tenant_id = ${tenantId}::uuid AND r.role = ANY (${Object.values(OFFICE_ROLE)})`;
  const months = await tx.$queryRaw<{ office: PayOffice; month: string; amount: string }[]>`
    SELECT office, month::text, sum(amount)::text AS amount FROM (
      SELECT CASE WHEN l.kind IN ('pf', 'pension') THEN 'pf' ELSE l.kind END AS office, p.month, l.amount
      FROM payslip_line l JOIN payslip p ON p.tenant_id = l.tenant_id AND p.id = l.payslip_id
      JOIN pay_run r ON r.tenant_id = p.tenant_id AND r.id = p.pay_run_id AND r.status = 'posted'
      WHERE l.tenant_id = ${tenantId}::uuid AND l.kind IN ('pf', 'pension', 'esi', 'professional_tax', 'income_tax')
      UNION ALL SELECT 'pf', month, pf_insurance + pf_admin FROM pay_run WHERE tenant_id = ${tenantId}::uuid AND status = 'posted') parts
    WHERE month >= (SELECT max(month) FROM pay_run WHERE tenant_id = ${tenantId}::uuid AND status = 'posted') - interval '5 months'
    GROUP BY 1, 2 HAVING sum(amount) > 0 ORDER BY 2 DESC`;
  return PAY_OFFICES.map((office) => ({
    office,
    left: balances.find((row) => row.role === OFFICE_ROLE[office])?.left ?? '0.00',
    months: months.filter((row) => row.office === office).map(({ month, amount }) => ({ month, amount })),
  }));
}

export async function payOffice(ctx: Ctx, { office, ...paid }: z.output<typeof payOfficeSchema>) {
  await assertOn(ctx);
  await ctx.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`payroll-office:${ctx.tenantId}`}, 0))`;
  const left = (await payrollDues(ctx)).find((due) => due.office === office)?.left ?? '0';
  if (Money.of(paid.amount).compare(Money.of(left)) > 0) throw invalid('amount', 'More than is due');
  const names = { pf: 'PF paid', esi: 'ESI paid', professional_tax: 'Professional tax paid', income_tax: 'TDS on salaries paid' };
  return record(ctx, { kind: 'office', office }, paid, names[office]);
}

export async function listStaffPayments({ tx, tenantId }: Ctx, after: string | undefined): Promise<StaffPaymentPage> {
  const rows = await tx.$queryRaw<StaffPaymentPage['items']>`
    SELECT p.id, n.formatted AS number, p.kind, p.payment_date::text AS date, m.name AS account, p.reference, p.amount::text, e.name, p.office,
      r.month::text AS month, p.is_cancelled AS cancelled
    FROM staff_payment p LEFT JOIN document_number n ON n.tenant_id = p.tenant_id AND n.document_id = p.id
    LEFT JOIN account m ON m.tenant_id = p.tenant_id AND m.id = p.money_account_id
    LEFT JOIN pay_run r ON r.tenant_id = p.tenant_id AND r.id = p.pay_run_id
    LEFT JOIN staff_advance a ON a.tenant_id = p.tenant_id AND a.id = p.advance_id
    LEFT JOIN employee e ON e.tenant_id = p.tenant_id AND e.id = coalesce(a.employee_id, r.employee_id)
    WHERE p.tenant_id = ${tenantId}::uuid ORDER BY p.payment_date DESC, p.id DESC LIMIT ${PAGE + 1} OFFSET ${Number(after ?? 0)}`;
  return pageOf(rows, after);
}

export async function cancelStaffPayment(ctx: Ctx, id: string, { date, reason }: z.output<typeof cancelSchema>): Promise<void> {
  const { tx, tenantId } = ctx;
  const found = await tx.staffPayment.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!found) throw notFound();
  // The run first and then the payment, as paying does.
  if (found.payRunId) await tx.$queryRaw`SELECT 1 FROM pay_run WHERE tenant_id = ${tenantId}::uuid AND id = ${found.payRunId}::uuid FOR UPDATE`;
  const { count } = await tx.staffPayment.updateMany({ where: { tenantId, id, isCancelled: false }, data: { isCancelled: true } });
  if (count === 0) throw new AppError('already_reversed', 'This is already cancelled');
  if (found.payRunId) await tx.payslip.updateMany({ where: { tenantId, paymentId: id }, data: { paymentId: null } });
  const journal = await tx.journal.findFirstOrThrow({ where: { tenantId, sourceType: 'staff_payment', sourceId: id, reversesId: null } });
  await reverseJournal(ctx, journal.id, { date, narration: reason });
}

/** The two accounts that these records explain, compared with the ledger. */
onRecordCheck(async ({ tx, tenantId }) => {
  const [row] = await tx.$queryRaw<{ count: number }[]>`
    WITH records AS (
      SELECT 'staff_advances' AS role, coalesce((SELECT sum(CASE kind WHEN 'advance' THEN amount ELSE -amount END) FROM staff_payment
          WHERE tenant_id = ${tenantId}::uuid AND advance_id IS NOT NULL AND NOT is_cancelled), 0)
        - coalesce((SELECT sum(l.amount) FROM payslip_line l JOIN payslip p ON p.tenant_id = l.tenant_id AND p.id = l.payslip_id
          JOIN pay_run r ON r.tenant_id = p.tenant_id AND r.id = p.pay_run_id AND r.status = 'posted'
          WHERE l.tenant_id = ${tenantId}::uuid AND l.advance_id IS NOT NULL), 0) AS balance
      UNION ALL
      SELECT 'salaries_payable', -coalesce((SELECT sum(p.net) FROM payslip p JOIN pay_run r ON r.tenant_id = p.tenant_id AND r.id = p.pay_run_id AND r.status = 'posted'
          WHERE p.tenant_id = ${tenantId}::uuid AND p.payment_id IS NULL), 0))
    SELECT count(*)::int AS count FROM records JOIN account_role a ON a.tenant_id = ${tenantId}::uuid AND a.role = records.role
    WHERE balance <> coalesce((SELECT sum(l.debit - l.credit) FROM journal_line l WHERE l.tenant_id = a.tenant_id AND l.account_id = a.account_id), 0)`;
  return row?.count ?? 0;
});
