'use client';
import { type SalesSetting, type TaxStatus, updateSalesSettingSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, Field, SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function SalesSettingsPage() {
  const t = useTranslations();
  const { path } = useCompany();
  const setting = useLoad<SalesSetting>(`${path}/sales-settings`);
  const gst = useLoad<TaxStatus>(`${path}/gst`);
  const [saved, setSaved] = useState(false);
  const error = setting.error ?? gst.error;
  return (
    <>
      <h1>{t('nav.salesSettings')}</h1>
      <Done>{saved ? t('sales.settingsSaved') : null}</Done>
      <ErrorNote error={error} onRetry={setting.error ? setting.reload : gst.reload} />
      {setting.data && gst.data ? (
        <SettingForm
          key={setting.data.rowVersion}
          setting={setting.data}
          gst={gst.data}
          onSaved={() => {
            setSaved(true);
            setting.reload();
          }}
        />
      ) : error ? null : (
        <Loading />
      )}
    </>
  );
}

function SettingForm({ setting, gst, onSaved }: { setting: SalesSetting; gst: TaxStatus; onSaved: () => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({
    roundTotal: setting.roundTotal,
    eInvoice: setting.eInvoice,
    overdueDays: setting.overdueDays === null ? '' : String(setting.overdueDays),
    terms: setting.terms ?? '',
    bankDetails: setting.bankDetails ?? '',
    upiId: setting.upiId ?? '',
    hsnDigits: setting.hsnDigits === null ? null : (String(setting.hsnDigits) as '4' | '6'),
  });
  const manage = can('company.manage');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const days = values.overdueDays.trim();
    const input = { ...values, hsnDigits: values.hsnDigits === null ? null : (Number(values.hsnDigits) as 4 | 6), overdueDays: days === '' ? null : /^\d+$/.test(days) ? Number(days) : -1, rowVersion: setting.rowVersion };
    if (!check(updateSalesSettingSchema, input)) return;
    if (await run('PUT', `${path}/sales-settings`, input)) onSaved();
  };
  return (
    <form className="panel stack" noValidate onSubmit={(event) => void submit(event)}>
      <fieldset className="bare" disabled={!manage}>
        <CheckField label={t('sales.roundTotal')} checked={values.roundTotal} onCheck={(roundTotal) => set({ roundTotal })} />
        <TextField name="overdueDays" inputMode="numeric" value={values.overdueDays} wrong={wrong.has('overdueDays')} note={t('sales.overdueHelp')} onText={(overdueDays) => set({ overdueDays })} />
        <TextField name="upiId" value={values.upiId} wrong={wrong.has('upiId')} note={t('sales.upiHelp')} onText={(upiId) => set({ upiId })} />
        {(['bankDetails', 'terms'] as const).map((name) => (
          <Field key={name} name={name} note={t('sales.printed')} wrong={wrong.has(name)}>
            {(control) => <textarea {...control} rows={4} value={values[name]} onChange={(event) => set({ [name]: event.target.value })} />}
          </Field>
        ))}
        <SelectField
          name="hsnDigits"
          value={values.hsnDigits}
          options={(['4', '6'] as const).map((value) => ({ value, label: t('sales.hsnCount', { count: value }) }))}
          empty={t('sales.hsnOff')}
          onEmpty={() => set({ hsnDigits: null })}
          onPick={(hsnDigits) => set({ hsnDigits })}
          note={t('sales.hsnHelp')}
        />
        <CheckField label={t('sales.eInvoice')} checked={values.eInvoice} disabled={gst.eDocuments === 'none'} onCheck={(eInvoice) => set({ eInvoice })} />
        <p className="small muted">{t(`eDocuments.provider.${gst.eDocuments}`)}</p>
      </fieldset>
      <ErrorNote error={error} />
      {manage ? (
        <div>
          <button type="submit" className="primary" disabled={busy}>
            {t('app.save')}
          </button>
        </div>
      ) : null}
    </form>
  );
}
