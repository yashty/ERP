'use client';
import { type CompanyDetails, GST_SCHEMES, gstinCheckDigitFits, isGstin, stateOfGstin, updateCompanyDetailsSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import type { FormEvent } from 'react';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { SelectField, StateField, TextField, useForm } from './form.tsx';
import { ErrorNote } from './ui.tsx';

export function DetailsForm({ details, onDone }: { details: CompanyDetails; onDone: () => void }) {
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
