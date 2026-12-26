'use client';
import { GST_PARTS, type GstMonth, type GstPart, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument } from '../../../../components/documents.tsx';
import { DownloadButton } from '../../../../components/download.tsx';
import { GstinField, ofGstin, useGstins } from '../../../../components/gstins.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

type Amounts = Record<GstPart, string> & { taxable?: string };

function lastMonth(): string {
  const now = new Date(`${todayInIndia().slice(0, 7)}-01T00:00:00Z`);
  now.setUTCDate(0);
  return now.toISOString().slice(0, 7);
}

export default function GstMonthPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const [month, setMonth] = useState(lastMonth);
  const gstins = useGstins();
  const [registration, setRegistration] = useState<string | null>(null);
  const query = `month=${month}${ofGstin(registration)}`;
  const { data, error, reload } = useLoad<GstMonth>(`${path}/gst-month?${query}`);
  return (
    <>
      <div className="row between">
        <h1>{t('nav.gstMonth')}</h1>
        <DownloadButton path={`${path}/gst-month/export?${query}`} />
      </div>
      <label className="row">
        {t('gst.month')}
        <input type="month" max={todayInIndia().slice(0, 7)} value={month} onChange={(event) => event.target.value && setMonth(event.target.value)} />
      </label>
      <GstinField gstins={gstins} value={registration} onPick={setRegistration} />
      <p className="muted">{t('gst.monthHelp')}</p>
      <ErrorNote error={error} onRetry={reload} />
      {data ? <Month key={query} data={data} registration={registration} title={format.month(`${month}-01`)} onChanged={reload} /> : error ? null : <Loading />}
    </>
  );
}

function Month({ data, registration, title, onChanged }: { data: GstMonth; registration: string | null; title: string; onChanged: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const [message, setMessage] = useState<string>();
  const state = (code: string | null) => (code ? t(`states.${code}` as 'states.27') : '–');
  const amounts = (row: Amounts) => [row.taxable ?? null, ...GST_PARTS.map((part) => row[part])].map((v) => (v === null ? '' : rupees(v)));
  const heads = [t('gst.taxable'), ...GST_PARTS.map((part) => t(`gst.parts.${part}`))];
  const { setoff } = data;
  const over = data.month < todayInIndia().slice(0, 7);
  return (
    <>
      <h2>{title}</h2>
      <Done>{message}</Done>
      <Table
        heads={['', ...heads]}
        rows={[
          [t('gst.outward'), ...amounts(data.outward)],
          [t('gst.accepted'), ...amounts(data.accepted)],
          [t('gst.waiting'), ...amounts(data.waiting)],
          [t('gst.givenBack'), '', ...GST_PARTS.map((part) => rupees(data.givenBack[part]))],
        ]}
      />
      {data.reverseCharge === '0.00' ? null : <p>{t('gst.reverseCharge', { amount: rupees(data.reverseCharge) })}</p>}

      <section className="panel stack">
        <h2>{t('gst.setoff')}</h2>
        <p className="small muted">{t('gst.setoffHelp')}</p>
        <Table
          heads={['', ...GST_PARTS.map((part) => t(`gst.parts.${part}`))]}
          rows={(['owed', 'credit', 'toPay'] as const).map((key) => [t(`gst.steps.${key}`), ...GST_PARTS.map((part) => rupees(setoff[key][part]))])}
        />
        <ErrorNote error={error} />
        {setoff.done ? (
          <>
            <p>{t('gst.setoffDone')}</p>
            {can('gst.manage') ? (
              <CancelDocument
                path={`gst-setoffs/${setoff.done.id}`}
                number={title}
                from={`${data.month}-01`}
                onDone={(text) => {
                  setMessage(text);
                  onChanged();
                }}
              />
            ) : null}
          </>
        ) : !over ? (
          <p className="muted">{t('gst.notOver')}</p>
        ) : can('gst.manage') ? (
          <div>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() =>
                void run('POST', `${path}/gst-setoffs`, { month: data.month, gstRegistrationId: registration }).then((done) => {
                  if (!done) return;
                  setMessage(t('gst.setoffDone'));
                  onChanged();
                })
              }
            >
              {t('gst.postSetoff')}
            </button>
          </div>
        ) : null}
      </section>

      <h2>{t('gst.registered')}</h2>
      <Table
        heads={[t('money.number'), t('fields.date'), t('money.who'), 'GSTIN', t('gst.place'), '%', ...heads, t('dues.total')]}
        text={5}
        rows={data.registered.map((row) => [row.number, format.date(row.date), row.name, row.gstin ?? '–', state(row.place), row.rate, ...amounts(row), rupees(row.total)])}
      />
      <h2>{t('gst.unregistered')}</h2>
      <Table heads={[t('gst.place'), '%', ...heads]} rows={data.unregistered.map((row) => [state(row.place), row.rate, ...amounts(row)])} />
      <h2>{t('gst.hsn')}</h2>
      <Table
        heads={['HSN', t('gst.buyers'), t('fields.unit'), '%', t('fields.quantity'), ...heads]}
        text={3}
        rows={data.hsn.map((row) => [row.hsn ?? '–', t(row.registered ? 'gst.registeredShort' : 'gst.unregisteredShort'), row.unit, row.rate, row.quantity, ...amounts(row)])}
      />
      {data.untaxed.length > 0 ? (
        <>
          <h2>{t('gst.untaxed')}</h2>
          <Table heads={['', t('gst.taxable')]} rows={data.untaxed.map((row) => [t(`gst.treatments.${row.treatment}`), rupees(row.taxable)])} />
        </>
      ) : null}
      <h2>{t('gst.numbers')}</h2>
      <Table
        heads={['', t('fields.from'), t('fields.to'), t('gst.count'), t('gst.cancelledCount')]}
        text={3}
        rows={data.numbers.map((row) => [t(row.kind === 'self_invoice' ? 'series.types.self_invoice' : `journals.sources.${row.kind as 'sales_invoice'}`), row.from, row.to, String(row.count), String(row.cancelled)])}
      />
    </>
  );
}

/** Plain rows. The first `text` columns are words, the others numbers. */
function Table({ heads, rows, text = 1 }: { heads: string[]; rows: ReactNode[][]; text?: number }) {
  const t = useTranslations('gst');
  if (rows.length === 0) return <p className="muted">{t('nothing')}</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {heads.map((head, index) => (
              <th key={index} className={index < text ? undefined : 'num'}>
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, line) => (
            <tr key={line}>
              {row.map((cell, index) => (
                <td key={index} className={index >= text ? 'num' : index < 2 && text > 1 ? 'code' : undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
