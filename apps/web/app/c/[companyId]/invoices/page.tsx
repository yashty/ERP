'use client';
import { type EDocument, GST_PARTS, type SalesInvoice } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, ItemName, LinesTable, Totals } from '../../../../components/documents.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { EDocumentStatus, EWayBillDialog, NoteDialog, ShareButtons } from '../../../../components/sales.tsx';
import { VoucherDialog } from '../../../../components/voucher.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

export default function InvoicesPage() {
  const t = useTranslations();
  const { company, can } = useCompany();
  return (
    <DocumentPage
      title={t('nav.invoices')}
      resource="invoices"
      empty={t('sales.invoicesEmpty')}
      canBeOpen
      action={
        can('invoices.create') ? (
          <Link className="button primary" href={`/c/${company.id}/invoices/new`}>
            {t('sales.addInvoice')}
          </Link>
        ) : null
      }
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function View({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { can } = useCompany();
  const saved = useSavedMessage();
  const [task, setTask] = useState<{ kind: 'receive' | 'note' | 'wayBill'; invoice: SalesInvoice }>();
  if (task?.kind === 'receive') {
    const { partyId, party, outstanding } = task.invoice;
    return (
      <VoucherDialog
        kind="receipt"
        start={{ party: { id: partyId, name: party, kind: 'customer' }, amount: outstanding }}
        onClose={onClose}
        onDone={(result) => onDone(saved(result))}
      />
    );
  }
  if (task?.kind === 'note') return <NoteDialog invoice={task.invoice} onClose={onClose} onDone={onDone} />;
  if (task) return <EWayBillDialog invoice={task.invoice} onClose={onClose} onDone={onDone} />;
  return (
    <DocumentDialog<SalesInvoice> path={`invoices/${id}`} title={(invoice) => invoice.party} onClose={onClose}>
      {(invoice) => {
        const row = (label: string, amount: string): [string, string] | false => (amount === '0.00' ? false : [label, amount]);
        const live = invoice.state !== 'cancelled';
        const returnable = invoice.lines.some((line) => line.returnable !== '0' || line.creditable !== '0.00');
        return (
          <>
            <p>
              {t('sales.due', { date: format.date(invoice.dueDate) })}
              {invoice.order ? ` ${t('sales.fromOrder', { number: invoice.order })}` : null}
            </p>
            {invoice.shipTo ? <p className="small">{t('sales.goesTo', { address: [invoice.shipTo.name, ...invoice.shipTo.lines].join(', ') })}</p> : null}
            {invoice.salesperson ? <p className="small">{t('salespeople.soldBy', { name: invoice.salesperson })}</p> : null}
            <LinesTable
              lines={invoice.lines}
              name={(line) => <ItemName line={line} />}
              columns={[
                { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
                { label: t('fields.price'), cell: (line) => (line.free ? t('documents.free') : rupees(line.price)) },
                { label: t('fields.discountPercent'), cell: (line) => line.discount },
                invoice.ruleSet !== null && { label: 'GST %', cell: (line) => (line.treatment === 'taxable' ? line.gstRate : t(`gst.treatments.${line.treatment ?? 'non_gst'}`)) },
                { label: t('fields.amount'), cell: (line) => rupees(line.amount) },
              ]}
            />
            <Totals
              rows={[
                [t('sales.goods'), invoice.goodsTotal],
                row(t('sales.charges'), invoice.charges),
                ...GST_PARTS.map((part) => row(t(`gst.parts.${part}`), invoice[part])),
                row(t('purchases.roundOff'), invoice.roundOff),
                [t('dues.total'), invoice.total],
                live && [t('sales.outstanding'), invoice.outstanding],
              ]}
            />
            {invoice.profit !== null && live ? <p className="small muted">{t('sales.profit', { amount: rupees(invoice.profit) })}</p> : null}
            <EDocuments invoiceId={id} />
            <div className="row">
              {live && invoice.outstanding !== '0.00' && (can('receipts.create') || can('receipts.post')) ? (
                <button type="button" className="primary" onClick={() => setTask({ kind: 'receive', invoice })}>
                  {t('sales.receive')}
                </button>
              ) : null}
              <ShareButtons resource="invoices" mayShare={can('invoices.create')} document={invoice} />
              {live && returnable && can('credit_notes.create') ? (
                <button type="button" onClick={() => setTask({ kind: 'note', invoice })}>
                  {t('sales.addNote')}
                </button>
              ) : null}
              {live && can('invoices.post') ? (
                <button type="button" onClick={() => setTask({ kind: 'wayBill', invoice })}>
                  {t('eDocuments.kinds.e_way_bill')}
                </button>
              ) : null}
              {live && can('invoices.cancel') ? <CancelDocument path={`invoices/${id}`} number={invoice.number} from={invoice.date} onDone={onDone} /> : null}
            </div>
          </>
        );
      }}
    </DocumentDialog>
  );
}

function EDocuments({ invoiceId }: { invoiceId: string }) {
  const t = useTranslations('eDocuments');
  const { path } = useCompany();
  const { data } = useLoad<EDocument[]>(`${path}/e-documents?sourceId=${invoiceId}`);
  if (!data?.length) return null;
  return (
    <ul className="list">
      {data.map((document) => (
        <li key={document.id}>
          {t(`kinds.${document.kind}`)} <EDocumentStatus document={document} />
        </li>
      ))}
    </ul>
  );
}
