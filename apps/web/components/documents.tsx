'use client';
import { Files } from './files.tsx';
import { Serials } from './serials.tsx';
import { cancelSchema, type DocumentRow, type DocumentState, type Permission, todayInIndia } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type FormEvent, type ReactNode, Suspense, useState } from 'react';
import { rupees, useFormat } from '../lib/format.ts';
import { useChange, useLoad, usePages } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, TextField, useForm } from './form.tsx';
import { useOpenRecord } from './master-list.tsx';
import { Dialog, Done, ErrorNote, Loading } from './ui.tsx';

export function StateTag({ state }: { state: DocumentState }) {
  const t = useTranslations('documents.states');
  return <span className="tag">{t(state)}</span>;
}

interface ListProps {
  title: string;
  /** API path under the company, for example `goods-receipts`. */
  resource: string;
  empty: string;
  add?: { label: string; permission: Permission };
  /** Instead of `add`, for a form with its own page. */
  action?: ReactNode;
  /** Another way to add one. */
  extra?: (done: (message: string) => void) => ReactNode;
  /** Extra query values, such as the kind of document. */
  query?: Record<string, string>;
  /** Documents that can still be open get a filter. */
  canBeOpen?: boolean;
  /** Shown over the list. */
  above?: ReactNode;
  /** Turns a stored reference into words. */
  reference?: (row: DocumentRow) => string | null;
  /** The form for a new document. */
  form?: (close: () => void, done: (message: string) => void) => ReactNode;
  /** One document, opened. `done` closes it, shows a message and loads the list again. */
  view: (id: string, close: () => void, done: (message: string) => void) => ReactNode;
}

/** The list that every kind of document has: search, filter, open and add. */
export function DocumentPage(props: ListProps) {
  return (
    <Suspense>
      <List {...props} />
    </Suspense>
  );
}

function List(props: ListProps) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { open, show, close } = useOpenRecord();
  const [q, setQ] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<string>();
  const query = new URLSearchParams({ ...props.query, q, show: onlyOpen ? 'open' : 'all' });
  const list = usePages<DocumentRow>(`${path}/${props.resource}?${query}`);
  const done = (text: string) => {
    setAdding(false);
    setMessage(text);
    if (open) close();
    list.reload();
  };
  const withTotal = list.items?.some((row) => row.total !== null);
  return (
    <>
      <div className="row between">
        <h1>{props.title}</h1>
        <span className="row">
          {props.action}
          {props.extra?.(done)}
          {props.add && can(props.add.permission) ? (
            <button type="button" className="primary" onClick={() => setAdding(true)}>
              <Plus aria-hidden className="size-4" />
              {props.add.label}
            </button>
          ) : null}
        </span>
      </div>
      <Done>{message}</Done>
      {props.above}
      <div className="row">
        <input type="search" aria-label={t('masters.search')} placeholder={t('masters.search')} value={q} onChange={(event) => setQ(event.target.value)} />
        {props.canBeOpen ? <CheckField label={t('documents.onlyOpen')} checked={onlyOpen} onCheck={setOnlyOpen} /> : null}
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.items && !list.error ? <Loading /> : null}
      {list.items?.length === 0 ? <p className="muted">{q || onlyOpen ? t('masters.none') : props.empty}</p> : null}
      {list.items?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('money.number')}</th>
                <th>{t('fields.date')}</th>
                <th>{t('money.who')}</th>
                <th>{t('documents.reference')}</th>
                {withTotal ? <th className="num">{t('fields.amount')}</th> : null}
              </tr>
            </thead>
            <tbody>
              {list.items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <span className="row">
                      <button type="button" className="link code" onClick={() => show(row.id)}>
                        {row.number ?? t('documents.noNumber')}
                      </button>
                      <StateTag state={row.state} />
                    </span>
                  </td>
                  <td data-label={t('fields.date')}>{format.date(row.date)}</td>
                  <td data-label={t('money.who')}>{row.name}</td>
                  <td data-label={t('documents.reference')} className={(props.reference ? props.reference(row) : row.reference) ? undefined : 'blank'}>
                    {(props.reference ? props.reference(row) : row.reference) || '–'}
                  </td>
                  {withTotal ? (
                    <td data-label={t('fields.amount')} className="num">
                      {row.total === null ? '–' : rupees(row.total)}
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
      {adding ? props.form?.(() => setAdding(false), done) : null}
      {open ? props.view(open, close, done) : null}
    </>
  );
}

interface Head {
  number: string | null;
  date: string;
  notes: string | null;
  state: DocumentState;
  createdBy: string;
}

/** Loads one document and shows its head. */
export function DocumentDialog<T extends Head>(props: {
  path: string;
  title: (document: T) => string;
  onClose: () => void;
  children: (document: T, reload: () => void) => ReactNode;
}) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const { data, error, reload } = useLoad<T>(`${path}/${props.path}`);
  return (
    <Dialog wide title={data ? `${data.number ?? ''} ${props.title(data)}`.trim() : t('app.loading')} onClose={props.onClose}>
      <ErrorNote error={error} onRetry={reload} />
      {data ? (
        <div className="stack">
          <div className="row">
            <span>{format.date(data.date)}</span>
            <StateTag state={data.state} />
          </div>
          {props.children(data, reload)}
          {data.notes ? <p>{data.notes}</p> : null}
          <Serials document={props.path} />
          <Files document={props.path} />
          <p className="small muted">{t('journals.by', { name: data.createdBy })}</p>
        </div>
      ) : error ? null : (
        <Loading />
      )}
    </Dialog>
  );
}

