'use client';
import { type SalesOrder, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { type ApiError, toApiError } from '../lib/api.ts';
import { rupees, useFormat } from '../lib/format.ts';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { DocumentDialog, DocumentPage, LinesTable, Totals } from './documents.tsx';
import { type DraftItem, draftsFrom, draftsToSend } from './item-lines.tsx';
import { OrderDialog } from './purchases.tsx';
import { DeliveryDialog, SalesOrderDialog, ShareButtons } from './sales.tsx';
import { ErrorNote } from './ui.tsx';

type Kind = SalesOrder['kind'];
const TITLES = { order: 'nav.salesOrders', quotation: 'nav.quotations', request: 'nav.orderRequests' } as const;
interface ViewProps {
  id: string;
  onClose: () => void;
  onDone: (message: string) => void;
}

export function SalesOrdersPage({ kind }: { kind: Kind }) {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t(TITLES[kind])}
      resource="sales-orders"
      query={{ kind }}
      empty={t(`sales.empty.${kind}`)}
      canBeOpen
      // Requests come from customers only.
      {...(kind === 'request'
        ? {}
        : {
            add: { label: t(`sales.add.${kind}`), permission: 'sales_orders.post' as const },
            form: (close: () => void, done: (message: string) => void) => <SalesOrderDialog kind={kind} onClose={close} onDone={done} />,
          })}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function View({ id, onClose, onDone }: ViewProps) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can, company } = useCompany();
  const { busy, error, run } = useChange();
  const [failed, setFailed] = useState<ApiError>();
  const [next, setNext] = useState<{ task: 'deliver' | 'order' | 'copy' | 'change' | 'buy'; order: SalesOrder; lines: DraftItem[] }>();
  if (next?.task === 'deliver') return <DeliveryDialog start={next} onClose={onClose} onDone={onDone} />;
  if (next?.task === 'buy') {
    const { order, lines } = next;
    return <OrderDialog start={{ direct: { salesOrderId: order.id, customer: order.party }, warehouseId: order.warehouseId, lines }} onClose={onClose} onDone={onDone} />;
  }
  if (next) {
    const { order, lines, task } = next;
    return (
      <SalesOrderDialog
        kind={order.kind === 'quotation' && task === 'copy' ? 'quotation' : 'order'}
        start={{
          party: { id: order.partyId, name: order.party },
          lines,
          ...(task === 'change' && order.agreementId ? { agreementId: order.agreementId } : {}),
          ...(task === 'order' ? { quotationId: order.id, salespersonId: order.salespersonId, notes: order.notes } : {}),
          ...(task === 'change'
            ? {
                salespersonId: order.salespersonId,
                replaces: {
                  id: order.id,
                  dueDate: order.dueDate && order.dueDate >= todayInIndia() ? order.dueDate : '',
                  reference: order.reference ?? '',
                  notes: order.notes ?? '',
                  warehouseId: order.warehouseId,
                },
              }
            : {}),
        }}
        onClose={onClose}
        onDone={onDone}
      />
    );
  }
  const open = async (task: 'deliver' | 'order' | 'copy' | 'change' | 'buy', order: SalesOrder) => {
    try {
      const lines =
        task === 'buy'
          ? // What is still to go, without our selling prices.
            (await draftsFrom(path, order.lines)).flatMap((line, i) => {
              const quantity = order.lines[i]?.pending ?? '0';
              return quantity === '0' || order.lines[i]?.service ? [] : [{ ...line, quantity, price: '', discount: '', free: false }];
            })
          :
        task === 'change'
          ? // What is still to go, as it was agreed. An order keeps its prices until someone edits them.
            (await draftsFrom(path, order.lines)).flatMap((line, i) => {
              const quantity = order.kind === 'order' ? (order.lines[i]?.pending ?? '0') : line.quantity;
              return quantity === '0' ? [] : [{ ...line, quantity, sourceId: null, fromScheme: false }];
            })
          : task === 'deliver'
          ? await draftsToSend(path, order)
          : // A copy is a new sale: free goods follow the schemes of today.
            (await draftsFrom(path, order.lines)).map((line) => ({ ...line, sourceId: null, fromScheme: line.free && task === 'copy' }));
      setNext({ task, order, lines });
    } catch (e) {
      setFailed(toApiError(e));
    }
  };
  const end = async (order: SalesOrder, how: 'close' | 'cancel') => {
    if (await run('POST', `${path}/sales-orders/${id}/${how}`)) onDone(order.kind === 'request' ? t('sales.declined', { name: order.party }) : t(how === 'close' ? 'sales.closed' : 'documents.cancelled', { number: order.number ?? '' }));
  };
  return (
    <DocumentDialog<SalesOrder> path={`sales-orders/${id}`} title={(order) => order.party} onClose={onClose}>
      {(order) => {
        const pending = order.state === 'open' || order.state === 'part';
        const isOrder = order.kind === 'order';
        const isRequest = order.kind === 'request';
        const manage = can('sales_orders.post');
        return (
          <>
            {order.dueDate ? <p>{t(isOrder ? 'sales.wanted' : 'sales.valid', { date: format.date(order.dueDate) })}</p> : null}
            {order.agreement ? <p>{t('agreements.from', { number: order.agreement })}</p> : null}
            {order.quotation ? <p>{t('sales.fromQuotation', { number: order.quotation })}</p> : null}
            {order.salesperson ? <p>{t('salespeople.soldBy', { name: order.salesperson })}</p> : null}
            <LinesTable
              lines={order.lines}
              name={(line) => line.item}
              columns={[
                { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
                isOrder && { label: t('sales.pending'), cell: (line) => line.pending },
                { label: t('fields.price'), cell: (line) => (line.free ? t('documents.free') : rupees(line.price)) },
                { label: t('fields.discountPercent'), cell: (line) => line.discount },
                { label: t('fields.amount'), cell: (line) => rupees(line.amount) },
              ]}
            />
            <Totals rows={[[t('sales.goods'), order.total]]} />
            <PickedFor order={order} />
            <ErrorNote error={failed ?? error} />
            <div className="row">
              {pending && isOrder && can('invoices.create') ? (
                <Link className="button primary" href={`/c/${company.id}/invoices/new?order=${id}`}>
                  {t('sales.makeInvoice')}
                </Link>
              ) : null}
              {pending && !isOrder && manage ? (
                <button type="button" className="primary" onClick={() => void open('order', order)}>
                  {t(isRequest ? 'sales.accept' : 'sales.makeOrder')}
                </button>
              ) : null}
              {pending && isOrder && can('purchase_orders.post') ? (
                <button type="button" onClick={() => void open('buy', order)}>
                  {t('direct.buy')}
                </button>
              ) : null}
              {pending && isOrder && can('deliveries.post') ? (
                <button type="button" onClick={() => void open('deliver', order)}>
                  {t('sales.deliver')}
                </button>
              ) : null}
              {isRequest ? null : <ShareButtons resource="sales-orders" mayShare={manage} document={order} />}
              {manage && !isRequest ? (
                <button type="button" onClick={() => void open('copy', order)}>
                  {t('documents.copy')}
                </button>
              ) : null}
              {pending && manage && !isRequest ? (
                <button type="button" onClick={() => void open('change', order)}>
                  {t('documents.change')}
                </button>
              ) : null}
              {pending && manage ? (
                <button type="button" disabled={busy} onClick={() => void end(order, 'close')}>
                  {t(isOrder ? 'sales.close' : isRequest ? 'sales.decline' : 'sales.lost')}
                </button>
              ) : null}
              {order.state === 'open' && manage && !isRequest ? (
                <button type="button" className="danger" disabled={busy} onClick={() => void end(order, 'cancel')}>
                  {t('documents.cancel')}
                </button>
              ) : null}
            </div>
          </>
        );
      }}
    </DocumentDialog>
  );
}

/** Where the goods are on their way out of the warehouse, and what the picker could not get. */
function PickedFor({ order }: { order: SalesOrder }) {
  const t = useTranslations();
  const { company, can } = useCompany();
  const { lists } = order.picking;
  // Once everything was sent or the order was closed, old gaps say nothing.
  const missing = order.state === 'open' || order.state === 'part' ? order.picking.missing : [];
  return (
    <>
      {lists.map(({ id, number, open }) => (
        <p key={id}>
          {t(open ? 'picking.beingPicked' : 'picking.isReady')}{' '}
          {can('picking.view') ? <Link href={`/c/${company.id}/picking?open=${id}`}>{number}</Link> : number}
        </p>
      ))}
      {missing.length > 0 ? (
        <div className="note">
          <strong>{t('picking.missingTitle')}</strong>
          <ul className="checks">
            {missing.map(({ list, item, quantity, reason }) => (
              <li key={`${list}${item}${reason}`} className="warn">
                {item}: {quantity}, {t(`picking.reasons.${reason}`)} <span className="small muted">{list}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}
