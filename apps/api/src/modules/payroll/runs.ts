import {
  type cancelSchema, daysInMonth, type decidePayRunSchema, type ExtraKind, Money, PAY_STOPPERS, type payCommissionSchema, type PayExtras, type PayRun, type PayRunInput, type PayRunPage,
  type PayLine, type PayrollRules, type Payslip, pfCharges, type sendPayRunSchema,
} from '@erp/shared';
import type { z } from 'zod';
import { type Ctx, fromDate, invalid, need, toDate } from '../../kernel/context.ts';
import { PAGE, pageOf } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { membersWith, notify } from '../../kernel/notifications.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { lockOpenPeriod, type PostLine, postJournal, reverseJournal } from '../accounting/index.ts';
import { stale } from '../masters/index.ts';
import { commissionOf } from '../reporting/index.ts';
import { readEmployee } from './employees.ts';
import { type Pay, peopleOf, sameAccount, workOut } from './pay.ts';
import { assertOn, rulesByCode, rulesFor } from './settings.ts';

/**
 * A pay run (docs/adr/0033-payroll.md): draft, waiting for a second person, posted. A draft is worked out
 * live. Sending it stores the payslips, and from then on the numbers are fixed.
 */

const count = (amount: { toFixed: (digits: number) => string }) => Money.of(amount.toFixed(2));
const add = (rows: readonly { amount: string }[]) => Money.sum(rows.map((row) => Money.of(row.amount)));

async function lockRun({ tx, tenantId }: Ctx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM pay_run WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const run = await tx.payRun.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!run) throw notFound();
  return run;
}
async function lockDraft(ctx: Ctx, id: string, rowVersion: number) {
  const run = await lockRun(ctx, id);
  if (run.status !== 'draft') throw new AppError('pay_run_stage', 'This pay run is not a draft any more');
  if (run.rowVersion !== rowVersion) throw stale();
  return run;
}

export async function listPayRuns({ tx, tenantId }: Ctx, after: string | undefined): Promise<PayRunPage> {
  const rows = await tx.$queryRaw<PayRunPage['items']>`
    SELECT r.id, n.formatted AS number, r.kind, r.month::text AS month, r.status, coalesce(s.people, 0)::int AS people, s.net::text AS net, s.unpaid::text AS unpaid, e.name
    FROM pay_run r LEFT JOIN document_number n ON n.tenant_id = r.tenant_id AND n.document_id = r.id
    LEFT JOIN employee e ON e.tenant_id = r.tenant_id AND e.id = r.employee_id
    LEFT JOIN LATERAL (SELECT count(*) AS people, sum(p.net) AS net, coalesce(sum(p.net) FILTER (WHERE p.payment_id IS NULL), 0)::numeric(18,2) AS unpaid
      FROM payslip p WHERE p.tenant_id = r.tenant_id AND p.pay_run_id = r.id) s ON true
    WHERE r.tenant_id = ${tenantId}::uuid ORDER BY r.month DESC, r.created_at DESC LIMIT ${PAGE + 1} OFFSET ${Number(after ?? 0)}`;
  return pageOf(rows, after);
}

export async function createPayRun(ctx: Ctx, { month, kind, employeeId }: PayRunInput): Promise<{ id: string }> {
  const { tx, tenantId, actor } = ctx;
  await assertOn(ctx);
  const rules = await rulesFor(ctx, month);
  if (employeeId) await readEmployee(ctx, employeeId);
  const same = { tenantId, month: toDate(month), kind, employeeId };
  if ((await tx.payRun.count({ where: { ...same, status: { in: ['draft', 'waiting'] } } })) > 0) {
    throw new AppError('pay_run_there', 'There is an open pay run for this already');
  }
  const run = await tx.payRun.create({ data: { ...same, createdBy: actor.userId } });
  // Refuses someone who does not leave in this month.
  if (kind === 'leaving') await workOut(ctx, run, rules);
  // After a cancelled run the same extras are wanted again.
  const last = await tx.payRun.findFirst({ where: { ...same, status: 'cancelled', decidedBy: { not: null } }, orderBy: { createdAt: 'desc' } });
  if (last) {
    const extras = await tx.payrollExtra.findMany({ where: { tenantId, payRunId: last.id } });
    await tx.payrollExtra.createMany({
      data: extras.map(({ employeeId: person, lineNo, kind: what, name, amount }) => ({
        tenantId, payRunId: run.id, employeeId: person, lineNo, kind: what, name, amount, createdBy: actor.userId,
      })),
    });
  }
  return { id: run.id };
}

