'use client';
import { type DocumentFileList, type FileRecord, MAX_FILE_BYTES } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type ChangeEvent, useState } from 'react';
import { type ApiError, ApiError as Failure, download, toApiError } from '../lib/api.ts';
import { useFormat } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { ErrorNote } from './ui.tsx';

/** Which documents keep files, by the start of their address. */
const RECORDS: Record<string, { type: FileRecord; change: Parameters<ReturnType<typeof useCompany>['can']>[0] }> = {
  'purchase-orders': { type: 'purchase_order', change: 'purchase_orders.post' },
  'goods-receipts': { type: 'goods_receipt', change: 'goods_receipts.post' },
  bills: { type: 'supplier_bill', change: 'bills.post' },
  'supplier-credits': { type: 'supplier_credit', change: 'bills.post' },
  'sales-orders': { type: 'sales_order', change: 'sales_orders.post' },
  deliveries: { type: 'delivery', change: 'deliveries.post' },
  invoices: { type: 'sales_invoice', change: 'invoices.create' },
  claims: { type: 'claim', change: 'bills.post' },
  trips: { type: 'dispatch', change: 'deliveries.post' },
};

export function Files({ document }: { document: string }) {
  const [resource = '', id = ''] = document.split('/');
  const record = RECORDS[resource];
  return record ? <List record={record} id={id} /> : null;
}

function List({ record, id }: { record: (typeof RECORDS)[string]; id: string }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<DocumentFileList>(`${path}/files/${record.type}/${id}`);
  const { busy, error: failed, run } = useChange();
  const [refused, setRefused] = useState<ApiError>();
  const manage = can(record.change);
  const add = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    setRefused(undefined);
    if (file.size > MAX_FILE_BYTES) setRefused(new Failure('file_too_big'));
    else if (await run('POST', `${path}/files/${record.type}/${id}?name=${encodeURIComponent(file.name.slice(-100))}`, file)) reload();
    input.value = '';
  };
  if (!manage && !data?.length) return null;
  return (
    <section className="stack tight">
      <h3>{t('files.title')}</h3>
      <ErrorNote error={error ?? refused ?? failed} />
      <ul className="list">
        {(data ?? []).map((file) => (
          <li key={file.id} className="row between">
            <span>
              {file.name} <span className="small muted">{t('files.by', { name: file.createdBy, date: format.date(file.createdAt.slice(0, 10)) })}</span>
            </span>
            <span className="row">
              <button type="button" aria-label={t('files.openFile', { name: file.name })} onClick={() => void download(`${path}/file-contents/${file.id}`).catch((e: unknown) => setRefused(toApiError(e)))}>
                {t('files.open')}
              </button>
              {manage ? (
                <button type="button" className="danger" disabled={busy} aria-label={t('files.removeFile', { name: file.name })} onClick={() => void run('DELETE', `${path}/file-contents/${file.id}`).then((done) => done && reload())}>
                  {t('files.remove')}
                </button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {manage ? (
        <label className="stack tight">
          <span className="small muted">{t('files.add')}</span>
          <input type="file" accept="application/pdf,image/jpeg,image/png" disabled={busy} onChange={(event) => void add(event)} />
        </label>
      ) : null}
    </section>
  );
}
