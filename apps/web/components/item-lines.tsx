'use client';
import { decimal, type Item, lineAmount, Money, priceSchema, quantitySchema, percentSchema, type SalesOrder, sameCode, type StockCard, type Unit, type Warehouse } from '@erp/shared';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { rupees, useFormat } from '../lib/format.ts';
import { useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, type FieldName, SelectField } from './form.tsx';
import { CameraScan } from './scanner.tsx';
import { SuggestBox } from './search.tsx';

/** One item being typed into a document. */
export interface DraftItem {
  key: string;
  itemId: string;
  name: string;
  /** The item's own unit first, then its packs. */
  units: { id: string; quantity: string }[];
  trackBatch: boolean;
  trackExpiry: boolean;
  unitId: string;
  quantity: string;
  price: string;
  discount: string;
  /** Given free with the rest. */
  free: boolean;
  /** A free line that a scheme added, and that follows the quantity bought. */
  fromScheme: boolean;
  /** The discount a scheme gave. Someone may have typed another one since. */
  schemeDiscount: string;
  batchId: string | null;
  batchNumber: string;
  expiryDate: string;
  mrp: string;
  /** Line of the document this one follows. */
  sourceId: string | null;
  /** On an invoice: the goods left with this delivery. */
  deliveryLineId: string | null;
  /** Free to sell, in the item's own unit. `null`: not known, or a service. */
  stock: string | null;
}

export function draftOf(item: Pick<Item, 'id' | 'name' | 'unitId' | 'packs' | 'trackBatch' | 'trackExpiry'>, more: Partial<DraftItem> = {}): DraftItem {
  return {
    key: crypto.randomUUID(),
    itemId: item.id,
    name: item.name,
    units: [{ id: item.unitId, quantity: '1' }, ...item.packs.map((pack) => ({ id: pack.unitId, quantity: pack.quantity }))],
    trackBatch: item.trackBatch,
    trackExpiry: item.trackExpiry,
    unitId: item.unitId,
    quantity: '',
    price: '',
    discount: '',
    free: false,
    fromScheme: false,
    schemeDiscount: '',
    batchId: null,
    batchNumber: '',
    expiryDate: '',
    mrp: '',
    sourceId: null,
    deliveryLineId: null,
    stock: null,
    ...more,
  };
}

/** Fetches the items of an existing document, to start a new one from it. */
export async function draftsFrom(
  path: string,
  lines: readonly { id: string; itemId: string; unitId: string; quantity: string; price?: string | null; discount?: string; free?: boolean }[],
): Promise<DraftItem[]> {
  const items = await Promise.all([...new Set(lines.map((line) => line.itemId))].map((id) => api<Item>(`${path}/items/${id}`)));
  return lines.flatMap((line) => {
    const item = items.find(({ id }) => id === line.itemId);
    if (!item) return [];
    const { unitId, quantity } = line;
    return [draftOf(item, { unitId, quantity, price: line.price ?? '', discount: line.discount === '0' ? '' : (line.discount ?? ''), free: line.free ?? false, sourceId: line.id })];
  });
}

/** What an order still needs. When goods were picked, exactly those, with their batches, and the services. */
export async function draftsToSend(path: string, order: SalesOrder): Promise<DraftItem[]> {
  const drafts = await draftsFrom(path, order.lines);
  const { ready } = order.picking;
  return order.lines.flatMap((line) => {
    const draft = drafts.find(({ sourceId }) => sourceId === line.id);
    if (!draft || line.pending === '0') return [];
    if (ready.length === 0 || line.service) return [{ ...draft, quantity: line.pending }];
    return ready.filter(({ orderLineId }) => orderLineId === line.id).map(({ unitId, quantity, price, batchId }) => ({ ...draft, key: crypto.randomUUID(), unitId, quantity, price, batchId }));
  });
}

export const batchOf = (line: DraftItem) =>
  line.trackBatch ? { number: line.batchNumber, expiryDate: line.expiryDate || null, mrp: line.mrp || null } : null;

/** The value of a line while it is typed; zero until it makes sense. */
export function amountOf(line: { quantity: string; price: string; discount: string }): Money {
  const discount = line.discount || '0';
  const ok = quantitySchema.safeParse(line.quantity).success && priceSchema.safeParse(line.price).success && percentSchema.safeParse(discount).success;
  return ok ? lineAmount(line.quantity.trim(), line.price.trim(), discount) : Money.ZERO;
}

/** The price of a piece becomes the price of a box, when that comes out exactly. */
function priceIn(line: DraftItem, unitId: string): string {
  const size = (id: string) => line.units.find((unit) => unit.id === id)?.quantity ?? '1';
  if (!priceSchema.safeParse(line.price).success) return line.price;
  const price = decimal(line.price.trim()).times(size(unitId)).dividedBy(size(line.unitId));
  return price.decimalPlaces() <= 4 ? price.toFixed() : '';
}

type Extra = 'free' | 'price' | 'discount' | 'unitCost' | 'newBatch' | 'batch' | 'stock' | 'waste' | 'byproductRate' | 'costShare';

export const sumOf = (lines: readonly DraftItem[]) => Money.sum(lines.map(amountOf));

