'use client';
import { createTransferSchema, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent } from 'react';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, TextField, useForm } from './form.tsx';
import { type DraftItem, ItemLines, useWarehouses, WarehouseField } from './item-lines.tsx';
import { useSavedMessage } from './purchases.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

export interface TransferFormProps {
  onClose: () => void;
  onDone: (message: string) => void;
}
interface TransferStart {
  fromWarehouseId: string;
  toWarehouseId: string;
  lines: DraftItem[];
}

export function NewTransfer({ start, onClose, onDone }: TransferFormProps & { start?: TransferStart }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const { list = [], usual, error: failed, reload } = useWarehouses();
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    fromWarehouseId: start?.fromWarehouseId ?? null,
    toWarehouseId: start?.toWarehouseId ?? null,
    received: true,
    notes: '',
    lines: start?.lines ?? [],
  });
  const fromWarehouseId = values.fromWarehouseId ?? usual;
  const gstinOf = (id: string | null) => list.find((warehouse) => warehouse.id === id)?.gstRegistrationId ?? null;
  const taxed = values.toWarehouseId !== null && gstinOf(fromWarehouseId) !== gstinOf(values.toWarehouseId);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      ...values,
      fromWarehouseId,
      lines: values.lines.map(({ itemId, unitId, quantity, batchId, price }) => ({ itemId, unitId, quantity, batchId, price: taxed ? price : null })),
    };
    if (!check(createTransferSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/transfers`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('transfers.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {list.length === 1 ? <p className="hint-error">{t('transfers.oneWarehouse')}</p> : null}
        <div className="grid2">
          <WarehouseField name="fromWarehouse" warehouses={list} value={fromWarehouseId} wrong={wrong.has('fromWarehouseId')} onPick={(id) => set({ fromWarehouseId: id })} />
          <WarehouseField name="toWarehouse" warehouses={list} value={values.toWarehouseId} wrong={wrong.has('toWarehouseId')} onPick={(id) => set({ toWarehouseId: id })} />
        </div>
        {taxed ? <p className="note">{t('transfers.taxed')}</p> : null}
        <ItemLines lines={values.lines} wrong={wrong} show={taxed ? ['batch', 'price'] : ['batch']} warehouseId={fromWarehouseId} onChange={(lines) => set({ lines })} />
        <div className="grid2">
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <CheckField label={t('transfers.arrived')} checked={values.received} onCheck={(received) => set({ received })} />
        <ErrorNote error={failed} onRetry={reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || list.length === 0}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
