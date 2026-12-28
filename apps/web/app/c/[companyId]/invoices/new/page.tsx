'use client';
import {
  createInvoiceSchema,
  type CustomerTerms,
  GST_PARTS,
  type InvoicePreview,
  type Item,
  type ItemGroup,
  type Party,
  type PostResult,
  type SalesOrder,
  todayInIndia,
  type Uninvoiced,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useEffect, useRef, useState } from 'react';
import { useCompany } from '../../../../../components/company.tsx';
import { Totals } from '../../../../../components/documents.tsx';
import { CheckField, SelectField, TextField, useForm } from '../../../../../components/form.tsx';
import { ItemDialog } from '../../../../../components/item-form.tsx';
import { type DraftItem, draftOf, draftsToSend, ItemLines, useWarehouses, WarehouseField } from '../../../../../components/item-lines.tsx';
import { PartyDialog } from '../../../../../components/party-page.tsx';
import { PartyField, type Picked } from '../../../../../components/pickers.tsx';
import { SalespersonField, ShareButtons, patchLine, useSalePrice, useSchemes, useSharing } from '../../../../../components/sales.tsx';
import { useSession } from '../../../../../components/session.tsx';
import { ErrorNote, Loading } from '../../../../../components/ui.tsx';
import { api, type ApiError, toApiError } from '../../../../../lib/api.ts';
import { readDraft, writeDraft } from '../../../../../lib/drafts.ts';
import { rupees } from '../../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../../lib/hooks.ts';

interface Draft {
  party: Picked | null;
  orderId: string | null;
  orderNumber: string | null;
  date: string;
  dueDate: string | null;
  warehouseId: string | null;
  /** `undefined`: the usual one. */
  salespersonId?: string | null | undefined;
  orderSalespersonId?: string | null;
  reference: string;
  notes: string;
  shipTo: number | null;
  sentToAnother: boolean;
  charges: string;
  lines: DraftItem[];
}
const empty = (): Draft => ({
  party: null,
  orderId: null,
  orderNumber: null,
  date: todayInIndia(),
  dueDate: null,
  warehouseId: null,
  reference: '',
  notes: '',
  shipTo: null,
  sentToAnother: false,
  charges: '',
  lines: [],
});
const isDraft = (value: unknown): value is Draft => typeof value === 'object' && value !== null && Array.isArray((value as Draft).lines) && 'party' in value;

export default function NewInvoicePage() {
  return (
    <Suspense>
      <Start />
    </Suspense>
  );
}

