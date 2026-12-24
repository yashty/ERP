'use client';
import type { Account, LedgerPage as Page, Party } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DownloadButton } from '../../../../components/download.tsx';
import { JournalDialog } from '../../../../components/journal.tsx';
import { AccountOptions, RangePicker } from '../../../../components/pickers.tsx';
import { ShareButtons } from '../../../../components/sales.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { presetRange, rupees, useFormat } from '../../../../lib/format.ts';
import { useLoad, usePages } from '../../../../lib/hooks.ts';

export default function LedgerPage() {
  return (
    <Suspense>
      <Ledger />
    </Suspense>
  );
}

/** The address holds the account or party, so other pages can link here. */
function Ledger() {
  const t = useTranslations();
  const { path, company, can } = useCompany();
  const router = useRouter();
  const search = useSearchParams();
  const accountId = search.get('accountId');
  const partyId = search.get('partyId');
  const accounts = useLoad<Account[]>(`${path}/accounts`);
  const [range, setRange] = useState(() => presetRange('thisYear'));
  const query = new URLSearchParams({ ...range, ...(accountId ? { accountId } : {}), ...(partyId ? { partyId } : {}) });
  return (
    <>
      <div className="row between">
        <h1>{t('nav.ledger')}</h1>
        <div className="row">
        {partyId && can('receipts.view') ? <Statement partyId={partyId} range={range} /> : null}
        {accountId || partyId ? <DownloadButton path={`${path}/ledger/export?${query}`} /> : null}
        </div>
      </div>
      <div className="row">
        {can('accounts.view') ? (
          <select
            aria-label={t('fields.account')}
            value={accountId ?? ''}
            onChange={(event) => router.replace(`/c/${company.id}/ledger?accountId=${event.target.value}`)}
          >
            <option value="">{t('fields.account')}</option>
            <AccountOptions accounts={accounts.data ?? []} />
          </select>
        ) : null}
        <RangePicker value={range} start="thisYear" onChange={setRange} />
      </div>
      {accountId || partyId ? <Entries query={`${path}/ledger?${query}`} from={range.from} to={range.to} /> : <p className="muted">{t('reports.choose')}</p>}
    </>
  );
}

/** Printing and sharing, for customers. */
function Statement({ partyId, range }: { partyId: string; range: { from: string; to: string } }) {
  const { path, can } = useCompany();
  const { data } = useLoad<Party>(`${path}/parties/${partyId}`);
  if (!data?.isCustomer) return null;
  return <ShareButtons resource="parties" statement={range} mayShare={can('receipts.create')} document={{ id: partyId, number: null, phone: data.phone }} />;
}

function Entries({ query, from, to }: { query: string; from: string; to: string }) {
  const t = useTranslations();
  const format = useFormat();
  const head = useLoad<Page>(query);
  const list = usePages<Page['items'][number]>(query);
  const [open, setOpen] = useState<string>();
  if (list.error) return <ErrorNote error={list.error} onRetry={list.reload} />;
  if (!list.items || !head.data) return <Loading />;
  const total = (label: string, date: string, balance: string) => (
    <tr>
      <td data-label={t('fields.date')}>{format.date(date)}</td>
      <td className="grow">
        <strong>{label}</strong>
      </td>
      <td className="wide-only" />
      <td className="wide-only" />
      <td className="num" data-label={t('reports.balance')}>
        <strong>{format.balance(balance)}</strong>
      </td>
    </tr>
  );
  return (
    <>
      <h2>{head.data.title}</h2>
      <div className="scroll">
        <table className="cards">
          <thead>
            <tr>
              <th>{t('fields.date')}</th>
              <th>{t('reports.entry')}</th>
              <th className="num">{t('reports.debit')}</th>
              <th className="num">{t('reports.credit')}</th>
              <th className="num">{t('reports.balance')}</th>
            </tr>
          </thead>
          <tbody>
            {total(t('reports.opening'), from, head.data.opening)}
            {list.items.map((row, index) => (
              <tr key={index}>
                <td data-label={t('fields.date')}>{format.date(row.date)}</td>
                <td>
                  <span>
                    <button type="button" className="link" onClick={() => setOpen(row.journalId)}>
                      {t(`journals.sources.${row.source}`)} {row.number}
                    </button>
                    <span className="small muted block">{[row.against, row.narration].filter(Boolean).join('. ')}</span>
                  </span>
                </td>
                <td className="num" data-label={t('reports.debit')}>
                  {row.debit === '0.00' ? '–' : rupees(row.debit)}
                </td>
                <td className="num" data-label={t('reports.credit')}>
                  {row.credit === '0.00' ? '–' : rupees(row.credit)}
                </td>
                <td className="num" data-label={t('reports.balance')}>
                  {format.balance(row.balance)}
                </td>
              </tr>
            ))}
            {list.more ? null : total(t('reports.closing'), to, head.data.closing)}
          </tbody>
        </table>
      </div>
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {open ? (
        <JournalDialog
          id={open}
          onClose={() => setOpen(undefined)}
          onChanged={() => {
            setOpen(undefined);
            head.reload();
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}
