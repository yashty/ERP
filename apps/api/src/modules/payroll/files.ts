import { lastDayOf, Money } from '@erp/shared';
import { type Ctx, fromDate, toDate } from '../../kernel/context.ts';
import { decryptField } from '../../kernel/crypto.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { writeSheet } from '../masters/index.ts';

/** Files for the bank and for the PF and ESI offices. What each layout is based on: docs/payroll-rules.md. */

export interface PersonThen {
  code: string;
  name: string;
  designation: string | null;
  warehouse: string;
  uan: string | null;
  esiNumber: string | null;
  joinedOn: string;
  leftOn: string | null;
  pf: boolean;
  esi: boolean;
}

/** One row for each person who is paid into a bank account and has not been paid yet. */
export async function bankFile({ tx, tenantId }: Ctx, id: string) {
  const run = await tx.payRun.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!run) throw notFound();
  if (run.status !== 'posted') throw new AppError('pay_run_stage', 'This pay run is not approved');
  const slips = await tx.payslip.findMany({ where: { tenantId, payRunId: id, payBy: 'bank', paymentId: null, net: { gt: 0 } }, include: { employee: true } });
  if (slips.length === 0) throw new AppError('pay_run_empty', 'There is nothing to pay');
  const month = fromDate(run.month).slice(0, 7);
  return {
    fileName: `salaries-${month}.xlsx`,
    data: await writeSheet('Salaries', ['Name', 'Account number', 'IFSC', 'Amount', 'Remarks'], slips
      .map((slip) => [
        slip.bankHolder, slip.bankAccountEncrypted && decryptField(slip.bankAccountEncrypted, tenantId), slip.bankIfsc, Number(slip.net), `Salary ${month} ${slip.employee.code}`,
      ])
      .toSorted((a, b) => String(a[0]).localeCompare(String(b[0])))),
  };
}

async function slipsOf({ tx, tenantId }: Ctx, month: string) {
  const slips = await tx.payslip.findMany({
    where: { tenantId, month: toDate(month), isCancelled: false, payRun: { status: 'posted' } },
    include: { employee: true, payslipLine_payslip: true },
  });
  return slips
    .map((slip) => ({ ...slip, person: slip.person as unknown as PersonThen }))
    .toSorted((a, b) => a.person.name.localeCompare(b.person.name) || a.person.code.localeCompare(b.person.code));
}
const missing = (names: string[]) => {
  if (names.length > 0) throw new AppError('office_number_missing', 'A number is missing', names.map((name) => ({ path: 'employee', message: name })));
};

/** The text file for the monthly PF return: a line for each member, eleven values with #~# between them, whole rupees. */
export async function pfFile(ctx: Ctx, month: string) {
  const slips = (await slipsOf(ctx, month)).filter((slip) => slip.person.pf);
  if (slips.length === 0) throw new AppError('pay_run_empty', 'Nobody with PF is in a posted pay run of this month');
  missing(slips.filter((slip) => !slip.employee.uan).map((slip) => slip.person.name));
  const whole = (amount: { toFixed: (digits: number) => string }) => Money.of(amount.toFixed(2)).toNearestRupee().toString().replace(/\.\d+$/, '');
  const lines = slips.map((slip) => {
    const of = (side: string, kind: string) => {
      const line = slip.payslipLine_payslip.find((l) => l.side === side && l.kind === kind);
      return line ? whole(line.amount) : '0';
    };
    return [
      slip.employee.uan, slip.person.name.toUpperCase().replaceAll(/[#~\r\n]/g, ' '), whole(slip.gross), whole(slip.pfWages), whole(slip.pensionWages), whole(slip.insuranceWages),
      of('deduction', 'pf'), of('employer', 'pension'), of('employer', 'pf'),
      // Whole days only. Half a day without pay is not counted.
      slip.unpaidDays.toFixed(1).replace(/\.\d$/, ''), '0',
    ].join('#~#');
  });
  return { fileName: `pf-${month.slice(0, 7)}.txt`, data: Buffer.from(lines.join('\r\n')) };
}

/** The sheet for the monthly ESI contribution. The reason for no working days is left for a person to fill in. */
export async function esiFile(ctx: Ctx, month: string) {
  const slips = (await slipsOf(ctx, month)).filter((slip) => slip.person.esi);
  if (slips.length === 0) throw new AppError('pay_run_empty', 'Nobody with ESI is in a posted pay run of this month');
  missing(slips.filter((slip) => !slip.employee.esiNumber).map((slip) => slip.person.name));
  return {
    fileName: `esi-${month.slice(0, 7)}.xlsx`,
    data: await writeSheet(
      'Sheet1',
      ['IP Number', 'IP Name', 'No of Days for which wages paid/payable during the month', 'Total Monthly Wages', 'Reason Code for Zero working days', 'Last Working Day'],
      slips.map((slip) => {
        const { leftOn } = slip.person;
        return [
          slip.employee.esiNumber, slip.person.name.replaceAll(/[^\p{L}\p{M} ]/gu, ' ').replaceAll(/ +/g, ' ').trim(), Math.ceil(Number(slip.paidDays)), Number(slip.esiWages), null,
          leftOn && leftOn <= lastDayOf(month) ? leftOn.split('-').reverse().join('/') : null,
        ];
      }),
    ),
  };
}