/** Collects what the invoice starts with: an order, a customer, or work left in this browser. */
function Start() {
  const { path, company } = useCompany();
  const { user } = useSession();
  const router = useRouter();
  const search = useSearchParams();
  const order = search.get('order');
  const party = search.get('party');
  const draftKey = `${company.id}:${user.id}:invoice`;
  const [state, setState] = useState<{ draft?: Draft; error?: ApiError; round: number }>({ round: 0 });
  const load = async (): Promise<Draft> => {
    if (order) {
      const source = await api<SalesOrder>(`${path}/sales-orders/${order}`);
      return {
        ...empty(),
        party: { id: source.partyId, name: source.party },
        orderId: source.id,
        orderNumber: source.number,
        warehouseId: source.warehouseId,
        orderSalespersonId: source.salespersonId,
        reference: source.reference ?? '',
        lines: await draftsToSend(path, source),
      };
    }
    if (party) {
      const { id, name } = await api<Party>(`${path}/parties/${party}`);
      return { ...empty(), party: { id, name } };
    }
    const kept = readDraft(draftKey);
    return isDraft(kept) ? { ...empty(), ...kept } : empty();
  };
  useEffect(() => {
    let current = true;
    load().then(
      (draft) => current && setState((s) => ({ draft, round: s.round + 1 })),
      (error: unknown) => current && setState((s) => ({ error: toApiError(error), round: s.round })),
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- starts again only for another order or customer
  }, [order, party, path]);
  if (state.error) return <ErrorNote error={state.error} />;
  if (!state.draft) return <Loading />;
  return (
    <InvoiceForm
      key={state.round}
      start={state.draft}
      keep={(draft) => writeDraft(draftKey, draft)}
      onNew={() => {
        writeDraft(draftKey, null);
        if (order || party) router.replace(`/c/${company.id}/invoices/new`);
        else setState((s) => ({ draft: empty(), round: s.round + 1 }));
      }}
    />
  );
}

function InvoiceForm({ start, keep, onNew }: { start: Draft; keep: (draft: Draft | null) => void; onNew: () => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const { values, set, change, wrong, check } = useForm(start);
  const [result, setResult] = useState<PostResult>();
  const [adding, setAdding] = useState<'customer' | 'item'>();
  const save = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const partyId = values.party?.id;
  const terms = useCustomer<CustomerTerms>(partyId && `${path}/customers/${partyId}/terms`);
  const delivered = useCustomer<Uninvoiced>(partyId && can('deliveries.view') ? `${path}/uninvoiced?partyId=${partyId}` : undefined);
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const dueDate = values.dueDate ?? addDays(values.date, terms?.creditDays ?? 0);
  const patch = (key: string, part: (line: DraftItem) => Partial<DraftItem>) => change(({ lines }) => ({ lines: patchLine(lines, key, part) }));
  const fill = useSalePrice(partyId, warehouseId, patch);

  const inputOf = (lines: readonly DraftItem[]) => ({
    date: values.date,
    dueDate,
    partyId,
    warehouseId,
    orderId: values.orderId,
    salespersonId: values.salespersonId,
    reference: values.reference,
    notes: values.notes,
    shipTo: values.shipTo,
    sentToAnother: values.sentToAnother && values.shipTo !== null,
    charges: values.charges || '0',
    lines: lines.map(({ itemId, unitId, quantity, price, discount, free, batchId, sourceId, deliveryLineId }) => ({
      itemId,
      unitId,
      quantity,
      price,
      discount: discount || '0',
      free,
      batchId,
      orderLineId: sourceId,
      deliveryLineId,
    })),
  });
  const preview = usePreview(path, inputOf(values.lines), busy);
  const schemes = useSchemes(
    { partyId, date: values.date, lines: values.lines, off: values.orderId !== null },
    (part) => change(({ lines }) => ({ lines: part(lines) })),
    fill,
  );

  const posted = result !== undefined;
  useEffect(() => {
    if (!posted) keep(values.party || values.lines.length > 0 ? values : null);
  }, [keep, posted, values]);

  const focus = (selector: string) => form.current?.querySelector<HTMLElement>(selector)?.focus();
  // The customer is known: go on to the goods.
  const ready = values.party !== null;
  useEffect(() => {
    if (ready) form.current?.querySelector<HTMLElement>('.items [role="combobox"]')?.focus();
    else form.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
  }, [ready]);

  const mayAddCustomer = can('customers.manage');
  const mayAddItem = can('items.manage');
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    const ready = await schemes.settle();
    if (!ready) return;
    const input = inputOf(ready);
    if (!check(createInvoiceSchema, input)) return;
    const made = await run<PostResult>('POST', `${path}/invoices`, input);
    if (!made) return;
    keep(null);
    setResult(made);
  };
  const left = (delivered ?? []).filter((line) => !values.lines.some((l) => l.deliveryLineId === line.id));
  const addDelivered = async () => {
    const items = await Promise.all([...new Set(left.map((l) => l.itemId))].map((id) => api<Item>(`${path}/items/${id}`)));
    const drafts = left.flatMap((line) => {
      const item = items.find(({ id }) => id === line.itemId);
      return item
        ? [draftOf(item, { unitId: line.unitId, quantity: line.left, price: line.price, discount: line.discount === '0' ? '' : line.discount, free: line.free, deliveryLineId: line.id })]
        : [];
    });
    change(({ lines }) => ({ lines: [...lines, ...drafts] }));
  };

  if (result) return <Posted result={result} partyId={partyId} onNew={onNew} />;
  return (
    <>
      <div className="row between">
        <h1>{t('sales.addInvoice')}</h1>
        {values.party || values.lines.length > 0 ? (
          <button type="button" onClick={onNew}>
            {t('sales.startOver')}
          </button>
        ) : null}
      </div>
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.defaultPrevented) {
            event.preventDefault();
            void submit();
          }
          if (event.altKey && event.code === 'KeyC') {
            const next = ready ? (mayAddItem ? 'item' : undefined) : mayAddCustomer ? 'customer' : undefined;
            if (next) {
              event.preventDefault();
              setAdding(next);
            }
          }
        }}
      >
        <div className="stack tight">
          <PartyField kind="customer" value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party, salespersonId: undefined, shipTo: null, sentToAnother: false, dueDate: null })} />
          {terms ? <Terms terms={terms} /> : null}
        </div>
        {values.orderNumber ? <p>{t('sales.fromOrder', { number: values.orderNumber })}</p> : null}
        {!values.party && mayAddCustomer ? <p className="small muted wide-only">{t('sales.altCustomer')}</p> : null}
        {left.length > 0 ? (
          <div className="note row">
            <span>{t('sales.deliveredBefore', { count: left.length })}</span>
            <button type="button" onClick={() => void addDelivered()}>
              {t('sales.addDelivered')}
            </button>
          </div>
        ) : null}
        <div className="items">
          <ItemLines
            lines={values.lines}
            wrong={wrong}
            show={['price', 'discount', 'stock', 'batch', 'free']}
            warehouseId={warehouseId}
            onPicked={fill}
            onFinish={() => save.current?.focus()}
            onChange={(lines) => set({ lines })}
          />
          {mayAddItem ? <p className="small muted wide-only">{t('sales.altItem')}</p> : null}
        </div>
        <details>
          <summary>{t('sales.more')}</summary>
          <div className="grid2 inside">
            <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
            <TextField name="dueDate" type="date" min={values.date} value={dueDate} wrong={wrong.has('dueDate')} onText={(text) => set({ dueDate: text || null })} />
            <TextField name="charges" inputMode="decimal" className="num" value={values.charges} wrong={wrong.has('charges')} onText={(charges) => set({ charges })} />
            <TextField name="customerReference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
            <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
            <SalespersonField partyId={partyId} usual={values.orderSalespersonId} value={values.salespersonId} onPick={(salespersonId) => set({ salespersonId })} />
            {terms && terms.addresses.length > 0 ? (
              <SelectField
                name="shipTo"
                value={values.shipTo === null ? null : String(values.shipTo)}
                options={terms.addresses.map((a) => ({ value: String(a.position), label: a.text ? `${a.label}: ${a.text}` : a.label }))}
                empty={t('sales.sameAddress')}
                onEmpty={() => set({ shipTo: null, sentToAnother: false })}
                onPick={(position) => set({ shipTo: Number(position) })}
              />
            ) : null}
            <TextField span name="printedNote" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
          </div>
          {values.shipTo === null ? null : (
            <CheckField label={t('sales.sentToAnother')} checked={values.sentToAnother} onCheck={(sentToAnother) => set({ sentToAnother })} />
          )}
        </details>
        <PreviewBox preview={preview} />
        <ErrorNote error={warehouses.error ?? schemes.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <div className="bar row between">
          <span className="total">{preview.data ? t('sales.total', { amount: rupees(preview.data.total) }) : '₹–'}</span>
          <button ref={save} type="submit" className="primary" disabled={busy || !warehouses.list}>
            {t('sales.post')}
          </button>
        </div>
      </form>
      {adding === 'customer' ? (
        <PartyDialog
          id={undefined}
          kind="customer"
          onClose={() => setAdding(undefined)}
          onDone={(name, { id }) => {
            setAdding(undefined);
            set({ party: { id, name } });
          }}
        />
      ) : null}
      {adding === 'item' ? (
        <NewItem
          onClose={() => {
            setAdding(undefined);
            focus('.items [role="combobox"]');
          }}
          onDone={(item) => {
            const line = draftOf(item);
            change(({ lines }) => ({ lines: [...lines, line] }));
            fill(item, line.key);
            setAdding(undefined);
          }}
        />
      ) : null}
    </>
  );
}