export async function setExtras(ctx: Ctx, id: string, { employeeId, lines, rowVersion }: PayExtras): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const run = await lockDraft(ctx, id, rowVersion);
  if (!(await peopleOf(ctx, run)).some((person) => person.id === employeeId)) throw notFound();
  await tx.payrollExtra.deleteMany({ where: { tenantId, payRunId: id, employeeId } });
  await tx.payrollExtra.createMany({ data: lines.map((line, index) => ({ ...line, tenantId, payRunId: id, employeeId, lineNo: index + 1, createdBy: actor.userId })) });
  await tx.payRun.update({ where: { tenantId_id: { tenantId, id } }, data: { rowVersion: { increment: 1 } } });
}

/** Brings in what salespeople earned on their sales. Commission that is there already is replaced. */
export async function addCommission(ctx: Ctx, id: string, { from, to, rowVersion }: z.output<typeof payCommissionSchema>): Promise<{ people: number }> {
  const { tx, tenantId, actor } = ctx;
  const run = await lockDraft(ctx, id, rowVersion);
  const earned = await commissionOf(ctx, from, to);
  const people = await peopleOf(ctx, run);
  await tx.payrollExtra.deleteMany({ where: { tenantId, payRunId: id, kind: 'commission', employeeId: { in: people.map((p) => p.id) } } });
  const highest = await tx.payrollExtra.groupBy({ by: ['employeeId'], where: { tenantId, payRunId: id }, _max: { lineNo: true } });
  const day = (date: string) => date.split('-').reverse().join('-');
  const data = people.flatMap((person) => {
    const amount = Money.of(earned.get(person.salespersonId ?? '') ?? '0');
    // More came back than was sold: a person has to decide about that.
    if (amount.compare(Money.ZERO) <= 0) return [];
    const lineNo = (highest.find((row) => row.employeeId === person.id)?._max.lineNo ?? 0) + 1;
    return [{ tenantId, payRunId: id, employeeId: person.id, lineNo, kind: 'commission', name: `${day(from)} – ${day(to)}`, amount: amount.toString(), createdBy: actor.userId }];
  });
  await tx.payrollExtra.createMany({ data });
  await tx.payRun.update({ where: { tenantId_id: { tenantId, id } }, data: { rowVersion: { increment: 1 } } });
  return { people: data.length };
}

/** The part of the month's insurance and administration charges that no other run of the month has. */
async function chargesOf({ tx, tenantId }: Ctx, run: { id: string; month: Date }, pays: readonly Pay[], rules: PayrollRules) {
  const others = { tenantId, month: run.month, isCancelled: false, payRunId: { not: run.id } };
  const wages = await tx.payslip.aggregate({ where: others, _sum: { pfWages: true, insuranceWages: true } });
  const had = await tx.payRun.aggregate({
    where: { tenantId, month: run.month, id: { not: run.id }, status: { in: ['waiting', 'posted'] } },
    _sum: { pfInsurance: true, pfAdmin: true },
  });
  const all = pfCharges(rules, {
    pf: Money.sum(pays.map((pay) => Money.of(pay.result.pfWages))).plus(Money.of(wages._sum.pfWages?.toFixed(2) ?? '0')),
    insurance: Money.sum(pays.map((pay) => Money.of(pay.result.insuranceWages))).plus(Money.of(wages._sum.insuranceWages?.toFixed(2) ?? '0')),
  });
  const rest = (total: Money, before: { toFixed: (digits: number) => string } | null) => {
    const left = total.minus(Money.of(before?.toFixed(2) ?? '0'));
    return left.compare(Money.ZERO) < 0 ? Money.ZERO : left;
  };
  return { insurance: rest(all.insurance, had._sum.pfInsurance), admin: rest(all.admin, had._sum.pfAdmin) };
}

