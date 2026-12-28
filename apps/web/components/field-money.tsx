'use client';
import { type Collection, COLLECTION_MODES, type CollectionMode, collectSchema, type FieldDues, type FieldPay, moneySchema, todayInIndia, upiLink } from '@erp/shared';
import { useTranslations } from 'next-intl';
import qrcode from 'qrcode-generator';
import { type FormEvent, useState } from 'react';
import { type ApiError, toApiError } from '../lib/api.ts';
import { rupees, useFormat } from '../lib/format.ts';
import { useLoad } from '../lib/hooks.ts';
import { dropUnsent, saveUnsent, type UnsentMoney, unsentOf } from '../lib/offline.ts';
import { postMoney, sendOrders, tellSent } from '../lib/send-orders.ts';
import { useCompany } from './company.tsx';
import { SelectField, TextField, useForm } from './form.tsx';
import { whatsappUrl } from './sales.tsx';
import { useSession } from './session.tsx';
import { ErrorNote, Loading } from './ui.tsx';

interface Customer {
  id: string;
  name: string;
  phone?: string | null;
}

/** For a salesperson in the shop: what this customer owes, and money taken from them. */
export function FieldMoney({ customer }: { customer: Customer }) {
  const { path } = useCompany();
  const dues = useLoad<FieldDues>(`${path}/field/customers/${customer.id}/dues`);
  return (
    <>
      <Dues data={dues.data} error={dues.error} onRetry={dues.reload} />
      <Collect customer={customer} onSaved={dues.reload} />
    </>
  );
}

