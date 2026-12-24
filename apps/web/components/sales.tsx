'use client';
import {
  createDeliverySchema,
  createSalesNoteSchema,
  createSalesOrderSchema,
  eWayBillSchema,
  type EDocument,
  type Item,
  type PostResult,
  type SalePrice,
  type SalesInvoice,
  type SalesOrder,
  todayInIndia,
} from '@erp/shared';
import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { api, type ApiError, toApiError } from '../lib/api.ts';
import { rupees } from '../lib/format.ts';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, SelectField, TextField, useForm } from './form.tsx';
import { type DraftItem, ItemLines, sumOf, useWarehouses, WarehouseField } from './item-lines.tsx';
import { PartyField, type Picked } from './pickers.tsx';
import { useSavedMessage } from './purchases.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

interface FormProps {
  onClose: () => void;
  onDone: (message: string) => void;
}

/** Fills in the customer's price and the stock that is free, once an item is picked. */
export function useSalePrice(partyId: string | undefined, warehouseId: string | null, patch: (key: string, part: (line: DraftItem) => Partial<DraftItem>) => void) {
  const { path } = useCompany();
  return (item: Item, key: string) => {
    const query = new URLSearchParams({ itemId: item.id, ...(partyId ? { partyId } : {}), ...(warehouseId ? { warehouseId } : {}) });
    api<SalePrice>(`${path}/sale-price?${query}`).then(
      // Never over a price that was typed meanwhile.
      ({ price, available }) => patch(key, (line) => ({ stock: available, price: line.price || (price ?? '') })),
      () => undefined, // The price can still be typed. Saving checks everything again.
    );
  };
}
export const patchLine = (lines: DraftItem[], key: string, part: (line: DraftItem) => Partial<DraftItem>) =>
  lines.map((line) => (line.key === key ? { ...line, ...part(line) } : line));

/** Print and WhatsApp for a document on paper. */
export function useSharing(resource: string, statement?: { from: string; to: string }) {
  const { path } = useCompany();
  const locale = useLocale();
  const t = useTranslations('sales');
  const [error, setError] = useState<ApiError>();
  const base = (id: string) => `${path}/${resource}/${id}${statement ? '/statement' : ''}`;
  return {
    error,
    print: (id: string) => window.open(`/api/v1${base(id)}/pdf?${new URLSearchParams({ language: locale, ...statement })}`, '_blank'),
    /** Opens WhatsApp with a message ready. The person presses send there. */
    whatsapp: (document: { id: string; number: string | null; phone: string | null }) => {
      setError(undefined);
      // Opened at once: browsers block windows that open after waiting for the server.
      const tab = window.open('', '_blank');
      api<{ url: string }>(`${base(document.id)}/link`, { method: 'POST', ...(statement ? { body: statement } : {}) }).then(
        ({ url }) => {
          const digits = (document.phone ?? '').replaceAll(/\D/g, '');
          const to = digits.length === 10 ? `91${digits}` : digits;
          const target = `https://wa.me/${to}?${new URLSearchParams({ text: t(statement ? 'shareStatement' : 'shareText', { number: document.number ?? '', url }) })}`;
          if (tab) tab.location.href = target;
          else window.location.assign(target);
        },
        (e: unknown) => {
          tab?.close();
          setError(toApiError(e));
        },
      );
    },
  };
}
export function ShareButtons(props: { resource: string; mayShare: boolean; statement?: { from: string; to: string }; document: { id: string; number: string | null; phone?: string | null } }) {
  const t = useTranslations('sales');
  const { print, whatsapp, error } = useSharing(props.resource, props.statement);
  const { document } = props;
  return (
    <>
      <button type="button" onClick={() => print(document.id)}>
        {t('print')}
      </button>
      {props.mayShare ? (
        <button type="button" onClick={() => whatsapp({ ...document, phone: document.phone ?? null })}>
          WhatsApp
        </button>
      ) : null}
      <ErrorNote error={error} />
    </>
  );
}

