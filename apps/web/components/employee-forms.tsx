'use client';
import {
  type Advance,
  advanceInputSchema,
  advanceReturnSchema,
  createEmployeeSchema,
  type Employee,
  GENDERS,
  leaveInputSchema,
  Money,
  nextMonth,
  type PayrollSetting,
  salaryInputSchema,
  todayInIndia,
  updateEmployeeSchema,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { moneyOf, rupees } from '../lib/format.ts';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, Field, SelectField, TextField, useForm } from './form.tsx';
import { firstBank, MoneyField, MonthField, useChoices } from './payroll.tsx';
import { Dialog, ErrorNote, Loading } from './ui.tsx';

const DAYS = ['0', '1', '2', '3', '4', '5', '6'] as const;
const thisMonth = () => `${todayInIndia().slice(0, 7)}-01`;

function Save({ busy }: { busy: boolean }) {
  const t = useTranslations('app');
  return (
    <div>
      <button type="submit" className="primary" disabled={busy}>
        {t('save')}
      </button>
    </div>
  );
}

export function EmployeeForm({ employee, setting, onClose, onDone }: { employee: Employee | null; setting: PayrollSetting; onClose: () => void; onDone: (id: string, name: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const choices = useChoices();
  const { busy, error, run } = useChange();
  // What is saved shows its last digits only, and stays unless the person asks to change it.
  const [newBank, setNewBank] = useState(!employee?.bank);
  const [newPan, setNewPan] = useState(!employee?.panLast4);
  const { values, set, wrong, check } = useForm({
    code: employee?.code ?? '',
    name: employee?.name ?? '',
    designation: employee?.designation ?? '',
    phone: employee?.phone ?? '',
    gender: employee?.gender ?? null,
    joinedOn: employee?.joinedOn ?? todayInIndia(),
    leftOn: employee?.leftOn ?? '',
    warehouseId: employee?.warehouseId ?? null,
    weeklyOff: employee ? employee.weeklyOff : 0,
    salespersonId: employee?.salespersonId ?? null,
    pf: employee?.pf ?? (setting.pf ? 'ceiling' : 'none'),
    pension: employee?.pension ?? true,
    uan: employee?.uan ?? '',
    esi: employee?.esi ?? 'auto',
    esiNumber: employee?.esiNumber ?? '',
    professionalTax: employee?.professionalTax ?? true,
    payBy: employee?.payBy ?? 'bank',
    bank: { holderName: '', ifsc: '', accountNumber: '' },
    pan: '',
  });
  const warehouses = choices.data?.warehouses ?? [];
  const warehouseId = values.warehouseId ?? (warehouses.length === 1 ? (warehouses[0]?.id ?? null) : null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { leftOn, bank: typed, pan, ...rest } = values;
    const bank = Object.values(typed).some((text) => text.trim()) ? { ...typed, holderName: typed.holderName.trim() || rest.name } : null;
    const input = { ...rest, warehouseId, ...(newBank ? { bank } : {}), ...(newPan ? { pan: pan.trim() || null } : {}) };
    if (!employee) {
      if (!check(createEmployeeSchema, input)) return;
      const result = await run<{ id: string }>('POST', `${path}/employees`, input);
      if (result) onDone(result.id, values.name);
      return;
    }
    const change = { ...input, leftOn, rowVersion: employee.rowVersion };
    if (!check(updateEmployeeSchema, change)) return;
    if (await run('PUT', `${path}/employees/${employee.id}`, change)) onDone(employee.id, values.name);
  };
  const setBank = (change: Partial<typeof values.bank>) => set({ bank: { ...values.bank, ...change } });
  const kept = (digits: string | undefined, onChange: () => void) => (
    <div className="row">
      <span>{t('payroll.endsWith', { digits: digits ?? '' })}</span>
      <button type="button" className="link" onClick={onChange}>
        {t('money.change')}
      </button>
    </div>
  );
  return (
    <Dialog wide title={t(employee ? 'payroll.changeEmployee' : 'payroll.addEmployee')} onClose={onClose}>
      {!choices.data && !choices.error ? <Loading /> : null}
      <ErrorNote error={choices.error} onRetry={choices.reload} />
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <div className="grid2">
          <TextField name="employeeCode" value={values.code} wrong={wrong.has('code')} onText={(code) => set({ code })} />
          <TextField name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
          <TextField name="designation" value={values.designation} wrong={wrong.has('designation')} onText={(designation) => set({ designation })} />
          <TextField name="phone" type="tel" value={values.phone} wrong={wrong.has('phone')} onText={(phone) => set({ phone })} />
          <TextField name="joinedOn" type="date" value={values.joinedOn} wrong={wrong.has('joinedOn')} onText={(joinedOn) => set({ joinedOn })} />
          {employee ? <TextField name="leftOn" type="date" min={values.joinedOn} value={values.leftOn} wrong={wrong.has('leftOn')} onText={(leftOn) => set({ leftOn })} /> : null}
          <SelectField name="gender" value={values.gender} wrong={wrong.has('gender')} options={GENDERS.map((value) => ({ value, label: t(`payroll.genders.${value}`) }))} onPick={(gender) => set({ gender })} />
          <SelectField name="warehouse" value={warehouseId} wrong={wrong.has('warehouseId')} options={warehouses.map((row) => ({ value: row.id, label: row.name }))} onPick={(id) => set({ warehouseId: id })} />
          <SelectField
            name="weeklyOff"
            value={values.weeklyOff === null ? null : (String(values.weeklyOff) as (typeof DAYS)[number])}
            options={DAYS.map((value) => ({ value, label: t(`payroll.days.${value}`) }))}
            empty={t('payroll.noFixedDay')}
            onEmpty={() => set({ weeklyOff: null })}
            onPick={(day) => set({ weeklyOff: Number(day) })}
          />
          {choices.data?.salespeople.length ? (
            <SelectField
              name="salesperson"
              value={values.salespersonId}
              options={choices.data.salespeople.map((row) => ({ value: row.id, label: row.name }))}
              empty={t('payroll.noSalesperson')}
              onEmpty={() => set({ salespersonId: null })}
              onPick={(salespersonId) => set({ salespersonId })}
            />
          ) : null}
          {setting.pf || values.pf !== 'none' ? (
            <>
              <SelectField name="pf" value={values.pf} options={(['none', 'ceiling', 'full'] as const).map((value) => ({ value, label: t(`payroll.pfKinds.${value}`) }))} onPick={(pf) => set({ pf })} />
              <TextField name="uan" inputMode="numeric" value={values.uan} wrong={wrong.has('uan')} onText={(uan) => set({ uan })} />
              {values.pf === 'none' ? null : (
                <div className="span">
                  <CheckField label={t('payroll.pension')} checked={values.pension} onCheck={(pension) => set({ pension })} />
                </div>
              )}
            </>
          ) : null}
          {setting.esi ? (
            <>
              <SelectField name="esi" value={values.esi} options={(['auto', 'covered', 'none'] as const).map((value) => ({ value, label: t(`payroll.esiKinds.${value}`) }))} onPick={(esi) => set({ esi })} />
              <TextField name="esiNumber" inputMode="numeric" value={values.esiNumber} wrong={wrong.has('esiNumber')} onText={(esiNumber) => set({ esiNumber })} />
            </>
          ) : null}
          {setting.professionalTax ? (
            <div className="span">
              <CheckField label={t('payroll.taxed')} checked={values.professionalTax} onCheck={(professionalTax) => set({ professionalTax })} />
            </div>
          ) : null}
          <SelectField name="payBy" value={values.payBy} options={(['bank', 'cash'] as const).map((value) => ({ value, label: t(`payroll.payBy.${value}`) }))} onPick={(payBy) => set({ payBy })} />
        </div>
        <fieldset className="stack tight">
          <legend>{t('payroll.bank')}</legend>
          {newBank ? (
            <div className="grid2">
              <TextField name="accountNumber" inputMode="numeric" value={values.bank.accountNumber} wrong={wrong.has('bank.accountNumber')} onText={(accountNumber) => setBank({ accountNumber })} />
              <TextField name="ifsc" value={values.bank.ifsc} wrong={wrong.has('bank.ifsc')} onText={(ifsc) => setBank({ ifsc })} />
              <TextField span name="holderName" placeholder={values.name} value={values.bank.holderName} wrong={wrong.has('bank.holderName')} onText={(holderName) => setBank({ holderName })} />
            </div>
          ) : (
            kept(employee?.bank?.last4, () => setNewBank(true))
          )}
          {newPan ? (
            <TextField name="pan" value={values.pan} wrong={wrong.has('pan')} onText={(pan) => set({ pan })} />
          ) : (
            <div className="field">
              <span>{t('fields.pan')}</span>
              {kept(employee?.panLast4 ?? undefined, () => setNewPan(true))}
            </div>
          )}
          {(newBank && employee?.bank) || (newPan && employee?.panLast4) ? <p className="small muted">{t('payroll.emptyRemoves')}</p> : null}
          <p className="small muted">{t('payroll.private')}</p>
        </fieldset>
        <ErrorNote error={error} />
        <Save busy={busy} />
      </form>
    </Dialog>
  );
}

interface NamedAmount {
  key: string;
  name: string;
  amount: string;
}
const named = (name = '', amount = ''): NamedAmount => ({ key: crypto.randomUUID(), name, amount });

function NamedAmounts(props: { field: 'allowance' | 'fixedDeduction'; rows: NamedAmount[]; add: string; wrong: (index: number, part: 'name' | 'amount') => boolean; onChange: (rows: NamedAmount[]) => void }) {
  const t = useTranslations();
  const change = (key: string, part: Partial<NamedAmount>) => props.onChange(props.rows.map((row) => (row.key === key ? { ...row, ...part } : row)));
  return (
    <>
      {props.rows.map((row, index) => (
        <div key={row.key} className="grid2">
          <TextField name={props.field} value={row.name} wrong={props.wrong(index, 'name')} onText={(name) => change(row.key, { name })} />
          <Field name="amount" {...(props.wrong(index, 'amount') ? { wrong: true } : {})}>
            {(control) => (
              <div className="row">
                <input {...control} className="num" inputMode="decimal" autoComplete="off" value={row.amount} onChange={(event) => change(row.key, { amount: event.target.value })} />
                <button type="button" className="link" aria-label={t('documents.removeLine', { name: row.name })} onClick={() => props.onChange(props.rows.filter((other) => other.key !== row.key))}>
                  {t('masters.remove')}
                </button>
              </div>
            )}
          </Field>
        </div>
      ))}
      <div>
        <button type="button" onClick={() => props.onChange([...props.rows, named()])}>
          {props.add}
        </button>
      </div>
    </>
  );
}

export function SalaryForm({ employee, onClose, onDone }: { employee: Employee; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  // The newest one is where a raise starts from.
  const last = employee.salaries.toSorted((a, b) => (a.from < b.from ? 1 : -1))[0];
  const first = `${employee.joinedOn.slice(0, 7)}-01`;
  const { values, set, wrong, check } = useForm({
    from: last ? thisMonth() : first,
    basic: last?.parts.find((part) => part.kind === 'basic')?.amount ?? '',
    dearness: last?.parts.find((part) => part.kind === 'dearness')?.amount ?? '',
    allowances: last?.parts.filter((part) => part.kind === 'allowance').map((part) => named(part.name ?? '', part.amount)) ?? [],
    deductions: last?.deductions.map((row) => named(row.name, row.amount)) ?? [],
    tax: last && last.tax !== '0.00' ? last.tax : '',
  });
  const before = values.dearness.trim() ? 2 : 1;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      from: values.from,
      parts: [
        { kind: 'basic', name: null, amount: values.basic },
        ...(values.dearness.trim() ? [{ kind: 'dearness', name: null, amount: values.dearness }] : []),
        ...values.allowances.map(({ name, amount }) => ({ kind: 'allowance', name, amount })),
      ],
      deductions: values.deductions.map(({ name, amount }) => ({ name, amount })),
      tax: values.tax.trim() || '0',
    };
    if (!check(salaryInputSchema, input)) return;
    if (await run('POST', `${path}/employees/${employee.id}/salaries`, input)) onDone();
  };
  // The marks of the parts come back by their place in the list.
  const partWrong = (index: number, part: string) => wrong.has(`parts.${index}.${part}`);
  const total = Money.sum([values.basic, values.dearness, ...values.allowances.map((row) => row.amount)].map(moneyOf));
  return (
    <Dialog wide title={t('payroll.addSalary')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('payroll.salaryHelp')}</p>
        <div className="grid2">
          <MonthField name="fromMonth" min={first} value={values.from} wrong={wrong.has('from')} onPick={(from) => set({ from })} />
          <TextField name="basic" className="num" inputMode="decimal" value={values.basic} wrong={partWrong(0, 'amount')} onText={(basic) => set({ basic })} />
          <TextField name="dearness" className="num" inputMode="decimal" value={values.dearness} wrong={before === 2 && partWrong(1, 'amount')} onText={(dearness) => set({ dearness })} />
          <TextField name="monthlyTax" className="num" inputMode="decimal" value={values.tax} wrong={wrong.has('tax')} note={t('payroll.taxHelp')} onText={(tax) => set({ tax })} />
        </div>
        <NamedAmounts field="allowance" rows={values.allowances} add={t('payroll.addAllowance')} wrong={(index, part) => partWrong(index + before, part)} onChange={(allowances) => set({ allowances })} />
        <NamedAmounts field="fixedDeduction" rows={values.deductions} add={t('payroll.addDeduction')} wrong={(index, part) => wrong.has(`deductions.${index}.${part}`)} onChange={(deductions) => set({ deductions })} />
        <p>
          <strong>{t('payroll.totalMonth', { amount: rupees(total.toString()) })}</strong>
        </p>
        <ErrorNote error={error} />
        <Save busy={busy} />
      </form>
    </Dialog>
  );
}

export function LeaveForm({ employee, onClose, onDone }: { employee: Employee; onClose: () => void; onDone: () => void }) {
  const t = useTranslations('payroll');
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), days: '', note: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(leaveInputSchema, values)) return;
    if (await run('POST', `${path}/employees/${employee.id}/leave`, values)) onDone();
  };
  return (
    <Dialog title={t('addLeave')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('leaveHelp')}</p>
        <TextField name="leaveDays" className="num" value={values.days} wrong={wrong.has('days')} onText={(days) => set({ days })} />
        <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <TextField name="note" value={values.note} wrong={wrong.has('note')} onText={(note) => set({ note })} />
        <ErrorNote error={error} />
        <Save busy={busy} />
      </form>
    </Dialog>
  );
}