/**
 * Items of a document, made for the keyboard: type part of a name, Enter, quantity, Enter, next
 * item. Ctrl+Enter saves. Scanning a barcode adds one piece each time.
 */
export function ItemLines(props: {
  lines: DraftItem[];
  onChange: (lines: DraftItem[]) => void;
  /** Problems found, as `lines.0.quantity`. */
  wrong: ReadonlySet<string>;
  /** Where the lines are in the body that was checked. */
  prefix?: string;
  show: readonly Extra[];
  /** For choosing a batch: the warehouse the goods leave. */
  warehouseId?: string | null;
  /** Runs after an item is added, for example to look up its price. */
  onPicked?: (item: Item, key: string) => void;
  /** Enter in the empty item box. */
  onFinish?: () => void;
  /** Lines of an earlier document: no new items. */
  fixed?: boolean;
  /** More boxes for a line. */
  cells?: (line: DraftItem, index: number) => ReactNode;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const units = useLoad<Unit[]>(`${path}/units`);
  const box = useRef<HTMLDivElement>(null);
  const [added, setAdded] = useState<string>();
  const [unknown, setUnknown] = useState<string>();
  const found = useRef(new Map<string, Item>());
  const { lines, show } = props;
  const prefix = props.prefix ?? 'lines';
  const change = (key: string, part: Partial<DraftItem>) =>
    props.onChange(lines.map((line) => (line.key === key ? { ...line, ...part } : line)));
  const add = (item: Item, scanned: boolean) => {
    // A scanned piece counts as one, and the box waits for the next.
    const same = lines.find((line) => line.itemId === item.id && line.unitId === item.unitId && !line.free && !line.sourceId && !line.batchId && !line.batchNumber);
    if (scanned && same && quantitySchema.safeParse(same.quantity).success) {
      change(same.key, { quantity: decimal(same.quantity.trim()).plus(1).toFixed() });
      return;
    }
    const line = draftOf(item, scanned ? { quantity: '1' } : {});
    setAdded(scanned ? undefined : line.key);
    props.onChange([...lines, line]);
    props.onPicked?.(item, line.key);
  };
  const scan = async (code: string) => {
    setUnknown(undefined);
    const page = await api<{ items: Item[] }>(`${path}/items?${new URLSearchParams({ q: code, limit: '8' })}`).catch(() => null);
    const item = page?.items.find((each) => sameCode(code, each.barcode) || sameCode(code, each.sku));
    if (item) add(item, true);
    else setUnknown(code);
  };
  const next = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement) || event.target.role === 'combobox') return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      event.target.form?.requestSubmit();
      return;
    }
    const finder = box.current?.querySelector<HTMLElement>('[role="combobox"]');
    if (!finder) return;
    event.preventDefault();
    finder.focus();
  };
  const cell = (line: DraftItem, index: number, name: FieldName, value: string, field: keyof DraftItem, more: { type?: string; short?: string; path?: string } = {}) => {
    const bad = props.wrong.has(`${prefix}.${index}.${more.path ?? field}`);
    return (
      <label>
        <span className="small muted">{t(`fields.${name}`)}</span>
        <input
          className={more.type ? undefined : 'num'}
          type={more.type ?? 'text'}
          inputMode={more.type || field === 'batchNumber' ? undefined : 'decimal'}
          autoComplete="off"
          autoFocus={field === 'quantity' && added === line.key}
          aria-label={t('documents.of', { field: t(`fields.${name}`), name: line.name })}
          aria-invalid={bad}
          value={value}
          onChange={(event) => change(line.key, { [field]: event.target.value })}
        />
      </label>
    );
  };
  return (
    <div className="stack tight" ref={box} onKeyDown={next}>
      {lines.map((line, index) => (
        <div key={line.key} className="goods">
          <div className="row between">
            <span>
              <strong>{line.name}</strong>{' '}
              {show.includes('stock') && line.stock !== null ? (
                <span className={Number(line.stock) > 0 ? 'small muted' : 'small hint-error'}>
                  {t('documents.inStock', { quantity: line.stock, unit: units.data?.find(({ id }) => id === line.units[0]?.id)?.code ?? '' })}
                </span>
              ) : null}
            </span>
            <button
              type="button"
              className="plain"
              aria-label={t('documents.removeLine', { name: line.name })}
              onClick={() => props.onChange(lines.filter((other) => other.key !== line.key))}
            >
              <X aria-hidden className="size-5" />
            </button>
          </div>
          <div className="cells">
            {cell(line, index, 'quantity', line.quantity, 'quantity')}
            <label>
              <span className="small muted">{t('fields.unit')}</span>
              <select
                aria-label={t('documents.of', { field: t('fields.unit'), name: line.name })}
                value={line.unitId}
                onChange={(event) => change(line.key, { unitId: event.target.value, ...(show.includes('stock') ? { price: priceIn(line, event.target.value) } : {}) })}
              >
                {line.units.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {units.data?.find(({ id }) => id === unit.id)?.code}
                  </option>
                ))}
              </select>
            </label>
            {show.includes('price') && !line.free ? cell(line, index, 'price', line.price, 'price') : null}
            {show.includes('unitCost') ? cell(line, index, 'unitCost', line.price, 'price', { path: 'unitCost' }) : null}
            {show.includes('discount') && !line.free ? cell(line, index, 'discountPercent', line.discount, 'discount') : null}
            {show.includes('waste') ? cell(line, index, 'wastePercent', line.discount, 'discount', { path: 'waste' }) : null}
            {show.includes('byproductRate') ? cell(line, index, 'byproductRate', line.price, 'price', { path: 'rate' }) : null}
            {show.includes('costShare') ? cell(line, index, 'costShare', line.discount, 'discount', { path: 'share' }) : null}
            {show.includes('newBatch') && line.trackBatch ? (
              <>
                {cell(line, index, 'batchNumber', line.batchNumber, 'batchNumber', { path: 'batch.number' })}
                {cell(line, index, 'expiryDate', line.expiryDate, 'expiryDate', { type: 'date', path: 'batch.expiryDate' })}
                {cell(line, index, 'mrp', line.mrp, 'mrp', { path: 'batch.mrp' })}
              </>
            ) : null}
            {show.includes('batch') && line.trackBatch ? (
              <BatchPicker line={line} warehouseId={props.warehouseId ?? null} onPick={(batchId) => change(line.key, { batchId })} />
            ) : null}
            {props.cells?.(line, index)}
            {show.includes('free') && !props.fixed && !line.sourceId && !line.deliveryLineId ? (
              <CheckField
                label={t('documents.free')}
                checked={line.free}
                onCheck={(free) => change(line.key, { free, price: free ? '0' : '', discount: '', fromScheme: false, schemeDiscount: '' })}
              />
            ) : null}
            {show.includes('price') ? (
              <span className="num amount">{line.free ? t('documents.free') : line.price ? `₹${rupees(amountOf(line).toString())}` : '–'}</span>
            ) : null}
          </div>
        </div>
      ))}
      {props.wrong.has(prefix) ? <p className="hint-error">{t('documents.noLines')}</p> : null}
      {[...props.wrong].some((at) => at.startsWith(`${prefix}.`)) ? <p className="hint-error">{t('masters.fixFields')}</p> : null}
      {props.fixed ? null : (
        <>
          <div className="row add-item">
            <SuggestBox
              {...(props.onFinish ? { onEmptyEnter: props.onFinish } : {})}
              label={t('documents.addItem')}
              find={async (q) => {
                const page = await api<{ items: Item[] }>(`${path}/items?${new URLSearchParams({ q, limit: '8' })}`);
                for (const item of page.items) found.current.set(item.id, item);
                return page.items.map((item) => ({ kind: 'item' as const, id: item.id, name: item.name, detail: item.sku ?? '' }));
              }}
              onPick={({ id }, text) => {
                const item = found.current.get(id);
                if (item) add(item, item.barcode !== null && item.barcode === text);
              }}
            />
            <CameraScan once onCode={(code) => void scan(code)} />
            {unknown ? (
              <span className="hint-error" role="alert">
                {t('scan.noItem', { code: unknown })}
              </span>
            ) : null}
          </div>
          <p className="small muted wide-only">{t('documents.keys')}</p>
        </>
      )}
    </div>
  );
}

