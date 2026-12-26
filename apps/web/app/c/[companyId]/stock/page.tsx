'use client';
import { decimal, type Movement, reorderSchema, type StockCard, type StockRow, warehouseLevelSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, Suspense, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DownloadButton } from '../../../../components/download.tsx';
import { SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { useWarehouses } from '../../../../components/item-lines.tsx';
import { useOpenRecord } from '../../../../components/master-list.tsx';
import { Dialog, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad, usePages } from '../../../../lib/hooks.ts';

const SHOW = ['in_stock', 'all', 'low'] as const;

export default function StockPage() {
  return (
    <Suspense>
      <Stock />
    </Suspense>
  );
}

function Stock() {
  const t = useTranslations();
  const { path } = useCompany();
  const { open, show: openItem, close } = useOpenRecord();
  const [q, setQ] = useState('');
  const [show, setShow] = useState<(typeof SHOW)[number]>('in_stock');
  const [warehouseId, setWarehouseId] = useState('');
  const warehouses = useWarehouses();
  const query = new URLSearchParams({ q, show, ...(warehouseId ? { warehouseId } : {}) });
  const list = usePages<StockRow & { id: string }>(`${path}/stock?${query}`);
  const costs = list.items?.some((row) => row.value !== null);
  const promised = list.items?.some((row) => row.promised !== '0');
  return (
    <>
      <div className="row between">
        <h1>{t('nav.stock')}</h1>
        <DownloadButton path={`${path}/stock/export?${query}`} />
      </div>
      <div className="row">
        <input type="search" aria-label={t('masters.search')} placeholder={t('masters.search')} value={q} onChange={(event) => setQ(event.target.value)} />
        <select aria-label={t('masters.status')} value={show} onChange={(event) => setShow(SHOW.find((s) => s === event.target.value) ?? 'in_stock')}>
          {SHOW.map((value) => (
            <option key={value} value={value}>
              {t(`stock.show.${value}`)}
            </option>
          ))}
        </select>
        {warehouses.list && warehouses.list.length > 1 ? (
          <select aria-label={t('fields.warehouse')} value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)}>
            <option value="">{t('stock.allWarehouses')}</option>
            {warehouses.list.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.items && !list.error ? <Loading /> : null}
      {list.items?.length === 0 ? <p className="muted">{t(q || show !== 'in_stock' || warehouseId ? 'masters.none' : 'stock.empty')}</p> : null}
      {list.items?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('documents.item')}</th>
                <th className="num">{t('stock.inStock')}</th>
                {promised ? <th className="num">{t('stock.promised')}</th> : null}
                <th className="num">{t('stock.reorderLevel')}</th>
                {costs ? <th className="num">{t('stock.value')}</th> : null}
              </tr>
            </thead>
            <tbody>
              {list.items.map((row) => (
                <tr key={row.itemId}>
                  <td>
                    <button type="button" className="link" onClick={() => openItem(row.itemId)}>
                      {row.name}
                    </button>{' '}
                    <span className="small muted">{row.sku}</span>
                  </td>
                  <td className="num" data-label={t('stock.inStock')}>
                    {row.quantity} {row.unit}
                  </td>
                  {promised ? (
                    <td className="num" data-label={t('stock.promised')}>
                      {row.promised}
                    </td>
                  ) : null}
                  <td className="num" data-label={t('stock.reorderLevel')}>
                    {row.reorderLevel ?? '–'}
                  </td>
                  {costs ? (
                    <td className="num" data-label={t('stock.value')}>
                      {rupees(row.value ?? '0')}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {open ? (
        <ItemCard
          key={open}
          id={open}
          onClose={() => {
            close();
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}

function ItemCard({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<StockCard>(`${path}/stock/${id}`);
  const named = useNamedWarehouses();
  const shelvesOf = ({ quantity, shelves, waiting }: StockCard['places'][number]) => {
    const unsorted = shelves.reduce((left, shelf) => left.minus(shelf.quantity), decimal(quantity).minus(waiting));
    return [...(waiting === '0' ? [] : [t('picking.waitingGoods', { quantity: waiting })]), ...shelves.map((shelf) => `${shelf.code}: ${shelf.quantity}`), ...(unsorted.isZero() ? [] : [`${t('shelves.unsorted')}: ${unsorted.toFixed()}`])].join(', ');
  };
  return (
    <Dialog wide title={data?.name ?? t('app.loading')} onClose={onClose}>
      <ErrorNote error={error} onRetry={reload} />
      {data ? (
        <div className="stack">
          <dl className="facts">
            <div>
              <dt>{t('stock.inStock')}</dt>
              <dd>
                {data.quantity} {data.unit}
              </dd>
            </div>
            {data.averageCost !== null ? (
              <div>
                <dt>{t('stock.averageCost')}</dt>
                <dd>₹{rupees(data.averageCost)}</dd>
              </div>
            ) : null}
            {data.value !== null ? (
              <div>
                <dt>{t('stock.value')}</dt>
                <dd>₹{rupees(data.value)}</dd>
              </div>
            ) : null}
          </dl>
          <h3>{t('stock.where')}</h3>
          {data.places.length === 0 ? (
            <p className="muted">{t('stock.nowhere')}</p>
          ) : (
            <ul className="list">
              {data.places.map((place) => (
                <li key={`${place.warehouseId}${place.batchId}`} className="row between">
                  <span>
                    {named.has(place.warehouseId) || !place.warehouse.endsWith('(system)') ? place.warehouse : t('stock.onTheWay')}{' '}
                    <span className="small muted">
                      {[place.number, place.expiryDate ? t('documents.expires', { date: format.date(place.expiryDate) }) : null].filter(Boolean).join(', ')}
                    </span>
                    {place.shelves.length > 0 || place.waiting !== '0' ? <span className="small muted block">{shelvesOf(place)}</span> : null}
                  </span>
                  <span className="num">
                    {place.quantity} {data.unit}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {can('items.manage') ? <Reminder key={JSON.stringify(data.reorder)} card={data} onDone={reload} /> : null}
          {can('items.manage') ? <Minimum card={data} onDone={reload} /> : null}
          <h3>{t('stock.history')}</h3>
          <History id={id} />
        </div>
      ) : error ? null : (
        <Loading />
      )}
    </Dialog>
  );
}

/** Warehouses people can see. Goods anywhere else are on the way between two of them. */
function useNamedWarehouses() {
  const { path } = useCompany();
  const { data } = useLoad<{ id: string }[]>(`${path}/warehouses`);
  return new Set(data?.map(({ id }) => id));
}

function Reminder({ card, onDone }: { card: StockCard; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ level: card.reorder?.level ?? '', orderQuantity: card.reorder?.orderQuantity ?? '' });
  const save = async (rule: typeof values | null) => {
    if (!check(reorderSchema, { rule })) return;
    if (await run('PUT', `${path}/stock/${card.itemId}/reorder`, { rule })) onDone();
  };
  return (
    <form
      className="stack tight"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void save(values);
      }}
    >
      <h3>{t('stock.reminder')}</h3>
      <div className="grid2">
        <TextField name="level" inputMode="decimal" value={values.level} wrong={wrong.has('rule.level')} onText={(level) => set({ level })} />
        <TextField name="orderQuantity" inputMode="decimal" value={values.orderQuantity} wrong={wrong.has('rule.orderQuantity')} onText={(orderQuantity) => set({ orderQuantity })} />
      </div>
      <ErrorNote error={error} />
      <div className="row">
        <button type="submit" disabled={busy}>
          {t('app.save')}
        </button>
        {card.reorder ? (
          <button type="button" disabled={busy} onClick={() => void save(null)}>
            {t('stock.stopReminder')}
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** The least each warehouse should hold. Only of use to those who have several. */
function Minimum({ card, onDone }: { card: StockCard; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { list = [], usual } = useWarehouses();
  const { busy, error, run } = useChange();
  const [picked, setPicked] = useState<string>();
  const warehouseId = picked ?? usual;
  const now = card.levels.find((level) => level.warehouseId === warehouseId);
  const [typed, setTyped] = useState<{ minimum?: string; fillTo?: string }>({});
  const [wrong, setWrong] = useState<ReadonlySet<string>>(new Set());
  const values = { minimum: typed.minimum ?? now?.minimum ?? '', fillTo: typed.fillTo ?? now?.fillTo ?? '' };
  if (list.length < 2 || !warehouseId) return null;
  const save = async (rule: typeof values | null) => {
    const read = warehouseLevelSchema.safeParse({ warehouseId, rule });
    setWrong(new Set(read.error?.issues.map((issue) => issue.path.join('.'))));
    if (!read.success || !(await run('PUT', `${path}/stock/${card.itemId}/warehouse-level`, { warehouseId, rule }))) return;
    setTyped({});
    onDone();
  };
  return (
    <form
      className="stack tight"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void save(values);
      }}
    >
      <h3>{t('shelves.minimumTitle')}</h3>
      {card.levels.length > 0 ? (
        <p className="small muted">
          {card.levels
            .map((level) => t('shelves.minimumIs', { warehouse: list.find(({ id }) => id === level.warehouseId)?.name ?? '–', minimum: level.minimum, fillTo: level.fillTo }))
            .join(' ')}
        </p>
      ) : null}
      <SelectField
        name="warehouse"
        value={warehouseId}
        options={list.map(({ id, name }) => ({ value: id, label: name }))}
        onPick={(id) => {
          setPicked(id);
          setTyped({});
          setWrong(new Set());
        }}
      />
      <div className="grid2">
        <TextField name="warehouseMinimum" inputMode="decimal" value={values.minimum} wrong={wrong.has('rule.minimum')} onText={(minimum) => setTyped({ ...typed, minimum })} />
        <TextField name="fillTo" inputMode="decimal" value={values.fillTo} wrong={wrong.has('rule.fillTo')} onText={(fillTo) => setTyped({ ...typed, fillTo })} />
      </div>
      <ErrorNote error={error} />
      <div className="row">
        <button type="submit" disabled={busy}>
          {t('app.save')}
        </button>
        {now ? (
          <button type="button" disabled={busy} onClick={() => void save(null)}>
            {t('masters.remove')}
          </button>
        ) : null}
      </div>
    </form>
  );
}

function History({ id }: { id: string }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const list = usePages<Movement>(`${path}/stock/${id}/movements?`);
  const costs = list.items?.some((row) => row.value !== null);
  if (!list.items) return list.error ? <ErrorNote error={list.error} onRetry={list.reload} /> : <Loading />;
  return (
    <>
      <div className="scroll">
        <table className="cards">
          <thead>
            <tr>
              <th>{t('fields.date')}</th>
              <th>{t('reports.entry')}</th>
              <th className="num">{t('stock.change')}</th>
              <th className="num">{t('stock.balance')}</th>
              {costs ? <th className="num">{t('stock.value')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {list.items.map((row) => (
              <tr key={row.id}>
                <td data-label={t('fields.date')}>{format.date(row.date)}</td>
                <td data-label={t('reports.entry')}>
                  <span>
                    {t(`stock.sources.${row.source}`)}
                    {row.cancels ? ` (${t('stock.cancelled')})` : ''}{' '}
                    <span className="small muted">{[row.number, row.warehouse, row.batch].filter(Boolean).join(', ')}</span>
                  </span>
                </td>
                <td className="num" data-label={t('stock.change')}>
                  {row.quantity}
                </td>
                <td className="num" data-label={t('stock.balance')}>
                  {row.balance}
                </td>
                {costs ? (
                  <td className="num" data-label={t('stock.value')}>
                    {rupees(row.value ?? '0')}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ErrorNote error={list.error} />
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
    </>
  );
}
