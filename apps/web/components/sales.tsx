'use client';
import {
  applySchemesSchema,
  createDeliverySchema,
  createSalesNoteSchema,
  createSalesOrderSchema,
  eWayBillSchema,
  type EDocument,
  type Item,
  type PostResult,
  quantitySchema,
  type Party,
  type SalePrice,
  type SalesInvoice,
  type SalesOrder,
  type Salesperson,
  type SchemeResult,
  todayInIndia,
} from '@erp/shared';
import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, type ApiError, toApiError } from '../lib/api.ts';
import { rupees } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, SelectField, TextField, useForm } from './form.tsx';
import { type DraftItem, draftOf, ItemLines, sumOf, useWarehouses, WarehouseField } from './item-lines.tsx';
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
  return (item: { id: string }, key: string) => {
    const query = new URLSearchParams({ itemId: item.id, ...(partyId ? { partyId } : {}), ...(warehouseId ? { warehouseId } : {}) });
    api<SalePrice>(`${path}/sale-price?${query}`).then(
      // Never over a price that was typed meanwhile. Drawn at once: a key pressed before the next drawing
      // would otherwise save the lines as they were, without this price.
      ({ price, available }) => flushSync(() => patch(key, (line) => ({ stock: available, price: line.price || (price ?? '') }))),
      () => undefined, // The price can still be typed. Saving checks everything again.
    );
  };
}
/** Adds the free goods and discounts that schemes give, and changes them when the quantities change. */
export function useSchemes(
  sale: { partyId: string | undefined; date: string; lines: readonly DraftItem[]; off: boolean },
  change: (part: (lines: DraftItem[]) => DraftItem[]) => void,
  onAdded: (item: { id: string }, key: string) => void,
) {
  const { path } = useCompany();
  const [error, setError] = useState<ApiError>();
  /** What the schemes were last worked out for. A free line that someone took out stays out until this changes. */
  const applied = useRef('');
  // Goods of an order or a delivery keep what was agreed then.
  const paid = sale.lines.filter((line) => !line.free && !line.sourceId && !line.deliveryLineId && quantitySchema.safeParse(line.quantity).success);
  const input = JSON.stringify({
    partyId: sale.partyId ?? null,
    date: sale.date,
    lines: paid.map(({ itemId, unitId, quantity }) => ({ itemId, unitId, quantity })),
  });
  const apply = async (): Promise<((lines: DraftItem[]) => DraftItem[]) | undefined> => {
    if (sale.off || applied.current === input || !applySchemesSchema.safeParse(JSON.parse(input)).success) return undefined;
    if (paid.length === 0 && !sale.lines.some((line) => line.fromScheme)) return undefined;
    const result = await api<SchemeResult>(`${path}/schemes/apply`, { method: 'POST', body: JSON.parse(input) });
    const items = await Promise.all(result.free.map(({ itemId }) => api<Item>(`${path}/items/${itemId}`)));
    applied.current = input;
    return (lines) => {
      const given = lines.filter((line) => line.fromScheme);
      const bought = lines
        .filter((line) => !line.fromScheme)
        .map((line) => {
          const schemeDiscount = result.discounts.find(({ itemId }) => itemId === line.itemId)?.discount ?? '';
          // Never over a discount that a person typed.
          if (line.free || line.sourceId || line.deliveryLineId || line.discount !== line.schemeDiscount) return line;
          return { ...line, discount: schemeDiscount, schemeDiscount };
        });
      const free = items.map((item, index) => {
        const quantity = result.free[index]?.quantity ?? '';
        const before = given.find((line) => line.itemId === item.id);
        return before
          ? { ...before, unitId: item.unitId, quantity }
          : draftOf(item, { quantity, price: '0', free: true, fromScheme: true });
      });
      return [...bought, ...free];
    };
  };
  const latest = useRef(apply);
  useEffect(() => {
    latest.current = apply;
  });
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      latest.current().then(
        (part) => {
          if (current) setError(undefined);
          if (part) change(part);
        },
        (e: unknown) => current && setError(toApiError(e)),
      );
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when what is bought changes
  }, [input, sale.off]);
  // The stock of a line that a scheme added.
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const line of sale.lines) {
      if (!line.fromScheme || line.stock !== null || asked.current.has(line.key)) continue;
      asked.current.add(line.key);
      onAdded({ id: line.itemId }, line.key);
    }
  });
  return {
    error,
    /** For saving before the answer came: the lines with everything the schemes give. `undefined`: could not be worked out. */
    settle: async (): Promise<DraftItem[] | undefined> => {
      try {
        const part = await apply();
        const lines = part ? part([...sale.lines]) : [...sale.lines];
        if (part) change(() => lines);
        return lines;
      } catch (e) {
        setError(toApiError(e));
        return undefined;
      }
    },
  };
}
/** Who made the sale. The customer's own salesperson unless someone chooses. Not there while a company has no salespeople. */
export function SalespersonField(props: {
  partyId: string | undefined;
  /** From the order. `undefined`: ask the customer. */
  usual?: string | null | undefined;
  /** `undefined`: nothing chosen here. */
  value: string | null | undefined;
  onPick: (id: string | null) => void;
}) {
  const t = useTranslations('salespeople');
  const { path } = useCompany();
  const { data } = useLoad<Salesperson[]>(`${path}/salespeople`);
  const party = useLoad<Party>(props.partyId && data?.length && props.usual === undefined ? `${path}/parties/${props.partyId}` : null);
  if (!data?.length) return null;
  const value = props.value === undefined ? (props.usual ?? party.data?.salespersonId ?? null) : props.value;
  return (
    <SelectField
      name="salesperson"
      value={value}
      options={data.filter((row) => row.isActive || row.id === value).map(({ id, name }) => ({ value: id, label: name }))}
      empty={t('nobody')}
      onEmpty={() => props.onPick(null)}
      onPick={props.onPick}
    />
  );
}

