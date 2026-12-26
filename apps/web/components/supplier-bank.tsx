'use client';
import { type PostResult, type SupplierBank, supplierBankInputSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { TextField, useForm } from './form.tsx';
import { Done, ErrorNote } from './ui.tsx';

/** Where a supplier is paid. It sits under the supplier's own form, and is saved on its own. */
export function SupplierBankPanel({ partyId }: { partyId: string }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<SupplierBank>(`${path}/parties/${partyId}/bank`);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<string>();
  return (
    <section className="stack tight panel">
      <h3>{t('supplierBank.title')}</h3>
      <ErrorNote error={error} onRetry={reload} />
      {data ? (
        <p>
          {data.holderName}, {data.ifsc}, <span className="code">{data.accountNumber ?? `••••${data.last4}`}</span>
        </p>
      ) : data === null ? (
        <p className="muted">{t('supplierBank.none')}</p>
      ) : null}
      <Done>{message}</Done>
      {editing ? (
        <BankForm
          partyId={partyId}
          onDone={(result) => {
            setEditing(false);
            setMessage(t(result.status === 'posted' ? 'setup.saved' : 'money.sent'));
            reload();
          }}
        />
      ) : can('supplier_bank.manage') ? (
        <div>
          <button type="button" onClick={() => setEditing(true)}>
            {t('supplierBank.change')}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function BankForm({ partyId, onDone }: { partyId: string; onDone: (result: PostResult) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ holderName: '', ifsc: '', accountNumber: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(supplierBankInputSchema, values)) return;
    const result = await run<PostResult>('PUT', `${path}/parties/${partyId}/bank`, values);
    if (result) onDone(result);
  };
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <p className="muted">{t('supplierBank.help')}</p>
      <div className="grid2">
        <TextField span name="holderName" value={values.holderName} wrong={wrong.has('holderName')} onText={(holderName) => set({ holderName })} />
        <TextField name="ifsc" maxLength={11} value={values.ifsc} wrong={wrong.has('ifsc')} onText={(ifsc) => set({ ifsc: ifsc.toUpperCase() })} />
        <TextField name="accountNumber" inputMode="numeric" value={values.accountNumber} wrong={wrong.has('accountNumber')} onText={(accountNumber) => set({ accountNumber })} />
      </div>
      <ErrorNote error={error} />
      <button type="submit" className="primary" disabled={busy}>
        {t('supplierBank.change')}
      </button>
    </form>
  );
}
