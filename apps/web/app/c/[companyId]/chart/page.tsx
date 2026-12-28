'use client';
import { type Account, ACCOUNT_CATEGORIES, createAccountSchema } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function ChartPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, company, can } = useCompany();
  const { data, error, reload } = useLoad<Account[]>(`${path}/accounts?balances=yes`);
  const [editing, setEditing] = useState<Account | 'new'>();
  const [saved, setSaved] = useState<string>();
  const manage = can('accounts.manage');
  return (
    <>
      <div className="row between">
        <h1>{t('nav.chart')}</h1>
        {manage ? (
          <button type="button" className="primary" onClick={() => setEditing('new')}>
            <Plus aria-hidden className="size-4" />
            {t('chart.add')}
          </button>
        ) : null}
      </div>
      <p className="muted">{t('chart.help')}</p>
      <Done>{saved ? t('masters.saved', { name: saved }) : undefined}</Done>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {ACCOUNT_CATEGORIES.map((category) => {
        const rows = (data ?? []).filter((account) => account.category === category);
        return rows.length === 0 ? null : (
          <section key={category} className="stack tight">
            <h2>{t(`chart.categories.${category}`)}</h2>
            <ul className="list">
              {rows.map((account) => (
                <li key={account.id} className="row between">
                  <span>
                    <Link href={`/c/${company.id}/ledger?accountId=${account.id}`}>{account.name}</Link>{' '}
                    {account.isControl ? <span className="tag">{t('chart.system')}</span> : null}
                    {account.isActive ? null : <span className="tag">{t('masters.off')}</span>}
                  </span>
                  <span className="row">
                    <span className="num">{format.balance(account.balance ?? '0.00')}</span>
                    {manage ? (
                      <button type="button" className="link" aria-label={t('masters.edit', { name: account.name })} onClick={() => setEditing(account)}>
                        {t('series.edit')}
                      </button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {editing ? (
        <AccountDialog
          account={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onDone={(name) => {
            setEditing(undefined);
            setSaved(name);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function AccountDialog(props: { account: Account | undefined; onClose: () => void; onDone: (name: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { account } = props;
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({
    name: account?.name ?? '',
    category: account?.category ?? ('indirect_expense' as const),
    moneyKind: account?.moneyKind ?? null,
    isActive: account?.isActive ?? true,
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { isActive, ...rest } = values;
    const input = { ...rest, moneyKind: values.category === 'cash_bank' ? (values.moneyKind ?? 'bank') : null };
    if (!check(createAccountSchema, input)) return;
    const result = account
      ? await run<Account>('PUT', `${path}/accounts/${account.id}`, { ...input, isActive, rowVersion: account.rowVersion })
      : await run<Account>('POST', `${path}/accounts`, input);
    if (result) props.onDone(result.name);
  };
  return (
    <Dialog title={account ? t('masters.edit', { name: account.name }) : t('chart.add')} onClose={props.onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
        {account?.role ? null : (
          <SelectField
            name="category"
            value={values.category}
            options={ACCOUNT_CATEGORIES.map((value) => ({ value, label: t(`chart.categories.${value}`) }))}
            onPick={(category) => set({ category })}
          />
        )}
        {values.category === 'cash_bank' && !account ? (
          <SelectField
            name="moneyKind"
            value={values.moneyKind ?? 'bank'}
            options={(['bank', 'cash'] as const).map((value) => ({ value, label: t(`chart.${value}`) }))}
            onPick={(moneyKind) => set({ moneyKind })}
          />
        ) : null}
        {account && !account.role ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
