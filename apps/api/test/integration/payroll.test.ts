import type { AttendanceUploadResult, AuditEvent, Employee, PayRun, PayrollDues, StaffPaymentPage } from '@erp/shared';
import { daysInMonth } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { readSheet, writeSheet, XLSX } from '../../src/modules/masters/index.ts';
import { fullExport } from '../../src/modules/reporting/full-export.ts';
import { addMember, asTenant, Company, errorCode, ownerDb, Person, Seller } from '../helpers.ts';
import { BANK, MONTH, nextMonth, Payer, PERSON, THIS_MONTH, TODAY } from '../payroll-helpers.ts';
import { asBuffer, unzipAll, zipNames } from '../excel-helpers.ts';

const DAYS = daysInMonth(MONTH);
const CANCEL = { date: TODAY, reason: 'Entered wrongly' };
const slip = (run: PayRun, id: string) => {
  const found = run.slips.find((s) => s.employeeId === id);
  if (!found) throw new Error('Not in the run');
  return found;
};
const lines = (s: PayRun['slips'][number]) => Object.fromEntries(s.lines.map((line) => [`${line.side} ${line.kind}`, line.amount]));

/** What the form sends back when nothing on it is changed. */
const formOf = (person: Employee) =>
  Object.fromEntries(Object.entries(person).filter(([key]) => !['id', 'warehouse', 'salary', 'salaries', 'leave', 'advances', 'payslips', 'bank', 'panLast4'].includes(key)));

