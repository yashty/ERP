'use client';
import { EXPORT_DAYS, type ExportJob, financialYearLabel, financialYearOf, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { type ApiError, download, toApiError } from '../../../../lib/api.ts';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function ExportsPage() {
  const t = useTranslations('exports');
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<ExportJob[]>(`${path}/exports`);
  const { busy, error: refused, run } = useChange();
  const [failed, setFailed] = useState<ApiError>();
  const thisYear = financialYearOf(todayInIndia());
  const [year, setYear] = useState(thisYear);
  const working = data?.some((job) => job.status === 'working') ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(reload, 2000);
    return () => clearInterval(timer);
  }, [working, reload]);
  const make = async (input: object) => {
    if (await run('POST', `${path}/exports`, input)) reload();
  };
  const name = (job: ExportJob) => (job.kind === 'tally' ? t('tallyOf', { year: financialYearLabel(job.year ?? thisYear) }) : t('full'));
  return (
    <>
      <h1>{t('title')}</h1>
      <ErrorNote error={refused ?? failed} />
      {can('accounts.view') ? (
        <section className="panel stack tight">
          <h2>{t('tally')}</h2>
          <p>{t('tallyHelp')}</p>
          <div className="row">
            <select aria-label={t('year')} value={year} onChange={(event) => setYear(Number(event.target.value))}>
              {[0, 1, 2, 3, 4].map((back) => (
                <option key={back} value={thisYear - back}>
                  {financialYearLabel(thisYear - back)}
                </option>
              ))}
            </select>
            <button type="button" className="primary" disabled={busy || working} onClick={() => void make({ kind: 'tally', year })}>
              {t('makeTally')}
            </button>
          </div>
        </section>
      ) : null}
      {can('data.export_all') ? (
        <section className="panel stack tight">
          <h2>{t('full')}</h2>
          <p>{t('fullHelp')}</p>
          <div>
            <button type="button" disabled={busy || working} onClick={() => void make({ kind: 'full' })}>
              {t('makeFull')}
            </button>
          </div>
        </section>
      ) : null}
      <h2>{t('files')}</h2>
      <p className="muted">{t('kept', { days: EXPORT_DAYS })}</p>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.length === 0 ? <p className="muted">{t('none')}</p> : null}
      <ul className="list" aria-live="polite">
        {data?.map((job) => (
          <li key={job.id} className="row between">
            <span>
              {name(job)}
              <span className="small muted block">
                {[job.createdBy, format.moment(job.createdAt), job.size === null ? null : t('size', { kb: Math.max(1, Math.round(job.size / 1024)) })].filter(Boolean).join(', ')}
              </span>
            </span>
            {job.status === 'ready' ? (
              <button
                type="button"
                onClick={() => {
                  setFailed(undefined);
                  download(`${path}/exports/${job.id}/file`).catch((e: unknown) => setFailed(toApiError(e)));
                }}
              >
                {t('download')}
              </button>
            ) : (
              <span className="tag">{t(`status.${job.status}`)}</span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
