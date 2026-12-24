'use client';
import { cancelEDocumentSchema, type EDocument, type TaxStatus } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, TextField, useForm } from '../../../../components/form.tsx';
import { EDocumentStatus } from '../../../../components/sales.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function EDocumentsPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const status = useLoad<TaxStatus>(`${path}/gst`);
  const [problems, setProblems] = useState(false);
  const list = useLoad<EDocument[]>(`${path}/e-documents?show=${problems ? 'problems' : 'all'}`);
  const { busy, error, run } = useChange();
  const [cancelling, setCancelling] = useState<EDocument>();
  const [message, setMessage] = useState<string>();
  const done = () => {
    setCancelling(undefined);
    setMessage(t('eDocuments.asked'));
    list.reload();
  };
  return (
    <>
      <div className="row between">
        <h1>{t('nav.eDocuments')}</h1>
        <button type="button" onClick={list.reload}>
          {t('eDocuments.refresh')}
        </button>
      </div>
      {status.data ? <p className={status.data.eDocuments === 'live' ? 'muted' : 'note error'}>{t(`eDocuments.provider.${status.data.eDocuments}`)}</p> : null}
      <Done>{message}</Done>
      <CheckField label={t('eDocuments.onlyProblems')} checked={problems} onCheck={setProblems} />
      <ErrorNote error={list.error} onRetry={list.reload} />
      <ErrorNote error={error} />
      {!list.data && !list.error ? <Loading /> : null}
      {list.data?.length === 0 ? <p className="muted">{t(problems ? 'eDocuments.noProblems' : 'eDocuments.empty')}</p> : null}
      {list.data?.length ? (
        <ul className="list">
          {list.data.map((row) => {
            const again = row.status === 'refused' || row.stuck;
            return (
              <li key={row.id} className="row between">
                <span>
                  <strong>{row.documentNumber}</strong> {row.buyer}{' '}
                  <span className="small muted">
                    {t(`eDocuments.kinds.${row.kind}`)}, {format.moment(row.createdAt)}
                  </span>{' '}
                  <EDocumentStatus document={row} />
                </span>
                <span className="row">
                  {again && (can('gst.manage') || can('invoices.post')) ? (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`${t('app.retry')}: ${row.documentNumber}`}
                      onClick={() => void run('POST', `${path}/e-documents/${row.id}/retry`).then((ok) => ok && done())}
                    >
                      {t('app.retry')}
                    </button>
                  ) : null}
                  {(row.status === 'accepted' || again) && (can('gst.manage') || can('invoices.cancel')) ? (
                    <button type="button" aria-label={`${t('documents.cancel')}: ${row.documentNumber}`} onClick={() => setCancelling(row)}>
                      {t('documents.cancel')}
                    </button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {cancelling ? <CancelDialog document={cancelling} onClose={() => setCancelling(undefined)} onDone={done} /> : null}
    </>
  );
}

function CancelDialog({ document, onClose, onDone }: { document: EDocument; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ reason: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(cancelEDocumentSchema, values)) return;
    if (await run('POST', `${path}/e-documents/${document.id}/cancel`, values)) onDone();
  };
  return (
    <Dialog title={`${t('documents.cancel')}: ${document.documentNumber}`} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField name="reason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
        <ErrorNote error={error} />
        <button type="submit" className="danger" disabled={busy}>
          {t('documents.cancel')}
        </button>
      </form>
    </Dialog>
  );
}
