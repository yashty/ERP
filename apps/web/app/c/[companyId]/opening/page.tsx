'use client';
import { type Account, openingBalancesSchema, type OpeningStatus } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { GstinField, useGstins } from '../../../../components/gstins.tsx';
import { EMPTY_LINE, filledLines, LineEditor } from '../../../../components/journal.tsx';
import { PartyField, type Picked } from '../../../../components/pickers.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

interface Bill {
  side: 'receivable' | 'payable';
  party: Picked | null;
  reference: string;
  date: string;
  dueDate: string;
  amount: string;
}
const EMPTY_BILL: Bill = { side: 'receivable', party: null, reference: '', date: '', dueDate: '', amount: '' };

export default function OpeningPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const status = useLoad<OpeningStatus>(`${path}/opening`);
  const [round, setRound] = useState(0);
  const { data } = status;
  if (!data) return status.error ? <ErrorNote error={status.error} onRetry={status.reload} /> : <Loading />;
  const manage = can('accounts.manage');
  return (
    <>
      <h1>{t('nav.opening')}</h1>
      <p>{t('opening.help')}</p>
      <section className="panel stack">
        <h2>{t('opening.start')}</h2>
        {data.canMoveStart && manage ? (
          <StartForm key={data.rowVersion} status={data} onDone={status.reload} />
        ) : (
          <p>
            <strong>{format.date(data.booksFrom)}</strong> <span className="muted">{t('opening.fixed')}</span>
          </p>
        )}
        {data.canMoveStart ? null : (
          <p role="status" className={data.difference === '0.00' ? 'note done' : 'note'}>
            {data.difference === '0.00'
              ? t('opening.balanced')
              : t('opening.left', {
                  amount: rupees(data.difference.replace('-', '')),
                  side: data.difference.startsWith('-') ? 'credit' : 'debit',
                })}
          </p>
        )}
      </section>
      {manage ? (
        <OpeningForm
          key={round}
          onDone={() => {
            setRound((r) => r + 1);
            status.reload();
          }}
        />
      ) : null}
      <Done>{round > 0 ? t('setup.saved') : undefined}</Done>
    </>
  );
}

function StartForm({ status, onDone }: { status: OpeningStatus; onDone: () => void }) {
  const t = useTranslations('app');
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const [month, setMonth] = useState(status.booksFrom.slice(0, 7));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = { booksFrom: `${month}-01`, rowVersion: status.rowVersion };
    if (await run('PUT', `${path}/opening/start`, body)) onDone();
  };
  const [year, number] = month.split('-');
  return (
    <form className="stack tight" onSubmit={(event) => void submit(event)}>
      <div className="row">
        <MonthPicker year={year ?? ''} month={number ?? ''} onPick={(y, m) => setMonth(`${y}-${m}`)} />
        <button type="submit" disabled={busy || month === status.booksFrom.slice(0, 7)}>
          {t('save')}
        </button>
      </div>
      <ErrorNote error={error} />
    </form>
  );
}

/** Two lists instead of a month input, which some phone browsers do not have. */
function MonthPicker(props: { year: string; month: string; onPick: (year: string, month: string) => void }) {
  const t = useTranslations('opening');
  const format = useFormat();
  const now = Number(props.year);
  return (
    <>
      <span>1</span>
      <select aria-label={t('start')} value={props.month} onChange={(event) => props.onPick(props.year, event.target.value)}>
        {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((month) => (
          <option key={month} value={month}>
            {format.month(`${props.year}-${month}-01`).replace(/\s*\d{4}.*/, '')}
          </option>
        ))}
      </select>
      <select aria-label={t('start')} value={props.year} onChange={(event) => props.onPick(event.target.value, props.month)}>
        {Array.from({ length: 7 }, (_, i) => String(now - 5 + i)).map((year) => (
          <option key={year}>{year}</option>
        ))}
      </select>
    </>
  );
}

function OpeningForm({ onDone }: { onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const accounts = useLoad<Account[]>(`${path}/accounts`);
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ lines: [EMPTY_LINE, EMPTY_LINE, EMPTY_LINE], bills: [] as Bill[] });
  const gstins = useGstins();
  const [gstRegistrationId, setRegistration] = useState<string | null>(null);
  const usable = (accounts.data ?? []).filter(
    (a) => a.isActive && !a.needsParty && a.role !== 'inventory' && a.role !== 'opening_difference',
  );
  const setBill = (index: number, change: Partial<Bill>) =>
    set({ bills: values.bills.map((bill, i) => (i === index ? { ...bill, ...change } : bill)) });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      gstRegistrationId,
      lines: filledLines(values.lines),
      bills: values.bills.map(({ party, dueDate, ...bill }) => ({ ...bill, partyId: party?.id ?? '', dueDate: dueDate || bill.date })),
    };
    if (!check(openingBalancesSchema, input)) return;
    if (await run('POST', `${path}/opening`, input)) onDone();
  };
  return (
    <form className="panel stack" noValidate onSubmit={(event) => void submit(event)}>
      <h2>{t('opening.balances')}</h2>
      <p className="muted">{t('opening.stockLater')}</p>
      <GstinField gstins={gstins} value={gstRegistrationId} onPick={setRegistration} />
      {gstins.several ? <p className="small muted">{t('gstins.openingHelp')}</p> : null}
      <LineEditor accounts={usable} lines={values.lines} wrong={wrong} onChange={(lines) => set({ lines })} />
      <h2>{t('opening.bills')}</h2>
      <p className="muted">{t('opening.billsHelp')}</p>
      {values.bills.map((bill, index) => {
        const bad = (field: string) => wrong.has(`bills.${index}.${field}`);
        return (
          <fieldset key={index}>
            <legend>{t('journals.line', { number: index + 1 })}</legend>
            <div className="grid2">
              <SelectField
                name="side"
                value={bill.side}
                options={[
                  { value: 'receivable', label: t('opening.theyOwe') },
                  { value: 'payable', label: t('opening.weOwe') },
                ]}
                onPick={(side) => setBill(index, { side, party: null })}
              />
              <PartyField kind={bill.side === 'receivable' ? 'customer' : 'supplier'} value={bill.party} wrong={bad('partyId')} onPick={(party) => setBill(index, { party })} />
              <TextField name="billNumber" value={bill.reference} wrong={bad('reference')} onText={(reference) => setBill(index, { reference })} />
              <TextField name="amount" inputMode="decimal" value={bill.amount} wrong={bad('amount')} onText={(amount) => setBill(index, { amount })} />
              <TextField name="billDate" type="date" value={bill.date} wrong={bad('date')} onText={(date) => setBill(index, { date })} />
              <TextField name="dueDate" type="date" value={bill.dueDate} wrong={bad('dueDate')} onText={(dueDate) => setBill(index, { dueDate })} />
            </div>
            <button type="button" className="link" onClick={() => set({ bills: values.bills.filter((_, i) => i !== index) })}>
              {t('masters.remove')}
            </button>
          </fieldset>
        );
      })}
      <div>
        <button type="button" onClick={() => set({ bills: [...values.bills, EMPTY_BILL] })}>
          {t('opening.addBill')}
        </button>
      </div>
      {wrong.size > 0 ? (
        <p className="hint-error" role="alert">
          {t('masters.fixFields')}
        </p>
      ) : null}
      <ErrorNote error={error} />
      <button type="submit" className="primary" disabled={busy}>
        {t('opening.save')}
      </button>
    </form>
  );
}
