'use client';
import { changePayrollSettingSchema, EXTRA_KIND_LIST, type PayrollChoices, type PayrollSetting } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { type ApiError, download, toApiError } from '../lib/api.ts';
import { useFormat } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, type FieldName, SelectField, TextField, useForm } from './form.tsx';
import { Done, ErrorNote, Loading } from './ui.tsx';

/** What the pages about staff and salaries share. */

export const useChoices = () => useLoad<PayrollChoices>(`${useCompany().path}/payroll-choices`);

/** A month as its first day, such as 2026-11-01. */
export function MonthField(props: { name: 'month' | 'fromMonth'; value: string; wrong?: boolean; min?: string; onPick: (month: string) => void }) {
  return (
    <TextField
      name={props.name}
      type="month"
      placeholder="2026-11"
      {...(props.min ? { min: props.min.slice(0, 7) } : {})}
      value={props.value.slice(0, 7)}
      wrong={props.wrong ?? false}
      onText={(text) => props.onPick(/^\d{4}-\d\d$/.test(text) ? `${text}-01` : text)}
    />
  );
}

export function MoneyField({ choices, name, value, wrong, onPick }: { choices: PayrollChoices | undefined; name: FieldName; value: string | null; wrong: boolean; onPick: (id: string) => void }) {
  return (
    <SelectField name={name} value={value} wrong={wrong} options={(choices?.moneyAccounts ?? []).map((row) => ({ value: row.id, label: row.name }))} onPick={onPick} />
  );
}
export const firstBank = (choices: PayrollChoices | undefined) => choices?.moneyAccounts.find((row) => row.kind === 'bank')?.id ?? null;

/** Files about pay, for everybody who may see this page. */
export function FileButton({ path, label }: { path: string; label: string }) {
  const [error, setError] = useState<ApiError>();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(undefined);
          download(path).catch((e: unknown) => setError(toApiError(e)));
        }}
      >
        {label}
      </button>
      <ErrorNote error={error} />
    </>
  );
}

/** Kinds of pay whose name we have in messages/*.json. */
export type PayKind = (typeof EXTRA_KIND_LIST)[number] | 'basic' | 'dearness' | 'allowance' | 'pf' | 'pension' | 'esi' | 'salary_deduction' | 'advance';
export function useLineName() {
  const t = useTranslations('payroll.kinds');
  return (line: { kind: string; name: string | null }) => line.name ?? t(line.kind as PayKind);
}

export function RatesNote({ rules }: { rules: PayrollSetting['rules'] }) {
  const t = useTranslations('payroll');
  const format = useFormat();
  if (!rules) return <p className="note error">{t('ratesNone')}</p>;
  return rules.fictional ? <p className="note error">{t('ratesTest')}</p> : <p className="small muted">{t('ratesBy', { name: rules.confirmedBy, date: format.date(rules.confirmedOn) })}</p>;
}

export function PayrollSettings() {
  const { path } = useCompany();
  const { data, error, reload } = useLoad<PayrollSetting>(`${path}/payroll-settings`);
  const t = useTranslations('payroll');
  const [saved, setSaved] = useState(false);
  if (error?.code === 'forbidden') return null;
  return (
    <section className="panel stack tight">
      <h2>{t('setting')}</h2>
      <Done>{saved ? t('settingSaved') : undefined}</Done>
      {data ? (
        <SettingForm
          key={data.rowVersion}
          setting={data}
          onDone={(on) => {
            // The menu changes, so load the page again.
            if (on !== data.on) window.location.reload();
            setSaved(true);
            reload();
          }}
        />
      ) : error ? null : (
        <Loading />
      )}
      <ErrorNote error={error} onRetry={reload} />
    </section>
  );
}

function SettingForm({ setting, onDone }: { setting: PayrollSetting; onDone: (on: boolean) => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { rules, ...start } = setting;
  const { values, set, wrong, check } = useForm(start);
  const { busy, error, run } = useChange();
  const fixed = busy || !can('payroll.manage');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(changePayrollSettingSchema, values)) return;
    if (await run('PUT', `${path}/payroll-settings`, values)) onDone(values.on);
  };
  return (
    <form className="stack tight" noValidate onSubmit={(event) => void submit(event)}>
      <CheckField label={t('payroll.switch')} checked={values.on} disabled={fixed} onCheck={(on) => set({ on })} />
      <p className="small muted">{t('payroll.switchHelp')}</p>
      {values.on ? (
        <>
          <RatesNote rules={rules} />
          <CheckField label={t('payroll.withPf')} checked={values.pf} disabled={fixed} onCheck={(pf) => set({ pf })} />
          {values.pf ? <TextField name="pfCode" value={values.pfCode} disabled={fixed} wrong={wrong.has('pfCode')} onText={(pfCode) => set({ pfCode })} /> : null}
          <CheckField label={t('payroll.withEsi')} checked={values.esi} disabled={fixed} onCheck={(esi) => set({ esi })} />
          {values.esi ? <TextField name="esiCode" value={values.esiCode} disabled={fixed} wrong={wrong.has('esiCode')} onText={(esiCode) => set({ esiCode })} /> : null}
          <CheckField label={t('payroll.withTax')} checked={values.professionalTax} disabled={fixed} onCheck={(professionalTax) => set({ professionalTax })} />
        </>
      ) : null}
      <ErrorNote error={error} />
      {can('payroll.manage') && (values.on || setting.on) ? (
        <div>
          <button type="submit" disabled={busy}>
            {t('payroll.saveSetting')}
          </button>
        </div>
      ) : null}
    </form>
  );
}
