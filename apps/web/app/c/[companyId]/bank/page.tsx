'use client';
import { type Account, Money, type Reconciliation } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type ChangeEvent, type ReactNode, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { VoucherDialog } from '../../../../components/voucher.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

type Entry = Reconciliation['bookLines'][number];

export default function BankPage() {
  const t = useTranslations();
  const { path } = useCompany();
  const accounts = useLoad<Account[]>(`${path}/accounts`);
  const banks = (accounts.data ?? []).filter((account) => account.moneyKind === 'bank' && account.isActive);
  const [chosen, setChosen] = useState<string>();
  const accountId = chosen ?? banks[0]?.id;
  return (
    <>
      <h1>{t('nav.bank')}</h1>
      <ErrorNote error={accounts.error} onRetry={accounts.reload} />
      {!accounts.data && !accounts.error ? <Loading /> : null}
      {accounts.data && !accountId ? <p>{t('bank.none')}</p> : null}
      {banks.length > 1 ? (
        <select aria-label={t('bank.account')} value={accountId} onChange={(event) => setChosen(event.target.value)}>
          {banks.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
            </option>
          ))}
        </select>
      ) : null}
      {accountId ? <Matching key={accountId} accountId={accountId} /> : null}
    </>
  );
}

function Matching({ accountId }: { accountId: string }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<Reconciliation>(`${path}/bank-accounts/${accountId}/reconciliation`);
  const { busy, error: failed, run } = useChange();
  const [line, setLine] = useState<string>();
  const [books, setBooks] = useState<string[]>([]);
  const [recording, setRecording] = useState<Entry>();
  const [message, setMessage] = useState<string>();
  const manage = can('accounts.manage');
  const refresh = (text: string) => {
    setLine(undefined);
    setBooks([]);
    setMessage(text);
    reload();
  };
  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const query = new URLSearchParams({ accountId, fileName: file.name.slice(-200) });
    const result = await run<{ added: number; alreadyThere: number; matched: number }>('POST', `${path}/bank-statements?${query}`, file);
    if (result) refresh(t('bank.result', { added: result.added, matched: result.matched, old: result.alreadyThere }));
  };
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  const sum = (entries: Entry[]) => Money.sum(entries.map((entry) => Money.of(entry.amount))).toString();
  const bankLine = data.statementLines.find((entry) => entry.id === line);
  const picked = data.bookLines.filter((entry) => books.includes(entry.id));
  const match = async () => {
    if (await run('POST', `${path}/bank-matches`, { statementLineId: line, journalLineIds: books })) refresh(t('bank.matched'));
  };
  const row = (entry: Entry, control?: ReactNode, action?: ReactNode) => (
    <li key={entry.id} className="row between">
      <label className="check">
        {control}
        <span>
          {entry.text} <span className="small muted block">{[format.date(entry.date), entry.reference].filter(Boolean).join(', ')}</span>
        </span>
      </label>
      <span className="row">
        <strong className="num">{rupees(entry.amount)}</strong>
        {action}
      </span>
    </li>
  );
  return (
    <>
      <dl className="facts">
        <div>
          <dt>{t('bank.inBooks')}</dt>
          <dd>₹{rupees(data.bookBalance)}</dd>
        </div>
        <div>
          <dt>{t('bank.atBank')}</dt>
          <dd>₹{rupees(data.expectedBankBalance)}</dd>
        </div>
        <div>
          <dt>{t('bank.last')}</dt>
          <dd>{data.lastStatementDate ? format.date(data.lastStatementDate) : '–'}</dd>
        </div>
      </dl>
      {manage ? (
        <label className="field">
          {t('bank.upload')}
          <input type="file" accept=".xlsx" disabled={busy} onChange={(event) => void upload(event)} />
          <span className="small muted">{t('bank.uploadHelp')}</span>
        </label>
      ) : null}
      <Done>{message}</Done>
      <ErrorNote error={failed} />
      {data.statementLines.length + data.bookLines.length === 0 ? <p>{t('bank.allMatched')}</p> : null}
      {data.statementLines.length ? (
        <>
          <h2>{t('bank.fromBank')}</h2>
          {manage ? <p className="muted">{t('bank.pick')}</p> : null}
          <ul className="list">
            {data.statementLines.map((entry) =>
              row(
                entry,
                manage ? <input type="radio" name="bank-line" checked={line === entry.id} onChange={() => setLine(entry.id)} /> : null,
                can(entry.amount.startsWith('-') ? 'payments.post' : 'receipts.post') ? (
                  <button type="button" onClick={() => setRecording(entry)}>
                    {t('bank.record')}
                  </button>
                ) : null,
              ),
            )}
          </ul>
        </>
      ) : null}
      {data.bookLines.length ? (
        <>
          <h2>{t('bank.fromBooks')}</h2>
          <ul className="list">
            {data.bookLines.map((entry) =>
              row(
                entry,
                manage ? (
                  <input
                    type="checkbox"
                    checked={books.includes(entry.id)}
                    onChange={(event) => setBooks(event.target.checked ? [...books, entry.id] : books.filter((id) => id !== entry.id))}
                  />
                ) : null,
              ),
            )}
          </ul>
        </>
      ) : null}
      {bankLine && picked.length ? (
        <div className="bar">
          <button type="button" className="primary" disabled={busy || sum(picked) !== bankLine.amount} onClick={() => void match()}>
            {t('bank.match', { bank: rupees(bankLine.amount), books: rupees(sum(picked)) })}
          </button>
        </div>
      ) : null}
      {data.matched.length ? (
        <details>
          <summary>{t('bank.recent')}</summary>
          <ul className="list inside">
            {data.matched.map(({ statement }) =>
              row(
                statement,
                null,
                manage ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run('DELETE', `${path}/bank-matches/${statement.id}`).then((ok) => ok && refresh(t('setup.saved')))}
                  >
                    {t('bank.undo')}
                  </button>
                ) : null,
              ),
            )}
          </ul>
        </details>
      ) : null}
      {recording ? (
        <VoucherDialog
          kind={recording.amount.startsWith('-') ? 'payment' : 'receipt'}
          start={{
            moneyAccountId: accountId,
            date: recording.date,
            amount: recording.amount.replace('-', ''),
            reference: recording.reference,
            statementLineId: recording.id,
          }}
          onClose={() => setRecording(undefined)}
          onDone={(result) => {
            setRecording(undefined);
            refresh(result.status === 'posted' ? t('money.saved', { number: result.number ?? '' }) : t('money.sent'));
          }}
        />
      ) : null}
    </>
  );
}
