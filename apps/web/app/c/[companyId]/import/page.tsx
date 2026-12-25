'use client';
import {
  IMPORT_KINDS,
  type ImportColumn,
  type ImportJob,
  type ImportKind,
  type ImportRow,
  type ImportSummary,
  type Permission,
  REQUIRED_COLUMNS,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useEffect, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, Field, TextField } from '../../../../components/form.tsx';
import { GstinField, useGstins } from '../../../../components/gstins.tsx';
import { useOpenRecord } from '../../../../components/master-list.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { type ApiError, download, toApiError } from '../../../../lib/api.ts';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad, usePages } from '../../../../lib/hooks.ts';

const MANAGE: Record<ImportKind, Permission> = {
  customers: 'customers.manage',
  suppliers: 'suppliers.manage',
  items: 'items.manage',
  customer_dues: 'accounts.manage',
  supplier_dues: 'accounts.manage',
  opening_stock: 'accounts.manage',
  gstr2b: 'gst.manage',
};

export default function ImportPage() {
  return (
    <Suspense>
      <Import />
    </Suspense>
  );
}

function Import() {
  const { open, show, close } = useOpenRecord();
  return open ? <Job key={open} id={open} onClose={close} /> : <Start onOpen={show} />;
}

function Start({ onOpen }: { onOpen: (id: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const recent = useLoad<ImportSummary[]>(`${path}/imports`);
  const { busy, error, run } = useChange();
  const kinds = IMPORT_KINDS.filter((kind) => can('imports.manage') && can(MANAGE[kind]));
  const [chosen, setKind] = useState<ImportKind>();
  const search = useSearchParams();
  const asked = search.get('kind');
  const gstins = useGstins();
  const [registration, setRegistration] = useState(search.get('gstRegistrationId'));
  const kind = chosen ?? kinds.find((value) => value === asked) ?? kinds[0];
  const [file, setFile] = useState<File>();
  const [failed, setFailed] = useState<ApiError>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || !kind) return;
    const query = new URLSearchParams({
      kind,
      fileName: file.name.slice(-200),
      ...(kind === 'gstr2b' && registration ? { gstRegistrationId: registration } : {}),
    });
    const job = await run<ImportJob>('POST', `${path}/imports?${query}`, file);
    if (job) onOpen(job.id);
  };
  return (
    <>
      <h1>{t('imports.title')}</h1>
      <p>{t('imports.help')}</p>
      {kind ? (
        <form className="panel stack" onSubmit={(event) => void submit(event)}>
          <label className="field">
            {t('imports.what')}
            <select value={kind} onChange={(event) => setKind(kinds.find((k) => k === event.target.value))}>
              {kinds.map((value) => (
                <option key={value} value={value}>
                  {t(`nav.${value}`)}
                </option>
              ))}
            </select>
          </label>
          {kind === 'gstr2b' ? <GstinField gstins={gstins} value={registration} onPick={setRegistration} /> : null}
          <label className="field">
            {t('imports.file')}
            <input type="file" accept=".xlsx" required onChange={(event) => setFile(event.target.files?.[0])} />
          </label>
          <ErrorNote error={error ?? failed} />
          <div className="row">
            <button type="submit" className="primary" disabled={busy || !file}>
              {t('imports.upload')}
            </button>
            <button
              type="button"
              className="link"
              onClick={() => {
                setFailed(undefined);
                download(`${path}/imports/template?kind=${kind}`).catch((e: unknown) => setFailed(toApiError(e)));
              }}
            >
              {t('imports.template')}
            </button>
          </div>
        </form>
      ) : null}
      {recent.data?.length ? (
        <>
          <h2>{t('imports.recent')}</h2>
          <ul className="list">
            {recent.data.map((job) => (
              <li key={job.id} className="row between">
                <span>
                  <button type="button" className="link" onClick={() => onOpen(job.id)}>
                    {job.fileName}
                  </button>{' '}
                  <span className="small muted">
                    {t(`nav.${job.kind}`)},{' '}
                    {format.moment(job.createdAt)}
                  </span>
                </span>
                <span className="tag">{t(`imports.statuses.${job.status}`)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

function Job({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations();
  const { path, company } = useCompany();
  const loaded = useLoad<ImportJob>(`${path}/imports/${id}`);
  const [changed, setChanged] = useState<ImportJob>();
  const [mapping, setMapping] = useState(false);
  const job = changed ?? loaded.data;
  const { reload } = loaded;
  const running = job?.status === 'importing';
  // The worker saves the rows. Ask until it is done.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setChanged(undefined);
      reload();
    }, 1500);
    return () => clearInterval(timer);
  }, [running, reload]);

  if (!job) return loaded.error ? <ErrorNote error={loaded.error} onRetry={reload} /> : <Loading />;
  const update = (next: ImportJob) => {
    setChanged(next);
    setMapping(false);
  };
  const another = (
    <button type="button" onClick={onClose}>
      {t('imports.another')}
    </button>
  );
  if (job.status === 'mapping' || (mapping && job.status === 'review')) {
    return <Columns job={job} onDone={update} onCancel={onClose} />;
  }
  return (
    <>
      <h1>{job.fileName}</h1>
      {job.status === 'importing' ? <Done>{t('imports.running')}</Done> : null}
      {job.status === 'done' ? (
        <>
          <Done>{t('imports.finished', { create: job.counts.create, update: job.counts.update })}</Done>
          <div className="row">
            <Link className="button primary" href={`/c/${company.id}/${job.kind === 'opening_stock' ? 'stock' : job.kind.replace('_', '-')}`}>
              {t('imports.view')}
            </Link>
            {another}
          </div>
        </>
      ) : null}
      {job.status === 'cancelled' ? (
        <>
          <p>{t('imports.wasCancelled')}</p>
          <div>{another}</div>
        </>
      ) : null}
      {job.status === 'failed' ? (
        <p className="note error" role="alert">
          {t('imports.failed')}
        </p>
      ) : null}
      {job.status === 'review' || job.status === 'failed' ? (
        <Review job={job} onChange={update} onColumns={() => setMapping(true)} onCancel={onClose} />
      ) : null}
    </>
  );
}

function CancelButton({ job, onCancel }: { job: ImportJob; onCancel: () => void }) {
  const t = useTranslations('imports');
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  return (
    <>
      <button
        type="button"
        className="danger"
        disabled={busy}
        onClick={() => void run('DELETE', `${path}/imports/${job.id}`).then((ok) => ok && onCancel())}
      >
        {t('cancel')}
      </button>
      <ErrorNote error={error} />
    </>
  );
}

function Columns(props: { job: ImportJob; onDone: (job: ImportJob) => void; onCancel: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { job } = props;
  const { busy, error, run } = useChange();
  const [mapping, setMapping] = useState(job.mapping);
  const [updateExisting, setUpdate] = useState(job.updateExisting);
  const required = REQUIRED_COLUMNS[job.kind];
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next = await run<ImportJob>('PUT', `${path}/imports/${job.id}/mapping`, { mapping, updateExisting });
    if (next) props.onDone(next);
  };
  const set = (column: ImportColumn, index: string) => {
    // One column of the file holds one detail, so take it away from any other detail.
    const next = Object.fromEntries(
      Object.entries(mapping).filter(([name, used]) => name !== column && String(used) !== index),
    );
    setMapping(index === '' ? next : { ...next, [column]: Number(index) });
  };
  return (
    <form className="stack" onSubmit={(event) => void submit(event)}>
      <h1>{t('imports.step1')}</h1>
      <p>{t('imports.step1Help', { file: job.fileName })}</p>
      <div className="panel grid2">
        {job.columns.map((column) => {
          const index = mapping[column];
          const example = index === undefined ? undefined : job.sample.map((row) => row[index]).find(Boolean);
          return (
            <Field
              key={column}
              name={column}
              note={example ? `${t('imports.example')}: ${example}` : required.includes(column) ? t('imports.required') : undefined}
            >
              {(control) => (
                <select {...control} required={required.includes(column)} value={index ?? ''} onChange={(event) => set(column, event.target.value)}>
                  <option value="">{t('imports.skipColumn')}</option>
                  {job.headers.map((header, i) => (
                    <option key={i} value={i}>
                      {header || `#${i + 1}`}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          );
        })}
      </div>
      <CheckField label={t('imports.update')} checked={updateExisting} onCheck={setUpdate} />
      <ErrorNote error={error} />
      <div className="row between">
        <button type="submit" className="primary" disabled={busy}>
          {t('imports.check')}
        </button>
        <CancelButton job={job} onCancel={props.onCancel} />
      </div>
    </form>
  );
}

function Review(props: {
  job: ImportJob;
  onChange: (job: ImportJob) => void;
  onColumns: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const { job } = props;
  const { counts } = job;
  const { busy, error, run } = useChange();
  const [picked, setPicked] = useState<boolean>();
  const onlyProblems = picked ?? counts.error > 0;
  const [fixing, setFixing] = useState<ImportRow>();
  const base = `${path}/imports/${job.id}`;
  const rows = usePages<ImportRow>(`${base}/rows?show=${onlyProblems ? 'problems' : 'all'}`);
  const columns = job.columns.filter((column) => job.mapping[column] !== undefined);
  return (
    <>
      <h2>{t('imports.step2')}</h2>
      <p aria-live="polite">{t('imports.counts', counts)}</p>
      <div className="row between">
        <div className="row">
          <button
            type="button"
            className="primary"
            disabled={busy || counts.error > 0 || counts.create + counts.update === 0}
            onClick={() => void run<ImportJob>('POST', `${base}/confirm`).then((next) => next && props.onChange(next))}
          >
            {t('imports.confirm', { count: counts.create + counts.update })}
          </button>
          <button type="button" onClick={props.onColumns}>
            {t('imports.back')}
          </button>
        </div>
        <CancelButton job={job} onCancel={props.onCancel} />
      </div>
      <ErrorNote error={error} />
      <CheckField label={t('imports.onlyProblems')} checked={onlyProblems} onCheck={setPicked} />
      <ErrorNote error={rows.error} onRetry={rows.reload} />
      {!rows.items ? (
        rows.error ? null : (
          <Loading />
        )
      ) : rows.items.length === 0 ? (
        <p>{t('imports.noProblems')}</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>{t('imports.row')}</th>
                <th>{t('imports.problem')}</th>
                {columns.map((column) => (
                  <th key={column}>{t(`fields.${column}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.items.map((row) => (
                <tr key={row.rowNumber}>
                  <td>
                    <button type="button" className="link" aria-label={`${t('imports.fix')}: ${t('imports.fixRow', { number: row.rowNumber })}`} onClick={() => setFixing(row)}>
                      {row.rowNumber}
                    </button>
                  </td>
                  <td>
                    {row.status === 'skipped' ? (
                      <span className="tag">{t('imports.skip')}</span>
                    ) : (
                      row.problems.map((problem) => (
                        <div key={problem.column} className={problem.problem === 'check_gstin' ? 'small' : 'hint-error'}>
                          <Problem {...problem} />
                        </div>
                      ))
                    )}
                  </td>
                  {columns.map((column) => (
                    <td key={column}>{row.values[column]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.more ? (
        <div>
          <button type="button" onClick={rows.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {fixing ? (
        <FixRow
          job={job}
          row={fixing}
          onClose={() => setFixing(undefined)}
          onDone={(next) => {
            setFixing(undefined);
            props.onChange(next);
            rows.reload();
          }}
        />
      ) : null}
    </>
  );
}

function Problem({ column, problem }: ImportRow['problems'][number]) {
  const t = useTranslations();
  return (
    <>
      {t(`fields.${column}`)}: {problem === 'invalid' ? t(`hints.${column}`) : t(`imports.problems.${problem}`)}
    </>
  );
}

function FixRow(props: {
  job: ImportJob;
  row: ImportRow;
  onClose: () => void;
  onDone: (job: ImportJob) => void;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const { job, row } = props;
  const { busy, error, run } = useChange();
  const [values, setValues] = useState<ImportRow['values']>({});
  const bad = row.problems.map((problem) => problem.column);
  // Problems first, then the rest of the columns in the file.
  const columns = [...new Set([...bad, ...job.columns.filter((column) => job.mapping[column] !== undefined)])];
  const send = async (skip: boolean) => {
    const next = await run<ImportJob>('PUT', `${path}/imports/${job.id}/rows/${row.rowNumber}`, {
      values: skip ? {} : values,
      skip,
    });
    if (next) props.onDone(next);
  };
  return (
    <Dialog title={t('imports.fixRow', { number: row.rowNumber })} onClose={props.onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void send(false);
        }}
      >
        {columns.map((column) => {
          const problem = row.problems.find((p) => p.column === column);
          return (
            <TextField
              key={column}
              name={column}
              value={values[column] ?? row.values[column] ?? ''}
              aria-invalid={problem !== undefined}
              note={problem ? <Problem {...problem} /> : undefined}
              onText={(text) => setValues({ ...values, [column]: text })}
            />
          );
        })}
        <ErrorNote error={error} />
        <div className="row">
          <button type="submit" className="primary" disabled={busy}>
            {t('app.save')}
          </button>
          <button type="button" disabled={busy} onClick={() => void send(true)}>
            {t('imports.skip')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