export interface Column<T> {
  label: string;
  cell: (line: T) => ReactNode;
}
/** The items of a document. Columns after the name are numbers. */
export function LinesTable<T extends { id: string }>(props: {
  lines: readonly T[];
  name: (line: T) => ReactNode;
  columns: readonly (Column<T> | false)[];
}) {
  const t = useTranslations('documents');
  const columns = props.columns.filter((column) => column !== false);
  return (
    <div className="scroll">
      <table className="cards">
        <thead>
          <tr>
            <th>{t('item')}</th>
            {columns.map((column) => (
              <th key={column.label} className="num">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.lines.map((line) => (
            <tr key={line.id}>
              <td>{props.name(line)}</td>
              {columns.map((column) => (
                <td key={column.label} data-label={column.label} className="num">
                  {column.cell(line)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function ItemName({ line }: { line: { item: string; batch: string | null } }) {
  return (
    <>
      {line.item} {line.batch ? <span className="small muted">{line.batch}</span> : null}
    </>
  );
}

export function Totals({ rows }: { rows: readonly ([string, string] | false)[] }) {
  return (
    <dl className="totals">
      {rows
        .filter((row) => row !== false)
        .map(([label, amount]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="num">₹{rupees(amount)}</dd>
          </div>
        ))}
    </dl>
  );
}

/** Asks for a date and a reason, then cancels the document. */
export function CancelDocument(props: { path: string; number: string | null; from: string; onDone: (message: string) => void }) {
  const t = useTranslations('documents');
  const { path } = useCompany();
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), reason: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(cancelSchema, values)) return;
    if (await run('POST', `${path}/${props.path}/cancel`, values)) props.onDone(t('cancelled', { number: props.number ?? '' }));
  };
  if (!asking) {
    return (
      <button type="button" className="danger" onClick={() => setAsking(true)}>
        {t('cancel')}
      </button>
    );
  }
  return (
    <form className="stack wide-form" noValidate onSubmit={(event) => void submit(event)}>
      <p className="muted">{t('cancelHelp')}</p>
      <div className="grid2">
        <TextField name="date" type="date" min={props.from} max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <TextField autoFocus name="reason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
      </div>
      <ErrorNote error={error} />
      <div>
        <button type="submit" className="danger" disabled={busy}>
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}