function NewItem({ onClose, onDone }: { onClose: () => void; onDone: (item: Item) => void }) {
  const { path } = useCompany();
  const groups = useLoad<ItemGroup[]>(`${path}/item-groups`);
  if (!groups.data) return null;
  return <ItemDialog id={undefined} groups={groups.data} onClose={onClose} onDone={(_, item) => onDone(item)} />;
}

function Terms({ terms }: { terms: CustomerTerms }) {
  const check = useTranslations('gstinCheck');
  const t = useTranslations('sales');
  const nothing = terms.due === '0.00' && terms.advance === '0.00';
  return (
    <p className="row small">
      <span>{nothing ? t('owesNothing') : terms.due === '0.00' ? null : t('owes', { amount: rupees(terms.due) })}</span>
      {terms.overdue === '0.00' ? null : <strong className="hint-error">{t('late', { amount: rupees(terms.overdue), days: terms.overdueDays })}</strong>}
      {terms.advance === '0.00' ? null : <span>{t('advance', { amount: rupees(terms.advance) })}</span>}
      {terms.creditLeft === null ? null : (
        <span className={terms.creditLeft.startsWith('-') ? 'hint-error' : 'muted'}>{t('creditLeft', { amount: rupees(terms.creditLeft) })}</span>
      )}
      {terms.gstinStatus && terms.gstinStatus !== 'active' ? (
        <strong className="hint-error">{check('warn', { status: check(terms.gstinStatus) })}</strong>
      ) : null}
      {terms.cheques === '0.00' ? null : <span className="muted">{t('cheques', { amount: rupees(terms.cheques) })}</span>}
    </p>
  );
}