describe('Paying salaries', () => {
  let payer: Payer;
  let company: Company;
  let asha: string;
  let ravi: string;
  let run: PayRun;
  let paidWith: string;

  beforeAll(async () => {
    payer = await Payer.create();
    company = payer.company;
    // Asha: PF, ESI and professional tax, paid into the bank. Ravi: none of it, half a month, in cash.
    asha = await payer.hire('Asha', '15000', { pf: 'ceiling', uan: '100200300400', esi: 'auto', esiNumber: '3100112233', professionalTax: true, payBy: 'bank', bank: BANK, pan: 'ABCDE1234F' });
    ravi = await payer.hire('Ravi', '12000');
  });

  it('is off until the owner switches it on, and refuses a second open run', async () => {
    const other = await Company.create();
    expect(await other.try('post', 'employees', { ...PERSON, code: 'A', name: 'A', warehouseId: payer.warehouseId })).toBe('payroll_off');
    const id = await payer.start(nextMonth(MONTH, -1));
    expect(await company.try('post', 'pay-runs', { month: nextMonth(MONTH, -1), kind: 'month' })).toBe('pay_run_there');
    const setting = await company.get<{ rowVersion: number }>('payroll-settings');
    expect(await company.try('put', 'payroll-settings', { on: false, pf: true, esi: true, professionalTax: true, pfCode: null, esiCode: null, rowVersion: setting.rowVersion })).toBe('payroll_open');
    await company.send('post', `pay-runs/${id}/cancel`, CANCEL);
    // A month before the first confirmed rates.
    expect(await company.try('post', 'pay-runs', { month: '2019-01-01', kind: 'month' })).toBe('payroll_rules_missing');
  });

  it('lists what is missing and does not send before it is there', async () => {
    const id = await payer.start();
    let draft = await payer.run(id);
    expect(slip(draft, asha).problems).toEqual(['attendance_missing']);
    expect(await company.try('post', `pay-runs/${id}/send`, { date: TODAY, rowVersion: draft.rowVersion })).toBe('pay_run_problems');
    await payer.attend(MONTH, { [ravi]: 'P'.repeat(10) + 'A'.repeat(DAYS - 10) });
    draft = await payer.run(id);
    // As worked out by hand in packages/shared/test/payroll.test.ts, without the allowance.
    expect(lines(slip(draft, asha))).toEqual({
      'earning basic': '15000.00', 'deduction pf': '1500.00', 'deduction esi': '150.00', 'deduction professional_tax': '150.00',
      'employer pf': '300.00', 'employer pension': '1200.00', 'employer esi': '600.00',
    });
    const part = ((12000 * 10) / DAYS).toFixed(2);
    expect(slip(draft, ravi)).toMatchObject({ paidDays: '10', unpaidDays: String(DAYS - 10), net: part, problems: [] });
    // Insurance is 0.4% of 15,000. Administration is 0.6%, but at least 300.
    expect(draft.totals).toMatchObject({ employer: '2100.00', charges: '360.00' });
  });

  it('needs a second person, and fixes the numbers while they look', async () => {
    const id = (await company.get<{ items: { id: string; status: string }[] }>('pay-runs')).items.find((r) => r.status === 'draft')?.id ?? '';
    const { rowVersion } = await payer.run(id);
    await company.send('post', `pay-runs/${id}/send`, { date: TODAY, rowVersion });
    expect(await company.try('post', `pay-runs/${id}/decision`, { decision: 'approve' })).toBe('own_request');
    const news = await company.get<{ items: { type: string; amount: string | null }[] }>('notifications', payer.approver);
    expect(news.items[0]).toMatchObject({ type: 'pay_run_waiting', amount: null });

    // Nothing that the payslips were made with can change now.
    const { rows } = await company.get<{ rows: { employeeId: string; rowVersion: number; fixed: boolean }[] }>(`attendance?month=${MONTH}`);
    const row = rows.find((r) => r.employeeId === ravi);
    expect(row?.fixed).toBe(true);
    expect(await company.try('put', 'attendance', { month: MONTH, rows: [{ employeeId: ravi, marks: 'P'.repeat(DAYS), rowVersion: row?.rowVersion }] })).toBe('payroll_fixed');
    expect(await company.try('post', `employees/${ravi}/salaries`, { from: MONTH, parts: [{ kind: 'basic', amount: '99999' }] })).toBe('payroll_fixed');
    expect(await company.try('put', `pay-runs/${id}/extras`, { employeeId: ravi, lines: [], rowVersion: rowVersion + 1 })).toBe('pay_run_stage');
    const form = formOf(await company.get<Employee>(`employees/${ravi}`));
    expect(await company.try('put', `employees/${ravi}`, { ...form, joinedOn: `${MONTH.slice(0, 8)}15` })).toBe('payroll_fixed');

    // Back to a draft, and again.
    await company.send('post', `pay-runs/${id}/decision`, { decision: 'reject', note: 'Ravi was here on the 11th' }, payer.approver);
    expect(await payer.run(id)).toMatchObject({ status: 'draft', note: 'Ravi was here on the 11th' });
    run = await payer.post(id);
    expect(run).toMatchObject({ status: 'posted', people: 2, canDecide: false });
    expect(run.number).toMatch(/^SAL/);
    expect(await company.try('post', `pay-runs/${id}/decision`, { decision: 'approve' }, payer.approver)).toBe('pay_run_stage');
  });

  it('posts one entry with totals only', async () => {
    const part = Number(((12000 * 10) / DAYS).toFixed(2));
    const journals = await company.get<{ items: { id: string; source: string; narration: string }[] }>(`journals?from=${TODAY}&to=${TODAY}`);
    const entry = journals.items.find((j) => j.source === 'pay_run');
    expect(JSON.stringify(entry)).not.toMatch(/Asha|Ravi/);
    const balances = await payer.balances();
    expect(balances).toMatchObject({
      'Salaries from pay runs': (15000 + part).toFixed(2), "Employer's PF and ESI": '2460.00', 'Salaries payable': (-(13200 + part)).toFixed(2), 'PF payable': '-3360.00', 'ESI payable': '-750.00',
      'Professional tax payable': '-150.00',
    });
    expect(await payer.differences()).toBe(0);
  });

  it('pays salaries, gives the bank file, and undoes a payment', async () => {
    const file = await company.owner.get(`/companies/${company.id}/pay-runs/${run.id}/bank-file`).buffer(true).parse(asBuffer).expect(200);
    const sheet = await readSheet(file.body as Buffer);
    expect(sheet.rows.map((r) => r.cells.slice(0, 4))).toEqual([['A Person', '50100012345678', 'HDFC0001234', '13200']]);
    const pay = (who: string, moneyAccountId: string) => ({ date: TODAY, moneyAccountId, reference: null, payslipIds: [slip(run, who).id] });
    paidWith = (await company.send<{ id: string }>('post', `pay-runs/${run.id}/payments`, pay(asha, payer.bank))).id;
    expect(await company.try('post', `pay-runs/${run.id}/payments`, pay(asha, payer.bank))).toBe('salary_paid');
    expect(await company.try('post', `pay-runs/${run.id}/cancel`, CANCEL, payer.approver)).toBe('salary_paid');
    expect(slip(await payer.run(run.id), asha).paid).toBe(true);
    expect((await payer.balances())['Bank account']).toBe('-13200.00');
    const list = await company.get<StaffPaymentPage>('staff-payments');
    expect(list.items[0]).toMatchObject({ kind: 'salary', amount: '13200.00', name: null, month: MONTH });

    await company.send('post', `staff-payments/${paidWith}/cancel`, CANCEL);
    expect(await company.try('post', `staff-payments/${paidWith}/cancel`, CANCEL)).toBe('already_reversed');
    expect((await payer.balances())['Bank account']).toBeUndefined();
    expect(slip(await payer.run(run.id), asha).paid).toBe(false);
    // Two people pay the same salaries at once: one of them is refused.
    const both = await Promise.all([1, 2].map(() => company.try('post', `pay-runs/${run.id}/payments`, pay(asha, payer.bank))));
    expect(both.toSorted()).toEqual(['ok', 'salary_paid']);
    expect((await payer.balances())['Bank account']).toBe('-13200.00');
  });

  it('knows what the offices are owed and never pays more', async () => {
    const dues = await company.get<PayrollDues>('payroll-dues');
    expect(dues.map((due) => [due.office, due.left])).toEqual([['pf', '3360.00'], ['esi', '750.00'], ['professional_tax', '150.00'], ['income_tax', '0.00']]);
    expect(dues[0]?.months).toEqual([{ month: MONTH, amount: '3360.00' }]);
    const pay = (amount: string) => company.try('post', 'staff-payments', { office: 'pf', amount, date: TODAY, moneyAccountId: payer.bank, reference: 'TRRN 1' });
    expect(await pay('3360.01')).toBe('validation_failed');
    expect(await pay('3360')).toBe('ok');
    expect((await company.get<PayrollDues>('payroll-dues'))[0]?.left).toBe('0.00');
  });

  it('makes the PF and ESI files', async () => {
    const pf = await company.owner.get(`/companies/${company.id}/payroll-dues/pf-file?month=${MONTH}`).expect(200);
    expect(pf.text).toBe('100200300400#~#ASHA#~#15000#~#15000#~#15000#~#15000#~#1500#~#1200#~#300#~#0#~#0');
    const esi = await company.owner.get(`/companies/${company.id}/payroll-dues/esi-file?month=${MONTH}`).buffer(true).parse(asBuffer).expect(200);
    const sheet = await readSheet(esi.body as Buffer);
    expect(sheet.headers).toHaveLength(6);
    expect(sheet.rows[0]?.cells.slice(0, 4)).toEqual(['3100112233', 'Asha', String(DAYS), '15000']);
    expect(await company.owner.get(`/companies/${company.id}/payroll-dues/pf-file?month=${THIS_MONTH}`).then(errorCode)).toBe('pay_run_empty');
  });

  it('prints payslips in both languages', async () => {
    for (const language of ['en', 'hi']) {
      const pdf = await company.owner.get(`/companies/${company.id}/pay-runs/${run.id}/payslips?language=${language}&employeeId=${asha}`).buffer(true).parse(asBuffer).expect(200);
      expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    }
  });

  it('keeps old payslips as they were after a raise and after new bank details', async () => {
    const before = await payer.run(run.id);
    expect(await company.try('post', `employees/${asha}/salaries`, { from: MONTH, parts: [{ kind: 'basic', amount: '20000' }] })).toBe('payroll_fixed');
    await payer.pay(asha, '20000', THIS_MONTH);
    const person = await company.get<Employee>(`employees/${asha}`);
    const { payslips, salary, bank, panLast4 } = person;
    const form = formOf(person);
    expect({ salary, bank, panLast4, months: payslips.map((p) => p.month) }).toEqual({
      salary: '20000.00', bank: { holderName: 'A Person', ifsc: 'HDFC0001234', last4: '5678' }, panLast4: '234F', months: [MONTH],
    });
    await company.send('put', `employees/${asha}`, { ...form, name: 'Asha K', bank: { ...BANK, accountNumber: '999988887777' } });
    expect(await payer.run(run.id)).toEqual(before);
    // The next run points at the new account, before and after it is sent.
    const id = await payer.start(THIS_MONTH);
    await payer.attend(THIS_MONTH);
    expect(slip(await payer.run(id), asha)).toMatchObject({ problems: ['bank_changed'], before: { net: '13200.00' }, gross: '20000.00' });
    // Covered by ESI at the start of the period, or at the last salary before it, stays covered above the limit.
    expect(lines(slip(await payer.run(id), asha))).toHaveProperty(['deduction esi']);
    await company.send('post', `pay-runs/${id}/send`, { date: TODAY, rowVersion: (await payer.run(id)).rowVersion });
    expect(slip(await payer.run(id), asha).problems).toEqual(['bank_changed']);
    await company.send('post', `pay-runs/${id}/decision`, { decision: 'withdraw' });
    await company.send('post', `pay-runs/${id}/cancel`, CANCEL);
  });

  it('keeps pay out of the history log, exports and search of people who may not see it', async () => {
    const accountant = await addMember(company.owner, company.id, ['accountant']);
    for (const path of ['employees', `employees/${asha}`, `attendance?month=${MONTH}`, 'pay-runs', `pay-runs/${run.id}`, 'payroll-dues', 'staff-payments', `pay-runs/${run.id}/payslips`, `pay-runs/${run.id}/bank-file`]) {
      expect([path, errorCode(await accountant.get(`/companies/${company.id}/${path}`))]).toEqual([path, 'forbidden']);
    }
    expect(JSON.stringify(await company.get('search?q=Asha', accountant))).not.toContain('Asha');
    const { items } = await company.get<{ items: AuditEvent[] }>('audit-events?limit=100');
    const about = items.filter((event) => ['employee', 'salary_structure', 'staff_payment', 'pay_run', 'attendance'].includes(event.table));
    expect(about.length).toBeGreaterThan(8);
    // Without the random ids, which can hold any digits.
    const text = JSON.stringify(about.map(({ before, after }) => [before, after])).replaceAll(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '');
    expect(text).not.toMatch(/15000|20000|13200|7777|5678|100200300400|3100112233|_encrypted":/);
    expect(about.find((event) => event.table === 'employee' && event.action === 'update')?.after).toMatchObject({ hidden_changes: 'bank_account_encrypted, bank_last4' });
    expect(about.find((event) => event.table === 'salary_structure')?.subject.name).toBe('Asha K');

    const copy = (withPayroll: boolean) => withTenant(company.id, { userId: company.owner.userId }, (tx) => fullExport(tx, company.id, { withPayroll }));
    const without = await copy(false);
    expect(zipNames(without).filter((name) => /pay_run|payslip|employee|salary|staff|attendance|leave_entry|payroll/.test(name))).toEqual([]);
    expect(unzipAll(without)).not.toMatch(/50100012345678|999988887777|ABCDE1234F/);
    const all = await copy(true);
    expect(unzipAll(all, 'employee.csv')).toMatch(/999988887777.*ABCDE1234F/);
    expect(unzipAll(all, 'payslip.csv')).toContain('50100012345678');
  });

  it('gives a file with pay in it only to people who may see pay', async () => {
    const manager = await addMember(company.owner, company.id, ['manager']);
    const roles = await company.get<{ code: string; permissions: string[]; rowVersion: number }[]>('roles');
    const role = roles.find((r) => r.code === 'manager');
    await company.send('put', 'roles', { code: 'manager', permissions: [...(role?.permissions ?? []), 'data.export', 'data.export_all'], rowVersion: role?.rowVersion });
    const [job] = await withTenant(company.id, { userId: company.owner.userId }, async (tx) => {
      const made = await tx.exportJob.create({ data: { tenantId: company.id, kind: 'full', fileName: 'a.zip', size: 1, finishedAt: new Date(), expiresAt: new Date(Date.now() + 60_000), createdBy: company.owner.userId } });
      await tx.exportFile.create({ data: { tenantId: company.id, exportId: made.id, data: new Uint8Array([1]) } });
      await tx.exportJob.update({ where: { tenantId_id: { tenantId: company.id, id: made.id } }, data: { withPayroll: true } });
      return [made];
    });
    const path = `/companies/${company.id}/exports/${job?.id}/file`;
    expect((await company.owner.get(path)).status).toBe(200);
    expect(errorCode(await manager.get(path))).toBe('forbidden');
  });
});

describe('Rules the database keeps by itself', () => {
  it('refuses changes to approved pay, whoever writes', async () => {
    const payer = await Payer.create();
    const person = await payer.hire('Mina', '10000');
    await payer.attend();
    const run = await payer.post(await payer.start());
    const { company } = payer;
    const as = (sql: string) => asTenant(company.id, company.owner.userId, sql, [company.id]).then(() => 'done', (error: Error) => error.message);
    expect(await as(`UPDATE payslip SET net = 1 WHERE tenant_id = $1`)).toMatch(/permission denied/);
    expect(await as(`DELETE FROM payslip_line WHERE tenant_id = $1`)).toMatch(/pay_run_stage/);
    expect(await as(`UPDATE pay_run SET status = 'draft' WHERE tenant_id = $1`)).toMatch(/pay_run_stage/);
    expect(await as(`UPDATE pay_run SET posting_date = '2020-01-01' WHERE tenant_id = $1`)).toMatch(/pay_run_stage/);
    expect(await as(`UPDATE payslip SET is_cancelled = true WHERE tenant_id = $1`)).toMatch(/pay_run_stage/);
    expect(await as(`UPDATE attendance SET marks = replace(marks, 'P', 'A') WHERE tenant_id = $1`)).toMatch(/payroll_fixed/);
    expect(await as(`DELETE FROM salary_structure WHERE tenant_id = $1`)).toMatch(/payroll_fixed/);
    // A payment that is not what the payslips say.
    expect(
      await as(`WITH p AS (INSERT INTO staff_payment (id, tenant_id, kind, payment_date, money_account_id, amount, pay_run_id, created_by)
        VALUES (gen_random_uuid(), $1, 'salary', now(), '${payer.cash}', 5, '${run.id}', '${company.owner.userId}') RETURNING id) SELECT * FROM p`),
    ).toMatch(/does not fit its payslips/);
    // Approved by whoever sent it, straight in the table.
    const again = await payer.start(THIS_MONTH);
    await payer.attend(THIS_MONTH);
    await company.send('post', `pay-runs/${again}/send`, { date: TODAY, rowVersion: (await payer.run(again)).rowVersion });
    expect(await as(`UPDATE pay_run SET status = 'posted', decided_by = sent_by WHERE tenant_id = $1 AND status = 'waiting'`)).toMatch(/pay_run_second_person/);
    expect(await company.try('delete', `employees/${person}/salaries/${(await company.get<Employee>(`employees/${person}`)).salaries[0]?.id}`)).toBe('payroll_fixed');
  });

  it('needs a second person who may approve', async () => {
    const owner = await Person.create();
    const company = await Company.create(owner);
    await company.send('put', 'payroll-settings', { on: true, pf: false, pfCode: null, esi: false, esiCode: null, professionalTax: false, rowVersion: 0 });
    const { warehouses } = await company.get<{ warehouses: { id: string }[] }>('payroll-choices');
    const { id: person } = await company.send<{ id: string }>('post', 'employees', { ...PERSON, code: 'A', name: 'Only One', warehouseId: warehouses[0]?.id });
    await company.send('post', `employees/${person}/salaries`, { from: '2020-01-01', parts: [{ kind: 'basic', amount: '9000' }] });
    await company.send('put', 'attendance', { month: MONTH, rows: [{ employeeId: person, marks: 'P'.repeat(DAYS), rowVersion: 0 }] });
    const { id } = await company.send<{ id: string }>('post', 'pay-runs', { month: MONTH, kind: 'month' });
    expect(await company.get<PayRun>(`pay-runs/${id}`)).toMatchObject({ hasApprover: false });
    expect(await company.try('post', `pay-runs/${id}/send`, { date: TODAY, rowVersion: 1 })).toBe('no_approver');
  });
});

describe('Advances, extras and leaving', () => {
  let payer: Payer;
  let company: Company;
  beforeAll(async () => {
    payer = await Payer.create();
    company = payer.company;
  });
  const advance = (more: object = {}) => ({ date: TODAY, amount: '5000', instalment: '2000', firstMonth: MONTH, moneyAccountId: payer.cash, reference: null, ...more });
  const left = async (person: string) => (await company.get<Employee>(`employees/${person}`)).advances.map((a) => a.left);

  it('takes an advance back in parts, and gives it back when the run is cancelled', async () => {
    const person = await payer.hire('Gopal', '10000');
    const { id: payment } = await company.send<{ id: string }>('post', `employees/${person}/advances`, advance());
    const [first] = (await company.get<Employee>(`employees/${person}`)).advances;
    await payer.attend();
    const id = await payer.start();
    expect(lines(slip(await payer.run(id), person))).toEqual({ 'earning basic': '10000.00', 'deduction advance': '2000.00' });
    // A waiting run counts already, so nobody can bring the same money back in between.
    await company.send('post', `pay-runs/${id}/send`, { date: TODAY, rowVersion: 1 });
    expect(await left(person)).toEqual(['3000.00']);
    const back = (amount: string) => company.try('post', `staff-advances/${first?.id}/return`, { date: TODAY, amount, moneyAccountId: payer.cash, reference: null });
    expect(await back('3000.01')).toBe('validation_failed');
    expect(await company.try('post', `staff-payments/${payment}/cancel`, CANCEL)).toBe('advance_used');
    await company.send('post', `pay-runs/${id}/decision`, { decision: 'approve' }, payer.approver);
    expect(await back('1000')).toBe('ok');
    expect((await payer.balances())['Staff advances']).toBe('2000.00');
    await company.send('post', `pay-runs/${id}/cancel`, CANCEL, payer.approver);
    expect(await left(person)).toEqual(['4000.00']);
    const balances = await payer.balances();
    expect(balances).toMatchObject({ 'Staff advances': '4000.00' });
    expect(balances).not.toHaveProperty('Salaries from pay runs');
    expect((await payer.run(id)).status).toBe('cancelled');

    // One from before the software moves no money.
    await company.send('post', `employees/${person}/advances`, advance({ moneyAccountId: null, amount: '700', instalment: '700' }));
    expect(await payer.balances()).toMatchObject({ 'Staff advances': '4700.00', 'Opening balance difference': '-700.00' });
    await company.send('put', `staff-advances/${first?.id}`, { instalment: '4000', firstMonth: nextMonth(THIS_MONTH) });
  });

  it('keeps extras of a cancelled run for the next one, and replaces commission', async () => {
    const id = await payer.start();
    const { slips, rowVersion } = await payer.run(id);
    const person = slips[0]?.employeeId ?? '';
    const extras = [{ kind: 'bonus', name: 'Diwali', amount: '500.00' }, { kind: 'expenses', name: null, amount: '120.50' }];
    await company.send('put', `pay-runs/${id}/extras`, { employeeId: person, lines: extras, rowVersion });
    expect(await company.try('put', `pay-runs/${id}/extras`, { employeeId: person, lines: [], rowVersion })).toBe('stale_version');
    const posted = await payer.post(id);
    expect(slip(posted, person)).toMatchObject({ gross: '10620.50', extras });
    await company.send('post', `pay-runs/${id}/cancel`, CANCEL, payer.approver);
    const again = await payer.start();
    expect(slip(await payer.run(again), person).extras).toEqual(extras);
    expect(await company.send('post', `pay-runs/${again}/commission`, { from: MONTH, to: TODAY, rowVersion: 1 })).toEqual({ people: 0 });
    await company.send('post', `pay-runs/${again}/cancel`, CANCEL);
  });

  it('settles with someone who leaves in a run of their own', async () => {
    const leaver = await payer.hire('Lata', '26000', { joinedOn: '2015-01-01' });
    expect(await company.try('post', 'pay-runs', { month: MONTH, kind: 'leaving', employeeId: leaver })).toBe('not_leaving');
    const leftOn = `${MONTH.slice(0, 8)}20`;
    const form = formOf(await company.get<Employee>(`employees/${leaver}`));
    await company.send('put', `employees/${leaver}`, { ...form, leftOn });
    await company.send('post', `employees/${leaver}/leave`, { date: '2020-01-01', days: '7.5', note: null });
    await company.send('post', `employees/${leaver}/advances`, advance({ amount: '9000', instalment: '100', firstMonth: nextMonth(THIS_MONTH) }));
    const years = Math.floor((Number(leftOn.slice(0, 4)) * 12 + Number(leftOn.slice(5, 7)) - 1 - 2015 * 12) / 12);
    const more = Number(leftOn.slice(5, 7)) - 1 >= 6 ? 1 : 0;
    expect(await company.get(`employees/${leaver}/leaving`)).toMatchObject({
      gratuity: { years: years + more, amount: ((years + more) * 15000).toFixed(2), enough: true }, leaveLeft: '7.5', dayOfWages: '1000.00', advancesLeft: '9000.00',
    });
    await payer.attend();
    const id = await payer.start(MONTH, { kind: 'leaving', employeeId: leaver });
    const draft = await payer.run(id);
    // Paid for 20 days, and everything that is left of the advance is due at once.
    expect(lines(slip(draft, leaver))).toMatchObject({ 'earning basic': ((26000 * 20) / DAYS).toFixed(2), 'deduction advance': '9000.00' });
    expect(slip(draft, leaver).paidDays).toBe('20');
    // The run of the month leaves them out.
    const month = await payer.start();
    expect((await payer.run(month)).slips.some((s) => s.employeeId === leaver)).toBe(false);
    await payer.post(id);
    expect((await payer.run(month)).slips.some((s) => s.employeeId === leaver)).toBe(false);
    await payer.post(month);
    expect((await company.get<{ rows: { employeeId: string }[] }>(`attendance?month=${THIS_MONTH}`)).rows.some((r) => r.employeeId === leaver)).toBe(false);
  });

  it('takes attendance from Excel, all of it or nothing', async () => {
    const month = THIS_MONTH;
    const days = daysInMonth(month);
    const url = `/companies/${company.id}/attendance`;
    const file = await company.owner.get(`${url}/sheet?month=${month}`).buffer(true).parse(asBuffer).expect(200);
    const sheet = await readSheet(file.body as Buffer);
    expect(sheet.headers).toHaveLength(days + 2);
    // The weekly day off is filled in.
    expect(sheet.rows[0]?.cells.filter((cell) => cell === 'W').length).toBeGreaterThanOrEqual(4);
    const send = async (rows: string[][]) => {
      const data = await writeSheet('x', sheet.headers, rows);
      const res = await company.owner.send('post', `${url}/upload?month=${month}&fileName=a.xlsx`).set('Content-Type', XLSX).send(data);
      return res.status === 200 ? (res.body as AttendanceUploadResult) : errorCode(res);
    };
    const code = sheet.rows[0]?.cells[0] ?? '';
    const full = (mark: string) => Array.from({ length: days }, () => mark);
    expect(await send([[code, 'x', ...full('p')], ['NOBODY', 'y', ...full('P')], [code, 'x', ...full('P')]])).toEqual({
      saved: 0, wrong: [{ row: 3, reason: 'unknown_code' }, { row: 4, reason: 'twice' }],
    });
    expect(await send([[code, 'x', ...full('Z')]])).toEqual({ saved: 0, wrong: [{ row: 2, reason: 'marks' }] });
    expect(await send([[code, 'x', ...full('l')]])).toEqual({ saved: 1, wrong: [] });
    const { rows } = await company.get<{ rows: { code: string; marks: string }[] }>(`attendance?month=${month}`);
    expect(rows.find((r) => r.code === code)?.marks).toBe('L'.repeat(days));
    const other = await writeSheet('x', sheet.headers.slice(0, 20), [[code]]);
    expect(errorCode(await company.owner.send('post', `${url}/upload?month=${month}&fileName=a.xlsx`).set('Content-Type', XLSX).send(other))).toBe('attendance_sheet');
  });

  it('agrees with the ledger to the end', async () => {
    expect(await payer.differences()).toBe(0);
  });
});

describe('Rates and commission', () => {
  it('uses the rates of the month, and a later change leaves old payslips alone', async () => {
    // Months that no other test uses. In August the old rates are back.
    const change = async (code: string, from: string, employee: string) =>
      ownerDb.query(
        `INSERT INTO payroll_rule_set (code, effective_from, is_fictional, rules)
         SELECT $1, $2::text::date, true, jsonb_set(rules::jsonb || jsonb_build_object('code', $1::text, 'effectiveFrom', $2::text), '{pf,employee}', to_jsonb($3::text))
         FROM payroll_rule_set WHERE code = 'TEST-PAYROLL'`,
        [code, from, employee],
      );
    const payer = await Payer.create();
    const person = await payer.hire('Asha', '10000', { pf: 'ceiling', uan: '100200300400' });
    const paidIn = async (month: string) => {
      await payer.attend(month);
      return payer.post(await payer.start(month));
    };
    await change('TEST-PAYROLL-2021-08', '2021-08-01', '10');
    const june = await paidIn('2021-06-01');
    await change('TEST-PAYROLL-2021-07', '2021-07-01', '11.5');
    const july = await paidIn('2021-07-01');
    const august = await paidIn('2021-08-01');
    const taken = (run: PayRun) => [run.rules.code, lines(slip(run, person))['deduction pf']];
    expect([june, july, august].map(taken)).toEqual([['TEST-PAYROLL', '1000.00'], ['TEST-PAYROLL-2021-07', '1150.00'], ['TEST-PAYROLL-2021-08', '1000.00']]);
    expect(await payer.run(june.id)).toEqual(june);
    expect(slip(july, person).before).toEqual({ gross: '10000.00', net: '9000.00' });
    expect(await payer.differences()).toBe(0);
  });

  it('brings in what a salesperson earned, and replaces it the next time', async () => {
    const payer = await Payer.create({ professionalTax: false });
    const { company } = payer;
    const { id: salespersonId } = await company.send<{ id: string }>('post', 'salespeople', { name: 'Sunil', phone: null, userId: null, commission: '2.5', isActive: true });
    const sunil = await payer.hire('Sunil', '10000', { salespersonId });
    const other = await payer.hire('Ravi', '10000');
    await payer.attend();
    const seller = await Seller.of(company);
    const repair = await seller.goods('Repair', '0', '0', { kind: 'service' });
    const shop = await seller.registered('Shop', '27', { salespersonId });
    const sell = (quantity: string) => seller.invoice(shop, [{ itemId: repair.itemId, unitId: repair.unitId, quantity, price: '100' }]);
    await sell('10');
    const id = await payer.start();
    const bring = async () => company.send('post', `pay-runs/${id}/commission`, { from: MONTH, to: TODAY, rowVersion: (await payer.run(id)).rowVersion });
    expect(await bring()).toEqual({ people: 1 });
    expect(lines(slip(await payer.run(id), sunil))).toEqual({ 'earning basic': '10000.00', 'earning commission': '25.00' });
    await sell('4');
    expect(await bring()).toEqual({ people: 1 });
    const run = await payer.run(id);
    expect(lines(slip(run, sunil))['earning commission']).toBe('35.00');
    expect(lines(slip(run, other))).toEqual({ 'earning basic': '10000.00' });
  });
});
