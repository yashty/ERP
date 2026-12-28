'use client';
import {
  type Account,
  createVoucherSchema,
  Money,
  type OpenItem,
  PAYMENT_MODES,
  type PartyKind,
  type PostResult,
  todayInIndia,
  type Voucher,
  type VoucherKind,
} from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type FormEvent, useEffect, useState } from 'react';
import { api, type ApiError, toApiError } from '../lib/api.ts';
import { moneyOf, rupees, useFormat } from '../lib/format.ts';
import { useChange, useLoad, usePages } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { SelectField, TextField, useForm } from './form.tsx';
import { JournalDialog } from './journal.tsx';
import { AccountField, PartyField, type Picked } from './pickers.tsx';
import { ShareButtons } from './sales.tsx';
import { Dialog, Done, ErrorNote, Loading } from './ui.tsx';

const TITLE = { receipt: 'nav.receipts', payment: 'nav.payments', contra: 'nav.transfers' } as const;
const ADD = { receipt: 'money.addReceipt', payment: 'money.addPayment', contra: 'money.addTransfer' } as const;

export function VoucherPage({ kind }: { kind: VoucherKind }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Voucher>();
  const [message, setMessage] = useState<string>();
  const list = usePages<Voucher>(`${path}/vouchers?${new URLSearchParams({ kind, q })}`);
  const mayAdd = kind === 'receipt' ? can('receipts.create') || can('receipts.post') : can('payments.post');
  return (
    <>
      <div className="row between">
        <h1>{t(TITLE[kind])}</h1>
        {mayAdd ? (
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            {t(ADD[kind])}
          </button>
        ) : null}
      </div>
      <Done>{message}</Done>
      <input type="search" aria-label={t('masters.search')} placeholder={t('masters.search')} value={q} onChange={(event) => setQ(event.target.value)} />
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.items && !list.error ? <Loading /> : null}
      {list.items?.length === 0 ? <p className="muted">{t(q ? 'masters.none' : 'money.empty')}</p> : null}
      {list.items?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('money.number')}</th>
                <th>{t('fields.date')}</th>
                <th>{t('money.who')}</th>
                <th>{t(kind === 'receipt' ? 'fields.depositTo' : 'fields.paidFrom')}</th>
                <th className="num">{t('fields.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <button type="button" className="link" onClick={() => setOpen(row)}>
                      {row.number}
                    </button>
                    {row.cancelled ? <span className="tag">{t('money.cancelled')}</span> : null}
                  </td>
                  <td data-label={t('fields.date')}>{format.date(row.date)}</td>
                  <td data-label={t('money.who')}>{row.name}</td>
                  <td data-label={t(kind === 'receipt' ? 'fields.depositTo' : 'fields.paidFrom')}>
                    {row.moneyAccount}, {t(`money.modes.${row.mode}`)}
                  </td>
                  <td data-label={t('fields.amount')} className="num">
                    {rupees(row.amount)}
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
      {adding ? (
        <VoucherDialog
          kind={kind}
          onClose={() => setAdding(false)}
          onDone={(result) => {
            setAdding(false);
            setMessage(result.status === 'posted' ? t('money.saved', { number: result.number ?? '' }) : t('money.sent'));
            list.reload();
          }}
        />
      ) : null}
      {open ? (
        <JournalDialog
          id={open.journalId}
          onClose={() => setOpen(undefined)}
          onChanged={() => {
            setOpen(undefined);
            list.reload();
          }}
        >
          {kind === 'contra' ? null : <ShareButtons resource="vouchers" mayShare={!open.cancelled && mayAdd} document={open} />}
        </JournalDialog>
      ) : null}
    </>
  );
}

export interface VoucherStart {
  party?: Picked & { kind: PartyKind };
  moneyAccountId?: string;
  date?: string;
  amount?: string;
  reference?: string | null;
  statementLineId?: string;
  /** A post-dated cheque. Who, how much and which account are then fixed. */
  cheque?: { id: string; date: string };
}

/** What a receipt can settle, then what is money given back. */
const SIDES = { receipt: ['receivable', 'supplier_advance'], payment: ['payable', 'customer_advance'] } as const;

export function VoucherDialog(props: {
  kind: VoucherKind;
  start?: VoucherStart;
  onClose: () => void;
  onDone: (result: PostResult) => void;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const accounts = useLoad<Account[]>(`${path}/accounts`);
  return (
    <Dialog wide key={accounts.data ? 'ready' : 'loading'} title={t(ADD[props.kind])} onClose={props.onClose}>
      <ErrorNote error={accounts.error} onRetry={accounts.reload} />
      {accounts.data ? <VoucherForm {...props} accounts={accounts.data.filter((a) => a.isActive)} /> : <Loading />}
    </Dialog>
  );
}

type Purpose = 'customer' | 'supplier' | 'other';
interface Draft {
  date: string;
  moneyAccountId: string | null;
  purpose: Purpose;
  party: Picked | null;
  accountId: string | null;
  mode: (typeof PAYMENT_MODES)[number];
  reference: string;
  amount: string;
  discount: string;
  tds: string;
  narration: string;
}

function VoucherForm({ kind, start, accounts, onDone }: Parameters<typeof VoucherDialog>[0] & { accounts: Account[] }) {
  const t = useTranslations();
  const { path, company } = useCompany();
  const { busy, error, run } = useChange();
  const money = accounts.filter((account) => account.moneyKind);
  const others = accounts.filter((account) => !account.isControl && !account.moneyKind);
  const incoming = kind === 'receipt';
  const remembered = `erp:${company.id}:${kind}:account`;
  const last = typeof window === 'undefined' ? null : localStorage.getItem(remembered);
  const form = useForm<Draft>({
    date: start?.date ?? todayInIndia(),
    moneyAccountId: start?.moneyAccountId ?? money.find((a) => a.id === last)?.id ?? money.find((a) => a.role === 'bank')?.id ?? null,
    purpose: start?.party?.kind ?? (kind === 'contra' ? 'other' : incoming ? 'customer' : 'supplier'),
    party: start?.party ?? null,
    accountId: null,
    mode: start?.cheque ? 'cheque' : 'bank_transfer',
    reference: start?.reference ?? '',
    amount: start?.amount ?? '',
    discount: '',
    tds: '',
    narration: '',
  });
  const { values, set, wrong } = form;
  /** Amounts the person typed against bills. Others are filled oldest first. */
  const [typed, setTyped] = useState<Record<string, string>>({});
  const partyId = values.purpose === 'other' ? undefined : values.party?.id;
  const { items: open, error: noItems } = usePartyItems(partyId);
  const items = kind === 'contra' ? [] : (open ?? []).filter((item) => SIDES[kind].some((side) => side === item.side));
  const total = moneyOf(values.amount).plus(moneyOf(values.discount)).plus(moneyOf(values.tds));
  const shares = shareOut(items, total, typed, SIDES[incoming ? 'receipt' : 'payment'][0]);
  const left = total.minus(Money.sum(Object.values(shares).map(moneyOf)));
  const cheque = start?.cheque;
  const isCash = money.find((a) => a.id === values.moneyAccountId)?.moneyKind === 'cash';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const party = values.purpose === 'other' ? null : (values.party?.id ?? null);
    const input = {
      kind,
      date: values.date,
      moneyAccountId: values.moneyAccountId,
      partyId: party,
      accountId: values.purpose === 'other' ? values.accountId : null,
      mode: isCash ? 'cash' : values.mode,
      reference: values.reference,
      amount: values.amount,
      discount: party && values.discount ? values.discount : '0',
      tds: party && incoming && values.tds ? values.tds : '0',
      settlements: Object.entries(shares)
        .filter(([, amount]) => !moneyOf(amount).isZero())
        .map(([openItemId, amount]) => ({ openItemId, amount: moneyOf(amount).toString() })),
      narration: values.narration,
      statementLineId: start?.statementLineId ?? null,
      chequeId: cheque?.id ?? null,
    };
    if (!form.check(createVoucherSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/vouchers`, input);
    if (!result) return;
    if (values.moneyAccountId) localStorage.setItem(remembered, values.moneyAccountId);
    onDone(result);
  };
  const missing = wrong.has('partyId');
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      {cheque ? <p>{t('cheques.using', { number: values.reference, name: values.party?.name ?? '', amount: rupees(values.amount) })}</p> : null}
      <div className="grid2">
        {kind === 'contra' || cheque ? null : (
          <SelectField<Purpose>
            name="purpose"
            value={values.purpose}
            options={[
              { value: 'customer', label: t('money.forCustomer') },
              { value: 'supplier', label: t('money.forSupplier') },
              { value: 'other', label: t(incoming ? 'money.forOtherIn' : 'money.forOther') },
            ]}
            onPick={(purpose) => {
              set({ purpose, party: null });
              setTyped({});
            }}
          />
        )}
        {values.purpose !== 'other' && !cheque ? (
          <PartyField
            kind={values.purpose}
            value={values.party}
            wrong={missing}
            onPick={(party) => {
              set({ party });
              setTyped({});
            }}
          />
        ) : null}
        <TextField name="date" type="date" min={cheque?.date} max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        {cheque ? null : (
          <TextField
            name="amount"
            inputMode="decimal"
            value={values.amount}
            wrong={wrong.has('amount')}
            onText={(amount) => {
              set({ amount });
              setTyped({});
            }}
          />
        )}
        <AccountField
          name={incoming ? 'depositTo' : 'paidFrom'}
          accounts={!cheque ? money : incoming ? money.filter((a) => a.moneyKind === 'bank') : money.filter((a) => a.id === start?.moneyAccountId)}
          value={values.moneyAccountId}
          wrong={wrong.has('moneyAccountId')}
          onPick={(moneyAccountId) => set({ moneyAccountId })}
        />
        {values.purpose === 'other' ? (
          <AccountField
            name={kind === 'contra' ? 'moveTo' : 'account'}
            accounts={kind === 'contra' ? money.filter((a) => a.id !== values.moneyAccountId) : others}
            value={values.accountId}
            wrong={missing || wrong.has('accountId')}
            onPick={(accountId) => set({ accountId })}
          />
        ) : null}
        {isCash || cheque ? null : (
          <>
            <SelectField
              name="mode"
              value={values.mode}
              options={PAYMENT_MODES.filter((m) => m !== 'cash').map((value) => ({ value, label: t(`money.modes.${value}`) }))}
              onPick={(mode) => set({ mode })}
            />
            <TextField name="reference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
          </>
        )}
      </div>
      {partyId && open ? (
        <fieldset className="stack tight">
          <legend>{t('money.bills')}</legend>
          {items.length === 0 ? <p className="small muted">{t('money.noBills')}</p> : <p className="small muted">{t('money.billsHelp')}</p>}
          <BillAmounts items={items} shares={shares} onType={(id, amount) => setTyped({ ...shares, [id]: amount })} />
          {left.isZero() ? null : left.compare(Money.ZERO) > 0 ? (
            <p>{t('money.advance', { amount: rupees(left.toString()) })}</p>
          ) : (
            <p className="hint-error" role="alert">
              {t('money.tooMuch', { amount: rupees(left.negate().toString()) })}
            </p>
          )}
        </fieldset>
      ) : null}
      {partyId ? (
        <details open={wrong.has('discount') || wrong.has('tds') || undefined}>
          <summary>{t(incoming ? 'money.more' : 'money.moreOut')}</summary>
          <div className="grid2 inside">
            <TextField name="discount" inputMode="decimal" value={values.discount} wrong={wrong.has('discount')} onText={(discount) => set({ discount })} />
            {incoming ? <TextField name="tds" inputMode="decimal" value={values.tds} wrong={wrong.has('tds')} onText={(tds) => set({ tds })} /> : null}
            <TextField span name="narration" value={values.narration} wrong={wrong.has('narration')} onText={(narration) => set({ narration })} />
          </div>
        </details>
      ) : (
        <TextField name="narration" value={values.narration} wrong={wrong.has('narration')} onText={(narration) => set({ narration })} />
      )}
      <ErrorNote error={error ?? noItems} />
      <button type="submit" className="primary" disabled={busy || noItems !== undefined || left.compare(Money.ZERO) < 0}>
        {t('app.save')}
      </button>
    </form>
  );
}

/** Oldest bills first, up to the money there is. Money given back is only chosen by hand. */
export function shareOut(
  items: readonly OpenItem[],
  total: Money,
  typed: Record<string, string>,
  main: OpenItem['side'],
): Record<string, string> {
  if (Object.keys(typed).length > 0) return typed;
  let left = total;
  const shares: Record<string, string> = {};
  for (const item of items) {
    if (item.side !== main) continue;
    const due = Money.of(item.outstanding);
    const share = left.compare(due) < 0 ? left : due;
    if (!share.isZero()) shares[item.id] = share.toString();
    left = left.minus(share);
  }
  return shares;
}

export function BillAmounts(props: {
  items: readonly OpenItem[];
  shares: Record<string, string>;
  onType: (id: string, amount: string) => void;
}) {
  const t = useTranslations('money');
  const format = useFormat();
  return props.items.map((item) => {
    const reference = item.reference ?? '';
    const bill = item.side.endsWith('advance') ? t('advanceOf', { bill: reference }) : reference;
    return (
      <div key={item.id} className="row between">
        <span>
          {bill} <span className="small muted">{t('dueOn', { date: format.date(item.dueDate) })}</span>
        </span>
        <span className="row">
          <span className="num">₹{rupees(item.outstanding)}</span>
          <input
            className="short num"
            inputMode="decimal"
            aria-label={t('payFor', { bill })}
            value={props.shares[item.id] ?? ''}
            onChange={(event) => props.onType(item.id, event.target.value)}
          />
        </span>
      </div>
    );
  });
}

/** Unpaid bills and advances; undefined while loading or when nobody is chosen. */
function usePartyItems(partyId: string | undefined): { items?: OpenItem[]; error?: ApiError } {
  const { path } = useCompany();
  const [state, setState] = useState<{ partyId: string; items?: OpenItem[]; error?: ApiError }>();
  useEffect(() => {
    if (!partyId) return;
    let current = true;
    api<OpenItem[]>(`${path}/parties/${partyId}/open-items`).then(
      (items) => current && setState({ partyId, items }),
      (e: unknown) => current && setState({ partyId, error: toApiError(e) }),
    );
    return () => {
      current = false;
    };
  }, [path, partyId]);
  return state && state.partyId === partyId ? state : {};
}
