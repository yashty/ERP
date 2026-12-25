'use client';
import { createRegistrationSchema, gstinCheckDigitFits, isGstin, type Registration, updateRegistrationSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, SelectField, TextField, useForm } from './form.tsx';
import { Dialog, Done, ErrorNote } from './ui.tsx';

/** The GSTINs of the company. Most have one, and then nothing asks for it. */
export function useGstins() {
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<Registration[]>(can('company.view') || can('items.view') || can('gst.view') ? `${path}/gst-registrations` : null);
  const all = data ?? [];
  return { all, several: all.length > 1, main: all.find((row) => row.isMain), error, reload };
}
export type Gstins = ReturnType<typeof useGstins>;

/** Part of a query, for lists that show one GSTIN. */
export const ofGstin = (id: string | null) => (id ? `&gstRegistrationId=${id}` : '');

/** Which GSTIN something belongs to. The main one is `null`. Shows nothing when there is only one. */
export function GstinField(props: { gstins: Gstins; value: string | null; onPick: (id: string | null) => void; wrong?: boolean; disabled?: boolean }) {
  const t = useTranslations();
  const { gstins, value } = props;
  if (!gstins.several) return null;
  return (
    <SelectField
      name="ownGstin"
      value={value ?? gstins.main?.id ?? null}
      wrong={props.wrong ?? false}
      options={gstins.all
        .filter((row) => row.isActive || row.id === value)
        .map((row) => ({ value: row.id, label: `${row.gstin ?? ''}${row.stateCode ? `, ${t(`states.${row.stateCode}`)}` : ''}` }))}
      onPick={(id) => props.onPick(id === gstins.main?.id ? null : id)}
    />
  );
}

/** Further GSTINs of the same business, on the page with the company's details. */
export function GstinSettings() {
  const t = useTranslations();
  const { can } = useCompany();
  const gstins = useGstins();
  const [editing, setEditing] = useState<Registration | 'new'>();
  const [saved, setSaved] = useState(false);
  const manage = can('company.manage');
  if (!gstins.main?.gstin) return null;
  return (
    <section className="panel stack tight">
      <h2>{t('gstins.title')}</h2>
      <p className="small muted">{t('gstins.help')}</p>
      <Done>{saved ? t('gstins.saved') : undefined}</Done>
      <ul className="list">
        {gstins.all.map((row) => (
          <li key={row.id} className="row between">
            <span>
              <strong className="code">{row.gstin}</strong> {row.stateCode ? t(`states.${row.stateCode}`) : null}{' '}
              {row.isMain ? <span className="tag">{t('gstins.main')}</span> : null}
              {row.isActive ? null : <span className="tag">{t('masters.off')}</span>}
              {row.isMain ? null : <span className="small muted block">{[row.line1, row.line2, row.city, row.pincode].filter(Boolean).join(', ')}</span>}
            </span>
            {manage && !row.isMain ? (
              <button type="button" aria-label={t('masters.edit', { name: row.gstin ?? '' })} onClick={() => setEditing(row)}>
                {t('series.edit')}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {manage ? (
        <div>
          <button type="button" onClick={() => setEditing('new')}>
            {t('gstins.add')}
          </button>
        </div>
      ) : null}
      {editing ? (
        <GstinDialog
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onDone={() => {
            setEditing(undefined);
            setSaved(true);
            gstins.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function GstinDialog({ row, onClose, onDone }: { row: Registration | undefined; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({
    gstin: row?.gstin ?? '',
    line1: row?.line1 ?? null,
    line2: row?.line2 ?? null,
    city: row?.city ?? null,
    pincode: row?.pincode ?? null,
    isActive: row?.isActive ?? true,
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { isActive, ...fields } = values;
    const input = row ? { ...fields, isActive, rowVersion: row.rowVersion } : fields;
    if (!check(row ? updateRegistrationSchema : createRegistrationSchema, input)) return;
    const url = `${path}/gst-registrations`;
    if (await (row ? run('PUT', `${url}/${row.id}`, input) : run('POST', url, input))) onDone();
  };
  return (
    <Dialog title={row ? t('masters.edit', { name: row.gstin ?? '' }) : t('gstins.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField
          name="ownGstin"
          maxLength={15}
          disabled={row?.inUse ?? false}
          value={values.gstin}
          wrong={wrong.has('gstin')}
          note={row?.inUse ? t('gstins.fixed') : isGstin(values.gstin) && !gstinCheckDigitFits(values.gstin) ? t('masters.checkGstin') : undefined}
          onText={(gstin) => set({ gstin: gstin.toUpperCase() })}
        />
        <TextField name="line1" value={values.line1} wrong={wrong.has('line1')} onText={(line1) => set({ line1 })} />
        <TextField name="line2" value={values.line2} wrong={wrong.has('line2')} onText={(line2) => set({ line2 })} />
        <TextField name="city" value={values.city} wrong={wrong.has('city')} onText={(city) => set({ city })} />
        <TextField name="pincode" inputMode="numeric" maxLength={6} value={values.pincode} wrong={wrong.has('pincode')} onText={(pincode) => set({ pincode })} />
        {row ? <CheckField label={t('gstins.active')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
