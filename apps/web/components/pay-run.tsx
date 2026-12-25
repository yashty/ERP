'use client';
import {
  EXTRA_KIND_LIST,
  EXTRA_KINDS,
  lastDayOf,
  Money,
  PAY_STOPPERS,
  payCommissionSchema,
  payExtrasSchema,
  type PayRun,
  type Payslip,
  paySalariesSchema,
  type PaySide,
  sendPayRunSchema,
  todayInIndia,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { rupees, useFormat } from '../lib/format.ts';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CancelDocument } from './documents.tsx';
import { CheckField, SelectField, TextField, useForm } from './form.tsx';
import { FileButton, firstBank, MoneyField, useChoices, useLineName } from './payroll.tsx';
import { useSavedMessage } from './purchases.tsx';
import { Dialog, Done, ErrorNote } from './ui.tsx';

type Task = 'commission' | 'send' | 'approve' | 'reject' | 'pay' | 'cancel' | { slip: string };
const stops = (slip: Payslip) => slip.problems.filter((problem) => (PAY_STOPPERS as readonly string[]).includes(problem));

/** One month's salaries, from the first draft until everybody is paid. */
export function PayRunView({ run, reload }: { run: PayRun; reload: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [task, setTask] = useState<Task>();
  const [message, setMessage] = useState<string>();
  const { busy, error, run: change } = useChange();
  const manage = can('payroll.manage');
  const draft = run.status === 'draft';
  const stopped = run.slips.filter((slip) => stops(slip).length > 0);
  const warned = run.slips.filter((slip) => slip.problems.length > stops(slip).length);
  const unpaid = run.slips.filter((slip) => !slip.paid && slip.net !== '0.00');
  const anyPaid = run.slips.some((slip) => slip.paid);
  const close = () => setTask(undefined);
  const done = (text: string) => {
    close();
    setMessage(text);
    reload();
  };
  const base = `${path}/pay-runs/${run.id}`;
  const button = (label: string, next: Task, primary = false) => (
    <button type="button" className={primary ? 'primary' : undefined} onClick={() => setTask(next)}>
      {label}
    </button>
  );
  const problems = (slips: Payslip[], pick: (slip: Payslip) => Payslip['problems']) => (
    <ul>
      {slips.map((slip) => (
        <li key={slip.employeeId}>
          {slip.name}: {pick(slip).map((problem) => t(`payroll.problems.${problem}`)).join('. ')}
        </li>
      ))}
    </ul>
  );
  const slip = typeof task === 'object' ? run.slips.find((row) => row.employeeId === task.slip) : undefined;
  return (
    <>
      <div className="row between">
        <h1>
          {format.month(run.month)} {run.number}
        </h1>
        <span className="tag">{t(`payroll.statuses.${run.status}`)}</span>
      </div>
      {run.kind === 'leaving' && run.name ? <p>{t('payroll.lastOf', { name: run.name })}</p> : null}
      <Done>{message}</Done>
      {run.rules.fictional ? <p className="note error">{t('payroll.ratesTest')}</p> : null}
      {draft && manage ? <p className="muted">{t('payroll.draftHelp')}</p> : null}
      {run.preparedBy && !draft ? <p className="small muted">{[t('payroll.sentBy', { name: run.preparedBy }), run.status === 'posted' && run.decidedBy ? t('payroll.approvedBy', { name: run.decidedBy }) : null].filter(Boolean).join(' ')}</p> : null}
      {draft && run.note ? <p className="note error">{t('payroll.sentBack', { note: run.note })}</p> : null}
      {run.status === 'waiting' && !run.canDecide ? <p className="note">{t(run.hasApprover ? 'payroll.waitOther' : 'errors.no_approver')}</p> : null}
      {draft && !run.hasApprover ? <p className="note error">{t('errors.no_approver')}</p> : null}

      <dl className="facts">
        {(
          [
            ['net', run.totals.net],
            ['gross', run.totals.gross],
            ['deductions', run.totals.deductions],
            ['employer', run.totals.employer],
            ['charges', run.totals.charges],
          ] as const
        )
          .filter(([key, amount]) => amount !== '0.00' || key === 'net')
          .map(([key, amount]) => (
            <div key={key}>
              <dt>{t(`payroll.${key}`)}</dt>
              <dd>₹{rupees(amount)}</dd>
            </div>
          ))}
      </dl>

      <div className="row">
        {draft && manage ? (
          <>
            {stopped.length === 0 && run.hasApprover ? button(t('payroll.send'), 'send', true) : null}
            {button(t('payroll.commission'), 'commission')}
          </>
        ) : null}
        {run.canDecide ? (
          <>
            {button(t('payroll.approve'), 'approve', true)}
            {button(t('payroll.reject'), 'reject')}
          </>
        ) : null}
        {run.canWithdraw ? (
          <button type="button" disabled={busy} onClick={() => void change('POST', `${base}/decision`, { decision: 'withdraw' }).then((ok) => ok && done(t('payroll.withdrawn')))}>
            {t('payroll.withdraw')}
          </button>
        ) : null}
        {run.status === 'posted' ? (
          <>
            {manage && unpaid.length > 0 ? (
              <>
                {button(t('payroll.pay'), 'pay', true)}
                {unpaid.some((row) => row.payBy === 'bank') ? <FileButton path={`${base}/bank-file`} label={t('payroll.bankFile')} /> : null}
              </>
            ) : null}
            <FileButton path={`${base}/payslips?language=en`} label={t('payroll.print')} />
            <FileButton path={`${base}/payslips?language=hi`} label={t('payroll.printHi')} />
          </>
        ) : null}
        {(draft && manage) || (run.status === 'posted' && !anyPaid && (manage || can('payroll.approve'))) ? button(t('payroll.cancelRun'), 'cancel') : null}
      </div>
      {run.status === 'posted' && manage && unpaid.some((row) => row.payBy === 'bank') ? <p className="small muted">{t('payroll.bankFileHelp')}</p> : null}
      <ErrorNote error={error} />
      {stopped.length > 0 ? (
        <div className="note error">
          <strong>{t('payroll.problemsTitle')}</strong>
          {problems(stopped, stops)}
        </div>
      ) : null}
      {warned.length > 0 ? (
        <div className="note">
          <strong>{t('payroll.warningsTitle')}</strong>
          {problems(warned, (row) => row.problems.filter((problem) => !stops(row).includes(problem)))}
        </div>
      ) : null}

      <div className="scroll">
        <table className="cards">
          <thead>
            <tr>
              <th>{t('payroll.person')}</th>
              <th className="num">{t('payroll.paidDays')}</th>
              <th className="num">{t('payroll.gross')}</th>
              <th className="num">{t('payroll.deductions')}</th>
              <th className="num">{t('payroll.net')}</th>
              <th className="num">{t('payroll.before')}</th>
            </tr>
          </thead>
          <tbody>
            {run.slips.map((row) => (
              <tr key={row.employeeId}>
                <td>
                  <button type="button" className="link" onClick={() => setTask({ slip: row.employeeId })}>
                    {row.name}
                  </button>{' '}
                  <span className="small muted">{row.code}</span> {row.paid ? <span className="tag">{t('payroll.paid')}</span> : null}
                </td>
                <td data-label={t('payroll.paidDays')} className="num">
                  {row.paidDays}
                </td>
                <td data-label={t('payroll.gross')} className="num">
                  {rupees(row.gross)}
                </td>
                <td data-label={t('payroll.deductions')} className="num">
                  {rupees(row.deductions)}
                </td>
                <td data-label={t('payroll.net')} className="num">
                  <strong>{rupees(row.net)}</strong>
                </td>
                <td data-label={t('payroll.before')} className="num">
                  {row.before ? (
                    <>
                      {rupees(row.before.net)} {row.before.net === row.net ? null : <span className="tag">{t('payroll.different')}</span>}
                    </>
                  ) : (
                    '–'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {slip ? <SlipDialog key={`${slip.employeeId} ${run.rowVersion}`} run={run} slip={slip} onClose={close} onDone={done} /> : null}
      {task === 'commission' ? <CommissionDialog run={run} onClose={close} onDone={done} /> : null}
      {task === 'send' ? <SendDialog run={run} onClose={close} onDone={done} /> : null}
      {task === 'approve' || task === 'reject' ? <DecideDialog run={run} decision={task} onClose={close} onDone={done} /> : null}
      {task === 'pay' ? <PayDialog run={run} unpaid={unpaid} onClose={close} onDone={done} /> : null}
      {task === 'cancel' ? (
        <Dialog title={t('payroll.cancelRun')} onClose={close}>
          <CancelDocument path={`pay-runs/${run.id}`} number={run.number ?? format.month(run.month)} from={run.date ?? run.month} onDone={done} />
        </Dialog>
      ) : null}
    </>
  );
}

interface TaskProps {
  run: PayRun;
  onClose: () => void;
  onDone: (message: string) => void;
}

function SlipDialog({ run, slip, onClose, onDone }: TaskProps & { slip: Payslip }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const lineName = useLineName();
  const { busy, error, run: change } = useChange();
  const [rows, setRows] = useState(slip.extras.map((row) => ({ key: crypto.randomUUID(), kind: row.kind, name: row.name ?? '', amount: row.amount })));
  const { wrong, check, set } = useForm({ lines: 0 });
  const side = (of: PaySide) => {
    const lines = slip.lines.filter((line) => line.side === of);
    if (lines.length === 0) return null;
    return (
      <div>
        <h3>{t(of === 'earning' ? 'payroll.earnings' : of === 'deduction' ? 'payroll.deductions' : 'payroll.companyPays')}</h3>
        <dl className="lines">
          {lines.map((line, index) => (
            <div key={`${line.kind} ${index}`} className="row between">
              <dt>{lineName(line)}</dt>
              <dd className="num">₹{rupees(line.amount)}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  };
  const update = (key: string, part: Partial<(typeof rows)[number]>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...part } : row)));
    set({ lines: 0 });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const input = { employeeId: slip.employeeId, lines: rows.map(({ kind, name, amount }) => ({ kind, name, amount })), rowVersion: run.rowVersion };
    if (!check(payExtrasSchema, input)) return;
    if (await change('PUT', `${path}/pay-runs/${run.id}/extras`, input)) onDone(t('payroll.extrasSaved', { name: slip.name }));
  };
  return (
    <Dialog wide title={slip.name} onClose={onClose}>
      <div className="stack">
        <p className="muted">{t('payroll.daysOf', { paid: slip.paidDays, all: slip.daysInMonth })}</p>
        <div className="grid2">
          {side('earning')}
          {side('deduction')}
        </div>
        <p>
          <strong>
            {t('payroll.net')}: ₹{rupees(slip.net)}
          </strong>
        </p>
        {side('employer')}
        <p className="small muted">
          {t('payroll.wages')}: ₹{rupees(slip.wages)}
        </p>
        {slip.id ? (
          <div className="row">
            <FileButton path={`${path}/pay-runs/${run.id}/payslips?language=en&employeeId=${slip.employeeId}`} label={t('payroll.printOne')} />
            <FileButton path={`${path}/pay-runs/${run.id}/payslips?language=hi&employeeId=${slip.employeeId}`} label={t('payroll.printOneHi')} />
          </div>
        ) : null}
        {run.status === 'draft' && can('payroll.manage') ? (
          <form className="stack" noValidate onSubmit={(event) => void save(event)}>
            <h3>{t('payroll.extras')}</h3>
            {rows.map((row, index) => (
              <fieldset key={row.key} className="grid2">
                <SelectField name="extraKind" value={row.kind} options={EXTRA_KIND_LIST.map((value) => ({ value, label: t(`payroll.kinds.${value}`) }))} onPick={(kind) => update(row.key, { kind })} />
                <TextField name="amount" className="num" inputMode="decimal" value={row.amount} wrong={wrong.has(`lines.${index}.amount`)} onText={(amount) => update(row.key, { amount })} />
                {EXTRA_KINDS[row.kind] === 'replace' ? null : (
                  <TextField name="extraName" placeholder={t(`payroll.kinds.${row.kind}`)} value={row.name} wrong={wrong.has(`lines.${index}.name`)} onText={(name) => update(row.key, { name })} />
                )}
                <div>
                  <button type="button" className="link" onClick={() => setRows((current) => current.filter((other) => other.key !== row.key))}>
                    {t('masters.remove')}
                  </button>
                </div>
              </fieldset>
            ))}
            <ErrorNote error={error} />
            <div className="row">
              <button type="button" onClick={() => setRows((current) => [...current, { key: crypto.randomUUID(), kind: 'bonus', name: '', amount: '' }])}>
                {t('payroll.addExtra')}
              </button>
              <button type="submit" className="primary" disabled={busy}>
                {t('app.save')}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </Dialog>
  );
}

function CommissionDialog({ run, onClose, onDone }: TaskProps) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run: change } = useChange();
  const { values, set, wrong, check } = useForm({ from: run.month, to: lastDayOf(run.month) });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, rowVersion: run.rowVersion };
    if (!check(payCommissionSchema, input)) return;
    const result = await change<{ people: number }>('POST', `${path}/pay-runs/${run.id}/commission`, input);
    if (result) onDone(t('payroll.commissionDone', { count: result.people }));
  };
  return (
    <Dialog title={t('payroll.commission')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('payroll.commissionHelp')}</p>
        <TextField name="from" type="date" value={values.from} wrong={wrong.has('from')} onText={(from) => set({ from })} />
        <TextField name="to" type="date" value={values.to} wrong={wrong.has('to')} onText={(to) => set({ to })} />
        <ErrorNote error={error} />
        <div>
          <button type="submit" className="primary" disabled={busy}>
            {t('payroll.commission')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function SendDialog({ run, onClose, onDone }: TaskProps) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run: change } = useChange();
  const today = todayInIndia();
  const last = run.kind === 'month' ? lastDayOf(run.month) : today;
  // The cost belongs to the month that was worked.
  const { values, set, wrong, check } = useForm({ date: last < today ? last : today });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, rowVersion: run.rowVersion };
    if (!check(sendPayRunSchema, input)) return;
    if (await change('POST', `${path}/pay-runs/${run.id}/send`, input)) onDone(t('payroll.sent'));
  };
  return (
    <Dialog title={t('payroll.send')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('payroll.sendHelp')}</p>
        <TextField name="entryDate" type="date" max={today} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <ErrorNote error={error} />
        <div>
          <button type="submit" className="primary" disabled={busy}>
            {t('payroll.send')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DecideDialog({ run, decision, onClose, onDone }: TaskProps & { decision: 'approve' | 'reject' }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run: change } = useChange();
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (decision === 'reject' && !note.trim()) {
      setMissing(true);
      return;
    }
    if (await change('POST', `${path}/pay-runs/${run.id}/decision`, { decision, note })) onDone(t(decision === 'approve' ? 'payroll.approved' : 'payroll.rejected'));
  };
  return (
    <Dialog title={t(`payroll.${decision}`)} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {decision === 'approve' ? (
          <p>{t('payroll.approveHelp')}</p>
        ) : (
          <TextField
            name="note"
            value={note}
            wrong={missing}
            onText={(text) => {
              setNote(text);
              setMissing(false);
            }}
          />
        )}
        <ErrorNote error={error} />
        <div>
          <button type="submit" className="primary" disabled={busy}>
            {t(`payroll.${decision}`)}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function PayDialog({ run, unpaid, onClose, onDone }: TaskProps & { unpaid: Payslip[] }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const choices = useChoices();
  const { busy, error, run: change } = useChange();
  // Paid by bank and in cash are two payments, so start with one of them.
  const by = (way: Payslip['payBy']) => unpaid.filter((slip) => slip.payBy === way).flatMap((slip) => slip.id ?? []);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(by('bank').length > 0 ? by('bank') : by('cash')));
  const [way, setWay] = useState<Payslip['payBy']>(by('bank').length > 0 ? 'bank' : 'cash');
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), moneyAccountId: null as string | null, reference: '' });
  const usual = way === 'bank' ? firstBank(choices.data) : (choices.data?.moneyAccounts.find((row) => row.kind === 'cash')?.id ?? null);
  const input = { ...values, moneyAccountId: values.moneyAccountId ?? usual, payslipIds: [...chosen] };
  const total = Money.sum(unpaid.filter((slip) => slip.id && chosen.has(slip.id)).map((slip) => Money.of(slip.net)));
  const pick = (next: Payslip['payBy']) => {
    setChosen(new Set(by(next)));
    setWay(next);
    set({ moneyAccountId: null });
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(paySalariesSchema, input)) return;
    const result = await change<{ number: string | null }>('POST', `${path}/pay-runs/${run.id}/payments`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('payroll.pay')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('payroll.payHelp')}</p>
        <div className="row">
          {(['bank', 'cash'] as const).map((next) =>
            by(next).length > 0 ? (
              <button key={next} type="button" onClick={() => pick(next)}>
                {t(next === 'bank' ? 'payroll.allBank' : 'payroll.allCash')}
              </button>
            ) : null,
          )}
        </div>
        <div>
          {unpaid.map((slip) => (
            <CheckField
              key={slip.employeeId}
              label={`${slip.name}, ₹${rupees(slip.net)}, ${t(`payroll.payBy.${slip.payBy}`)}`}
              checked={slip.id !== null && chosen.has(slip.id)}
              onCheck={(on) => {
                const next = new Set(chosen);
                if (slip.id && on) next.add(slip.id);
                else if (slip.id) next.delete(slip.id);
                setChosen(next);
              }}
            />
          ))}
        </div>
        <p>
          <strong>{t('payroll.chosen', { count: chosen.size, amount: rupees(total.toString()) })}</strong>
        </p>
        {wrong.has('payslipIds') && chosen.size === 0 ? <p className="hint-error">{t('payroll.pickSome')}</p> : null}
        <div className="grid2">
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <MoneyField name="paidFrom" choices={choices.data} value={input.moneyAccountId} wrong={wrong.has('moneyAccountId')} onPick={(moneyAccountId) => set({ moneyAccountId })} />
          <TextField span name="reference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        </div>
        <ErrorNote error={error ?? choices.error} />
        <div>
          <button type="submit" className="primary" disabled={busy}>
            {t('payroll.pay')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
