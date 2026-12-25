'use client';
import { createShelvesSchema, type MoveOnShelves, moveOnShelvesSchema, readShelfCodes, type Shelf, type ShelfMovement, type ShelfStockRow, updateShelfSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { useWarehouses } from '../../../../components/item-lines.tsx';
import { LabelDialog } from '../../../../components/labels.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad, usePages } from '../../../../lib/hooks.ts';

const UNSORTED = 'unsorted';
const keyOf = (row: ShelfStockRow) => `${row.itemId}|${row.batchId}|${row.shelfId}`;
type Open = { is: 'add' } | { is: 'history' } | { is: 'labels' } | { is: 'shelf'; shelf: Shelf } | { is: 'move'; row: ShelfStockRow };

export default function ShelvesPage() {
  return (
    <Suspense>
      <Shelves />
    </Suspense>
  );
}

function Shelves() {
  const t = useTranslations();
  const { path, can } = useCompany();
  const asked = useSearchParams().get('warehouse');
  const [picked, setPicked] = useState(asked);
  const { list: warehouses, usual, error, reload } = useWarehouses();
  const warehouseId = warehouses?.find(({ id }) => id === picked)?.id ?? usual;
  const shelves = useLoad<Shelf[]>(warehouseId && `${path}/warehouses/${warehouseId}/shelves`);
  const [open, setOpen] = useState<Open>();
  const [message, setMessage] = useState<string>();
  const [place, setPlace] = useState('');
  const [q, setQ] = useState('');
  const [version, setVersion] = useState(0);
  const chosen = shelves.data?.find(({ id }) => id === place);
  const close = () => setOpen(undefined);
  const done = (text: string) => {
    close();
    setMessage(text);
    shelves.reload();
    setVersion((v) => v + 1);
  };
  return (
    <>
      <div className="row between">
        <h1>{t('nav.shelves')}</h1>
        <div className="row">
          {shelves.data?.length ? (
            <>
              <button type="button" onClick={() => setOpen({ is: 'labels' })}>
                {t('shelves.labels')}
              </button>
              <button type="button" onClick={() => setOpen({ is: 'history' })}>
                {t('stock.history')}
              </button>
            </>
          ) : null}
          {can('items.manage') && warehouseId ? (
            <button type="button" className="primary" onClick={() => setOpen({ is: 'add' })}>
              {t('shelves.add')}
            </button>
          ) : null}
        </div>
      </div>
      <p className="muted">{t('shelves.help')}</p>
      <Done>{message}</Done>
      <ErrorNote error={error} onRetry={reload} />
      <ErrorNote error={shelves.error} onRetry={shelves.reload} />
      <div className="row">
        {warehouses && warehouses.length > 1 ? (
          <select
            aria-label={t('fields.warehouse')}
            value={warehouseId ?? ''}
            onChange={(event) => {
              setPicked(event.target.value);
              setPlace('');
            }}
          >
            {warehouses.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        ) : null}
        {shelves.data?.length ? (
          <>
            <select aria-label={t('fields.shelf')} value={place} onChange={(event) => setPlace(event.target.value)}>
              <option value="">{t('counts.wholeWarehouse')}</option>
              <option value={UNSORTED}>{t('shelves.unsorted')}</option>
              {shelves.data.map((shelf) => (
                <option key={shelf.id} value={shelf.id}>
                  {shelf.isActive ? shelf.code : `${shelf.code} (${t('masters.off')})`}
                </option>
              ))}
            </select>
            <input type="search" aria-label={t('masters.search')} placeholder={t('masters.search')} value={q} onChange={(event) => setQ(event.target.value)} />
            {chosen && can('items.manage') ? (
              <button type="button" onClick={() => setOpen({ is: 'shelf', shelf: chosen })}>
                {t('masters.edit', { name: chosen.code })}
              </button>
            ) : null}
          </>
        ) : null}
      </div>
      {!shelves.data && !shelves.error && !error ? <Loading /> : null}
      {shelves.data?.length === 0 ? <p>{t('shelves.none')}</p> : null}
      {shelves.data?.length && warehouseId ? (
        <Goods
          key={`${warehouseId}${place}${version}`}
          warehouseId={warehouseId}
          query={{ q, ...(place ? { place } : {}) }}
          shelves={shelves.data}
          onMove={(row) => setOpen({ is: 'move', row })}
          onDone={done}
        />
      ) : null}
      {warehouseId && open?.is === 'add' ? <AddDialog warehouseId={warehouseId} onClose={close} onDone={done} /> : null}
      {warehouseId && open?.is === 'history' ? <HistoryDialog warehouseId={warehouseId} onClose={close} /> : null}
      {warehouseId && open?.is === 'labels' ? (
        <LabelDialog
          title={chosen ? `${t('shelves.labels')}: ${chosen.code}` : t('shelves.labels')}
          from={`warehouses/${warehouseId}/shelf-labels${chosen ? `?shelfId=${chosen.id}` : ''}`}
          onClose={close}
        />
      ) : null}
      {open?.is === 'shelf' ? <ShelfDialog shelf={open.shelf} onClose={close} onDone={done} /> : null}
      {warehouseId && open?.is === 'move' ? (
        <MoveDialog warehouseId={warehouseId} row={open.row} shelves={shelves.data ?? []} onClose={close} onDone={done} />
      ) : null}
    </>
  );
}

const inUse = (shelves: readonly Shelf[]) => shelves.filter((shelf) => shelf.isActive);

/** What lies where. Unsorted goods can all be put away from here at once. */
function Goods(props: {
  warehouseId: string;
  query: Record<string, string>;
  shelves: readonly Shelf[];
  onMove: (row: ShelfStockRow) => void;
  onDone: (message: string) => void;
}) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const at = `${path}/warehouses/${props.warehouseId}`;
  const list = usePages<ShelfStockRow>(`${at}/shelf-stock?${new URLSearchParams(props.query)}`);
  const { busy, error, run } = useChange();
  const [typed, setTyped] = useState<Record<string, { shelfId?: string; quantity?: string }>>({});
  const [bad, setBad] = useState<ReadonlySet<string>>(new Set());
  const mayMove = can('stock.transfer');
  const sorting = mayMove && props.query.place === UNSORTED;
  const targets = inUse(props.shelves);
  const targetOf = (row: ShelfStockRow) => typed[keyOf(row)]?.shelfId ?? targets.find(({ id }) => id === row.suggestedId)?.id ?? '';
  const quantityOf = (row: ShelfStockRow) => typed[keyOf(row)]?.quantity ?? row.quantity;
  const type = (row: ShelfStockRow, change: { shelfId?: string; quantity?: string }) =>
    setTyped((all) => ({ ...all, [keyOf(row)]: { ...all[keyOf(row)], ...change } }));
  const rows = list.items ?? [];
  const ready = rows.filter((row) => targetOf(row) && !row.quantity.startsWith('-'));
  const putAway = async () => {
    const lineOf = (row: ShelfStockRow) => ({ itemId: row.itemId, batchId: row.batchId, fromShelfId: null, toShelfId: targetOf(row), quantity: quantityOf(row) });
    const wrong = new Set(ready.filter((row) => !moveOnShelvesSchema.safeParse({ lines: [lineOf(row)] }).success).map(keyOf));
    setBad(wrong);
    if (wrong.size > 0) return;
    // More lines than one request takes: the rest stays in the list.
    const lines = ready.slice(0, 200).map(lineOf);
    if (await run('POST', `${at}/shelf-moves`, { lines })) props.onDone(t('shelves.putDone', { count: lines.length }));
  };
  if (!list.items) return list.error ? <ErrorNote error={list.error} onRetry={list.reload} /> : <Loading />;
  if (rows.length === 0) return <p className="muted">{t(props.query.q ? 'masters.none' : sorting ? 'shelves.allSorted' : 'shelves.empty')}</p>;
  return (
    <>
      <div className="scroll">
        <table className="cards">
          <thead>
            <tr>
              <th>{t('documents.item')}</th>
              <th>{sorting ? t('fields.toShelf') : t('fields.shelf')}</th>
              <th className="num">{t('fields.quantity')}</th>
              {mayMove && !sorting ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const negative = row.quantity.startsWith('-');
              return (
                <tr key={keyOf(row)}>
                  <td>
                    {row.item}{' '}
                    <span className="small muted">
                      {[row.sku, row.batch, row.expiryDate ? t('documents.expires', { date: format.date(row.expiryDate) }) : null].filter(Boolean).join(', ')}
                    </span>
                  </td>
                  <td data-label={sorting ? t('fields.toShelf') : t('fields.shelf')}>
                    {sorting && !negative ? (
                      <select
                        aria-label={t('documents.of', { field: t('fields.toShelf'), name: row.item })}
                        value={targetOf(row)}
                        onChange={(event) => type(row, { shelfId: event.target.value })}
                      >
                        <option value="">{t('masters.choose')}</option>
                        {targets.map(({ id, code }) => (
                          <option key={id} value={id}>
                            {code}
                          </option>
                        ))}
                      </select>
                    ) : (
                      (row.shelf ?? <span className="tag">{t('shelves.unsorted')}</span>)
                    )}
                  </td>
                  <td className="num" data-label={t('fields.quantity')}>
                    {sorting && !negative ? (
                      <input
                        className="num short"
                        inputMode="decimal"
                        autoComplete="off"
                        aria-label={t('documents.of', { field: t('fields.quantity'), name: row.item })}
                        aria-invalid={bad.has(keyOf(row))}
                        value={quantityOf(row)}
                        onChange={(event) => type(row, { quantity: event.target.value })}
                      />
                    ) : (
                      row.quantity
                    )}{' '}
                    {row.unit}
                  </td>
                  {mayMove && !sorting ? (
                    <td>
                      {negative ? null : (
                        <button type="button" onClick={() => props.onMove(row)} aria-label={t('shelves.moveItem', { name: row.item })}>
                          {t('shelves.move')}
                        </button>
                      )}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {bad.size > 0 ? <p className="hint-error">{t('hints.quantity')}</p> : null}
      <ErrorNote error={error ?? list.error} />
      <div className="row">
        {sorting ? (
          <button type="button" className="primary" disabled={busy || ready.length === 0} onClick={() => void putAway()}>
            {t('shelves.putAway')}
          </button>
        ) : null}
        {list.more ? (
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        ) : null}
      </div>
    </>
  );
}

function MoveDialog(props: {
  warehouseId: string;
  row: ShelfStockRow;
  shelves: readonly Shelf[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const { row } = props;
  const { busy, error, run } = useChange();
  const targets = inUse(props.shelves).filter(({ id }) => id !== row.shelfId);
  const { values, set, wrong, check } = useForm({
    toShelfId: targets.find(({ id }) => id === row.suggestedId)?.id ?? '',
    quantity: row.quantity,
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { itemId, batchId, shelfId } = row;
    const toShelfId = values.toShelfId === UNSORTED ? null : values.toShelfId;
    const input: MoveOnShelves = { lines: [{ itemId, batchId, fromShelfId: shelfId, toShelfId, quantity: values.quantity }] };
    if (!check(moveOnShelvesSchema, input)) return;
    if (await run('POST', `${path}/warehouses/${props.warehouseId}/shelf-moves`, input)) props.onDone(t('shelves.moved', { name: row.item }));
  };
  return (
    <Dialog title={t('shelves.moveItem', { name: row.item })} onClose={props.onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('shelves.isOn', { place: row.shelf ?? t('shelves.unsorted'), quantity: `${row.quantity} ${row.unit}` })}</p>
        <SelectField
          name="toShelf"
          value={values.toShelfId}
          empty={t('masters.choose')}
          onEmpty={() => set({ toShelfId: '' })}
          wrong={wrong.has('lines.0.toShelfId')}
          options={[...(row.shelfId ? [{ value: UNSORTED, label: t('shelves.unsorted') }] : []), ...targets.map(({ id, code }) => ({ value: id, label: code }))]}
          onPick={(toShelfId) => set({ toShelfId })}
        />
        <TextField name="quantity" inputMode="decimal" value={values.quantity} wrong={wrong.has('lines.0.quantity')} onText={(quantity) => set({ quantity })} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('shelves.move')}
        </button>
      </form>
    </Dialog>
  );
}

function AddDialog({ warehouseId, onClose, onDone }: { warehouseId: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ codes: '' });
  const codes = readShelfCodes(values.codes);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(createShelvesSchema, { codes: codes ?? [] })) return;
    const result = await run<{ added: number }>('POST', `${path}/warehouses/${warehouseId}/shelves`, { codes });
    if (result) onDone(t('shelves.added', { count: result.added }));
  };
  return (
    <Dialog title={t('shelves.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField
          name="shelfCodes"
          value={values.codes}
          wrong={wrong.has('codes')}
          note={codes && codes.length > 1 ? t('shelves.willAdd', { count: codes.length, first: codes[0] ?? '', last: codes.at(-1) ?? '' }) : t('shelves.example')}
          onText={(text) => set({ codes: text })}
        />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('shelves.add')}
        </button>
      </form>
    </Dialog>
  );
}

function ShelfDialog({ shelf, onClose, onDone }: { shelf: Shelf; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ code: shelf.code, isActive: shelf.isActive });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, rowVersion: shelf.rowVersion };
    if (!check(updateShelfSchema, input)) return;
    if (await run('PUT', `${path}/shelves/${shelf.id}`, input)) onDone(t('masters.saved', { name: values.code.trim().toUpperCase() }));
  };
  return (
    <Dialog title={t('masters.edit', { name: shelf.code })} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField name="shelf" value={values.code} wrong={wrong.has('code')} onText={(code) => set({ code })} />
        <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

function HistoryDialog({ warehouseId, onClose }: { warehouseId: string; onClose: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const list = usePages<ShelfMovement>(`${path}/warehouses/${warehouseId}/shelf-moves?`);
  return (
    <Dialog wide title={t('stock.history')} onClose={onClose}>
      <div className="stack">
        <ErrorNote error={list.error} onRetry={list.reload} />
        {!list.items && !list.error ? <Loading /> : null}
        {list.items?.length === 0 ? <p className="muted">{t('shelves.noHistory')}</p> : null}
        {list.items?.length ? (
          <div className="scroll">
            <table className="cards">
              <thead>
                <tr>
                  <th>{t('fields.date')}</th>
                  <th>{t('documents.item')}</th>
                  <th>{t('fields.shelf')}</th>
                  <th className="num">{t('stock.change')}</th>
                  <th>{t('reports.entry')}</th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((row) => (
                  <tr key={row.id}>
                    <td data-label={t('fields.date')}>{format.moment(row.at)}</td>
                    <td>
                      {row.item} <span className="small muted">{row.batch}</span>
                    </td>
                    <td data-label={t('fields.shelf')}>{row.shelf}</td>
                    <td className="num" data-label={t('stock.change')}>
                      {row.quantity.startsWith('-') ? row.quantity : `+${row.quantity}`} {row.unit}
                    </td>
                    <td data-label={t('reports.entry')}>
                      <span>
                        {row.source === 'shelf_move' || row.source === 'stock_count' || row.source === 'pick' ? t(`shelves.sources.${row.source}`) : t(`stock.sources.${row.source}`)}{' '}
                        <span className="small muted">{[row.number, row.who].filter(Boolean).join(', ')}</span>
                      </span>
                    </td>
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
      </div>
    </Dialog>
  );
}
