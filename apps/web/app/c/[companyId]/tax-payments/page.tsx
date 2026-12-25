'use client';
import { type Account, createTaxPaymentSchema, TAX_DUES, type taxDuesSchema, type taxPaymentListSchema, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import type { z } from 'zod';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument } from '../../../../components/documents.tsx';
import { TextField, useForm } from '../../../../components/form.tsx';
import { GstinField, ofGstin, useGstins } from '../../../../components/gstins.tsx';
import { AccountField } from '../../../../components/pickers.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

type Dues = z.infer<typeof taxDuesSchema>;
type Payment = z.infer<typeof taxPaymentListSchema>[number];

export default function TaxPaymentsPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const gstins = useGstins();
  const [registration, setRegistration] = useState<string | null>(null);
  const dues = useLoad<Dues>(`${path}/tax-dues?${ofGstin(registration)}`);
  const list = useLoad<Payment[]>(`${path}/tax-payments`);
  const [task, setTask] = useState<'pay' | Payment>();
  const [message, setMessage] = useState<string>();
  const error = dues.error ?? list.error;
  const reload = () => {
    dues.reload();
    list.reload();
  };
  const done = (text: string) => {
    setTask(undefined);
    setMessage(text);
    reload();
  };
  const manage = can('gst.manage');
  return (
    <>
      <div className="row between">
        <h1>{t('nav.taxPayments')}</h1>
        {manage && dues.data ? (
          <button type="button" className="primary" onClick={() => setTask('pay')}>
            {t('gst.pay')}
          </button>
        ) : null}
      </div>
      <Done>{message}</Done>
      <GstinField gstins={gstins} value={registration} onPick={setRegistration} />
      <ErrorNote error={error} onRetry={reload} />
      {dues.data ? (
        <dl className="facts">
          {TAX_DUES.map((name) => (
            <div key={name}>
              <dt>{t(`gst.dues.${name}`)}</dt>
              <dd>₹{rupees(dues.data?.[name] ?? '0')}</dd>
            </div>
          ))}
        </dl>
      ) : error ? null : (
        <Loading />
      )}
      <p className="small muted">{t('gst.duesHelp')}</p>
      {list.data?.length ? (
        <ul className="list">
          {list.data.map((row) => (
            <li key={row.id} className="row between">
              <span>
                <strong>{row.number}</strong> {format.date(row.date)} {row.reference}
                {row.cancelled ? <span className="tag">{t('money.cancelled')}</span> : null}
                {gstins.several ? <span className="small muted block">{row.gstin}</span> : null}
                <span className="small muted block">
                  {([...TAX_DUES, 'interest'] as const)
                    .filter((name) => row[name] !== '0.00')
                    .map((name) => `${t(`gst.dues.${name}`)} ₹${rupees(row[name])}`)
                    .join(', ')}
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
      {task === 'pay' && dues.data ? <PayDialog dues={dues.data} registration={registration} onClose={() => setTask(undefined)} onDone={done} /> : null}
      {task && task !== 'pay' ? (
        <Dialog title={task.number ?? ''} onClose={() => setTask(undefined)}>
          <CancelDocument path={`tax-payments/${task.id}`} number={task.number} from={task.date} onDone={done} />
        </Dialog>
      ) : null}
    </>
  );
}

function PayDialog({ dues, registration, onClose, onDone }: { dues: Dues; registration: string | null; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const accounts = useLoad<Account[]>(`${path}/accounts`);
  const positive = (amount: string) => (amount.startsWith('-') || amount === '0.00' ? '' : amount);
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    moneyAccountId: null as string | null,
    reference: '',
    gst: positive(dues.gst),
    reverseCharge: '',
    tds: '',
    interest: '',
  });
  const banks = accounts.data?.filter((account) => account.isActive && account.moneyKind) ?? [];
  const moneyAccountId = values.moneyAccountId ?? banks.find((account) => account.role === 'bank')?.id ?? null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      ...values,
      gstRegistrationId: registration,
      moneyAccountId,
      gst: values.gst || '0',
      reverseCharge: values.reverseCharge || '0',
      tds: values.tds || '0',
      interest: values.interest || '0',
    };
    if (!check(createTaxPaymentSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/tax-payments`, input);
    if (result) onDone(saved(result));
  };
  const money = (field: 'gst' | 'reverseCharge' | 'tds' | 'interest', name: 'gstPaid' | 'reverseCharge' | 'tdsPaid' | 'interest') => (
    <TextField name={name} inputMode="decimal" className="num" value={values[field]} wrong={wrong.has(field)} onText={(text) => set({ [field]: text })} />
  );
  return (
    <Dialog wide title={t('gst.pay')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <div className="grid2">
          {money('gst', 'gstPaid')}
          {money('reverseCharge', 'reverseCharge')}
          {money('tds', 'tdsPaid')}
          {money('interest', 'interest')}
          <AccountField name="paidFrom" accounts={banks} value={moneyAccountId} wrong={wrong.has('moneyAccountId')} onPick={(id) => set({ moneyAccountId: id })} />
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField span name="challan" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        </div>
        <ErrorNote error={accounts.error} onRetry={accounts.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
