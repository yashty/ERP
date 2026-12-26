'use client';
import { createOldReturnSchema, type PostResult, type STATE_CODES, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { rupees } from '../lib/format.ts';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, StateField, TextField, useForm } from './form.tsx';
import { batchOf, type DraftItem, ItemLines, sumOf, useWarehouses, WarehouseField } from './item-lines.tsx';
import { PartyField, type Picked } from './pickers.tsx';
import { useSavedMessage } from './purchases.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

/** What only a return without an invoice asks about a line. */
interface More {
  gstRate: string;
  cessRate: string;
  cost: string;
  damaged: boolean;
}
const NOTHING: More = { gstRate: '', cessRate: '', cost: '', damaged: false };

/** Goods that come back although their invoice is not in the app. */
export function OldReturnDialog({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const [more, setMore] = useState<Record<string, More>>({});
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    party: null as Picked | null,
    warehouseId: null as string | null,
    oldInvoiceNumber: '',
    oldInvoiceDate: '',
    withGst: false,
    placeOfSupply: null as (typeof STATE_CODES)[number] | null,
    notes: '',
    lines: [] as DraftItem[],
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const of = (key: string) => more[key] ?? NOTHING;
  const change = (key: string, part: Partial<More>) => setMore((all) => ({ ...all, [key]: { ...(all[key] ?? NOTHING), ...part } }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      partyId: values.party?.id,
      warehouseId,
      oldInvoiceNumber: values.oldInvoiceNumber,
      oldInvoiceDate: values.oldInvoiceDate || null,
      withGst: values.withGst,
      placeOfSupply: values.withGst ? values.placeOfSupply : null,
      notes: values.notes,
      lines: values.lines.map((line) => {
        const { gstRate, cessRate, cost, damaged } = of(line.key);
        return {
          itemId: line.itemId,
          unitId: line.unitId,
          quantity: line.quantity,
          price: line.price,
          ...(values.withGst ? { gstRate: gstRate || '0', cessRate: cessRate || '0' } : {}),
          restock: !damaged,
          batch: damaged ? null : batchOf(line),
          cost: damaged ? null : cost,
        };
      }),
    };
    if (!check(createOldReturnSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/old-returns`, input);
    if (result) onDone(saved(result));
  };
  const box = (line: DraftItem, index: number, name: 'gstRate' | 'cessRate' | 'cost') => {
    const label = t(name === 'cost' ? 'fields.unitCost' : `fields.${name}`);
    return (
      <label>
        <span className="small muted">{label}</span>
        <input
          className="num"
          inputMode="decimal"
          autoComplete="off"
          aria-label={t('documents.of', { field: label, name: line.name })}
          aria-invalid={wrong.has(`lines.${index}.${name}`)}
          value={of(line.key)[name]}
          onChange={(event) => change(line.key, { [name]: event.target.value })}
        />
      </label>
    );
  };
  return (
    <Dialog wide title={t('oldReturn.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('oldReturn.help')}</p>
        <PartyField kind="customer" value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party })} />
        <fieldset className="stack tight">
          <legend>{t('oldReturn.oldInvoice')}</legend>
          <p className="small muted">{t('oldReturn.oldInvoiceHelp')}</p>
          <div className="grid2">
            <TextField name="oldInvoiceNumber" value={values.oldInvoiceNumber} wrong={wrong.has('oldInvoiceNumber')} onText={(oldInvoiceNumber) => set({ oldInvoiceNumber })} />
            <TextField name="oldInvoiceDate" type="date" max={values.date} value={values.oldInvoiceDate} wrong={wrong.has('oldInvoiceDate')} onText={(oldInvoiceDate) => set({ oldInvoiceDate })} />
          </div>
          <CheckField label={t('oldReturn.withGst')} checked={values.withGst} onCheck={(withGst) => set({ withGst })} />
          {values.withGst ? (
            <>
              <StateField value={values.placeOfSupply} onPick={(placeOfSupply) => set({ placeOfSupply })} />
              <p className="small muted">{t('oldReturn.stateHelp')}</p>
            </>
          ) : null}
        </fieldset>
        <ItemLines
          lines={values.lines}
          wrong={wrong}
          show={['price', 'newBatch']}
          cells={(line, index) => (
            <>
              {values.withGst ? box(line, index, 'gstRate') : null}
              {values.withGst ? box(line, index, 'cessRate') : null}
              {of(line.key).damaged ? null : box(line, index, 'cost')}
              <CheckField label={t('sales.damaged')} checked={of(line.key).damaged} onCheck={(damaged) => change(line.key, { damaged })} />
            </>
          )}
          onChange={(lines) => set({ lines })}
        />
        <p className="small muted">{t('oldReturn.costHelp')}</p>
        <div className="grid2">
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <TextField span name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <p>
          <strong>{t(values.withGst ? 'oldReturn.beforeGst' : 'sales.total', { amount: rupees(sumOf(values.lines).toString()) })}</strong>
        </p>
        <ErrorNote error={warehouses.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !warehouses.list}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
