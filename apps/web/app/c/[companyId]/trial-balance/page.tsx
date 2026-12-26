'use client';
import { ACCOUNT_CATEGORIES, type TrialBalance } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Fragment, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DownloadButton } from '../../../../components/download.tsx';
import { RangePicker } from '../../../../components/pickers.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { presetRange, rupees, useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

export default function TrialBalancePage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, company } = useCompany();
  const [range, setRange] = useState(() => presetRange('thisYear'));
  const query = new URLSearchParams({ ...range });
  const { data, error, reload } = useLoad<TrialBalance>(`${path}/trial-balance?${query}`);
  return (
    <>
      <div className="row between">
        <h1>{t('nav.trialBalance')}</h1>
        <DownloadButton path={`${path}/trial-balance/export?${query}`} />
      </div>
      <RangePicker value={range} start="thisYear" onChange={setRange} />
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.rows.length === 0 ? <p className="muted">{t('journals.empty')}</p> : null}
      {data?.rows.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('fields.account')}</th>
                <th className="num">{t('reports.opening')}</th>
                <th className="num">{t('reports.debit')}</th>
                <th className="num">{t('reports.credit')}</th>
                <th className="num">{t('reports.closing')}</th>
              </tr>
            </thead>
            <tbody>
              {ACCOUNT_CATEGORIES.map((category) => {
                const rows = data.rows.filter((row) => row.category === category);
                return rows.length === 0 ? null : (
                  <Fragment key={category}>
                    <tr>
                      <th colSpan={5}>{t(`chart.categories.${category}`)}</th>
                    </tr>
                    {rows.map((row) => (
                      <tr key={row.accountId}>
                        <td>
                          <Link href={`/c/${company.id}/ledger?accountId=${row.accountId}`}>{row.account}</Link>
                        </td>
                        <td className="num" data-label={t('reports.opening')}>
                          {format.balance(row.opening)}
                        </td>
                        <td className="num" data-label={t('reports.debit')}>
                          {rupees(row.debit)}
                        </td>
                        <td className="num" data-label={t('reports.credit')}>
                          {rupees(row.credit)}
                        </td>
                        <td className="num" data-label={t('reports.closing')}>
                          {format.balance(row.closing)}
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
              <tr>
                <td>
                  <strong>{t('journals.total')}</strong>
                </td>
                <td className="num" colSpan={4}>
                  <strong>
                    {t('reports.dr', { amount: rupees(data.totalDebit) })} = {t('reports.cr', { amount: rupees(data.totalCredit) })}
                  </strong>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
