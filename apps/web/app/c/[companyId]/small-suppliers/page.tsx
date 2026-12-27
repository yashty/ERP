'use client';
import { smallSupplierSchema, type SmallSuppliers } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { PartyField, type Picked } from '../../../../components/pickers.tsx';
import { Dialog, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

type Marked = SmallSuppliers['suppliers'][number];

export default function SmallSuppliersPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<SmallSuppliers>(`${path}/small-suppliers`);
  /** The supplier being marked: `null` for one not chosen yet. */
  const [marking, setMarking] = useState<Marked | null>();
  return (
    <>
      <div className="row between">
        <h1>{t('nav.smallSuppliers')}</h1>
        {can('suppliers.manage') ? (
          <button type="button" className="primary" onClick={() => setMarking(null)}>
            {t('smallSuppliers.mark')}
          </button>
        ) : null}
      </div>
      <p className="muted">{t('smallSuppliers.help')}</p>
      {!data ? (
        error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />
      ) : (
        <>
          <section className="stack tight">
            <h2>{t('smallSuppliers.dues')}</h2>
            {data.dues.length === 0 ? <p className="muted">{t('smallSuppliers.empty')}</p> : null}
            <ul className="list">
              {data.dues.map((row) => (
                <li key={row.billId} className="row between">
                  <span>
                    {row.party}, {row.supplierNumber}{' '}
                    <span className={row.late ? 'small hint-error' : 'small muted'}>
                      {t(row.late ? 'smallSuppliers.late' : 'smallSuppliers.by', { date: format.date(row.lastDay) })}
                    </span>
                  </span>
                  <span className="num">₹{rupees(row.outstanding)}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="stack tight">
            <h2>{t('smallSuppliers.marked')}</h2>
            <ul className="list">
              {data.suppliers.map((row) => (
                <li key={row.partyId} className="row between">
                  <span>
                    {row.name} <span className="small muted">{[t(`smallSuppliers.${row.size}`), row.udyamNumber].filter(Boolean).join(', ')}</span>
                  </span>
                  {can('suppliers.manage') ? (
                    <button type="button" aria-label={t('smallSuppliers.change', { name: row.name })} onClick={() => setMarking(row)}>
                      {t('smallSuppliers.change', { name: '' }).trim()}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      {marking !== undefined ? (
        <MarkDialog
          current={marking}
          onClose={() => setMarking(undefined)}
          onDone={() => {
            setMarking(undefined);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function MarkDialog({ current, onClose, onDone }: { current: Marked | null; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const [party, setParty] = useState<Picked | null>(current ? { id: current.partyId, name: current.name } : null);
  const { values, set, wrong, check } = useForm<{ size: 'micro' | 'small' | 'none'; udyamNumber: string; agreedDays: string }>({
    size: current?.size ?? 'micro',
    udyamNumber: current?.udyamNumber ?? '',
    agreedDays: current?.agreedDays?.toString() ?? '',
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const marked = values.size !== 'none';
    const input = {
      size: values.size === 'none' ? null : values.size,
      udyamNumber: marked && values.udyamNumber.trim() ? values.udyamNumber.trim() : null,
      agreedDays: marked && values.agreedDays.trim() ? Number(values.agreedDays) : null,
    };
    if (!party || !check(smallSupplierSchema, input)) return;
    if (await run('PUT', `${path}/small-suppliers/${party.id}`, input)) onDone();
  };
  return (
    <Dialog title={t('smallSuppliers.mark')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {current ? <p><strong>{current.name}</strong></p> : <PartyField kind="supplier" value={party} onPick={setParty} />}
        <SelectField
          name="msmeSize"
          value={values.size}
          options={(['micro', 'small', 'none'] as const).map((value) => ({ value, label: t(`smallSuppliers.${value}`) }))}
          wrong={wrong.has('size')}
          onPick={(size) => set({ size })}
        />
        <TextField name="udyamNumber" value={values.udyamNumber} wrong={wrong.has('udyamNumber')} onText={(udyamNumber) => set({ udyamNumber })} />
        <TextField name="agreedDays" value={values.agreedDays} wrong={wrong.has('agreedDays')} onText={(agreedDays) => set({ agreedDays })} />
        <ErrorNote error={error} />
        <div className="row">
          <button type="submit" className="primary" disabled={busy || !party}>
            {t('app.save')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