function PreviewBox({ preview }: { preview: Preview }) {
  const t = useTranslations();
  const { data, error } = preview;
  if (error) return <ErrorNote error={error} />;
  if (!data) return null;
  const row = (label: string, amount: string): [string, string] | false => (amount === '0.00' ? false : [label, amount]);
  return (
    <div className="stack tight" aria-live="polite">
      <Totals
        rows={[
          [t('sales.goods'), data.goodsTotal],
          row(t('sales.charges'), data.charges),
          ...GST_PARTS.map((part) => row(t(`gst.parts.${part}`), data[part])),
          row(t('purchases.roundOff'), data.roundOff),
          [t('dues.total'), data.total],
        ]}
      />
      {data.placeOfSupply ? <p className="small muted">{t('sales.place', { state: t(`states.${data.placeOfSupply}`) })}</p> : null}
      {data.overCredit ? <p className="hint-error">{t('sales.overCredit', { amount: rupees(data.overCredit) })}</p> : null}
      {data.overdueDays ? <p className="hint-error">{t('sales.overdueStop', { days: data.overdueDays })}</p> : null}
      {data.belowCost.length ? <p className="hint-error">{t('sales.belowCost', { items: data.belowCost.join(', ') })}</p> : null}
      {data.fictional ? <p className="hint-error">{t('gst.fictional')}</p> : null}
    </div>
  );
}

/** After posting: print, send or go on, each with one key. */
function Posted({ result, partyId, onNew }: { result: PostResult; partyId: string | undefined; onNew: () => void }) {
  const t = useTranslations('sales');
  const money = useTranslations('money');
  const { company, path } = useCompany();
  const party = useCustomer<Party>(partyId && `${path}/parties/${partyId}`);
  const sharing = useSharing('invoices');
  const title = useRef<HTMLHeadingElement>(null);
  const invoice = result.status === 'posted' ? { id: result.id, number: result.number, phone: party?.phone ?? null } : undefined;
  useEffect(() => title.current?.focus(), []);
  useEffect(() => {
    const act = (event: KeyboardEvent) => {
      const typing = event.target instanceof Element && event.target.closest('input, select, textarea, dialog');
      if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
      const actions: Partial<Record<string, () => void>> = {
        KeyN: onNew,
        ...(invoice ? { KeyP: () => sharing.print(invoice.id), KeyW: () => sharing.whatsapp(invoice) } : {}),
      };
      const action = actions[event.code];
      if (!action) return;
      event.preventDefault();
      action();
    };
    document.addEventListener('keydown', act);
    return () => document.removeEventListener('keydown', act);
  });
  return (
    <div className="panel stack">
      <h1 ref={title} tabIndex={-1}>
        {invoice ? t('posted', { number: invoice.number ?? '' }) : money('sent')}
      </h1>
      <div className="row">
        <button type="button" className="primary" onClick={onNew}>
          {t('next')}
        </button>
        {invoice ? <ShareButtons resource="invoices" mayShare document={invoice} /> : null}
        {invoice ? <Link href={`/c/${company.id}/invoices?open=${invoice.id}`}>{t('openInvoice')}</Link> : null}
      </div>
      <ErrorNote error={sharing.error} />
      <p className="small muted wide-only">{t(invoice ? 'keysAfter' : 'keysWaiting')}</p>
    </div>
  );
}

/** Loads something about the chosen customer. Nothing is shown when it is not there yet. */
function useCustomer<T>(path: string | undefined) {
  const [state, setState] = useState<{ path: string; data: T }>();
  useEffect(() => {
    if (!path) return;
    let current = true;
    api<T>(path).then(
      (data) => current && setState({ path, data }),
      () => undefined, // Only a help. The server checks credit and deliveries again.
    );
    return () => {
      current = false;
    };
  }, [path]);
  return state && state.path === path ? state.data : undefined;
}

interface Preview {
  data?: InvoicePreview;
  error?: ApiError;
}
/** The server works out GST and the total; the page never does its own tax. */
function usePreview(path: string, input: object, posting: boolean): Preview {
  const text = createInvoiceSchema.safeParse(input).success ? JSON.stringify(input) : '';
  const [state, setState] = useState<Preview & { text: string }>({ text: '' });
  useEffect(() => {
    // Not while posting: the same goods cannot be sold twice.
    if (!text || posting) return;
    let current = true;
    const timer = setTimeout(() => {
      api<InvoicePreview>(`${path}/invoices/preview`, { method: 'POST', body: JSON.parse(text) }).then(
        (data) => current && setState({ text, data }),
        (error: unknown) => current && setState({ text, error: toApiError(error) }),
      );
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path, text, posting]);
  // The last total stays while the next one is on its way, so the page does not jump.
  return text ? state : {};
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(value.getTime())) return date;
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
