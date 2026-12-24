'use client';
import {
  type CompanyDetails,
  companyNameSchema,
  GST_SCHEMES,
  gstinCheckDigitFits,
  isGstin,
  type StockSetting,
  stateOfGstin,
  updateCompanyDetailsSchema,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, SelectField, StateField, TextField, useForm } from '../../../../components/form.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function CompanyPage() {
  const t = useTranslations('setup');
  const { path } = useCompany();
  const { data, error, reload } = useLoad<CompanyDetails>(`${path}/details`);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <h1>{t('company')}</h1>
      <NameForm />
      <p>{t('companyHelp')}</p>
      <Done>{saved ? t('saved') : undefined}</Done>
      {data ? (
        <DetailsForm
          key={data.rowVersion}
          details={data}
          onDone={() => {
            setSaved(true);
            reload();
          }}
        />
      ) : error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : (
        <Loading />
      )}
      <StockSettings />
    </>
  );
}

function StockSettings() {
  const t = useTranslations('stock');
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<StockSetting>(`${path}/stock-settings`);
  const { busy, error: failed, run } = useChange();
  if (error?.code === 'forbidden') return null;
  return (
    <section className="panel stack tight">
      <h2>{t('settings')}</h2>
      <CheckField
        label={t('allowNegative')}
        checked={data?.allowNegativeStock ?? false}
        disabled={!data || busy || !can('company.manage')}
        onCheck={(allowNegativeStock) => {
          if (data) void run('PUT', `${path}/stock-settings`, { allowNegativeStock, rowVersion: data.rowVersion }).then(reload);
        }}
      />
      <p className="small muted">{t('allowNegativeHelp')}</p>
      <ErrorNote error={error ?? failed} onRetry={reload} />
    </section>
  );
}

function NameForm() {
  const t = useTranslations();
  const { path, company, can } = useCompany();
  const { busy, error, run } = useChange();
  const [name, setName] = useState(company.name);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // The header shows this name, so load the page again.
    if (await run('PUT', path, { name, rowVersion: company.rowVersion })) window.location.reload();
  };
  return (
    <form className="panel stack" onSubmit={(event) => void submit(event)}>
      <label className="field">
        {t('setup.displayName')}
        <input disabled={!can('company.manage')} value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <ErrorNote error={error} />
      {can('company.manage') && name !== company.name ? (
        <button type="submit" disabled={busy || !companyNameSchema.safeParse(name).success}>
          {t('app.save')}
        </button>
      ) : null}
    </form>
  );
}

function DetailsForm({ details, onDone }: { details: CompanyDetails; onDone: () => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const form = useForm(details);
  const { values, set, wrong } = form;
  const manage = can('company.manage');
  const registered = values.gstScheme === 'regular' || values.gstScheme === 'composition';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { legalName, gstScheme, phone, email, line1, line2, city, stateCode, pincode, rowVersion } = values;
    const input = { legalName, gstScheme, phone, email, line1, line2, city, stateCode, pincode, rowVersion, gstin: registered ? values.gstin : null };
    if (form.check(updateCompanyDetailsSchema, input) && (await run('PUT', `${path}/details`, input))) onDone();
  };
  return (
    <form className="panel stack" noValidate onSubmit={(event) => void submit(event)}>
      <fieldset className="bare" disabled={!manage}>
        <div className="grid2">
          <TextField span name="legalName" value={values.legalName} wrong={wrong.has('legalName')} onText={(legalName) => set({ legalName })} />
          <SelectField
            name="gstScheme"
            value={values.gstScheme}
            wrong={wrong.has('gstScheme')}
            options={GST_SCHEMES.map((value) => ({ value, label: t(`gstSchemes.${value}`) }))}
            onPick={(gstScheme) => set({ gstScheme })}
          />
          {registered ? (
            <TextField
              name="gstin"
              maxLength={15}
              value={values.gstin}
              wrong={wrong.has('gstin')}
              note={values.gstin && isGstin(values.gstin) && !gstinCheckDigitFits(values.gstin) ? t('masters.checkGstin') : undefined}
              onText={(text) => {
                const gstin = text.toUpperCase();
                set({ gstin, stateCode: values.stateCode ?? stateOfGstin(gstin) ?? null });
              }}
            />
          ) : (
            <span />
          )}
          <TextField name="phone" type="tel" value={values.phone} wrong={wrong.has('phone')} onText={(phone) => set({ phone })} />
          <TextField name="email" type="email" value={values.email} wrong={wrong.has('email')} onText={(email) => set({ email })} />
          <TextField span name="line1" value={values.line1} wrong={wrong.has('line1')} onText={(line1) => set({ line1 })} />
          <TextField span name="line2" value={values.line2} wrong={wrong.has('line2')} onText={(line2) => set({ line2 })} />
          <TextField name="city" value={values.city} wrong={wrong.has('city')} onText={(city) => set({ city })} />
          <TextField name="pincode" inputMode="numeric" maxLength={6} value={values.pincode} wrong={wrong.has('pincode')} onText={(pincode) => set({ pincode })} />
          <StateField value={values.stateCode} onPick={(stateCode) => set({ stateCode })} />
        </div>
      </fieldset>
      <ErrorNote error={error} />
      {manage ? (
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      ) : null}
    </form>
  );
}
