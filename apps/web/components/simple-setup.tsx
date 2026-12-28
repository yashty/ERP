'use client';
import type { Permission } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { useForm } from './form.tsx';
import { Dialog, Done, ErrorNote, Loading } from './ui.tsx';

interface Row {
  id: string;
  name: string;
  rowVersion: number;
}
type Form<V extends object> = ReturnType<typeof useForm<V>>;

/** A short list with an add and an edit dialog: units, groups, warehouses and price lists. */
export function SimpleSetup<T extends Row, V extends object>(props: {
  title: string;
  heading?: 'h1' | 'h2';
  help?: string;
  resource: string;
  /** Needed to add and change. */
  permission?: Permission;
  addLabel: string;
  schema: Parameters<Form<V>['check']>[0];
  columns: { label: string; cell: (row: T) => ReactNode }[];
  tags?: (row: T) => ReactNode;
  extra?: (row: T) => ReactNode;
  start: (row: T | undefined) => V;
  fields: (form: Form<V>, row: T | undefined) => ReactNode;
}) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<T[]>(`${path}/${props.resource}`);
  const [editing, setEditing] = useState<T | 'new'>();
  const [saved, setSaved] = useState<string>();
  const manage = can(props.permission ?? 'items.manage');
  const Heading = props.heading ?? 'h1';
  return (
    <>
      <div className="row between">
        <Heading>{props.title}</Heading>
        {manage ? (
          <button type="button" className="primary" onClick={() => setEditing('new')}>
            <Plus aria-hidden className="size-4" />
            {props.addLabel}
          </button>
        ) : null}
      </div>
      {props.help ? <p className="muted">{props.help}</p> : null}
      <Done>{saved ? t('masters.saved', { name: saved }) : undefined}</Done>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data && data.length > 0 ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('fields.name')}</th>
                {props.columns.map((column) => (
                  <th key={column.label}>{column.label}</th>
                ))}
                {props.extra ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.id}>
                  <td>
                    {manage ? (
                      <button type="button" className="link" onClick={() => setEditing(row)}>
                        {row.name}
                      </button>
                    ) : (
                      row.name
                    )}{' '}
                    {props.tags?.(row)}
                  </td>
                  {props.columns.map((column) => (
                    <td key={column.label} data-label={column.label}>
                      {column.cell(row) ?? '–'}
                    </td>
                  ))}
                  {props.extra ? <td>{props.extra(row)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {editing ? (
        <EditDialog
          {...props}
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onDone={(name) => {
            setEditing(undefined);
            setSaved(name);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function EditDialog<T extends Row, V extends object>(props: {
  row: T | undefined;
  resource: string;
  addLabel: string;
  schema: Parameters<Form<V>['check']>[0];
  start: (row: T | undefined) => V;
  fields: (form: Form<V>, row: T | undefined) => ReactNode;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const { row } = props;
  const { busy, error, run } = useChange();
  const form = useForm(props.start(row));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form.check(props.schema, form.values)) return;
    const result = row
      ? await run<Row>('PUT', `${path}/${props.resource}/${row.id}`, { ...form.values, rowVersion: row.rowVersion })
      : await run<Row>('POST', `${path}/${props.resource}`, form.values);
    if (result) props.onDone(result.name);
  };
  return (
    <Dialog title={row ? t('masters.edit', { name: row.name }) : props.addLabel} onClose={props.onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {props.fields(form, row)}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
