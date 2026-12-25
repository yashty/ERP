'use client';
import type { Delivery } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, ItemName, LinesTable } from '../../../../components/documents.tsx';
import { DeliveryDialog } from '../../../../components/sales.tsx';
import { rupees } from '../../../../lib/format.ts';

export default function DeliveriesPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.deliveries')}
      resource="deliveries"
      empty={t('sales.deliveriesEmpty')}
      canBeOpen
      add={{ label: t('sales.deliver'), permission: 'deliveries.post' }}
      form={(close, done) => <DeliveryDialog onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function View({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { can, company } = useCompany();
  return (
    <DocumentDialog<Delivery> path={`deliveries/${id}`} title={(delivery) => delivery.party} onClose={onClose}>
      {(delivery) => {
        const pending = delivery.state === 'open' || delivery.state === 'part';
        return (
          <>
            {delivery.order ? <p>{t('sales.fromOrder', { number: delivery.order })}</p> : null}
            <LinesTable
              lines={delivery.lines}
              name={(line) => <ItemName line={line} />}
              columns={[
                { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
                { label: t('sales.notInvoiced'), cell: (line) => line.left },
                { label: t('fields.price'), cell: (line) => (line.free ? t('documents.free') : rupees(line.price)) },
                { label: t('fields.amount'), cell: (line) => rupees(line.amount) },
              ]}
            />
            <div className="row">
              {pending && can('invoices.create') ? (
                <Link className="button primary" href={`/c/${company.id}/invoices/new?party=${delivery.partyId}`}>
                  {t('sales.makeInvoice')}
                </Link>
              ) : null}
              {delivery.state === 'open' && can('deliveries.cancel') ? (
                <CancelDocument path={`deliveries/${id}`} number={delivery.number} from={delivery.date} onDone={onDone} />
              ) : null}
            </div>
          </>
        );
      }}
    </DocumentDialog>
  );
}
