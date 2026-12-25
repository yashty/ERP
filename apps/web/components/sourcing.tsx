'use client';
import {
  createRequisitionSchema,
  createRfqSchema,
  type PostResult,
  type Requisition,
  type Rfq,
  rfqOrderSchema,
  type RfqQuote,
  supplierQuoteSchema,
  todayInIndia,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { TextField, useForm } from './form.tsx';
import { type DraftItem, ItemLines, useWarehouses, WarehouseField } from './item-lines.tsx';
import { PartyField, type Picked } from './pickers.tsx';
import { useSavedMessage } from './purchases.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

interface FormProps {
  onClose: () => void;
  onDone: (message: string) => void;
}

const asked = (lines: readonly DraftItem[]) => lines.map(({ itemId, unitId, quantity }) => ({ itemId, unitId, quantity }));

export function RequisitionDialog({ onClose, onDone }: FormProps) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    warehouseId: null as string | null,
    neededBy: '',
    notes: '',
    lines: [] as DraftItem[],
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { date: values.date, warehouseId, neededBy: values.neededBy || null, notes: values.notes, lines: asked(values.lines) };
    if (!check(createRequisitionSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/requisitions`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('sourcing.addRequisition')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <ItemLines lines={values.lines} wrong={wrong} show={[]} onChange={(lines) => set({ lines })} />
        <div className="grid2">
          <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="neededBy" type="date" min={values.date} value={values.neededBy} wrong={wrong.has('neededBy')} onText={(neededBy) => set({ neededBy })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <ErrorNote error={warehouses.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !warehouses.list}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

export interface RfqStart {
  requisition: Requisition;
  lines: DraftItem[];
}

export function RfqDialog({ start, onClose, onDone }: FormProps & { start?: RfqStart | undefined }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const saved = useSavedMessage();
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    suppliers: [] as Picked[],
    warehouseId: start?.requisition.warehouseId ?? null,
    replyBy: '',
    notes: '',
    lines: start?.lines ?? [],
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      requisitionId: start?.requisition.id ?? null,
      warehouseId,
      replyBy: values.replyBy || null,
      notes: values.notes,
      supplierIds: values.suppliers.map(({ id }) => id),
      lines: asked(values.lines),
    };
    if (!check(createRfqSchema, input)) return;
    const result = await run<{ number: string }>('POST', `${path}/rfqs`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('sourcing.addRfq')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {values.suppliers.map((supplier) => (
          <div key={supplier.id} className="row between chosen">
            <strong>{supplier.name}</strong>
            <button
              type="button"
              className="plain"
              aria-label={t('documents.removeLine', { name: supplier.name })}
              onClick={() => set({ suppliers: values.suppliers.filter((other) => other.id !== supplier.id) })}
            >
              ✕
            </button>
          </div>
        ))}
        {values.suppliers.length < 10 ? (
          <PartyField
            // A fresh, empty box after each supplier.
            key={values.suppliers.length}
            kind="supplier"
            value={null}
            wrong={wrong.has('supplierIds')}
            onPick={(party) => {
              if (party && !values.suppliers.some(({ id }) => id === party.id)) set({ suppliers: [...values.suppliers, party] });
            }}
          />
        ) : null}
        <p className="small muted">{t('sourcing.suppliersHelp')}</p>
        <ItemLines lines={values.lines} wrong={wrong} show={[]} onChange={(lines) => set({ lines })} />
        <div className="grid2">
          <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="replyBy" type="date" min={values.date} value={values.replyBy} wrong={wrong.has('replyBy')} onText={(replyBy) => set({ replyBy })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <ErrorNote error={warehouses.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !warehouses.list}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

/** What one supplier answered. A line left without a rate was not quoted. */
export function QuoteDialog(props: { rfq: Rfq; supplier: Rfq['suppliers'][number]; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { rfq, supplier } = props;
  const old = supplier.quote;
  const { values, set, wrong, check } = useForm({
    date: old?.date ?? todayInIndia(),
    reference: old?.reference ?? '',
    validUntil: old?.validUntil ?? '',
    deliveryDays: old?.deliveryDays?.toString() ?? '',
    paymentTerms: old?.paymentTerms ?? '',
    freight: old && Number(old.freight) > 0 ? old.freight : '',
    notes: old?.notes ?? '',
    lines: rfq.lines.map((line) => {
      const quoted = old?.lines.find(({ rfqLineId }) => rfqLineId === line.id);
      return { rfqLineId: line.id, price: quoted?.price ?? '', discount: quoted?.discount ?? '', gstRate: quoted?.gstRate ?? '' };
    }),
  });
  const quoted = values.lines.filter((line) => line.price.trim() !== '');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      partyId: supplier.partyId,
      date: values.date,
      reference: values.reference,
      validUntil: values.validUntil || null,
      deliveryDays: values.deliveryDays.trim() === '' ? null : Number(values.deliveryDays),
      paymentTerms: values.paymentTerms,
      freight: values.freight || '0',
      notes: values.notes,
      lines: quoted.map((line) => ({ ...line, discount: line.discount || '0', gstRate: line.gstRate || '0' })),
    };
    if (!check(supplierQuoteSchema, input)) return;
    if (await run('POST', `${path}/rfqs/${rfq.id}/quotes`, input)) props.onSaved();
  };
  const change = (at: number, field: 'price' | 'discount' | 'gstRate', value: string) =>
    set({ lines: values.lines.map((line, index) => (index === at ? { ...line, [field]: value } : line)) });
  return (
    <Dialog wide title={t('sourcing.quoteOf', { name: supplier.name })} onClose={props.onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {rfq.lines.map((line, index) => (
          <div key={line.id} className="goods">
            <strong>
              {line.item}, {line.quantity} {line.unit}
            </strong>
            <div className="cells">
              {(['price', 'discount', 'gstRate'] as const).map((field) => {
                const label = t(`fields.${field === 'discount' ? 'discountPercent' : field}`);
                return (
                  <label key={field}>
                    <span className="small muted">{label}</span>
                    <input
                      className="num"
                      inputMode="decimal"
                      autoComplete="off"
                      aria-label={t('documents.of', { field: label, name: line.item })}
                      // The marks are numbered as the lines were sent, without the empty ones.
                      aria-invalid={wrong.has(`lines.${quoted.indexOf(values.lines[index]!)}.${field}`)}
                      value={values.lines[index]?.[field] ?? ''}
                      onChange={(event) => change(index, field, event.target.value)}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        ))}
        {wrong.has('lines') ? <p className="hint-error">{t('sourcing.noRates')}</p> : null}
        <p className="small muted">{t('sourcing.quoteHelp')}</p>
        <div className="grid2">
          <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="quoteNumber" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
          <TextField name="validUntil" type="date" min={values.date} value={values.validUntil} wrong={wrong.has('validUntil')} onText={(validUntil) => set({ validUntil })} />
          <TextField name="deliveryDays" inputMode="numeric" value={values.deliveryDays} wrong={wrong.has('deliveryDays')} onText={(deliveryDays) => set({ deliveryDays })} />
          <TextField name="freight" inputMode="decimal" value={values.freight} wrong={wrong.has('freight')} onText={(freight) => set({ freight })} />
          <TextField name="paymentTerms" value={values.paymentTerms} wrong={wrong.has('paymentTerms')} onText={(paymentTerms) => set({ paymentTerms })} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

/** Turns the chosen quote into a purchase order. Passing over a cheaper one needs a reason. */
export function ChooseQuoteDialog(props: {
  rfq: Rfq;
  supplier: Rfq['suppliers'][number] & { quote: RfqQuote };
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const { rfq, supplier } = props;
  const { quote } = supplier;
  const others = rfq.suppliers.some((other) => other.quote && other.quote.id !== quote.id && other.quote.complete && !other.quote.expired);
  const needsReason = others && !quote.lowest;
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), reason: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { quoteId: quote.id, date: values.date, reason: values.reason };
    if (!check(rfqOrderSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/rfqs/${rfq.id}/order`, input);
    if (result) props.onDone(saved(result));
  };
  return (
    <Dialog title={t('sourcing.orderFrom', { name: supplier.name })} onClose={props.onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {!quote.complete ? <p>{t('sourcing.partOnly')}</p> : null}
        {needsReason ? <p>{t('sourcing.reasonNeeded')}</p> : null}
        <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <TextField name="reason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || (needsReason && values.reason.trim() === '')}>
          {t('sourcing.makeOrder')}
        </button>
      </form>
    </Dialog>
  );
}

/** Which supplier a dialog is about. */
export function useSupplierTask() {
  const [task, setTask] = useState<{ kind: 'quote' | 'order'; partyId: string }>();
  return { task, ask: (kind: 'quote' | 'order', partyId: string) => setTask({ kind, partyId }), end: () => setTask(undefined) };
}
