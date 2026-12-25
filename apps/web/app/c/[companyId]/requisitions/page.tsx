'use client';
import type { Requisition } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DocumentDialog, DocumentPage, LinesTable } from '../../../../components/documents.tsx';
import { draftsFrom } from '../../../../components/item-lines.tsx';
import { RequisitionDialog, RfqDialog, type RfqStart } from '../../../../components/sourcing.tsx';
import { ErrorNote } from '../../../../components/ui.tsx';
import { type ApiError, toApiError } from '../../../../lib/api.ts';
import { useFormat } from '../../../../lib/format.ts';
import { useChange } from '../../../../lib/hooks.ts';

export default function RequisitionsPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.requisitions')}
      resource="requisitions"
      empty={t('sourcing.requisitionsEmpty')}
      canBeOpen
      add={{ label: t('sourcing.addRequisition'), permission: 'requisitions.create' }}
      form={(close, done) => <RequisitionDialog onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function View({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can, company } = useCompany();
  const { busy, error, run } = useChange();
  const [failed, setFailed] = useState<ApiError>();
  const [start, setStart] = useState<RfqStart>();
  if (start) return <RfqDialog start={start} onClose={onClose} onDone={onDone} />;
  const ask = async (requisition: Requisition) => {
    try {
      const lines = await draftsFrom(path, requisition.lines);
      setStart({ requisition, lines: lines.map((line) => ({ ...line, sourceId: null })) });
    } catch (e) {
      setFailed(toApiError(e));
    }
  };
  const cancel = async (requisition: Requisition) => {
    if (await run('POST', `${path}/requisitions/${id}/cancel`, {})) onDone(t('documents.cancelled', { number: requisition.number ?? '' }));
  };
  return (
    <DocumentDialog<Requisition> path={`requisitions/${id}`} title={(requisition) => requisition.warehouse} onClose={onClose}>
      {(requisition) => (
        <>
          {requisition.neededBy ? (
            <p>
              {t('fields.neededBy')} {format.date(requisition.neededBy)}
            </p>
          ) : null}
          <LinesTable
            lines={requisition.lines}
            name={(line) => line.item}
            columns={[{ label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` }]}
          />
          {requisition.rfq && can('rfqs.view') ? <Link href={`/c/${company.id}/rfqs?open=${requisition.rfq.id}`}>{requisition.rfq.number}</Link> : null}
          <ErrorNote error={error ?? failed} />
          <div className="row">
            {requisition.state === 'open' && can('rfqs.manage') ? (
              <button type="button" className="primary" onClick={() => void ask(requisition)}>
                {t('sourcing.askSuppliers')}
              </button>
            ) : null}
            {requisition.state === 'open' && can('requisitions.approve') ? (
              <button type="button" className="danger" disabled={busy} onClick={() => void cancel(requisition)}>
                {t('documents.cancel')}
              </button>
            ) : null}
          </div>
        </>
      )}
    </DocumentDialog>
  );
}
