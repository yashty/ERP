'use client';
import type { ProfitAndLoss } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DownloadButton } from '../../../../components/download.tsx';
import { RangePicker } from '../../../../components/pickers.tsx';
import { Groups, StatementTable, Sum } from '../../../../components/statement.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { presetRange } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

const TRADING: readonly string[] = ['sales', 'cost_of_sales', 'direct_expense'];

export default function ProfitLossPage() {
  const t = useTranslations();
  const { path } = useCompany();
  const [range, setRange] = useState(() => presetRange('thisYear'));
  const query = new URLSearchParams({ ...range });
  const { data, error, reload } = useLoad<ProfitAndLoss>(`${path}/profit-and-loss?${query}`);
  return (
    <>
      <div className="row between">
        <h1>{t('nav.profitLoss')}</h1>
        <DownloadButton path={`${path}/profit-and-loss/export?${query}`} />
      </div>
      <RangePicker value={range} start="thisYear" onChange={setRange} />
      <ErrorNote error={error} onRetry={reload} />
      {data ? (
        <StatementTable now={t('reports.now')} before={t('reports.yearBefore')}>
          <Groups groups={data.groups.filter((group) => TRADING.includes(group.category))} />
          <Sum strong label={t(data.grossProfit.amount.startsWith('-') ? 'reports.grossLoss' : 'reports.grossProfit')} pair={data.grossProfit} />
          <Groups groups={data.groups.filter((group) => !TRADING.includes(group.category))} />
          <Sum strong label={t(data.netProfit.amount.startsWith('-') ? 'reports.netLoss' : 'reports.netProfit')} pair={data.netProfit} />
        </StatementTable>
      ) : error ? null : (
        <Loading />
      )}
    </>
  );
}
