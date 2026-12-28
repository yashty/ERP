'use client';
import { createCountSchema, decimal, type ItemGroup, type PostResult, saveCountSchema, type Shelf, type StockCount, type StockCountRow, todayInIndia } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type FormEvent, Suspense, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { useWarehouses, WarehouseField } from '../../../../components/item-lines.tsx';
import { useOpenRecord } from '../../../../components/master-list.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function CountsPage() {
  return (
    <Suspense>
      <Counts />
    </Suspense>
  );
}

function Counts() {
  const t = useTranslations();
  const { open, show, close } = useOpenRecord();
  const [message, setMessage] = useState<string>();
  if (open) {
    return (
      <Sheet
        key={open}
        id={open}
        onDone={(text) => {
          setMessage(text);
          close();
        }}
      />
    );
  }
  return (
    <>
      <Done>{message}</Done>
      <List onOpen={show} title={t('nav.counts')} />
    </>
  );
}

function List({ title, onOpen }: { title: string; onOpen: (id: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<StockCountRow[]>(`${path}/counts`);
  const [starting, setStarting] = useState(false);
  return (
    <>
      <div className="row between">
        <h1>{title}</h1>
        {can('stock.count') ? (
          <button type="button" className="primary" onClick={() => setStarting(true)}>
            <Plus aria-hidden className="size-4" />
            {t('counts.start')}
          </button>
        ) : null}
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.length === 0 ? <p className="muted">{t('counts.empty')}</p> : null}
      {data?.length ? (
        <ul className="list">
          {data.map((row) => (
            <li key={row.id} className="row between">
              <button type="button" className="link" onClick={() => onOpen(row.id)}>
                {row.warehouse}, {format.date(row.date)}
              </button>
              <span className="small muted">
                {t(`counts.statuses.${row.status}`)}. {t('counts.progress', { counted: row.counted, lines: row.lines })}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {starting ? <Start onClose={() => setStarting(false)} onDone={onOpen} /> : null}
    </>
  );
}

function Start({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { list = [], usual, error: failed, reload } = useWarehouses();
  const groups = useLoad<ItemGroup[]>(`${path}/item-groups`);
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), warehouseId: null as string | null, groupId: null as string | null, place: null as string | null, notes: '' });
  const warehouseId = values.warehouseId ?? usual;
  const shelves = useLoad<Shelf[]>(warehouseId && `${path}/warehouses/${warehouseId}/shelves`);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, warehouseId };
    if (!check(createCountSchema, input)) return;
    const count = await run<StockCount>('POST', `${path}/counts`, input);
    if (count) onDone(count.id);
  };
  return (
    <Dialog title={t('counts.start')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('counts.help')}</p>
        <WarehouseField warehouses={list} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id, place: null })} />
        {shelves.data?.length ? (
          <SelectField
            name="shelf"
            value={values.place}
            empty={t('shelves.allShelves')}
            onEmpty={() => set({ place: null })}
            options={[
              { value: 'unsorted', label: t('shelves.unsorted') },
              ...shelves.data.filter((shelf) => shelf.isActive).map(({ id, code }) => ({ value: id, label: code })),
            ]}
            onPick={(place) => set({ place })}
          />
        ) : null}
        <SelectField
          name="group"
          value={values.groupId}
          empty={t('counts.wholeWarehouse')}
          onEmpty={() => set({ groupId: null })}
          options={(groups.data ?? []).map(({ id, name }) => ({ value: id, label: name }))}
          onPick={(groupId) => set({ groupId })}
        />
        <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        <ErrorNote error={failed} onRetry={reload} />
        <ErrorNote error={error ?? groups.error ?? shelves.error} />
        <button type="submit" className="primary" disabled={busy || list.length === 0}>
          {t('counts.start')}
        </button>
      </form>
    </Dialog>
  );
}

