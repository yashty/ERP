'use client';
import { type QualityList, qualityResultSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { TextField, useForm } from '../../../../components/form.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

type Check = QualityList[number];

export default function QualityChecksPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [all, setAll] = useState(false);
  const { data, error, reload } = useLoad<QualityList>(`${path}/quality-checks?show=${all ? 'all' : 'open'}`);
  const [open, setOpen] = useState<Check>();
  const [message, setMessage] = useState<string>();
  return (
    <>
      <h1>{t('nav.qualityChecks')}</h1>
      <p className="muted">{t('quality.help')}</p>
      <Done>{message}</Done>
      <label className="row">
        <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
        {t('quality.showAll')}
      </label>
      {!data ? (
        error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />
      ) : (
        <>
          {data.length === 0 ? <p className="muted">{t('quality.empty')}</p> : null}
          <ul className="list">
            {data.map((check) => (
              <li key={check.id} className="row between">
                <span>
                  <strong>{check.item}</strong> {check.batch}
                  <span className="small muted"> {[check.number, check.supplier, format.date(check.date), check.warehouse].filter(Boolean).join(', ')}</span>
                </span>
                <span className="num">
                  {t('quality.waiting', { quantity: check.pending, unit: check.unit })}
                  {check.rejected === '0' ? null : `. ${t('quality.rejected', { quantity: check.rejected, unit: check.unit })}`}
                </span>
                {check.pending !== '0' && can('goods_receipts.post') ? (
                  <button type="button" onClick={() => setOpen(check)}>
                    {t('quality.record')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
      {open ? (
        <ResultDialog
          check={open}
          onClose={() => setOpen(undefined)}
          onDone={() => {
            setOpen(undefined);
            setMessage(t('quality.saved'));
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function ResultDialog({ check: row, onClose, onDone }: { check: Check; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ passed: row.pending, rejected: '', note: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { passed: values.passed, rejected: values.rejected, note: values.note.trim() || null };
    if (!check(qualityResultSchema, input)) return;
    if (await run('POST', `${path}/quality-checks/${row.id}/results`, input)) onDone();
  };
  return (
    <Dialog title={`${row.item} ${row.batch ?? ''}`.trim()} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>{t('quality.waiting', { quantity: row.pending, unit: row.unit })}</p>
        <TextField name="passedQuantity" inputMode="decimal" value={values.passed} wrong={wrong.has('passed')} onText={(passed) => set({ passed })} />
        <TextField name="rejectedQuantity" inputMode="decimal" value={values.rejected} wrong={wrong.has('rejected')} onText={(rejected) => set({ rejected })} />
        <TextField name="faultNote" value={values.note} wrong={wrong.has('note')} onText={(note) => set({ note })} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
