'use client';
import { quoteReplySchema, type RfqQuote } from '@erp/shared';
import { useTranslations } from 'next-intl';
import type { FormEvent } from 'react';
import type { ApiError } from '../lib/api.ts';
import { TextField, useForm } from './form.tsx';
import { ErrorNote } from './ui.tsx';

interface Line {
  id: string;
  item: string;
  quantity: string;
  unit: string;
}

type Old = Pick<RfqQuote, 'reference' | 'validUntil' | 'deliveryDays' | 'paymentTerms' | 'freight' | 'notes'> & {
  lines: readonly { rfqLineId: string; price: string; discount: string; gstRate: string }[];
};

export interface Reply {
  date: string;
  reference: string;
  validUntil: string | null;
  deliveryDays: number | null;
  paymentTerms: string;
  freight: string;
  notes: string;
  lines: { rfqLineId: string; price: string; discount: string; gstRate: string }[];
}

/**
 * A quote, typed by the company or by the supplier on their own page. A line left without a price
 * was not quoted. With no `day` there is no date box: the server dates it today.
 */
export function QuoteForm(props: {
  lines: readonly Line[];
  old: Old | null;
  day?: string;
  /** The supplier is typing, so the words speak to them. */
  bySupplier?: boolean;
  busy: boolean;
  error: ApiError | undefined;
  sendLabel: string;
  onSend: (reply: Reply) => Promise<void>;
}) {
  const t = useTranslations();
  const { old } = props;
  const { values, set, wrong, check } = useForm({
    date: props.day ?? '',
    reference: old?.reference ?? '',
    validUntil: old?.validUntil ?? '',
    deliveryDays: old?.deliveryDays?.toString() ?? '',
    paymentTerms: old?.paymentTerms ?? '',
    freight: old && Number(old.freight) > 0 ? old.freight : '',
    notes: old?.notes ?? '',
    lines: props.lines.map((line) => {
      const quoted = old?.lines.find(({ rfqLineId }) => rfqLineId === line.id);
      return { rfqLineId: line.id, price: quoted?.price ?? '', discount: quoted?.discount ?? '', gstRate: quoted?.gstRate ?? '' };
    }),
  });
  const quoted = values.lines.filter((line) => line.price.trim() !== '');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const reply: Reply = {
      date: values.date,
      reference: values.reference,
      validUntil: values.validUntil || null,
      deliveryDays: values.deliveryDays.trim() === '' ? null : Number(values.deliveryDays),
      paymentTerms: values.paymentTerms,
      freight: values.freight || '0',
      notes: values.notes,
      lines: quoted.map((line) => ({ ...line, discount: line.discount || '0', gstRate: line.gstRate || '0' })),
    };
    const { date, ...rest } = reply;
    if (!check(quoteReplySchema, rest) || (props.day !== undefined && !date)) return;
    await props.onSend(reply);
  };
  const change = (at: number, field: 'price' | 'discount' | 'gstRate', value: string) =>
    set({ lines: values.lines.map((line, index) => (index === at ? { ...line, [field]: value } : line)) });
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      {props.lines.map((line, index) => (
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
      <p className="small muted">{t(props.bySupplier ? 'supplierPage.help' : 'sourcing.quoteHelp')}</p>
      <div className="grid2">
        {props.day === undefined ? null : (
          <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        )}
        <TextField name={props.bySupplier ? 'yourQuoteNumber' : 'quoteNumber'} value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        <TextField name="validUntil" type="date" value={values.validUntil} wrong={wrong.has('validUntil')} onText={(validUntil) => set({ validUntil })} />
        <TextField name="deliveryDays" inputMode="numeric" value={values.deliveryDays} wrong={wrong.has('deliveryDays')} onText={(deliveryDays) => set({ deliveryDays })} />
        <TextField name="freight" inputMode="decimal" value={values.freight} wrong={wrong.has('freight')} onText={(freight) => set({ freight })} />
        <TextField name="paymentTerms" value={values.paymentTerms} wrong={wrong.has('paymentTerms')} onText={(paymentTerms) => set({ paymentTerms })} />
        <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
      </div>
      <ErrorNote error={props.error} />
      <button type="submit" className="primary" disabled={props.busy}>
        {props.sendLabel}
      </button>
    </form>
  );
}
