'use client';
import { type Account, ACCOUNT_CATEGORIES, type Party, type PartyKind } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { type Preset, presetRange } from '../lib/format.ts';
import { useCompany } from './company.tsx';
import { Field, type FieldName } from './form.tsx';
import { SuggestBox } from './search.tsx';

export interface Picked {
  id: string;
  name: string;
}

/** A customer or supplier, found by typing part of the name. */
export function PartyField(props: {
  kind: PartyKind;
  name?: 'party' | 'jobWorker';
  value: Picked | null;
  onPick: (party: Picked | null) => void;
  wrong?: boolean;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const { kind } = props;
  return (
    <Field name={props.name ?? 'party'} span {...(props.wrong ? { wrong: true } : {})}>
      {(control) =>
        props.value ? (
          <div className="row between chosen">
            <strong>{props.value.name}</strong>
            <button type="button" className="link" onClick={() => props.onPick(null)}>
              {t('money.change')}
            </button>
          </div>
        ) : (
          <SuggestBox
            inputId={control.id}
            label={t(kind === 'customer' ? 'money.findCustomer' : 'money.findSupplier')}
            find={async (q) => {
              const query = new URLSearchParams({ kind, q, status: 'active', limit: '8' });
              const { items } = await api<{ items: Party[] }>(`${path}/parties?${query}`);
              return items.map(({ id, name, phone, addresses }) => ({
                id,
                name,
                kind,
                detail: [addresses[0]?.city, phone].filter(Boolean).join(', '),
              }));
            }}
            onPick={({ id, name }) => props.onPick({ id, name })}
          />
        )
      }
    </Field>
  );
}

/** Accounts grouped by type. */
export function AccountOptions({ accounts }: { accounts: readonly Account[] }) {
  const t = useTranslations('chart');
  return ACCOUNT_CATEGORIES.map((category) => {
    const rows = accounts.filter((account) => account.category === category);
    return rows.length === 0 ? null : (
      <optgroup key={category} label={t(`categories.${category}`)}>
        {rows.map((account) => (
          <option key={account.id} value={account.id}>
            {account.name}
          </option>
        ))}
      </optgroup>
    );
  });
}

export function AccountField(props: {
  name: FieldName;
  accounts: readonly Account[];
  value: string | null;
  onPick: (id: string | null) => void;
  wrong?: boolean;
}) {
  const t = useTranslations('masters');
  return (
    <Field name={props.name} {...(props.wrong ? { wrong: true } : {})}>
      {(control) => (
        <select {...control} value={props.value ?? ''} onChange={(event) => props.onPick(event.target.value || null)}>
          <option value="">{t('choose')}</option>
          <AccountOptions accounts={props.accounts} />
        </select>
      )}
    </Field>
  );
}

export interface Range {
  from: string;
  to: string;
}
const PRESETS: readonly Preset[] = ['thisMonth', 'lastMonth', 'thisYear', 'lastYear'];

export function RangePicker({ value, start, onChange }: { value: Range; start: Preset; onChange: (range: Range) => void }) {
  const t = useTranslations();
  const [preset, setPreset] = useState<Preset | 'other'>(start);
  return (
    <div className="row">
      <select
        aria-label={t('reports.period')}
        value={preset}
        onChange={(event) => {
          const chosen = PRESETS.find((p) => p === event.target.value);
          setPreset(chosen ?? 'other');
          if (chosen) onChange(presetRange(chosen));
        }}
      >
        {[...PRESETS, 'other' as const].map((option) => (
          <option key={option} value={option}>
            {t(`reports.${option}`)}
          </option>
        ))}
      </select>
      {preset === 'other'
        ? (['from', 'to'] as const).map((side) => (
            <input
              key={side}
              type="date"
              aria-label={t(`fields.${side}`)}
              value={value[side]}
              onChange={(event) => event.target.value && onChange({ ...value, [side]: event.target.value })}
            />
          ))
        : null}
    </div>
  );
}
