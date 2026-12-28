'use client';
import type { Advance, Employee, EmployeeList, Leaving, PayrollSetting } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument } from '../../../../components/documents.tsx';
import { AdvanceForm, EmployeeForm, LeaveForm, PlanForm, ReturnForm, SalaryForm } from '../../../../components/employee-forms.tsx';
import { FileButton, useLineName } from '../../../../components/payroll.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

const SHOW = ['here', 'left', 'all'] as const;

export default function StaffPage() {
  const t = useTranslations();
  const { path, can } = useCompany();
  const setting = useLoad<PayrollSetting>(`${path}/payroll-settings`);
  const [q, setQ] = useState('');
  const [show, setShow] = useState<(typeof SHOW)[number]>('here');
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<string>();
  const list = useLoad<EmployeeList>(open ? null : `${path}/employees?${new URLSearchParams({ q, show })}`);
  const format = useFormat();
  if (open && setting.data) {
    return (
      <EmployeeView
        key={open}
        id={open}
        setting={setting.data}
        message={message}
        onBack={() => {
          setOpen(undefined);
          setMessage(undefined);
        }}
      />
    );
  }
  const error = list.error ?? setting.error;
  return (
    <>
      <div className="row between">
        <h1>{t('nav.staff')}</h1>
        {can('payroll.manage') && setting.data ? (
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            {t('payroll.addEmployee')}
          </button>
        ) : null}
      </div>
      <div className="row">
        <input type="search" aria-label={t('masters.search')} placeholder={t('masters.search')} value={q} onChange={(event) => setQ(event.target.value)} />
        <select aria-label={t('masters.status')} value={show} onChange={(event) => setShow(SHOW.find((value) => value === event.target.value) ?? 'here')}>
          {SHOW.map((value) => (
            <option key={value} value={value}>
              {t(`payroll.show.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <ErrorNote error={error} onRetry={list.error ? list.reload : setting.reload} />
      {!list.data && !error ? <Loading /> : null}
      {list.data?.length === 0 ? <p className="muted">{q || show !== 'here' ? t('masters.none') : t('payroll.staffEmpty')}</p> : null}
      {list.data?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('fields.name')}</th>
                <th>{t('fields.employeeCode')}</th>
                <th>{t('fields.designation')}</th>
                <th>{t('fields.warehouse')}</th>
                <th className="num">{t('payroll.salary')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((row) => (
                <tr key={row.id}>
                  <td>
                    <button type="button" className="link" onClick={() => setOpen(row.id)}>
                      {row.name}
                    </button>
                    {row.leftOn ? <span className="tag">{t('payroll.leftTag', { date: format.date(row.leftOn) })}</span> : null}
                  </td>
                  <td data-label={t('fields.employeeCode')}>{row.code}</td>
                  <td data-label={t('fields.designation')}>{row.designation}</td>
                  <td data-label={t('fields.warehouse')}>{row.warehouse}</td>
                  <td data-label={t('payroll.salary')} className="num">
                    {row.salary ? rupees(row.salary) : t('payroll.noSalary')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {adding && setting.data ? (
        <EmployeeForm
          employee={null}
          setting={setting.data}
          onClose={() => setAdding(false)}
          onDone={(id, name) => {
            setAdding(false);
            setMessage(t('payroll.employeeSaved', { name }));
            setOpen(id);
          }}
        />
      ) : null}
    </>
  );
}

type Task = 'edit' | 'salary' | 'leave' | 'advance' | { plan: Advance } | { back: Advance } | { cancel: Advance };

function EmployeeView({ id, setting, message, onBack }: { id: string; setting: PayrollSetting; message: string | undefined; onBack: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  const lineName = useLineName();
  const saved = useSavedMessage();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<Employee>(`${path}/employees/${id}`);
  const { busy, error: failed, run } = useChange();
  const [task, setTask] = useState<Task>();
  const [note, setNote] = useState(message);
  const manage = can('payroll.manage');
  const close = () => setTask(undefined);
  const done = (text: string) => {
    close();
    setNote(text);
    reload();
  };
  const back = (
    <div>
      <button type="button" className="link" onClick={onBack}>
        ← {t('payroll.back')}
      </button>
    </div>
  );
  if (!data) {
    return (
      <>
        {back}
        {error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />}
      </>
    );
  }
  const button = (label: string, next: Task) =>
    manage ? (
      <button type="button" onClick={() => setTask(next)}>
        {label}
      </button>
    ) : null;
  const facts: [string, string | null][] = [
    [t('fields.employeeCode'), data.code],
    [t('fields.designation'), data.designation],
    [t('fields.warehouse'), data.warehouse],
    [t('fields.phone'), data.phone],
    [t('fields.joinedOn'), format.date(data.joinedOn)],
    [t('fields.leftOn'), data.leftOn ? format.date(data.leftOn) : null],
    [t('payroll.bank'), data.bank ? `${data.bank.ifsc}, ${t('payroll.endsWith', { digits: data.bank.last4 })}` : null],
  ];
  return (
    <>
      {back}
      <div className="row between">
        <h1>{data.name}</h1>
        {button(t('payroll.changeEmployee'), 'edit')}
      </div>
      <Done>{note}</Done>
      <ErrorNote error={failed} />
      <dl className="facts small-facts">
        {facts
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      {data.leftOn ? <LeavingPanel employee={data} /> : null}

      <section className="panel stack tight">
        <div className="row between">
          <h2>{t('payroll.salaries')}</h2>
          {button(t('payroll.addSalary'), 'salary')}
        </div>
        {data.salaries.length === 0 ? <p className="muted">{t('payroll.noSalary')}</p> : null}
        <ul className="list">
          {data.salaries.map((salary) => (
            <li key={salary.id} className="row between">
              <span>
                <strong>₹{rupees(salary.total)}</strong> {t('payroll.fromWhen', { month: format.month(salary.from) })}
                <span className="small muted block">
                  {[
                    ...salary.parts.map((part) => `${lineName(part)} ₹${rupees(part.amount)}`),
                    ...salary.deductions.map((row) => `${row.name} −₹${rupees(row.amount)}`),
                    ...(salary.tax === '0.00' ? [] : [`${t('payroll.kinds.income_tax')} −₹${rupees(salary.tax)}`]),
                  ].join(', ')}
                </span>
              </span>
              {manage && !salary.fixed ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`${t('payroll.removeSalary')}: ${format.month(salary.from)}`}
                  onClick={() => void run('DELETE', `${path}/employees/${id}/salaries/${salary.id}`).then((ok) => ok && done(t('payroll.salarySaved')))}
                >
                  {t('payroll.removeSalary')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="panel stack tight">
        <div className="row between">
          <h2>{t('payroll.leave')}</h2>
          {button(t('payroll.addLeave'), 'leave')}
        </div>
        <p>{t('payroll.leaveFacts', { given: data.leave.given, taken: data.leave.taken, left: data.leave.left })}</p>
        <ul className="list">
          {data.leave.entries.map((entry) => (
            <li key={entry.id}>
              {format.date(entry.date)}: {entry.days} <span className="small muted">{entry.note}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel stack tight">
        <div className="row between">
          <h2>{t('payroll.advances')}</h2>
          {button(t('payroll.addAdvance'), 'advance')}
        </div>
        <ul className="list">
          {data.advances.map((advance) => (
            <li key={advance.id} className="row between">
              <span>
                <strong>{advance.number}</strong> {t('payroll.advanceLine', { amount: rupees(advance.amount), date: format.date(advance.date), left: rupees(advance.left) })}
                {advance.cancelled ? <span className="tag">{t('money.cancelled')}</span> : null}
                <span className="small muted block">{t('payroll.advancePlan', { amount: rupees(advance.instalment), month: format.month(advance.firstMonth) })}</span>
              </span>
              {manage && !advance.cancelled && advance.left !== '0.00' ? (
                <span className="row">
                  <button type="button" onClick={() => setTask({ plan: advance })}>
                    {t('payroll.changePlan')}
                  </button>
                  <button type="button" onClick={() => setTask({ back: advance })}>
                    {t('payroll.takeBack')}
                  </button>
                  {advance.left === advance.amount ? (
                    <button type="button" aria-label={`${t('documents.cancel')}: ${advance.number ?? ''}`} onClick={() => setTask({ cancel: advance })}>
                      {t('documents.cancel')}
                    </button>
                  ) : null}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      {data.payslips.length ? (
        <section className="panel stack tight">
          <h2>{t('payroll.payslips')}</h2>
          <ul className="list">
            {data.payslips.map((slip) => (
              <li key={slip.id} className="row between">
                <span>
                  {format.month(slip.month)}: ₹{rupees(slip.net)} <span className="tag">{t(slip.paid ? 'payroll.paid' : 'payroll.unpaid')}</span>
                </span>
                <span className="row">
                  <FileButton path={`${path}/pay-runs/${slip.payRunId}/payslips?language=en&employeeId=${id}`} label={t('payroll.printOne')} />
                  <FileButton path={`${path}/pay-runs/${slip.payRunId}/payslips?language=hi&employeeId=${id}`} label={t('payroll.printOneHi')} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {task === 'edit' ? <EmployeeForm employee={data} setting={setting} onClose={close} onDone={(_, name) => done(t('payroll.employeeSaved', { name }))} /> : null}
      {task === 'salary' ? <SalaryForm employee={data} onClose={close} onDone={() => done(t('payroll.salarySaved'))} /> : null}
      {task === 'leave' ? <LeaveForm employee={data} onClose={close} onDone={() => done(t('payroll.leaveSaved'))} /> : null}
      {task === 'advance' ? <AdvanceForm employee={data} onClose={close} onDone={(result) => done(saved(result))} /> : null}
      {typeof task === 'object' && 'plan' in task ? <PlanForm advance={task.plan} onClose={close} onDone={() => done(t('payroll.employeeSaved', { name: data.name }))} /> : null}
      {typeof task === 'object' && 'back' in task ? <ReturnForm advance={task.back} onClose={close} onDone={(result) => done(saved(result))} /> : null}
      {typeof task === 'object' && 'cancel' in task ? (
        <Dialog title={task.cancel.number ?? ''} onClose={close}>
          <CancelDocument path={`staff-payments/${task.cancel.paymentId}`} number={task.cancel.number} from={task.cancel.date} onDone={done} />
        </Dialog>
      ) : null}
    </>
  );
}

function LeavingPanel({ employee }: { employee: Employee }) {
  const t = useTranslations('payroll');
  const router = useRouter();
  const { company, path, can } = useCompany();
  const { data, error, reload } = useLoad<Leaving>(`${path}/employees/${employee.id}/leaving`);
  const { busy, error: failed, run } = useChange();
  const last = `${(employee.leftOn ?? '').slice(0, 7)}-01`;
  const start = async () => {
    const result = await run<{ id: string }>('POST', `${path}/pay-runs`, { month: last, kind: 'leaving', employeeId: employee.id });
    if (result) router.push(`/c/${company.id}/payroll?run=${result.id}`);
  };
  return (
    <section className="panel stack tight">
      <h2>{t('leaving')}</h2>
      <p className="muted">{t('leavingHelp')}</p>
      {data ? (
        <>
          <dl className="facts">
            <div>
              <dt>{t('gratuity', { years: data.gratuity.years })}</dt>
              <dd>₹{rupees(data.gratuity.amount)}</dd>
            </div>
            <div>
              <dt>{t('leaveLeft')}</dt>
              <dd>{data.leaveLeft}</dd>
            </div>
            <div>
              <dt>{t('dayOfWages')}</dt>
              <dd>₹{rupees(data.dayOfWages)}</dd>
            </div>
            <div>
              <dt>{t('advancesLeft')}</dt>
              <dd>₹{rupees(data.advancesLeft)}</dd>
            </div>
          </dl>
          {data.gratuity.enough ? null : <p className="small muted">{t('gratuityEarly')}</p>}
        </>
      ) : error ? null : (
        <Loading />
      )}
      <ErrorNote error={error} onRetry={reload} />
      <ErrorNote error={failed} />
      {can('payroll.manage') && !employee.payslips.some((slip) => slip.month === last) ? (
        <div>
          <button type="button" disabled={busy} onClick={() => void start()}>
            {t('startLast')}
          </button>
        </div>
      ) : null}
    </section>
  );
}
