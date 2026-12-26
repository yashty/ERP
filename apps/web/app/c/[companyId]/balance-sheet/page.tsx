'use client';
import { type BalanceSheet, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DownloadButton } from '../../../../components/download.tsx';
import { Groups, StatementTable, Sum } from '../../../../components/statement.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

export default function BalanceSheetPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const [asOf, setAsOf] = useState(todayInIndia);
  const { data, error, reload } = useLoad<BalanceSheet>(`${path}/balance-sheet?asOf=${asOf}`);
  return (
    <>
      <div className="row between">
        <h1>{t('nav.balanceSheet')}</h1>
        <DownloadButton path={`${path}/balance-sheet/export?asOf=${asOf}`} />
      </div>
      <label className="row">
        {t('reports.asOf')}
        <input type="date" value={asOf} onChange={(event) => event.target.value && setAsOf(event.target.value)} />
      </label>
      <ErrorNote error={error} onRetry={reload} />
      {data ? (
        <StatementTable now={format.date(asOf)} before={format.date(data.previousAsOf)}>
          <Groups groups={data.assets} />
          <Sum strong label={t('reports.totalAssets')} pair={data.totalAssets} />
          <Groups groups={data.liabilities} />
          <Sum label={t('reports.profitThisYear')} pair={data.profit} />
          <Sum strong label={t('reports.totalLiabilities')} pair={data.totalLiabilities} />
        </StatementTable>
      ) : error ? null : (
        <Loading />
      )}
    </>
  );
}
