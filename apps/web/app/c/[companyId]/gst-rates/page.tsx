'use client';
import { type ItemRateRow, setItemRatesSchema, TAX_TREATMENTS, type TaxStatus, type TaxTreatment, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad, usePages } from '../../../../lib/hooks.ts';

export default function GstRatesPage() {
  return (
    <Suspense>
      <Rates />
    </Suspense>
  );
}

function Rates() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const status = useLoad<TaxStatus>(`${path}/gst`);
  const [q, setQ] = useState(useSearchParams().get('q') ?? '');
  const [missing, setMissing] = useState(false);
  const list = usePages<ItemRateRow>(`${path}/gst-rates?${new URLSearchParams({ q, show: missing ? 'missing' : 'all' })}`);
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<string>();
  const rules = status.data?.ruleSet;
  const mayEdit = Boolean(rules) && (can('items.manage') || can('gst.manage'));
  const words = (rate: ItemRateRow['rate']) =>
    !rate
      ? null
      : rate.treatment !== 'taxable'
        ? t(`gst.treatments.${rate.treatment}`)
        : Number(rate.cessRate) > 0
          ? t('gst.withCess', { rate: rate.gstRate, cess: rate.cessRate })
          : `${rate.gstRate}%`;
  const pick = (row: ItemRateRow, on: boolean) =>
    setPicked((all) => new Map(on ? [...all, [row.itemId, row.name]] : [...all].filter(([id]) => id !== row.itemId)));
  return (
    <>
      <h1>{t('nav.gstRates')}</h1>
      <Done>{message}</Done>
      <ErrorNote error={status.error} onRetry={status.reload} />
      {status.data ? <RulesNote status={status.data} /> : null}
      <div className="row">
        <input type="search" aria-label={t('masters.search')} placeholder={t('masters.search')} value={q} onChange={(event) => setQ(event.target.value)} />
        <CheckField label={t('gst.onlyMissing', { count: status.data?.itemsWithoutRate ?? 0 })} checked={missing} onCheck={setMissing} />
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.items && !list.error ? <Loading /> : null}
      {list.items?.length === 0 ? <p className="muted">{t(missing && !q ? 'gst.allSet' : 'masters.none')}</p> : null}
      {list.items?.length ? (
        <>
          {mayEdit ? (
            <CheckField
              label={t('gst.pickAll')}
              checked={list.items.every((row) => picked.has(row.itemId))}
              onCheck={(on) => setPicked(on ? new Map([...picked, ...(list.items ?? []).map((row) => [row.itemId, row.name] as const)]) : new Map())}
            />
          ) : null}
          <ul className="list">
            {list.items.map((row) => (
              <li key={row.itemId} className="row between">
                {mayEdit ? <CheckField label={row.name} checked={picked.has(row.itemId)} onCheck={(on) => pick(row, on)} /> : <strong>{row.name}</strong>}
                <span className="small">
                  {row.hsnCode ? `HSN ${row.hsnCode}. ` : null}
                  {words(row.rate) ?? <span className="hint-error">{t('gst.noRate')}</span>}
                  {row.next ? ` ${t('gst.later', { rate: words(row.next) ?? '', date: format.date(row.next.from) })}` : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {picked.size > 0 ? (
        <div className="bar row between">
          <span>{t('gst.picked', { count: picked.size })}</span>
          <button type="button" className="primary" onClick={() => setAsking(true)}>
            {t('gst.setRate')}
          </button>
        </div>
      ) : null}
      {asking && status.data ? (
        <RateDialog
          itemIds={[...picked.keys()]}
          status={status.data}
          onClose={() => setAsking(false)}
          onDone={() => {
            setMessage(t('gst.rateSaved', { count: picked.size }));
            setPicked(new Map());
            setAsking(false);
            list.reload();
            status.reload();
          }}
        />
      ) : null}
    </>
  );
}

/** Which rules are in use, who confirmed them, or that there are none. */
function RulesNote({ status }: { status: TaxStatus }) {
  const t = useTranslations('gst');
  const format = useFormat();
  if (!status.ruleSet) return <div className="note error">{t('noRules')}</div>;
  const { code, confirmedBy, confirmedOn, fictional } = status.ruleSet;
  if (fictional) return <div className="note error">{t('fictional')}</div>;
  return <p className="small muted">{t('rules', { code, name: confirmedBy, date: format.date(confirmedOn) })}</p>;
}

function RateDialog({ itemIds, status, onClose, onDone }: { itemIds: string[]; status: TaxStatus; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm<{ treatment: TaxTreatment; gstRate: string | null; cessRate: string; from: string }>({
    treatment: 'taxable',
    gstRate: null,
    cessRate: '',
    from: `${todayInIndia().slice(0, 8)}01`,
  });
  const taxable = values.treatment === 'taxable';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { itemIds, from: values.from, treatment: values.treatment, gstRate: taxable ? values.gstRate : '0', cessRate: taxable ? values.cessRate || '0' : '0' };
    if (!check(setItemRatesSchema, input)) return;
    if (await run('PUT', `${path}/gst-rates`, input)) onDone();
  };
  return (
    <Dialog title={t('gst.setRate')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>{t('gst.picked', { count: itemIds.length })}</p>
        <SelectField name="treatment" value={values.treatment} options={TAX_TREATMENTS.map((value) => ({ value, label: t(`gst.treatments.${value}`) }))} onPick={(treatment) => set({ treatment })} />
        {taxable ? (
          <>
            <SelectField name="gstRate" value={values.gstRate} wrong={wrong.has('gstRate')} options={status.rates.map((rate) => ({ value: rate, label: `${rate}%` }))} onPick={(gstRate) => set({ gstRate })} />
            <TextField name="cessRate" inputMode="decimal" value={values.cessRate} wrong={wrong.has('cessRate')} onText={(cessRate) => set({ cessRate })} />
          </>
        ) : null}
        <TextField name="from" type="date" value={values.from} wrong={wrong.has('from')} note={t('gst.fromHelp')} onText={(from) => set({ from })} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
