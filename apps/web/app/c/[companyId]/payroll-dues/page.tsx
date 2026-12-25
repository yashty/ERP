'use client';
import { Money, nextMonth, PAY_OFFICES, type PayOffice, payOfficeSchema, type PayrollDues, type PayrollSetting, type StaffPaymentPage, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument } from '../../../../components/documents.tsx';
import { SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { FileButton, firstBank, MoneyField, MonthField, useChoices } from '../../../../components/payroll.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad, usePages } from '../../../../lib/hooks.ts';

type Payment = StaffPaymentPage['items'][number];

export default function PayrollDuesPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const dues = useLoad<PayrollDues>(`${path}/payroll-dues`);
  const setting = useLoad<PayrollSetting>(`${path}/payroll-settings`);
  const list = usePages<Payment>(`${path}/staff-payments?`);
  const [task, setTask] = useState<'pay' | Payment>();
  const [message, setMessage] = useState<string>();
  const [month, setMonth] = useState(nextMonth(`${todayInIndia().slice(0, 7)}-01`, -1));
  const manage = can('payroll.manage');
  const done = (text: string) => {
    setTask(undefined);
    setMessage(text);
    dues.reload();
    list.reload();
  };
  return (
    <>
      <div className="row between">
        <h1>{t('nav.payrollDues')}</h1>
        {manage && dues.data ? (
          <button type="button" className="primary" onClick={() => setTask('pay')}>
            {t('payroll.payOffice')}
          </button>
        ) : null}
      </div>
      <Done>{message}</Done>
      <p className="muted">{t('payroll.duesHelp')}</p>
      <ErrorNote error={dues.error} onRetry={dues.reload} />
      {dues.data ? (
        <dl className="facts">
          {dues.data.map((due) => (
            <div key={due.office}>
              <dt>{t(`payroll.offices.${due.office}`)}</dt>
              <dd>₹{rupees(due.left)}</dd>
              {due.months.map((row) => (
                <dd key={row.month} className="note-line">
                  {format.month(row.month)}: ₹{rupees(row.amount)}
                </dd>
              ))}
            </div>
          ))}
        </dl>
      ) : dues.error ? null : (
        <Loading />
      )}
      {manage && (setting.data?.pf || setting.data?.esi) ? (
        <section className="panel stack tight">
          <h2>{t('payroll.files')}</h2>
          <p className="small muted">{t('payroll.filesHelp')}</p>
          <div className="row">
            <MonthField name="month" value={month} onPick={setMonth} />
            {setting.data.pf ? <FileButton path={`${path}/payroll-dues/pf-file?month=${month}`} label={t('payroll.pfFile')} /> : null}
            {setting.data.esi ? <FileButton path={`${path}/payroll-dues/esi-file?month=${month}`} label={t('payroll.esiFile')} /> : null}
          </div>
        </section>
      ) : null}
      <h2>{t('payroll.payments')}</h2>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {list.items?.length === 0 ? <p className="muted">{t('payroll.paymentsEmpty')}</p> : null}
      {list.items?.length ? (
        <ul className="list">
          {list.items.map((row) => (
            <li key={row.id} className="row between">
              <span>
                <strong>{row.number}</strong> {format.date(row.date)}, ₹{rupees(row.amount)} {row.cancelled ? <span className="tag">{t('money.cancelled')}</span> : null}
                <span className="small muted block">
                  {[row.office ? t(`payroll.offices.${row.office}`) : t(`payroll.paymentKinds.${row.kind}`), row.month ? format.month(row.month) : null, row.name, row.account, row.reference].filter(Boolean).join(', ')}
                </span>
              </span>
              {manage && !row.cancelled ? (
                <button type="button" aria-label={`${t('documents.cancel')}: ${row.number ?? ''}`} onClick={() => setTask(row)}>
                  {t('documents.cancel')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {task === 'pay' && dues.data ? <PayDialog dues={dues.data} onClose={() => setTask(undefined)} onDone={done} /> : null}
      {task && task !== 'pay' ? (
        <Dialog title={task.number ?? ''} onClose={() => setTask(undefined)}>
          <CancelDocument path={`staff-payments/${task.id}`} number={task.number} from={task.date} onDone={done} />
        </Dialog>
      ) : null}
    </>
  );
}

function PayDialog({ dues, onClose, onDone }: { dues: PayrollDues; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const choices = useChoices();
  const { busy, error, run } = useChange();
  const owed = (office: PayOffice) => {
    const left = dues.find((due) => due.office === office)?.left ?? '0';
    return Money.of(left).compare(Money.ZERO) > 0 ? left : '';
  };
  const first = PAY_OFFICES.find((office) => owed(office)) ?? 'pf';
  const { values, set, wrong, check } = useForm({ office: first, amount: owed(first), date: todayInIndia(), moneyAccountId: null as string | null, reference: '' });
  const input = { ...values, moneyAccountId: values.moneyAccountId ?? firstBank(choices.data) };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(payOfficeSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/staff-payments`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('payroll.payOffice')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <div className="grid2">
          <SelectField name="office" value={values.office} options={PAY_OFFICES.map((value) => ({ value, label: t(`payroll.offices.${value}`) }))} onPick={(office) => set({ office, amount: owed(office) })} />
          <TextField name="amount" className="num" inputMode="decimal" value={values.amount} wrong={wrong.has('amount')} onText={(amount) => set({ amount })} />
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <MoneyField name="paidFrom" choices={choices.data} value={input.moneyAccountId} wrong={wrong.has('moneyAccountId')} onPick={(moneyAccountId) => set({ moneyAccountId })} />
          <TextField span name="challan" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        </div>
        <ErrorNote error={error ?? choices.error} />
        <div>
          <button type="submit" className="primary" disabled={busy}>
            {t('app.save')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