function Dues({ data, error, onRetry }: { data: FieldDues | undefined; error: ApiError | undefined; onRetry: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  if (error?.code === 'network') return <p className="note">{t('collect.needInternet')}</p>;
  if (error) return <ErrorNote error={error} onRetry={onRetry} />;
  if (!data) return <Loading />;
  const extra = [
    ['advance', data.advance],
    ['cheques', data.chequesHeld],
    ['waiting', data.waiting],
  ] as const;
  return (
    <section className="stack tight">
      <h2>{t('collect.dues')}</h2>
      <p>{data.bills.length === 0 ? t('collect.nothing') : t('collect.total', { due: rupees(data.due), overdue: rupees(data.overdue) })}</p>
      <ul className="list">
        {data.bills.map((bill, index) => (
          <li key={`${bill.reference} ${index}`} className="row between">
            <span>
              <strong>{bill.reference}</strong>
              <span className="small muted block">
                {format.date(bill.date)}, {t('collect.dueOn', { date: format.date(bill.dueDate) })}
              </span>
              {bill.daysLate > 0 ? <span className="small hint-error block">{t('collect.late', { days: bill.daysLate })}</span> : null}
            </span>
            <span className="code">₹{rupees(bill.outstanding)}</span>
          </li>
        ))}
      </ul>
      {extra.map(([key, amount]) => (Number(amount) > 0 ? <p key={key}>{t(`collect.${key}`, { amount: rupees(amount) })}</p> : null))}
    </section>
  );
}

const EMPTY = { mode: 'cash' as CollectionMode, amount: '', reference: '', bankName: '', chequeNumber: '', chequeDate: '', notes: '' };
interface Saved {
  amount: string;
  mode: CollectionMode;
  /** Still on the phone. */
  kept: boolean;
}

function Collect({ customer, onSaved }: { customer: Customer; onSaved: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { company, path } = useCompany();
  const { user } = useSession();
  const pay = useLoad<FieldPay>(`${path}/field/pay-details`, { keep: true });
  const form = useForm(EMPTY);
  const { values, set, wrong } = form;
  const [id, setId] = useState(() => crypto.randomUUID());
  const [saved, setSaved] = useState<Saved>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const cheque = values.mode === 'cheque';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const money = {
      id,
      partyId: customer.id,
      mode: values.mode,
      amount: values.amount.trim(),
      reference: cheque || values.mode === 'cash' ? null : values.reference,
      bankName: cheque ? values.bankName : null,
      chequeNumber: cheque ? values.chequeNumber.trim() : null,
      chequeDate: cheque ? values.chequeDate || null : null,
      notes: values.notes,
      takenOn: todayInIndia(),
    };
    if (!form.check(collectSchema, money)) return;
    setBusy(true);
    setError(undefined);
    const row: UnsentMoney = { id, owner: `${company.id}:${user.id}`, customer: customer.name, money, takenAt: new Date().toISOString() };
    try {
      // First onto the phone, then to the server, as with orders.
      const stored = await saveUnsent(row).then(
        () => true,
        () => false,
      );
      let kept = false;
      if (stored) {
        const refused = (await sendOrders(user.id)).refused.get(id);
        if (refused) {
          await dropUnsent(id);
          throw refused;
        }
        kept = (await unsentOf(user.id)).some((one) => one.id === id);
      } else {
        await postMoney(company.id, row);
        tellSent({ order: row });
      }
      setSaved({ amount: money.amount, mode: money.mode, kept });
      onSaved();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };

  if (saved) {
    const text = t('collect.slipText', {
      company: pay.data?.seller ?? company.name,
      amount: rupees(saved.amount),
      name: customer.name,
      date: format.date(todayInIndia()),
      mode: t(`money.modes.${saved.mode}`),
      person: user.name,
    });
    return (
      <section className="stack tight">
        <p className="note done" role="status">
          {t(saved.kept ? 'collect.kept' : 'collect.saved', { amount: rupees(saved.amount), name: customer.name })}
        </p>
        <div className="row">
          <a className="button" target="_blank" rel="noreferrer" href={whatsappUrl(customer.phone ?? null, text)}>
            {t('collect.slip')}
          </a>
          <button
            type="button"
            onClick={() => {
              set(EMPTY);
              setId(crypto.randomUUID());
              setSaved(undefined);
            }}
          >
            {t('collect.new')}
          </button>
        </div>
      </section>
    );
  }
  const amount = values.amount.trim();
  const payable = values.mode === 'upi' && pay.data?.upiId && moneySchema.safeParse(amount).success && Number(amount) > 0;
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <h2>{t('collect.title')}</h2>
      <div className="grid2">
        <TextField name="amount" inputMode="decimal" value={values.amount} wrong={wrong.has('amount')} onText={(amount) => set({ amount })} />
        <SelectField name="mode" value={values.mode} options={COLLECTION_MODES.map((value) => ({ value, label: t(`money.modes.${value}`) }))} onPick={(mode) => set({ mode })} />
        {values.mode === 'upi' || values.mode === 'bank_transfer' ? (
          <TextField name="reference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        ) : null}
        {cheque ? (
          <>
            <TextField name="chequeNumber" inputMode="numeric" value={values.chequeNumber} wrong={wrong.has('chequeNumber')} onText={(chequeNumber) => set({ chequeNumber })} />
            <TextField name="chequeDate" type="date" value={values.chequeDate} wrong={wrong.has('chequeDate')} onText={(chequeDate) => set({ chequeDate })} />
            <TextField name="bankName" value={values.bankName} wrong={wrong.has('bankName')} onText={(bankName) => set({ bankName })} />
          </>
        ) : null}
        <TextField name="note" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
      </div>
      {payable ? <UpiCode upiId={pay.data?.upiId ?? ''} seller={pay.data?.seller ?? ''} amount={amount} /> : null}
      <ErrorNote error={error} />
      <button type="submit" className="primary" disabled={busy}>
        {t('collect.save')}
      </button>
    </form>
  );
}

/** Made on the phone, so it works without internet too. The money goes straight to the seller. */
function UpiCode({ upiId, seller, amount }: { upiId: string; seller: string; amount: string }) {
  const t = useTranslations('collect');
  const code = qrcode(0, 'M');
  code.addData(upiLink({ upiId, name: seller, amount, note: seller }));
  code.make();
  return (
    <figure className="stack tight">
      {/* A data address: no markup is put into the page. */}
      <img width={200} height={200} alt={upiId} src={code.createDataURL(6, 12)} />
      <figcaption className="small">{t('scan', { amount: rupees(amount) })}</figcaption>
    </figure>
  );
}

export function MyCollections() {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const list = useLoad<Collection[]>(`${path}/field/collections`);
  if (!list.data?.length) return null;
  return (
    <section className="stack tight">
      <h2>{t('collect.mine')}</h2>
      <ul className="list">
        {list.data.slice(0, 20).map((row) => (
          <li key={row.id} className="row between">
            <span>
              <strong>{row.party}</strong> <span className="tag">{t(`collect.state.${row.state}`)}</span>
              <span className="small muted block">{[format.date(row.collectedOn), t(`money.modes.${row.mode}`), row.number, row.refusedReason].filter(Boolean).join(', ')}</span>
            </span>
            <span className="code">₹{rupees(row.amount)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
