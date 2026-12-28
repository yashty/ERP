'use client';
import { type Account, type Cheque, type ChequeDirection, type ChequePage, createChequesSchema, returnChequeSchema, todayInIndia } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { rupees, useFormat } from '../lib/format.ts';
import { useChange, useLoad, usePages } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, TextField, useForm } from './form.tsx';
import { AccountField, PartyField, type Picked } from './pickers.tsx';
import { Dialog, Done, ErrorNote, Loading } from './ui.tsx';
import { VoucherDialog } from './voucher.tsx';

/** Cheques with a later date: kept here until they go to the bank. */
export function ChequesPage({ direction }: { direction: ChequeDirection }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const [using, setUsing] = useState<Cheque>();
  const [returning, setReturning] = useState<Cheque>();
  const [message, setMessage] = useState<string>();
  const received = direction === 'received';
  const query = new URLSearchParams({ direction, q, show: all ? 'all' : 'open' });
  const list = usePages<Cheque>(`${path}/cheques?${query}`);
  const totals = useLoad<ChequePage>(`${path}/cheques?direction=${direction}`);
  const keep = received ? can('receipts.create') || can('receipts.post') : can('payments.post');
  const done = (text: string) => {
    setAdding(false);
    setUsing(undefined);
    setReturning(undefined);
    setMessage(text);
    list.reload();
    totals.reload();
  };
  const open = totals.data?.open;
  return (
    <>
      <div className="row between">
        <h1>{t(received ? 'nav.chequesReceived' : 'nav.chequesIssued')}</h1>
        {keep ? (
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            {t('cheques.add')}
          </button>
        ) : null}
      </div>
      <p className="muted">{t(received ? 'cheques.helpReceived' : 'cheques.helpIssued')}</p>
      <Done>{message}</Done>
      {open && open.count > 0 ? (
        <p>
          {t('cheques.open', { count: open.count, amount: rupees(open.total) })}{' '}
          {open.dueCount > 0 ? <strong>{t('cheques.dueNow', { count: open.dueCount, amount: rupees(open.dueTotal) })}</strong> : null}
        </p>
      ) : null}
      <div className="row">
        <input type="search" aria-label={t('masters.search')} placeholder={t('masters.search')} value={q} onChange={(event) => setQ(event.target.value)} />
        <CheckField label={t('cheques.showAll')} checked={all} onCheck={setAll} />
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.items && !list.error ? <Loading /> : null}
      {list.items?.length === 0 ? <p className="muted">{q ? t('masters.none') : t('cheques.empty')}</p> : null}
      {list.items?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('fields.chequeNumber')}</th>
                <th>{t('fields.chequeDate')}</th>
                <th>{t('money.who')}</th>
                <th className="num">{t('fields.amount')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.items.map((cheque) => (
                <tr key={cheque.id}>
                  <td>
                    <span className="row">
                      <span className="code">{cheque.number}</span>
                      <Tags cheque={cheque} />
                    </span>
                    <span className="small muted">
                      {[cheque.bankName, cheque.voucherNumber, cheque.notes, cheque.returnReason].filter(Boolean).join(', ')}
                    </span>
                  </td>
                  <td data-label={t('fields.chequeDate')}>{format.date(cheque.date)}</td>
                  <td data-label={t('money.who')}>{cheque.party}</td>
                  <td data-label={t('fields.amount')} className="num">
                    {rupees(cheque.amount)}
                  </td>
                  <td>
                    {keep && (cheque.state === 'held' || cheque.state === 'bounced') ? (
                      <span className="row">
                        {cheque.isDue && !cheque.isTooOld ? (
                          <button type="button" onClick={() => setUsing(cheque)}>
                            {t(received ? 'cheques.deposit' : 'cheques.paid')}
                          </button>
                        ) : null}
                        <button type="button" className="link" onClick={() => setReturning(cheque)}>
                          {t(received ? 'cheques.giveBack' : 'cheques.takeBack')}
                        </button>
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {adding ? <AddDialog direction={direction} onClose={() => setAdding(false)} onDone={() => done(t('cheques.saved'))} /> : null}
      {returning ? <ReturnDialog cheque={returning} onClose={() => setReturning(undefined)} onDone={() => done(t('cheques.returned', { number: returning.number }))} /> : null}
      {using ? (
        <VoucherDialog
          kind={received ? 'receipt' : 'payment'}
          start={{
            party: { id: using.partyId, name: using.party, kind: received ? 'customer' : 'supplier' },
            amount: using.amount,
            reference: using.number,
            cheque: { id: using.id, date: using.date },
            ...(using.moneyAccountId ? { moneyAccountId: using.moneyAccountId } : {}),
          }}
          onClose={() => setUsing(undefined)}
          onDone={(result) => done(result.status === 'posted' ? t('money.saved', { number: result.number ?? '' }) : t('money.sent'))}
        />
      ) : null}
    </>
  );
}

function Tags({ cheque }: { cheque: Cheque }) {
  const t = useTranslations('cheques.states');
  if (cheque.state === 'used' || cheque.state === 'returned') return <span className="tag">{t(cheque.state)}</span>;
  return (
    <>
      {cheque.state === 'bounced' ? <span className="tag">{t('bounced')}</span> : null}
      {cheque.isTooOld ? <span className="tag">{t('tooOld')}</span> : cheque.isDue ? <span className="tag">{t('due')}</span> : null}
    </>
  );
}

interface Line {
  number: string;
  date: string;
  amount: string;
}

/** The same day one month later, or the last day of a shorter month. */
export function monthLater(date: string): string {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last))).toISOString().slice(0, 10);
}
const nextNumber = (number: string) => (/^\d{6}$/.test(number) && number !== '999999' ? String(Number(number) + 1).padStart(6, '0') : '');

function AddDialog({ direction, onClose, onDone }: { direction: ChequeDirection; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const received = direction === 'received';
  const accounts = useLoad<Account[]>(received ? null : `${path}/accounts`);
  const banks = (accounts.data ?? []).filter((account) => account.isActive && account.moneyKind === 'bank');
  const form = useForm<{ party: Picked | null; bankName: string; moneyAccountId: string | null; notes: string; cheques: Line[] }>({
    party: null,
    bankName: '',
    moneyAccountId: null,
    notes: '',
    cheques: [{ number: '', date: todayInIndia(), amount: '' }],
  });
  const { values, set, wrong } = form;
  const change = (index: number, part: Partial<Line>) => set({ cheques: values.cheques.map((line, i) => (i === index ? { ...line, ...part } : line)) });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      direction,
      partyId: values.party?.id ?? null,
      bankName: received ? values.bankName : null,
      moneyAccountId: received ? null : (values.moneyAccountId ?? banks[0]?.id ?? null),
      notes: values.notes,
      cheques: values.cheques,
    };
    if (form.check(createChequesSchema, input) && (await run('POST', `${path}/cheques`, input))) onDone();
  };
  return (
    <Dialog wide title={t('cheques.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <div className="grid2">
          <PartyField kind={received ? 'customer' : 'supplier'} value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party })} />
          {received ? (
            <TextField name="bankName" value={values.bankName} wrong={wrong.has('bankName')} onText={(bankName) => set({ bankName })} />
          ) : (
            <AccountField name="paidFrom" accounts={banks} value={values.moneyAccountId ?? banks[0]?.id ?? null} onPick={(moneyAccountId) => set({ moneyAccountId })} />
          )}
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        {values.cheques.map((line, index) => (
          <fieldset key={index} className="stack tight">
            <legend>{t('cheques.line', { number: index + 1 })}</legend>
            <div className="grid2">
              <TextField
                name="chequeNumber"
                inputMode="numeric"
                maxLength={6}
                value={line.number}
                wrong={wrong.has(`cheques.${index}.number`)}
                onText={(number) => change(index, { number: number.replaceAll(/\D/g, '') })}
              />
              <TextField name="chequeDate" type="date" value={line.date} wrong={wrong.has(`cheques.${index}.date`)} onText={(date) => change(index, { date })} />
              <TextField name="amount" inputMode="decimal" value={line.amount} wrong={wrong.has(`cheques.${index}.amount`)} onText={(amount) => change(index, { amount })} />
              {index > 0 ? (
                <div className="field">
                  <button type="button" className="link" onClick={() => set({ cheques: values.cheques.filter((_, i) => i !== index) })}>
                    {t('cheques.remove', { number: index + 1 })}
                  </button>
                </div>
              ) : null}
            </div>
          </fieldset>
        ))}
        {values.cheques.length < 24 ? (
          <div>
            <button
              type="button"
              onClick={() => {
                const last = values.cheques.at(-1);
                if (last) set({ cheques: [...values.cheques, { number: nextNumber(last.number), date: last.date && monthLater(last.date), amount: last.amount }] });
              }}
            >
              {t('cheques.another')}
            </button>
          </div>
        ) : null}
        <ErrorNote error={error ?? accounts.error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

function ReturnDialog({ cheque, onClose, onDone }: { cheque: Cheque; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ reason: '' });
  const label = t(cheque.direction === 'received' ? 'cheques.giveBack' : 'cheques.takeBack');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (check(returnChequeSchema, values) && (await run('POST', `${path}/cheques/${cheque.id}/return`, values))) onDone();
  };
  return (
    <Dialog title={`${label}: ${cheque.number}`} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('cheques.returnHelp')}</p>
        <TextField name="reason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
        <ErrorNote error={error} />
        <button type="submit" className="danger" disabled={busy}>
          {label}
        </button>
      </form>
    </Dialog>
  );
}
