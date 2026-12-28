'use client';
import { acceptCollectionSchema, type Account, type Collection, Money, type OpenItem, refuseCollectionSchema, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, TextField, useForm } from '../../../../components/form.tsx';
import { AccountField } from '../../../../components/pickers.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { BillAmounts, shareOut } from '../../../../components/voucher.tsx';
import { moneyOf, rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

/** Money that salespeople took, for the office to check and book. */
export default function CollectionsPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [all, setAll] = useState(false);
  const [accepting, setAccepting] = useState<Collection>();
  const [refusing, setRefusing] = useState<Collection>();
  const [message, setMessage] = useState<string>();
  const list = useLoad<Collection[]>(`${path}/collections?show=${all ? 'all' : 'waiting'}`);
  const done = (text: string) => {
    setAccepting(undefined);
    setRefusing(undefined);
    setMessage(text);
    list.reload();
  };
  const totals = new Map<string, Money>();
  for (const row of list.data ?? []) {
    if (row.state === 'waiting') totals.set(row.takenBy, (totals.get(row.takenBy) ?? Money.ZERO).plus(Money.of(row.amount)));
  }
  return (
    <>
      <h1>{t('nav.collections')}</h1>
      <p className="muted">{t('collect.help')}</p>
      <Done>{message}</Done>
      {[...totals].map(([name, amount]) => (
        <p key={name}>
          <strong>{t('collect.takenTotal', { name, amount: rupees(amount.toString()) })}</strong>
        </p>
      ))}
      <CheckField label={t('collect.showAll')} checked={all} onCheck={setAll} />
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.data && !list.error ? <Loading /> : null}
      {list.data?.length === 0 ? <p className="muted">{t('collect.empty')}</p> : null}
      {list.data?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('money.who')}</th>
                <th>{t('fields.date')}</th>
                <th>{t('fields.mode')}</th>
                <th className="num">{t('fields.amount')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.map((row) => (
                <tr key={row.id}>
                  <td>
                    <strong>{row.party}</strong> <span className="tag">{t(`collect.state.${row.state}`)}</span>
                    <span className="small muted block">{[row.takenBy, row.notes, row.number, row.refusedReason].filter(Boolean).join(', ')}</span>
                  </td>
                  <td data-label={t('fields.date')}>{format.date(row.collectedOn)}</td>
                  <td data-label={t('fields.mode')}>
                    {t(`money.modes.${row.mode}`)}
                    <span className="small muted block">
                      {[row.reference, row.chequeNumber, row.bankName, row.chequeDate ? format.date(row.chequeDate) : null].filter(Boolean).join(', ')}
                    </span>
                  </td>
                  <td data-label={t('fields.amount')} className="num">
                    {rupees(row.amount)}
                  </td>
                  <td>
                    {row.state === 'waiting' && can('receipts.post') ? (
                      <span className="row">
                        <button type="button" onClick={() => setAccepting(row)}>
                          {t('collect.accept')}
                        </button>
                        <button type="button" className="link" onClick={() => setRefusing(row)}>
                          {t('collect.refuse')}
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
      {accepting ? <Accept row={accepting} onClose={() => setAccepting(undefined)} onDone={done} /> : null}
      {refusing ? <Refuse row={refusing} onClose={() => setRefusing(undefined)} onDone={done} /> : null}
    </>
  );
}

interface Props {
  row: Collection;
  onClose: () => void;
  onDone: (message: string) => void;
}

function Accept(props: Props) {
  const { path } = useCompany();
  const accounts = useLoad<Account[]>(`${path}/accounts`);
  const open = useLoad<OpenItem[]>(`${path}/parties/${props.row.partyId}/open-items`);
  return (
    <Dialog wide key={accounts.data && open.data ? 'ready' : 'loading'} title={`${props.row.party}: ₹${rupees(props.row.amount)}`} onClose={props.onClose}>
      <ErrorNote error={accounts.error ?? open.error} />
      {accounts.data && open.data ? (
        <AcceptForm {...props} accounts={accounts.data.filter((a) => a.isActive && a.moneyKind)} open={open.data.filter((item) => item.side === 'receivable')} />
      ) : (
        <Loading />
      )}
    </Dialog>
  );
}

function AcceptForm({ row, onDone, accounts, open }: Props & { accounts: Account[]; open: OpenItem[] }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const later = row.chequeDate !== null && row.chequeDate > todayInIndia();
  const kind = row.mode === 'cash' ? 'cash' : 'bank';
  const fits = accounts.filter((a) => a.moneyKind === kind);
  // The day the money was taken, or the day on the cheque if that came later.
  const first = row.chequeDate && row.chequeDate > row.collectedOn ? row.chequeDate : row.collectedOn;
  const form = useForm({ date: later ? todayInIndia() : first, moneyAccountId: fits[0]?.id ?? null, discount: '', tds: '' });
  const { values, set, wrong } = form;
  const [typed, setTyped] = useState<Record<string, string>>({});
  const total = Money.of(row.amount).plus(moneyOf(values.discount)).plus(moneyOf(values.tds));
  const shares = shareOut(open, total, typed, 'receivable');
  const left = total.minus(Money.sum(Object.values(shares).map(moneyOf)));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      moneyAccountId: later ? null : values.moneyAccountId,
      discount: values.discount || '0',
      tds: values.tds || '0',
      settlements: later
        ? []
        : Object.entries(shares)
            .filter(([, amount]) => !moneyOf(amount).isZero())
            .map(([openItemId, amount]) => ({ openItemId, amount: moneyOf(amount).toString() })),
    };
    if (!form.check(acceptCollectionSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/collections/${row.id}/accept`, input);
    if (result) onDone(result.number ? t('collect.accepted', { number: result.number }) : t('collect.registered'));
  };
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      {later ? (
        <p>{t('collect.later', { date: format.date(row.chequeDate ?? '') })}</p>
      ) : (
        <>
          <div className="grid2">
            <TextField name="date" type="date" min={first} max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
            <AccountField name="depositTo" accounts={fits} value={values.moneyAccountId} wrong={wrong.has('moneyAccountId')} onPick={(moneyAccountId) => set({ moneyAccountId })} />
          </div>
          <fieldset className="stack tight">
            <legend>{t('money.bills')}</legend>
            {open.length === 0 ? <p className="small muted">{t('money.noBills')}</p> : <p className="small muted">{t('money.billsHelp')}</p>}
            <BillAmounts items={open} shares={shares} onType={(id, amount) => setTyped({ ...shares, [id]: amount })} />
            {left.compare(Money.ZERO) > 0 ? <p>{t('money.advance', { amount: rupees(left.toString()) })}</p> : null}
            {left.compare(Money.ZERO) < 0 ? (
              <p className="hint-error" role="alert">
                {t('money.tooMuch', { amount: rupees(left.negate().toString()) })}
              </p>
            ) : null}
          </fieldset>
          <details open={wrong.has('discount') || wrong.has('tds') || undefined}>
            <summary>{t('money.more')}</summary>
            <div className="grid2 inside">
              <TextField name="discount" inputMode="decimal" value={values.discount} wrong={wrong.has('discount')} onText={(discount) => set({ discount })} />
              <TextField name="tds" inputMode="decimal" value={values.tds} wrong={wrong.has('tds')} onText={(tds) => set({ tds })} />
            </div>
          </details>
        </>
      )}
      <ErrorNote error={error} />
      <button type="submit" className="primary" disabled={busy || left.compare(Money.ZERO) < 0}>
        {t('collect.accept')}
      </button>
    </form>
  );
}

function Refuse({ row, onClose, onDone }: Props) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const form = useForm({ reason: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form.check(refuseCollectionSchema, form.values)) return;
    if (await run('POST', `${path}/collections/${row.id}/refuse`, form.values)) onDone(t('collect.refused'));
  };
  return (
    <Dialog title={`${t('collect.refuse')}: ${row.party}, ₹${rupees(row.amount)}`} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField name="reason" value={form.values.reason} wrong={form.wrong.has('reason')} onText={(reason) => form.set({ reason })} />
        <ErrorNote error={error} />
        <button type="submit" disabled={busy}>
          {t('collect.refuse')}
        </button>
      </form>
    </Dialog>
  );
}