function BatchPicker(props: { line: DraftItem; warehouseId: string | null; onPick: (batchId: string | null) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const { data } = useLoad<StockCard>(`${path}/stock/${props.line.itemId}`);
  const places = (data?.places ?? []).filter((place) => place.warehouseId === props.warehouseId && place.batchId);
  return (
    <label className="wide">
      <span className="small muted">{t('fields.batch')}</span>
      <select
        aria-label={t('documents.of', { field: t('fields.batch'), name: props.line.name })}
        value={props.line.batchId ?? ''}
        onChange={(event) => props.onPick(event.target.value || null)}
      >
        <option value="">{t('documents.anyBatch')}</option>
        {places.map(({ batchId, number, expiryDate, quantity }) => (
          <option key={batchId} value={batchId ?? ''}>
            {expiryDate
              ? t('documents.batchExpiry', { number: number ?? '', date: format.date(expiryDate), quantity })
              : t('documents.batchLeft', { number: number ?? '', quantity })}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Warehouses in use, and the one to start with. Forms wait with "Save" until the list is there. */
export function useWarehouses() {
  const { path } = useCompany();
  const { data, error, reload } = useLoad<Warehouse[]>(`${path}/warehouses`);
  const list = data?.filter((warehouse) => warehouse.isActive);
  return { list, error, reload, usual: list?.find((warehouse) => warehouse.isDefault)?.id ?? null };
}

export function WarehouseField(props: {
  name?: 'warehouse' | 'fromWarehouse' | 'toWarehouse';
  warehouses: readonly Warehouse[];
  value: string | null;
  onPick: (id: string) => void;
  wrong?: boolean;
}) {
  return (
    <SelectField
      name={props.name ?? 'warehouse'}
      value={props.value}
      wrong={props.wrong ?? false}
      options={props.warehouses.map(({ id, name }) => ({ value: id, label: name }))}
      onPick={props.onPick}
    />
  );
}