export async function sendPayRun(ctx: Ctx, id: string, { date, rowVersion }: z.output<typeof sendPayRunSchema>): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const run = await lockDraft(ctx, id, rowVersion);
  await assertOn(ctx);
  const month = fromDate(run.month);
  if (date < month) throw invalid('date', 'Before the month of the pay run');
  await lockOpenPeriod(ctx, date);
  const approvers = await membersWith(tx, 'payroll.approve', actor.userId);
  if (approvers.length === 0) throw new AppError('no_approver', 'Nobody else may approve salaries yet');
  // One run of a month at a time, because they share the charges. Then the people, so that nothing about them changes.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`payroll:${tenantId}:${month}`}, 0))`;
  const ids = (await peopleOf(ctx, run)).map((person) => person.id);
  await tx.$queryRaw`SELECT 1 FROM employee WHERE tenant_id = ${tenantId}::uuid AND id = ANY (${ids}::uuid[]) ORDER BY id FOR UPDATE`;
  const rules = await rulesFor(ctx, month);
  const pays = await workOut(ctx, run, rules);
  if (pays.length === 0) throw new AppError('pay_run_empty', 'Nobody is in this pay run');
  if (pays.some((pay) => pay.problems.some((problem) => (PAY_STOPPERS as readonly string[]).includes(problem)))) {
    throw new AppError('pay_run_problems', 'Some things are missing. They are marked in the list');
  }
  const charges = await chargesOf(ctx, run, pays, rules);
  await tx.payRun.update({
    where: { tenantId_id: { tenantId, id } },
    data: {
      status: 'waiting', postingDate: toDate(date), ruleSet: rules.code, pfInsurance: charges.insurance.toString(), pfAdmin: charges.admin.toString(),
      sentBy: actor.userId, sentAt: new Date(), decidedBy: null, decidedAt: null, note: null, rowVersion: { increment: 1 },
    },
  });
  for (const { employee, state, days, result, covered } of pays) {
    const bank = employee.payBy === 'bank';
    const slip = await tx.payslip.create({
      data: {
        tenantId, payRunId: id, employeeId: employee.id, month: run.month,
        person: {
          code: employee.code, name: employee.name, designation: employee.designation, warehouse: employee.warehouse.name, state, uan: employee.uan,
          esiNumber: employee.esiNumber, joinedOn: fromDate(employee.joinedOn), leftOn: employee.leftOn && fromDate(employee.leftOn), ...covered,
        },
        payBy: employee.payBy, bankHolder: bank ? employee.bankHolder : null, bankIfsc: bank ? employee.bankIfsc : null, bankLast4: bank ? employee.bankLast4 : null,
        bankAccountEncrypted: bank ? employee.bankAccountEncrypted : null,
        daysInMonth: daysInMonth(month), paidDays: days.paid, unpaidDays: days.unpaid,
        gross: result.gross, deductions: result.deductions, net: result.net, wages: result.wages, pfWages: result.pfWages, pensionWages: result.pensionWages,
        insuranceWages: result.insuranceWages, esiWages: result.esiWages, createdBy: actor.userId,
      },
    });
    await tx.payslipLine.createMany({
      data: result.lines.map(({ side, kind, name, amount, advanceId }, index) => ({
        tenantId, payslipId: slip.id, lineNo: index + 1, side, kind, name, amount, advanceId: advanceId ?? null,
      })),
    });
  }
  await notify(tx, tenantId, approvers, 'pay_run_waiting', { name: month });
}

/** The one entry of a pay run. It has totals only, so nobody reads a salary from the accounts. */
function postingOf(lines: readonly { side: string; kind: string; amount: string }[], charges: Money): PostLine[] {
  const sum = (side: PayLine['side'], ...kinds: PayLine['kind'][]) =>
    add(lines.filter((line) => line.side === side && (kinds.length === 0 || (kinds as string[]).includes(line.kind))));
  const gross = sum('earning');
  const taken = sum('deduction');
  const own = sum('deduction', 'salary_deduction', 'other_deduction');
  return [
    // What the company keeps for itself was never paid.
    { account: 'salaries', debit: gross.minus(own) },
    { account: 'employer_contributions', debit: sum('employer').plus(charges) },
    { account: 'salaries_payable', credit: gross.minus(taken) },
    { account: 'pf_payable', credit: sum('deduction', 'pf').plus(sum('employer', 'pf', 'pension')).plus(charges) },
    { account: 'esi_payable', credit: sum('deduction', 'esi').plus(sum('employer', 'esi')) },
    { account: 'professional_tax_payable', credit: sum('deduction', 'professional_tax') },
    { account: 'salary_tax_payable', credit: sum('deduction', 'income_tax') },
    { account: 'staff_advances', credit: sum('deduction', 'advance') },
  ];
}

