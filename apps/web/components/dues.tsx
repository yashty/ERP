'use client';
import { allocateAdvanceSchema, type Dues, Money, type OpenItem, type PostResult, todayInIndia, writeOffSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { moneyOf, rupees, useFormat } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { DownloadButton } from './download.tsx';
import { TextField, useForm } from './form.tsx';
import type { Picked } from './pickers.tsx';
import { RemindPanel } from './reminders.tsx';
import { Dialog, Done, ErrorNote, Loading } from './ui.tsx';
import { BillAmounts, shareOut, VoucherDialog } from './voucher.tsx';

type Side = 'receivable' | 'payable';
const AGES = ['notDue', 'days30', 'days60', 'days90', 'older'] as const;

export function DuesPage({ side }: { side: Side }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { data, error, reload } = useLoad<Dues>(`${path}/dues?side=${side}`);
  const [open, setOpen] = useState<Picked>();
  const [message, setMessage] = useState<string>();
  return (
    <>
      <div className="row between">
        <h1>{t(side === 'receivable' ? 'dues.customers' : 'dues.suppliers')}</h1>
        <DownloadButton path={`${path}/dues/export?side=${side}`} />
      </div>
      <Done>{message}</Done>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.rows.length === 0 ? <p className="muted">{t('dues.none')}</p> : null}
      {data?.rows.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('fields.name')}</th>
                {[...AGES, 'total' as const, 'advance' as const].map((key) => (
                  <th key={key} className="num">
                    {t(`dues.${key}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.partyId}>
                  <td>
                    <button type="button" className="link" onClick={() => setOpen({ id: row.partyId, name: row.name })}>
                      {row.name}
                    </button>
                  </td>
                  {[...AGES, 'total' as const, 'advance' as const].map((key) => (
                    <td key={key} className="num" data-label={t(`dues.${key}`)}>
                      {row[key] === '0.00' ? '–' : key === 'total' ? <strong>{rupees(row[key])}</strong> : rupees(row[key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {open ? (
        <PartyDues
          side={side}
          party={open}
          onClose={() => setOpen(undefined)}
          onDone={(text) => {
            setOpen(undefined);
            setMessage(text);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function PartyDues(props: { side: Side; party: Picked; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, company, can } = useCompany();
  const { party, side } = props;
  const customer = side === 'receivable';
  const { data, error, reload } = useLoad<OpenItem[]>(`${path}/parties/${party.id}/open-items`);
  const [task, setTask] = useState<'pay' | 'advance' | 'writeOff'>();
  if (task === 'pay') {
    return (
      <VoucherDialog
        kind={customer ? 'receipt' : 'payment'}
        start={{ party: { ...party, kind: customer ? 'customer' : 'supplier' } }}
        onClose={() => setTask(undefined)}
        onDone={(result) => props.onDone(result.status === 'posted' ? t('money.saved', { number: result.number ?? '' }) : t('money.sent'))}
      />
    );
  }
  const bills = (data ?? []).filter((item) => item.side === side);
  const advances = (data ?? []).filter((item) => item.side === (customer ? 'customer_advance' : 'supplier_advance'));
  return (
    <Dialog wide title={party.name} onClose={props.onClose}>
      <div className="stack">
        <ErrorNote error={error} onRetry={reload} />
        {!data && !error ? <Loading /> : null}
        {task ? null : (
          <>
            <ul className="list">
              {[...bills, ...advances].map((item) => (
                <li key={item.id} className="row between">
                  <span>
                    {item.side === side ? item.reference : t('money.advanceOf', { bill: item.reference ?? '' })}{' '}
                    <span className="small muted">{t('money.dueOn', { date: format.date(item.dueDate) })}</span>
                  </span>
                  <span className="num">₹{rupees(item.outstanding)}</span>
                </li>
              ))}
            </ul>
            <div className="row">
              {(customer ? can('receipts.create') || can('receipts.post') : can('payments.post')) ? (
                <button type="button" className="primary" onClick={() => setTask('pay')}>
                  {t(customer ? 'money.addReceipt' : 'money.addPayment')}
                </button>
              ) : null}
              {bills.length && advances.length && can(customer ? 'receipts.post' : 'payments.post') ? (
                <button type="button" onClick={() => setTask('advance')}>
                  {t('dues.useAdvance')}
                </button>
              ) : null}
              {customer && bills.length && can('journals.post') ? (
                <button type="button" onClick={() => setTask('writeOff')}>
                  {t('dues.writeOff')}
                </button>
              ) : null}
              <Link className="button" href={`/c/${company.id}/ledger?partyId=${party.id}`}>
                {t('dues.statement')}
              </Link>
            </div>
          </>
        )}
        {customer && !task && bills.some((bill) => bill.dueDate <= todayInIndia()) ? <RemindPanel partyId={party.id} /> : null}
        {task === 'advance' ? <UseAdvance side={side} bills={bills} advances={advances} onDone={() => props.onDone(t('dues.done'))} /> : null}
        {task === 'writeOff' ? (
          <WriteOff
            partyId={party.id}
            bills={bills}
            onDone={(result) => props.onDone(result.status === 'posted' ? t('money.saved', { number: result.number ?? '' }) : t('money.sent'))}
          />
        ) : null}
      </div>
    </Dialog>
  );
}

const chosen = (shares: Record<string, string>) =>
  Object.entries(shares)
    .filter(([, amount]) => !moneyOf(amount).isZero())
    .map(([openItemId, amount]) => ({ openItemId, amount: moneyOf(amount).toString() }));

function UseAdvance(props: { side: Side; bills: OpenItem[]; advances: OpenItem[]; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const [advanceId, setAdvanceId] = useState(props.advances[0]?.id ?? '');
  const advance = props.advances.find((item) => item.id === advanceId);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const shares = shareOut(props.bills, Money.of(advance?.outstanding ?? '0'), typed, props.side);
  const { values, set, wrong, check } = useForm({ date: todayInIndia() });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { date: values.date, advanceId, settlements: chosen(shares) };
    if (!check(allocateAdvanceSchema, input)) return;
    if (await run('POST', `${path}/advances/allocate`, input)) props.onDone();
  };
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <select
        aria-label={t('dues.useAdvance')}
        value={advanceId}
        onChange={(event) => {
          setAdvanceId(event.target.value);
          setTyped({});
        }}
      >
        {props.advances.map((item) => (
          <option key={item.id} value={item.id}>
            {t('dues.useAdvanceOf', { amount: `₹${rupees(item.outstanding)}`, bill: item.reference ?? '' })}
          </option>
        ))}
      </select>
      <BillAmounts items={props.bills} shares={shares} onType={(id, amount) => setTyped({ ...shares, [id]: amount })} />
      <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
      <ErrorNote error={error} />
      <button type="submit" className="primary" disabled={busy}>
        {t('dues.useAdvance')}
      </button>
    </form>
  );
}

function WriteOff(props: { partyId: string; bills: OpenItem[]; onDone: (result: PostResult) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const [shares, setShares] = useState<Record<string, string>>({});
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), reason: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, partyId: props.partyId, settlements: chosen(shares) };
    if (!check(writeOffSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/write-offs`, input);
    if (result) props.onDone(result);
  };
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <p className="muted">{t('dues.writeOffHelp')}</p>
      <BillAmounts items={props.bills} shares={shares} onType={(id, amount) => setShares({ ...shares, [id]: amount })} />
      {wrong.has('settlements') ? <p className="hint-error">{t('hints.amount')}</p> : null}
      <div className="grid2">
        <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <TextField name="reason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
      </div>
      <ErrorNote error={error} />
      <button type="submit" className="danger" disabled={busy}>
        {t('dues.writeOff')}
      </button>
    </form>
  );
}
