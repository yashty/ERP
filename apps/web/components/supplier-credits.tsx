'use client';
import {
  type Bill,
  createSelfInvoiceSchema,
  createSupplierCreditSchema,
  GST_PARTS,
  Money,
  type SelfInvoicesDue,
  SUPPLIER_CREDIT_REASONS,
  todayInIndia,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { moneyOf, rupees } from '../lib/format.ts';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, SelectField, TextField, useForm } from './form.tsx';
import { GstinField, useGstins } from './gstins.tsx';
import { PartyField, type Picked } from './pickers.tsx';
import { useSavedMessage } from './purchases.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

interface FormProps {
  onClose: () => void;
  onDone: (message: string) => void;
}
type Reason = (typeof SUPPLIER_CREDIT_REASONS)[number];

interface CreditDraft extends Record<(typeof GST_PARTS)[number], string> {
  date: string;
  party: Picked | null;
  gstRegistrationId: string | null;
  reason: Reason;
  supplierNumber: string;
  supplierDate: string;
  notes: string;
  amount: string;
  creditTaken: boolean;
}

/** Money a supplier takes off without goods: against one bill, or for purchases in general. */
export function CreditDialog({ bill, onClose, onDone }: FormProps & { bill?: Bill }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const gstins = useGstins();
  const { busy, error, run } = useChange();
  const lines = (bill?.lines ?? []).filter((line) => line.creditable !== '0.00');
  const reasons = SUPPLIER_CREDIT_REASONS.filter((reason) => bill !== undefined || reason !== 'price');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const { values, set, wrong, check } = useForm<CreditDraft>({
    date: todayInIndia(),
    party: null,
    gstRegistrationId: null,
    reason: (bill ? 'price' : 'scheme'),
    supplierNumber: '',
    supplierDate: '',
    notes: '',
    amount: '',
    cgst: '',
    sgst: '',
    igst: '',
    cess: '',
    creditTaken: true,
  });
  const price = values.reason === 'price';
  // Under reverse charge the supplier charged no GST, so none comes back from them.
  const parts = bill ? (bill.reverseCharge ? [] : GST_PARTS.filter((part) => bill[part] !== '0.00')) : GST_PARTS;
  const before = price ? Money.sum(lines.map(({ id }) => moneyOf(amounts[id] ?? ''))) : moneyOf(values.amount);
  const total = Money.sum([before, ...parts.map((part) => moneyOf(values[part]))]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      partyId: bill?.partyId ?? values.party?.id,
      billId: bill?.id ?? null,
      gstRegistrationId: bill ? null : values.gstRegistrationId,
      reason: values.reason,
      supplierNumber: values.supplierNumber,
      supplierDate: values.supplierDate || null,
      notes: values.notes,
      amount: price ? null : values.amount,
      lines: price ? lines.flatMap(({ id }) => (amounts[id]?.trim() ? [{ lineId: id, amount: amounts[id] }] : [])) : [],
      ...Object.fromEntries(parts.map((part) => [part, values[part] || '0'])),
      creditTaken: values.creditTaken,
    };
    if (!check(createSupplierCreditSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/supplier-credits`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('supplierCredits.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {bill ? (
          <p>
            <strong>{bill.party}</strong>. {t('purchases.against', { number: `${bill.number ?? ''} (${bill.supplierNumber})` })}
          </p>
        ) : (
          <>
            <p className="muted">{t('supplierCredits.generalHelp')}</p>
            <PartyField kind="supplier" value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party })} />
          </>
        )}
        <SelectField<Reason>
          name="noteReason"
          value={values.reason}
          options={reasons.map((value) => ({ value, label: t(`supplierCredits.reasons.${value}`) }))}
          note={t(`supplierCredits.reasonHelp.${values.reason}`)}
          onPick={(reason) => set({ reason })}
        />
        {price ? (
          <>
            {lines.length === 0 ? <p className="muted">{t('sales.nothingLeft')}</p> : null}
            <div className="grid2">
              {lines.map((line) => (
                <label key={line.id} className="field">
                  <span>
                    {line.name} <span className="small muted">{t('sales.canLower', { amount: rupees(line.creditable) })}</span>
                  </span>
                  <input
                    className="num"
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={t('documents.of', { field: t('fields.amountBeforeGst'), name: line.name })}
                    value={amounts[line.id] ?? ''}
                    onChange={(event) => setAmounts((all) => ({ ...all, [line.id]: event.target.value }))}
                  />
                </label>
              ))}
            </div>
            {[...wrong].some((at) => at.startsWith('lines')) ? <p className="hint-error">{t('hints.amount')}</p> : null}
          </>
        ) : (
          <TextField name="amountBeforeGst" inputMode="decimal" className="num" value={values.amount} wrong={wrong.has('amount')} onText={(amount) => set({ amount })} />
        )}
        <fieldset className="stack tight">
          <legend>{t('supplierCredits.theirNote')}</legend>
          <p className="small muted">{t('supplierCredits.theirNoteHelp')}</p>
          <div className="grid2">
            <TextField name="creditNoteNumber" value={values.supplierNumber} wrong={wrong.has('supplierNumber')} onText={(supplierNumber) => set({ supplierNumber })} />
            <TextField name="creditNoteDate" type="date" max={values.date} value={values.supplierDate} wrong={wrong.has('supplierDate')} onText={(supplierDate) => set({ supplierDate })} />
            {parts.map((part) => (
              <TextField key={part} name={part} inputMode="decimal" className="num" value={values[part]} wrong={wrong.has(part)} onText={(text) => set({ [part]: text })} />
            ))}
          </div>
          {bill || parts.every((part) => moneyOf(values[part]).isZero()) ? null : (
            <>
              <GstinField gstins={gstins} value={values.gstRegistrationId} wrong={wrong.has('gstRegistrationId')} onPick={(gstRegistrationId) => set({ gstRegistrationId })} />
              <CheckField label={t('supplierCredits.creditTaken')} checked={values.creditTaken} onCheck={(creditTaken) => set({ creditTaken })} />
            </>
          )}
        </fieldset>
        <div className="grid2">
          <TextField name="date" type="date" min={bill?.date} max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <p>
          <strong>{t('sales.total', { amount: rupees(total.toString()) })}</strong>
        </p>
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

/** Our own invoice for a purchase under reverse charge. The bill gives everything but the codes and rates. */
export function SelfInvoiceDialog({ due, onClose, onDone }: FormProps & { due: SelfInvoicesDue[number] }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    lines: due.lines.map((line) => ({ lineId: line.lineId, hsnCode: line.hsnCode ?? '', gstRate: line.gstRate ?? '', cessRate: line.cessRate ?? '0' })),
  });
  const change = (index: number, part: Partial<(typeof values.lines)[number]>) => set({ lines: values.lines.map((line, i) => (i === index ? { ...line, ...part } : line)) });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, billId: due.billId, lines: values.lines.map((line) => ({ ...line, cessRate: line.cessRate || '0' })) };
    if (!check(createSelfInvoiceSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/self-invoices`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('selfInvoices.make')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>
          <strong>{due.party}</strong>. {t('purchases.against', { number: `${due.number ?? ''} (${due.supplierNumber})` })}
        </p>
        <p>{t('selfInvoices.amounts', { taxable: rupees(due.taxable), gst: rupees(due.gst) })}</p>
        {due.lines.map((line, index) => (
          <div key={line.lineId} className="goods">
            <strong>{line.name}</strong> <span className="small muted">₹{rupees(line.taxable)}</span>
            <div className="cells">
              {(['hsnCode', 'gstRate', 'cessRate'] as const).map((name) => (
                <label key={name}>
                  <span className="small muted">{t(`fields.${name}`)}</span>
                  <input
                    className="num"
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={t('documents.of', { field: t(`fields.${name}`), name: line.name })}
                    aria-invalid={wrong.has(`lines.${index}.${name}`)}
                    value={values.lines[index]?.[name] ?? ''}
                    onChange={(event) => change(index, { [name]: event.target.value })}
                  />
                </label>
              ))}
            </div>
          </div>
        ))}
        {[...wrong].some((at) => at.startsWith('lines')) ? <p className="hint-error">{t('masters.fixFields')}</p> : null}
        <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('selfInvoices.make')}
        </button>
      </form>
    </Dialog>
  );
}
