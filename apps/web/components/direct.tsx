'use client';
import { directDeliverySchema, type PurchaseOrder, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent } from 'react';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { TextField, useForm } from './form.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

/** The supplier sent the goods of an order straight to the customer. */
export function DirectDialog({ order, onClose, onDone }: { order: PurchaseOrder; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    reference: '',
    lines: order.lines
      .filter((line) => line.pending !== '0')
      .map((line) => ({ id: line.id, item: line.item, unit: line.unit, trackBatch: line.trackBatch, quantity: line.pending, batchNumber: '', expiryDate: '' })),
  });
  const change = (id: string, part: object) => set({ lines: values.lines.map((line) => (line.id === id ? { ...line, ...part } : line)) });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      reference: values.reference,
      lines: values.lines
        .filter((line) => line.quantity.trim() !== '')
        .map((line) => ({
          orderLineId: line.id,
          quantity: line.quantity,
          batch: line.trackBatch ? { number: line.batchNumber, expiryDate: line.expiryDate || null, mrp: null } : null,
        })),
    };
    if (!check(directDeliverySchema, input)) return;
    const result = await run<{ receipt: string; delivery: string }>('POST', `${path}/purchase-orders/${order.id}/direct-delivery`, input);
    if (result) onDone(t('direct.saved', result));
  };
  return (
    <Dialog wide title={t('direct.sent')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('direct.sentHelp')}</p>
        <strong>
          {order.number} {order.party}
        </strong>
        {values.lines.map((line, index) => (
          <fieldset key={line.id} className="grid2">
            <legend>
              {line.item} ({line.unit})
            </legend>
            <TextField name="quantity" inputMode="decimal" value={line.quantity} wrong={wrong.has(`lines.${index}.quantity`)} onText={(quantity) => change(line.id, { quantity })} />
            {line.trackBatch ? (
              <>
                <TextField name="batchNumber" value={line.batchNumber} wrong={wrong.has(`lines.${index}.batch.number`)} onText={(batchNumber) => change(line.id, { batchNumber })} />
                <TextField name="expiryDate" type="date" value={line.expiryDate} onText={(expiryDate) => change(line.id, { expiryDate })} />
              </>
            ) : null}
          </fieldset>
        ))}
        <div className="grid2">
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="transport" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        </div>
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