/** Opens WhatsApp with a message ready. The person presses send there. */
export function whatsappUrl(phone: string | null, text: string): string {
  const digits = (phone ?? '').replaceAll(/\D/g, '');
  return `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}?${new URLSearchParams({ text })}`;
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
    print: (id: string, copies?: 'all') => window.open(`/api/v1${base(id)}/pdf?${new URLSearchParams({ language: locale, ...statement, ...(copies ? { copies } : {}) })}`, '_blank'),
    whatsapp: (document: { id: string; number: string | null; phone: string | null }) => {
      setError(undefined);
      // Opened at once: browsers block windows that open after waiting for the server.
      const tab = window.open('', '_blank');
      api<{ url: string }>(`${base(document.id)}/link`, { method: 'POST', ...(statement ? { body: statement } : {}) }).then(
        ({ url }) => {
          const target = whatsappUrl(document.phone, t(statement ? 'shareStatement' : 'shareText', { number: document.number ?? '', url }));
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
      {props.resource === 'invoices' ? (
        <button type="button" onClick={() => print(document.id, 'all')}>
          {t('printAll')}
        </button>
      ) : null}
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
  /** The long agreement the order draws from. */
  agreementId?: string;
  party?: Picked;
  lines?: DraftItem[];
  quotationId?: string;
  salespersonId?: string | null;
  notes?: string | null;
  /** The quotation or order being changed. */
  replaces?: { id: string; dueDate: string; reference: string; notes: string; warehouseId: string };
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
    warehouseId: start?.replaces?.warehouseId ?? (null as string | null),
    salespersonId: undefined as string | null | undefined,
    dueDate: start?.replaces?.dueDate ?? '',
    reference: start?.replaces?.reference ?? '',
    notes: start?.replaces?.notes ?? start?.notes ?? '',
    lines: start?.lines ?? [],
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const fill = useSalePrice(values.party?.id, warehouseId, (key, part) => change(({ lines }) => ({ lines: patchLine(lines, key, part) })));
  const schemes = useSchemes(
    // An order follows its quotation, whatever schemes came or went.
    { partyId: values.party?.id, date: values.date, lines: values.lines, off: start?.quotationId !== undefined },
    (part) => change(({ lines }) => ({ lines: part(lines) })),
    fill,
  );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const ready = await schemes.settle();
    if (!ready) return;
    const input = {
      kind,
      quotationId: start?.quotationId ?? null,
      replacesId: start?.replaces?.id ?? null,
      agreementId: start?.agreementId ?? null,
      date: values.date,
      partyId: values.party?.id,
      warehouseId,
      salespersonId: values.salespersonId,
      dueDate: values.dueDate || null,
      reference: values.reference,
      notes: values.notes,
      lines: ready.map(({ itemId, unitId, quantity, price, discount, free }) => ({ itemId, unitId, quantity, price, discount: discount || '0', free })),
    };
    if (!check(createSalesOrderSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/sales-orders`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={start?.replaces ? t('documents.change') : t(`sales.add.${kind}`)} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {start?.replaces ? <p className="note">{t('documents.changeHelp')}</p> : null}
        <PartyField kind="customer" value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party, salespersonId: undefined })} />
        <ItemLines lines={values.lines} wrong={wrong} show={['price', 'discount', 'stock', 'free']} onPicked={fill} onChange={(lines) => set({ lines })} />
        <div className="grid2">
          <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name={kind === 'order' ? 'wantedBy' : 'validUntil'} type="date" min={values.date} value={values.dueDate} wrong={wrong.has('dueDate')} onText={(dueDate) => set({ dueDate })} />
          <TextField name="customerReference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <SalespersonField partyId={values.party?.id} usual={start?.salespersonId} value={values.salespersonId} onPick={(salespersonId) => set({ salespersonId })} />
          <TextField span name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <p className="num">
          <strong>{t('documents.lineTotal', { amount: rupees(sumOf(values.lines).toString()) })}</strong>
        </p>
        <ErrorNote error={warehouses.error ?? schemes.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !warehouses.list}>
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
  const schemes = useSchemes(
    { partyId: values.party?.id, date: values.date, lines: values.lines, off: order !== undefined },
    (part) => change(({ lines }) => ({ lines: part(lines) })),
    fill,
  );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const ready = await schemes.settle();
    if (!ready) return;
    const input = {
      date: values.date,
      partyId: values.party?.id,
      warehouseId,
      orderId: order?.id ?? null,
      reason: values.reason,
      reference: values.reference,
      lines: ready.map(({ itemId, unitId, quantity, price, discount, free, batchId, sourceId }) => ({
        itemId,
        unitId,
        quantity,
        price,
        discount: discount || '0',
        free,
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
          show={['price', 'discount', 'stock', 'batch', 'free']}
          onPicked={fill}
          onChange={(lines) => set({ lines })}
        />
        <div className="grid2">
          <TextField span name="deliveryReason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <TextField name="transport" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
        </div>
        <ErrorNote error={warehouses.error ?? schemes.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !warehouses.list}>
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

/** E-invoice and e-way bill of one document. */
export function EDocuments({ sourceId }: { sourceId: string }) {
  const t = useTranslations('eDocuments');
  const { path } = useCompany();
  const { data } = useLoad<EDocument[]>(`${path}/e-documents?sourceId=${sourceId}`);
  if (!data?.length) return null;
  return (
    <ul className="list">
      {data.map((document) => (
        <li key={document.id}>
          {t(`kinds.${document.kind}`)} <EDocumentStatus document={document} />
        </li>
      ))}
    </ul>
  );
}
