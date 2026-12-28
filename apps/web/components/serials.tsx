'use client';
import { type DocumentSerials, type Permission, saveSerialsSchema, type SerialRecord } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { Field, useForm } from './form.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

/** Which documents move pieces, by the start of their address. */
export const SERIAL_PAGES: Record<SerialRecord, { page: string; view: Permission; change: Permission }> = {
  goods_receipt: { page: 'goods-receipts', view: 'goods_receipts.view', change: 'goods_receipts.post' },
  supplier_bill: { page: 'bills', view: 'bills.view', change: 'bills.post' },
  sales_invoice: { page: 'invoices', view: 'invoices.view', change: 'invoices.create' },
  delivery: { page: 'deliveries', view: 'deliveries.view', change: 'deliveries.post' },
  sales_note: { page: 'sales-notes', view: 'credit_notes.view', change: 'credit_notes.create' },
  purchase_return: { page: 'purchase-returns', view: 'purchase_returns.view', change: 'purchase_returns.post' },
};

/** One number on each line. A scanner ends each with Enter. */
export const numbersIn = (text: string) => text.split('\n').map((line) => line.trim().toUpperCase()).filter(Boolean);

export function Serials({ document }: { document: string }) {
  const [page = '', id = ''] = document.split('/');
  const { can } = useCompany();
  const record = (Object.keys(SERIAL_PAGES) as SerialRecord[]).find((type) => SERIAL_PAGES[type].page === page);
  return record && can(SERIAL_PAGES[record].view) ? <List record={record} id={id} /> : null;
}

function List({ record, id }: { record: SerialRecord; id: string }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<DocumentSerials>(`${path}/serials/${record}/${id}`);
  const [open, setOpen] = useState<DocumentSerials[number]>();
  // Most documents have no item with numbers: then there is nothing to show.
  if (!error && !data?.length) return null;
  return (
    <section className="stack tight">
      <h3>{t('serials.title')}</h3>
      <ErrorNote error={error} onRetry={reload} />
      <ul className="list">
        {(data ?? []).map((row) => (
          <li key={row.itemId}>
            <div className="row between">
              <span>
                {row.item} <span className="small muted">{t('serials.entered', { count: row.serials.length, expected: row.expected })}</span>
              </span>
              {can(SERIAL_PAGES[record].change) ? (
                <button type="button" aria-label={`${t('serials.enter')}: ${row.item}`} onClick={() => setOpen(row)}>
                  {t('serials.enter')}
                </button>
              ) : null}
            </div>
            {row.serials.length > 0 ? <span className="small code">{row.serials.join(', ')}</span> : null}
          </li>
        ))}
      </ul>
      {open ? (
        <SaveDialog
          row={open}
          url={`${path}/serials/${record}/${id}`}
          onClose={() => setOpen(undefined)}
          onDone={() => {
            setOpen(undefined);
            reload();
          }}
        />
      ) : null}
    </section>
  );
}

function SaveDialog({ row, url, onClose, onDone }: { row: DocumentSerials[number]; url: string; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ serials: row.serials.join('\n') });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { itemId: row.itemId, serials: numbersIn(values.serials) };
    const problem = input.serials.length > row.expected;
    if (!check(saveSerialsSchema, problem ? {} : input)) return;
    if (await run('PUT', url, input)) onDone();
  };
  return (
    <Dialog title={row.item} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <Field name="serialNumbers" wrong={wrong.size > 0} note={t('serials.scan')}>
          {(control) => <textarea {...control} rows={8} value={values.serials} onChange={(event) => set({ serials: event.target.value })} />}
        </Field>
        <p className="small muted">{t('serials.entered', { count: numbersIn(values.serials).length, expected: row.expected })}</p>
        {error?.fields?.length ? <p className="hint-error">{error.fields.map((field) => field.path).join(', ')}</p> : null}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