export async function decidePayRun(ctx: Ctx, id: string, { decision, note }: z.output<typeof decidePayRunSchema>): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const run = await lockRun(ctx, id);
  if (run.status !== 'waiting' || !run.postingDate || !run.sentBy) throw new AppError('pay_run_stage', 'This pay run does not wait for approval');
  need(ctx, decision === 'withdraw' ? 'payroll.manage' : 'payroll.approve');
  const key = { where: { tenantId_id: { tenantId, id } } };
  const month = fromDate(run.month);
  if (decision !== 'approve') {
    // Payslips go away: the draft is worked out again.
    await tx.payRun.update({ ...key, data: { status: 'draft', note, rowVersion: { increment: 1 } } });
    await tx.payslipLine.deleteMany({ where: { tenantId, payslip: { payRunId: id } } });
    await tx.payslip.deleteMany({ where: { tenantId, payRunId: id } });
    if (decision === 'reject' && run.sentBy !== actor.userId) await notify(tx, tenantId, [run.sentBy], 'pay_run_rejected', { name: month });
    return;
  }
  if (run.sentBy === actor.userId) throw new AppError('own_request', 'Someone else has to approve this');
  await tx.payRun.update({ ...key, data: { status: 'posted', decidedBy: actor.userId, decidedAt: new Date(), rowVersion: { increment: 1 } } });
  const lines = await tx.payslipLine.findMany({ where: { tenantId, payslip: { payRunId: id } } });
  const date = fromDate(run.postingDate);
  const posting = postingOf(lines.map((line) => ({ ...line, amount: line.amount.toFixed(2) })), count(run.pfInsurance).plus(count(run.pfAdmin)));
  if (posting.some((line) => !(line.debit ?? line.credit ?? Money.ZERO).isZero())) {
    await postJournal(ctx, { date, source: { type: 'pay_run', id }, narration: `Salaries for ${month.slice(0, 7)}`, lines: posting });
  }
  await issueNumber(tx, tenantId, { type: 'pay_run', id, date });
  await notify(tx, tenantId, [run.sentBy], 'pay_run_approved', { name: month });
}

/** A draft just goes. A posted run is undone in the accounts, as long as nobody was paid. */
export async function cancelPayRun(ctx: Ctx, id: string, { date, reason }: z.output<typeof cancelSchema>): Promise<void> {
  const { tx, tenantId } = ctx;
  const run = await lockRun(ctx, id);
  if (run.status !== 'draft' && run.status !== 'posted') throw new AppError('pay_run_stage', 'This pay run cannot be cancelled now');
  if (run.status === 'posted') need(ctx, 'payroll.approve');
  await tx.payRun.update({ where: { tenantId_id: { tenantId, id } }, data: { status: 'cancelled', note: reason, rowVersion: { increment: 1 } } });
  if (run.status === 'draft') return;
  await tx.payslip.updateMany({ where: { tenantId, payRunId: id }, data: { isCancelled: true } });
  const journal = await tx.journal.findFirst({ where: { tenantId, sourceType: 'pay_run', sourceId: id, reversesId: null } });
  if (journal) await reverseJournal(ctx, journal.id, { date, narration: reason });
}

const shown = (line: { side: string; kind: string; name: string | null; amount: string }) =>
  ({ side: line.side as PayLine['side'], kind: line.kind, name: line.name, amount: line.amount });

