'use client';
import { type ReportKey, type ReportList, type ReportResult, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DownloadButton } from '../../../../components/download.tsx';
import { RangePicker } from '../../../../components/pickers.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { presetRange, rupees, useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

export default function ReportsPage() {
  return (
    <Suspense>
      <Reports />
    </Suspense>
  );
}

/** The address names the report, so it can be kept as a bookmark. */
function Reports() {
  const t = useTranslations('library');
  const { path, company } = useCompany();
  const asked = useSearchParams().get('report');
  const { data, error, reload } = useLoad<ReportList>(`${path}/reports`);
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  const report = data.find(({ key }) => key === asked);
  if (report) return <Report key={report.key} report={report.key} dates={report.dates} all={data} />;
  return (
    <>
      <h1>{t('title')}</h1>
      {data.length === 0 ? <p className="muted">{t('none')}</p> : null}
      <ul className="list">
        {data.map(({ key }) => (
          <li key={key}>
            <Link href={`/c/${company.id}/reports?report=${key}`}>{t(`names.${key}`)}</Link>
            <div className="small muted">{t(`about.${key}`)}</div>
          </li>
        ))}
      </ul>
    </>
  );
}

function Report({ report, dates, all }: { report: ReportKey; dates: ReportList[number]['dates']; all: ReportList }) {
  const t = useTranslations();
  const router = useRouter();
  const { path, company } = useCompany();
  const [range, setRange] = useState(() => presetRange('thisMonth'));
  const [day, setDay] = useState(todayInIndia);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const chosen: Record<string, string> = dates === 'range' ? { ...range } : dates === 'day' ? { to: day } : {};
  const query = new URLSearchParams({ ...chosen, q });
  const { data, error, reload } = useLoad<ReportResult>(`${path}/reports/${report}?${query}`);
  return (
    <>
      <div className="row between">
        <h1>{t(`library.names.${report}`)}</h1>
        <DownloadButton path={`${path}/reports/${report}/export?${query}`} />
      </div>
      <p className="muted">{t(`library.about.${report}`)}</p>
      <div className="row">
        <select
          aria-label={t('library.choose')}
          value={report}
          onChange={(event) => router.push(`/c/${company.id}/reports?report=${event.target.value}`)}
        >
          {all.map(({ key }) => (
            <option key={key} value={key}>
              {t(`library.names.${key}`)}
            </option>
          ))}
        </select>
        {dates === 'range' ? <RangePicker value={range} start="thisMonth" onChange={setRange} /> : null}
        {dates === 'day' ? (
          <input type="date" aria-label={t('fields.date')} value={day} onChange={(event) => event.target.value && setDay(event.target.value)} />
        ) : null}
        <input type="search" aria-label={t('masters.search')} placeholder={t('masters.search')} value={text} onChange={(event) => setText(event.target.value)} />
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.count === 0 ? <p className="muted">{t('library.empty')}</p> : null}
      {data && data.count > data.rows.length ? <p>{t('library.part', { shown: data.rows.length, count: data.count })}</p> : null}
      {data && data.count > 0 ? <Result result={data} /> : null}
    </>
  );
}

function Result({ result: { columns, rows, totals } }: { result: ReportResult }) {
  const t = useTranslations();
  const format = useFormat();
  const { company } = useCompany();
  const isNumber = (kind: ReportResult['columns'][number]['kind']) => !['text', 'date', 'month'].includes(kind);
  const show = (index: number, value: string | null) => {
    const column = columns[index];
    if (value === null || !column) return '–';
    if (column.key === 'mode') return t(`money.modes.${value as 'cash'}`);
    switch (column.kind) {
      case 'date':
        return format.date(value);
      case 'month':
        return format.month(value);
      case 'money':
        return rupees(value);
      case 'percent':
        return `${value}%`;
      default:
        return value;
    }
  };
  // The first name or number in a row leads to the document.
  const lead = Math.max(0, columns.findIndex((column) => column.kind === 'text'));
  return (
    <div className="scroll">
      <table className="cards">
        <thead>
          <tr>
            {columns.map(({ key, kind }) => (
              <th key={key} className={isNumber(kind) ? 'num' : undefined}>
                {t(`library.columns.${key}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, at) => (
            <tr key={at}>
              {columns.map(({ key, kind }, index) => (
                <td key={key} className={isNumber(kind) ? 'num' : kind === 'date' ? 'code' : undefined} data-label={t(`library.columns.${key}`)}>
                  {index === lead && row.open ? (
                    <Link href={`/c/${company.id}/${row.open.page}?open=${row.open.id}`}>{show(index, row.cells[index] ?? null)}</Link>
                  ) : (
                    show(index, row.cells[index] ?? null)
                  )}
                </td>
              ))}
            </tr>
          ))}
          {totals.some((total) => total !== null) ? (
            <tr>
              {columns.map(({ key, kind }, index) => (
                <td key={key} className={isNumber(kind) ? 'num' : undefined} data-label={totals[index] ? t(`library.columns.${key}`) : undefined}>
                  {index === 0 || totals[index] ? <strong>{index === 0 ? t('journals.total') : show(index, totals[index] ?? null)}</strong> : null}
                </td>
              ))}
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