export interface SalesOrderStart {
  party?: Picked;
  lines?: DraftItem[];
  quotationId?: string;
}
export function SalesOrderDialog({ kind, start, onClose, onDone }: FormProps & { kind: 'quotation' | 'order'; start?: SalesOrderStart | undefined }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const { values, set, change, wrong, check } = useForm({
    date: todayInIndia(),
    party: start?.party ?? null,
    warehouseId: null as string | null,
    dueDate: '',
    reference: '',
    notes: '',
    lines: start?.lines ?? [],
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const fill = useSalePrice(values.party?.id, warehouseId, (key, part) => change(({ lines }) => ({ lines: patchLine(lines, key, part) })));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      kind,
      quotationId: start?.quotationId ?? null,
      date: values.date,
      partyId: values.party?.id,
      warehouseId,
      dueDate: values.dueDate || null,
      reference: values.reference,
      notes: values.notes,
      lines: values.lines.map(({ itemId, unitId, quantity, price, discount }) => ({ itemId, unitId, quantity, price, discount: discount || '0' })),
    };
    if (!check(createSalesOrderSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/sales-orders`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t(`sales.add.${kind}`)} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <PartyField kind="customer" value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party })} />
        <ItemLines lines={values.lines} wrong={wrong} show={['price', 'discount', 'stock']} onPicked={fill} onChange={(lines) => set({ lines })} />
        <div className="grid2">
          <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name={kind === 'order' ? 'wantedBy' : 'validUntil'} type="date" min={values.date} value={values.dueDate} wrong={wrong.has('dueDate')} onText={(dueDate) => set({ dueDate })} />
          <TextField name="customerReference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <TextField span name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <p className="num">
          <strong>{t('documents.lineTotal', { amount: rupees(sumOf(values.lines).toString()) })}</strong>
        </p>
        <ErrorNote error={warehouses.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

export function DeliveryDialog({ start, onClose, onDone }: FormProps & { start?: { order: SalesOrder; lines: DraftItem[] } | undefined }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const order = start?.order;
  const { values, set, change, wrong, check } = useForm({
    date: todayInIndia(),
    party: order ? { id: order.partyId, name: order.party } : (null as Picked | null),
    warehouseId: order?.warehouseId ?? null,
    reason: '',
    reference: '',
    lines: start?.lines ?? [],
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const fill = useSalePrice(values.party?.id, warehouseId, (key, part) => change(({ lines }) => ({ lines: patchLine(lines, key, part) })));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      partyId: values.party?.id,
      warehouseId,
      orderId: order?.id ?? null,
      reason: values.reason,
      reference: values.reference,
      lines: values.lines.map(({ itemId, unitId, quantity, price, discount, batchId, sourceId }) => ({
        itemId,
        unitId,
        quantity,
        price,
        discount: discount || '0',
        batchId,
        orderLineId: sourceId,
      })),
    };
    if (!check(createDeliverySchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/deliveries`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('sales.deliver')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('sales.deliverHelp')}</p>
        {order ? (
          <strong>
            {order.party}, {order.number}
          </strong>
        ) : (
          <PartyField kind="customer" value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party })} />
        )}
        <ItemLines
          lines={values.lines}
          wrong={wrong}
          fixed={order !== undefined}
          warehouseId={warehouseId}
          show={['price', 'discount', 'stock', 'batch']}
          onPicked={fill}
          onChange={(lines) => set({ lines })}
        />
        <div className="grid2">
          <TextField span name="deliveryReason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <TextField name="transport" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        </div>
        <ErrorNote error={warehouses.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

const REASONS = ['return', 'price', 'discount', 'undercharged'] as const;
/** Goods that came back, a lower price, or an extra charge, always against an invoice. */
export function NoteDialog({ invoice, onClose, onDone }: FormProps & { invoice: SalesInvoice }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  const [damaged, setDamaged] = useState<ReadonlySet<string>>(new Set());
  const { values, set, wrong, check } = useForm<{ reason: (typeof REASONS)[number]; date: string; withGst: boolean; warehouseId: string | null; notes: string }>({
    reason: 'return',
    date: todayInIndia(),
    withGst: true,
    warehouseId: invoice.warehouseId,
    notes: '',
  });
  const goods = values.reason === 'return';
  const gst = invoice.ruleSet !== null && values.reason !== 'discount';
  const lines = invoice.lines.filter((line) => (goods ? line.returnable !== '0' : values.reason === 'undercharged' || line.creditable !== '0.00'));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      kind: values.reason === 'undercharged' ? 'debit' : 'credit',
      reason: values.reason,
      invoiceId: invoice.id,
      date: values.date,
      withGst: gst && values.withGst,
      warehouseId: goods ? values.warehouseId : null,
      notes: values.notes,
      lines: lines.flatMap(({ id }) => {
        const typed = numbers[id]?.trim();
        if (!typed) return [];
        return [goods ? { lineId: id, quantity: typed, restock: !damaged.has(id) } : { lineId: id, amount: typed }];
      }),
    };
    if (!check(createSalesNoteSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/sales-notes`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('sales.addNote')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>{t('purchases.against', { number: invoice.number ?? '' })}</p>
        <SelectField
          name="noteReason"
          value={values.reason}
          options={REASONS.map((value) => ({ value, label: t(`sales.reasons.${value}`) }))}
          note={t(`sales.reasonHelp.${values.reason}`)}
          onPick={(reason) => {
            setNumbers({});
            set({ reason });
          }}
        />
        {lines.length === 0 ? <p className="muted">{t('sales.nothingLeft')}</p> : null}
        {lines.map((line) => (
          <div key={line.id} className="goods">
            <strong>{line.item}</strong>{' '}
            <span className="small muted">
              {goods
                ? t('sales.canComeBack', { quantity: line.returnable, unit: line.unit })
                : values.reason === 'undercharged'
                  ? null
                  : t('sales.canLower', { amount: rupees(line.creditable) })}
            </span>
            <div className="cells">
              <label>
                <span className="small muted">{t(goods ? 'fields.quantity' : 'fields.amountBeforeGst')}</span>
                <input
                  className="num"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label={t('documents.of', { field: t(goods ? 'fields.quantity' : 'fields.amountBeforeGst'), name: line.item })}
                  value={numbers[line.id] ?? ''}
                  onChange={(event) => setNumbers((all) => ({ ...all, [line.id]: event.target.value }))}
                />
              </label>
              {goods && line.stocked ? (
                <CheckField
                  label={t('sales.damaged')}
                  checked={damaged.has(line.id)}
                  onCheck={(on) => setDamaged((all) => new Set(on ? [...all, line.id] : [...all].filter((id) => id !== line.id)))}
                />
              ) : null}
            </div>
          </div>
        ))}
        {[...wrong].some((at) => at.startsWith('lines')) ? <p className="hint-error">{t(goods ? 'hints.quantity' : 'hints.amount')}</p> : null}
        <div className="grid2">
          <TextField name="date" type="date" min={invoice.date} max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          {goods ? (
            <WarehouseField warehouses={warehouses.list ?? []} value={values.warehouseId} wrong={wrong.has('warehouseId')} onPick={(warehouseId) => set({ warehouseId })} />
          ) : null}
          <TextField span name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        {gst ? <CheckField label={t('sales.withGst')} checked={values.withGst} onCheck={(withGst) => set({ withGst })} /> : null}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

export function EWayBillDialog({ invoice, onClose, onDone }: FormProps & { invoice: Pick<SalesInvoice, 'id' | 'number'> }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ distanceKm: '', vehicleNumber: '', transporterId: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, distanceKm: /^\d+$/.test(values.distanceKm.trim()) ? Number(values.distanceKm) : -1 };
    if (!check(eWayBillSchema, input)) return;
    if (await run('POST', `${path}/invoices/${invoice.id}/e-way-bill`, input)) onDone(t('eDocuments.asked'));
  };
  return (
    <Dialog title={t('eDocuments.kinds.e_way_bill')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField name="distanceKm" inputMode="numeric" value={values.distanceKm} wrong={wrong.has('distanceKm')} onText={(distanceKm) => set({ distanceKm })} />
        <TextField name="vehicleNumber" value={values.vehicleNumber} wrong={wrong.has('vehicleNumber')} onText={(vehicleNumber) => set({ vehicleNumber })} />
        <TextField name="transporterId" value={values.transporterId} wrong={wrong.has('transporterId')} onText={(transporterId) => set({ transporterId })} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('eDocuments.ask')}
        </button>
      </form>
    </Dialog>
  );
}

export function EDocumentStatus({ document }: { document: EDocument }) {
  const t = useTranslations('eDocuments');
  return (
    <>
      <span className="tag">{t(document.stuck ? 'stuck' : `states.${document.status}`)}</span>
      {document.isTest ? <span className="tag">{t('test')}</span> : null}
      {document.referenceNumber ? <span className="small muted break block">{document.referenceNumber}</span> : null}
      {document.problem ? <span className="small hint-error block">{document.problem}</span> : null}
    </>
  );
}