async function storedSlips({ tx, tenantId }: Ctx, run: { id: string; month: Date }): Promise<Payslip[]> {
  const slips = await tx.payslip.findMany({
    where: { tenantId, payRunId: run.id },
    include: { payslipLine_payslip: { orderBy: { lineNo: 'asc' } } },
  });
  const extras = await tx.payrollExtra.findMany({ where: { tenantId, payRunId: run.id }, orderBy: { lineNo: 'asc' } });
  const people = slips.map((slip) => slip.employeeId);
  const before = await tx.payslip.findMany({
    where: { tenantId, employeeId: { in: people }, isCancelled: false, month: { lt: run.month } }, orderBy: { month: 'desc' }, distinct: ['employeeId'],
  });
  return slips
    .map((slip): Payslip => {
      const person = slip.person as { code: string; name: string };
      const last = before.find((row) => row.employeeId === slip.employeeId);
      return {
        id: slip.id, employeeId: slip.employeeId, code: person.code, name: person.name, payBy: slip.payBy as Payslip['payBy'], paidDays: slip.paidDays.toFixed(),
        unpaidDays: slip.unpaidDays.toFixed(), daysInMonth: slip.daysInMonth, lines: slip.payslipLine_payslip.map((l) => shown({ ...l, amount: l.amount.toFixed(2) })),
        gross: slip.gross.toFixed(2), deductions: slip.deductions.toFixed(2), net: slip.net.toFixed(2), wages: slip.wages.toFixed(2), pfWages: slip.pfWages.toFixed(2),
        esiWages: slip.esiWages.toFixed(2), before: last ? { gross: last.gross.toFixed(2), net: last.net.toFixed(2) } : null,
        // Whoever approves should ask about this: a changed account is a common fraud.
        problems: last?.payBy === 'bank' && slip.payBy === 'bank' && !sameAccount(tenantId, last.bankAccountEncrypted, slip.bankAccountEncrypted) ? ['bank_changed'] : [],
        extras: extras.filter((e) => e.employeeId === slip.employeeId).map((e) => ({ kind: e.kind as ExtraKind, name: e.name, amount: e.amount.toFixed(2) })),
        paid: slip.paymentId !== null || slip.net.isZero(),
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
}

export async function getPayRun(ctx: Ctx, id: string): Promise<PayRun> {
  const { tx, tenantId, actor, permissions } = ctx;
  const run = await tx.payRun.findUnique({ where: { tenantId_id: { tenantId, id } }, include: { employee: true } });
  if (!run) throw notFound();
  const month = fromDate(run.month);
  const rules = run.ruleSet && run.status !== 'draft' ? await rulesByCode(ctx, run.ruleSet) : await rulesFor(ctx, month);
  let charges = count(run.pfInsurance).plus(count(run.pfAdmin));
  let slips: Payslip[];
  if (run.status === 'draft') {
    const pays = await workOut(ctx, run, rules);
    const own = await chargesOf(ctx, run, pays, rules);
    charges = own.insurance.plus(own.admin);
    slips = pays.map(({ employee, days, result, problems, extras, before }) => ({
      id: null, employeeId: employee.id, code: employee.code, name: employee.name, payBy: employee.payBy as Payslip['payBy'], paidDays: days.paid, unpaidDays: days.unpaid,
      daysInMonth: daysInMonth(month), lines: result.lines.map(shown), gross: result.gross,
      deductions: result.deductions, net: result.net, wages: result.wages, pfWages: result.pfWages, esiWages: result.esiWages, before, problems, extras, paid: false,
    }));
  } else slips = await storedSlips(ctx, run);
  const people = await tx.appUser.findMany({ where: { id: { in: [run.sentBy, run.decidedBy].filter((who) => who !== null) } } });
  const nameOf = (who: string | null) => people.find((person) => person.id === who)?.name ?? null;
  const sum = (key: 'gross' | 'deductions' | 'net', rows = slips) => Money.sum(rows.map((slip) => Money.of(slip[key]))).toString();
  const waiting = run.status === 'waiting';
  return {
    id, number: (await tx.documentNumber.findFirst({ where: { tenantId, documentId: id } }))?.formatted ?? null, kind: run.kind as PayRun['kind'], month,
    status: run.status as PayRun['status'], people: slips.length, net: sum('net'), unpaid: run.status === 'posted' ? sum('net', slips.filter((slip) => !slip.paid)) : null,
    name: run.employee?.name ?? null, employeeId: run.employeeId, rules: { code: rules.code, fictional: rules.fictional },
    date: run.status === 'draft' ? null : run.postingDate && fromDate(run.postingDate), preparedBy: run.status === 'draft' ? null : nameOf(run.sentBy),
    decidedBy: nameOf(run.decidedBy), note: run.note, canDecide: waiting && run.sentBy !== actor.userId && permissions.has('payroll.approve'),
    canWithdraw: waiting && permissions.has('payroll.manage'), hasApprover: (await membersWith(tx, 'payroll.approve', actor.userId)).length > 0, slips,
    totals: {
      gross: sum('gross'), deductions: sum('deductions'), net: sum('net'), employer: add(slips.flatMap((slip) => slip.lines.filter((line) => line.side === 'employer'))).toString(),
      charges: charges.toString(),
    },
    rowVersion: run.rowVersion,
  };
}