export function AdvanceForm({ employee, onClose, onDone }: { employee: Employee; onClose: () => void; onDone: (result: { number: string | null }) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const choices = useChoices();
  const { busy, error, run } = useChange();
  const [earlier, setEarlier] = useState(false);
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), amount: '', instalment: '', firstMonth: thisMonth(), moneyAccountId: null as string | null, reference: '' });
  const moneyAccountId = earlier ? null : (values.moneyAccountId ?? firstBank(choices.data));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, instalment: values.instalment.trim() || values.amount, moneyAccountId };
    if (!check(advanceInputSchema, input) || (!earlier && !moneyAccountId)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/employees/${employee.id}/advances`, input);
    if (result) onDone(result);
  };
  return (
    <Dialog wide title={t('payroll.addAdvance')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <div className="grid2">
          <TextField name="amount" className="num" inputMode="decimal" value={values.amount} wrong={wrong.has('amount')} onText={(amount) => set({ amount })} />
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="instalment" className="num" inputMode="decimal" placeholder={values.amount} value={values.instalment} wrong={wrong.has('instalment')} onText={(instalment) => set({ instalment })} />
          <MonthField name="fromMonth" value={values.firstMonth} wrong={wrong.has('firstMonth')} onPick={(firstMonth) => set({ firstMonth })} />
          {earlier ? null : <MoneyField name="paidFrom" choices={choices.data} value={moneyAccountId} wrong={wrong.has('moneyAccountId')} onPick={(id) => set({ moneyAccountId: id })} />}
          <TextField name="reference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        </div>
        <div>
          <CheckField label={t('payroll.givenBefore')} checked={earlier} onCheck={setEarlier} />
          {earlier ? <p className="small muted">{t('payroll.givenBeforeHelp')}</p> : null}
        </div>
        <ErrorNote error={error ?? choices.error} />
        <Save busy={busy} />
      </form>
    </Dialog>
  );
}

export function PlanForm({ advance, onClose, onDone }: { advance: Advance; onClose: () => void; onDone: () => void }) {
  const t = useTranslations('payroll');
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const next = nextMonth(thisMonth());
  const { values, set, wrong, check } = useForm({ instalment: advance.instalment, firstMonth: advance.firstMonth > next ? advance.firstMonth : thisMonth() });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(advanceInputSchema.pick({ instalment: true, firstMonth: true }), values)) return;
    if (await run('PUT', `${path}/staff-advances/${advance.id}`, values)) onDone();
  };
  return (
    <Dialog title={t('changePlan')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField name="instalment" className="num" inputMode="decimal" value={values.instalment} wrong={wrong.has('instalment')} onText={(instalment) => set({ instalment })} />
        <MonthField name="fromMonth" value={values.firstMonth} wrong={wrong.has('firstMonth')} onPick={(firstMonth) => set({ firstMonth })} />
        <ErrorNote error={error} />
        <Save busy={busy} />
      </form>
    </Dialog>
  );
}

export function ReturnForm({ advance, onClose, onDone }: { advance: Advance; onClose: () => void; onDone: (result: { number: string | null }) => void }) {
  const t = useTranslations('payroll');
  const { path } = useCompany();
  const choices = useChoices();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), amount: advance.left, moneyAccountId: null as string | null, reference: '' });
  const input = { ...values, moneyAccountId: values.moneyAccountId ?? firstBank(choices.data) };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(advanceReturnSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/staff-advances/${advance.id}/return`, input);
    if (result) onDone(result);
  };
  return (
    <Dialog title={t('takeBack')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField name="amount" className="num" inputMode="decimal" value={values.amount} wrong={wrong.has('amount')} onText={(amount) => set({ amount })} />
        <TextField name="date" type="date" min={advance.date} max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <MoneyField name="depositTo" choices={choices.data} value={input.moneyAccountId} wrong={wrong.has('moneyAccountId')} onPick={(moneyAccountId) => set({ moneyAccountId })} />
        <TextField name="reference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        <ErrorNote error={error ?? choices.error} />
        <Save busy={busy} />
      </form>
    </Dialog>
  );
}
