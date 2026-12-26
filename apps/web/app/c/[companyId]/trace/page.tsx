'use client';
import type { Trace } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type ReactNode, Suspense } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DownloadButton } from '../../../../components/download.tsx';
import { useOpenRecord } from '../../../../components/master-list.tsx';
import { BatchFinder } from '../../../../components/production.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

export default function TracePage() {
  return (
    <Suspense>
      <Finder />
    </Suspense>
  );
}

function Finder() {
  const t = useTranslations();
  const { path } = useCompany();
  const { open, show } = useOpenRecord();
  const { data, error, reload } = useLoad<Trace>(open ? `${path}/trace/batches/${open}` : null);
  return (
    <>
      <h1>{t('nav.trace')}</h1>
      <p className="muted">{t('trace.help')}</p>
      <div>
        <BatchFinder onPick={show} />
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {open && !data && !error ? <Loading /> : null}
      {open && data ? <Result key={open} trace={data} onOpen={show} /> : null}
    </>
  );
}

type Goods = Trace['madeFrom'][number];
function Result({ trace, onOpen }: { trace: Trace; onOpen: (id: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const { batch, customers, suppliers } = trace;
  const batchCell = (row: Pick<Goods, 'batchId' | 'number'>) =>
    row.batchId && row.batchId !== batch.batchId ? (
      <button type="button" className="link code" onClick={() => row.batchId && onOpen(row.batchId)}>
        {row.number}
      </button>
    ) : (
      (row.number ?? <span className="small muted">{t('trace.noBatch')}</span>)
    );
  const table = <T extends Goods>(title: string, rows: T[], none: string, more: { label: string; cell: (row: T) => ReactNode }[], first?: { label: string; cell: (row: T) => ReactNode }) => (
    <section className="stack tight">
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p className="muted">{none}</p>
      ) : (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                {first ? <th>{first.label}</th> : null}
                <th>{t('documents.item')}</th>
                <th>{t('fields.batch')}</th>
                <th className="num">{t('fields.quantity')}</th>
                {more.map(({ label }) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.itemId}${row.batchId}${index}`}>
                  {first ? <td>{first.cell(row)}</td> : null}
                  <td data-label={first ? t('documents.item') : undefined}>{row.item}</td>
                  <td data-label={t('fields.batch')}>{batchCell(row)}</td>
                  <td data-label={t('fields.quantity')} className="num">
                    {row.quantity} {row.unit}
                  </td>
                  {more.map(({ label, cell }) => (
                    <td key={label} data-label={label}>
                      {cell(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
  const parties = (title: string, rows: NonNullable<Trace['customers']>, none: string) =>
    table(
      title,
      rows,
      none,
      [
        { label: t('trace.returned'), cell: (row) => (row.returned === '0' ? '–' : `${row.returned} ${row.unit}`) },
        { label: t('trace.documents'), cell: (row) => row.documents.map((d) => `${d.number ?? ''}, ${format.date(d.date)}`).join('; ') },
      ],
      {
        label: t('fields.name'),
        cell: (row) => (
          <>
            <strong>{row.name}</strong> {row.phone ? <a href={`tel:${row.phone}`}>{row.phone}</a> : null}
          </>
        ),
      },
    );
  return (
    <div className="stack">
      <div className="row between">
        <h2>
          {batch.item}, {batch.number}
        </h2>
        <DownloadButton path={`${path}/trace/batches/${batch.batchId}/export`} />
      </div>
      {batch.expiryDate ? <p>{t('documents.expires', { date: format.date(batch.expiryDate) })}</p> : null}
      {customers ? parties(t('trace.customers'), customers, t('trace.noCustomers')) : <p className="note">{t('trace.hiddenCustomers')}</p>}
      {table(t('trace.inStock'), trace.inStock, t('trace.noStock'), [{ label: t('fields.warehouse'), cell: (row) => row.warehouse }])}
      {table(t('trace.wentInto'), trace.wentInto, t('trace.wentNowhere'), [])}
      {table(t('trace.madeFrom'), trace.madeFrom, t('trace.notMade'), [])}
      {suppliers ? parties(t('trace.suppliers'), suppliers, t('trace.noSuppliers')) : null}
      <p className="small muted">{t('trace.note')}</p>
    </div>
  );
}