function Sheet({ id, onDone }: { id: string; onDone: (message?: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<StockCount>(`${path}/counts/${id}`);
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [bad, setBad] = useState<ReadonlySet<number>>(new Set());
  const [savedNow, setSavedNow] = useState(false);
  const saved = useSavedMessage();
  const change = useChange();
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  const open = data.status === 'open' && can('stock.count');
  const valueOf = (line: StockCount['lines'][number]) => typed[line.lineNo] ?? line.counted ?? '';
  const save = async (): Promise<boolean> => {
    const lines = Object.entries(typed).map(([lineNo, counted]) => ({ lineNo: Number(lineNo), counted }));
    if (lines.length === 0) return true;
    const wrong = new Set(lines.filter((line) => !saveCountSchema.safeParse({ lines: [line] }).success).map((line) => line.lineNo));
    setBad(wrong);
    if (wrong.size > 0) return false;
    if (!(await change.run('PUT', `${path}/counts/${id}`, { lines }))) return false;
    setTyped({});
    reload();
    return true;
  };
  const finish = async () => {
    if (!(await save())) return;
    const result = await change.run<PostResult>('POST', `${path}/counts/${id}/post`);
    if (result) onDone(result.status === 'waiting' ? saved(result) : t('counts.statuses.posted'));
  };
  const uncounted = data.lines.filter((line) => valueOf(line) === '').length;
  return (
    <>
      <div className="row between">
        <h1>
          {data.warehouse}, {format.date(data.date)}
        </h1>
        <span className="tag">{t(`counts.statuses.${data.status}`)}</span>
      </div>
      <p className="muted">{data.notes ?? t('counts.help')}</p>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save().then(setSavedNow);
        }}
      >
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                {data.byShelf ? <th>{t('fields.shelf')}</th> : null}
                <th>{t('documents.item')}</th>
                <th className="num">{t('counts.expected')}</th>
                <th className="num">{t('counts.counted')}</th>
                <th className="num">{t('counts.difference')}</th>
              </tr>
            </thead>
            <tbody>
              {data.lines.map((line) => {
                const value = valueOf(line);
                const known = /^\d+(\.\d+)?$/.test(value);
                const difference = known ? decimal(value).minus(line.expected) : null;
                return (
                  <tr key={line.lineNo}>
                    {data.byShelf ? <td data-label={t('fields.shelf')}>{line.shelf ?? t('shelves.unsorted')}</td> : null}
                    <td>
                      {line.item} <span className="small muted">{[line.sku, line.batch].filter(Boolean).join(', ')}</span>
                    </td>
                    <td className="num" data-label={t('counts.expected')}>
                      {line.expected} {line.unit}
                    </td>
                    <td className="num" data-label={t('counts.counted')}>
                      {open ? (
                        <input
                          className="num short"
                          inputMode="decimal"
                          autoComplete="off"
                          aria-label={t('documents.of', { field: t('counts.counted'), name: data.byShelf ? `${line.item}, ${line.shelf ?? t('shelves.unsorted')}` : line.item })}
                          aria-invalid={bad.has(line.lineNo)}
                          value={value}
                          onChange={(event) => {
                            setSavedNow(false);
                            setTyped((all) => ({ ...all, [line.lineNo]: event.target.value }));
                          }}
                        />
                      ) : (
                        value || '–'
                      )}
                    </td>
                    <td className="num" data-label={t('counts.difference')}>
                      {!difference || difference.isZero() ? '–' : `${difference.greaterThan('0') ? '+' : ''}${difference.toFixed()}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {bad.size > 0 ? <p className="hint-error">{t('hints.level')}</p> : null}
        <ErrorNote error={change.error} />
        <div className="bar row between">
          {open ? (
            <>
              <span role="status">{savedNow ? t('counts.savedNow') : uncounted > 0 ? t('counts.uncounted', { count: uncounted }) : ''}</span>
              <div className="row">
                <button type="submit" disabled={change.busy}>
                  {t('app.save')}
                </button>
                <button type="button" className="primary" disabled={change.busy || uncounted === data.lines.length} onClick={() => void finish()}>
                  {t('counts.finish')}
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={change.busy}
                  onClick={() => void change.run('POST', `${path}/counts/${id}/cancel`).then((ok) => ok && onDone(t('counts.statuses.cancelled')))}
                >
                  {t('counts.drop')}
                </button>
              </div>
            </>
          ) : (
            <button type="button" onClick={() => onDone()}>
              {t('app.close')}
            </button>
          )}
        </div>
      </form>
    </>
  );
}
