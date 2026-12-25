'use client';
import { type CompanyDetails, companyNameSchema, type StockSetting } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { BillReaderSettings } from '../../../../components/bill-photos.tsx';
import { useCompany } from '../../../../components/company.tsx';
import { DetailsForm } from '../../../../components/company-details.tsx';
import { CheckField } from '../../../../components/form.tsx';
import { GstinSettings } from '../../../../components/gstins.tsx';
import { PayrollSettings } from '../../../../components/payroll.tsx';
import { ProductionSettings } from '../../../../components/production.tsx';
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
      <GstinSettings key={`gstins-${data?.rowVersion}`} />
      <StockSettings />
      <ProductionSettings />
      <PayrollSettings />
      <BillReaderSettings />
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
