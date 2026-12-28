'use client';
import {
  DOCUMENT_TYPES,
  type DocumentType,
  financialYearOf,
  formatDocumentNumber,
  GSTIN_SERIES,
  type NumberSeries,
  SERIES_PREFIX_PATTERN,
  seriesFits,
  todayInIndia,
} from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { type Gstins, GstinField, useGstins } from '../../../../components/gstins.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function SeriesPage() {
  const t = useTranslations('series');
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<NumberSeries[]>(`${path}/number-series`);
  const [editing, setEditing] = useState<NumberSeries | 'new'>();
  const [saved, setSaved] = useState(false);
  const manage = can('series.manage');
  const gstins = useGstins();
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const order = (series: NumberSeries) => DOCUMENT_TYPES.indexOf(series.documentType);
  return (
    <>
      <div className="row between">
        <h1>{t('title')}</h1>
        {manage ? (
          <button type="button" className="primary" onClick={() => setEditing('new')}>
            <Plus aria-hidden className="size-4" />
            {t('add')}
          </button>
        ) : null}
      </div>
      <p>{t('help')}</p>
      <Done>{saved ? t('saved') : undefined}</Done>
      <div className="scroll">
        <table className="cards">
          <thead>
            <tr>
              <th>{t('document')}</th>
              <th>{t('next')}</th>
              <th />
              {manage ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {data
              .toSorted((a, b) => order(a) - order(b))
              .map((series) => (
                <tr key={series.id}>
                  <td>
                    {t(`types.${series.documentType}`)}
                    {series.gstRegistrationId ? (
                      <span className="small muted block">{gstins.all.find((row) => row.id === series.gstRegistrationId)?.gstin}</span>
                    ) : null}
                  </td>
                  <td data-label={t('next')} className="code">
                    {series.nextNumber}
                  </td>
                  <td>
                    {series.isDefault ? <span className="tag">{t('default')}</span> : null}
                    {series.isActive ? null : <span className="tag">{t('inactive')}</span>}
                  </td>
                  {manage ? (
                    <td>
                      <button
                        type="button"
                        aria-label={t('editTitle', { prefix: series.prefix })}
                        onClick={() => setEditing(series)}
                      >
                        {t('edit')}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {editing ? (
        <SeriesDialog
          gstins={gstins}
          series={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onDone={() => {
            setEditing(undefined);
            setSaved(true);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function SeriesDialog(props: {
  series: NumberSeries | undefined;
  gstins: Gstins;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const { series } = props;
  const { busy, error, run } = useChange();
  const [documentType, setDocumentType] = useState<DocumentType>(series?.documentType ?? 'sales_invoice');
  const [registration, setRegistration] = useState(series?.gstRegistrationId ?? null);
  const ofOne = documentType in GSTIN_SERIES;
  const [prefix, setPrefix] = useState(series?.prefix ?? '');
  const [padWidth, setPadWidth] = useState(series?.padWidth ?? 4);
  const [isDefault, setDefault] = useState(series?.isDefault ?? false);
  const [isActive, setActive] = useState(series?.isActive ?? true);

  const problem =
    prefix === ''
      ? undefined
      : !SERIES_PREFIX_PATTERN.test(prefix)
        ? t('series.badPrefix')
        : !seriesFits({ prefix, padWidth })
          ? t('series.tooLong')
          : undefined;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const common = { prefix, padWidth, isDefault };
    const ok = series
      ? await run('PUT', `${path}/number-series/${series.id}`, {
          ...common,
          isActive,
          rowVersion: series.rowVersion,
        })
      : await run('POST', `${path}/number-series`, { ...common, documentType, gstRegistrationId: ofOne ? registration : null });
    if (ok) props.onDone();
  };

  return (
    <Dialog
      title={series ? t('series.editTitle', { prefix: series.prefix }) : t('series.add')}
      onClose={props.onClose}
    >
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <label className="field">
          {t('series.document')}
          <select
            disabled={series !== undefined}
            value={documentType}
            onChange={(event) => setDocumentType(event.target.value as DocumentType)}
          >
            {DOCUMENT_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`series.types.${type}`)}
              </option>
            ))}
          </select>
        </label>
        {ofOne && !series ? <GstinField gstins={props.gstins} value={registration} onPick={setRegistration} /> : null}
        {series?.inUse ? <p className="muted">{t('series.locked')}</p> : null}
        <label className="field">
          {t('series.prefix')}
          <input
            required
            maxLength={8}
            disabled={series?.inUse}
            value={prefix}
            aria-invalid={problem !== undefined}
            aria-describedby="number-preview"
            onChange={(event) => setPrefix(event.target.value.toUpperCase())}
          />
        </label>
        <label className="field">
          {t('series.digits')}
          <select
            disabled={series?.inUse}
            value={padWidth}
            onChange={(event) => setPadWidth(Number(event.target.value))}
          >
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <p id="number-preview" className={problem ? 'hint-error' : 'muted'} aria-live="polite">
          {problem ??
            (prefix
              ? t('series.preview', {
                  number: formatDocumentNumber({ prefix, padWidth }, financialYearOf(todayInIndia()), 1),
                })
              : '')}
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={isDefault}
            disabled={series?.isDefault}
            onChange={(event) => setDefault(event.target.checked)}
          />
          {t('series.makeDefault')}
        </label>
        {series ? (
          <label className="check">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(event) => setActive(event.target.checked)}
            />
            {t('series.active')}
          </label>
        ) : null}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || problem !== undefined}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
