'use client';
import { todayInIndia, type PurchaseOrder } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DirectDialog } from '../../../../components/direct.tsx';
import { DocumentDialog, DocumentPage, LinesTable, Totals } from '../../../../components/documents.tsx';
import { type DraftItem, draftsFrom } from '../../../../components/item-lines.tsx';
import { OrderDialog, ReceiptDialog } from '../../../../components/purchases.tsx';
import { ShareButtons } from '../../../../components/sales.tsx';
import { ErrorNote } from '../../../../components/ui.tsx';
import { type ApiError, toApiError } from '../../../../lib/api.ts';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange } from '../../../../lib/hooks.ts';

interface ViewProps {
  id: string;
  onClose: () => void;
  onDone: (message: string) => void;
}

export default function PurchaseOrdersPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.purchaseOrders')}
      resource="purchase-orders"
      empty={t('purchases.ordersEmpty')}
      canBeOpen
      add={{ label: t('purchases.addOrder'), permission: 'purchase_orders.post' }}
      form={(close, done) => <OrderDialog onClose={close} onDone={done} />}
      view={(id, close, done) => <Order key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function Order({ id, onClose, onDone }: ViewProps) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const [failed, setFailed] = useState<ApiError>();
  const [direct, setDirect] = useState<PurchaseOrder>();
  const [next, setNext] = useState<{ task: 'receive' | 'copy' | 'change'; order: PurchaseOrder; lines: DraftItem[] }>();
  if (direct) return <DirectDialog order={direct} onClose={onClose} onDone={onDone} />;
  if (next?.task === 'receive') return <ReceiptDialog start={next} onClose={onClose} onDone={onDone} />;
  if (next) {
    const { partyId, party, warehouseId, expectedDate, notes } = next.order;
    const changed = next.task === 'change' ? { warehouseId, ...(next.order.agreementId ? { agreementId: next.order.agreementId } : {}), replaces: { id, expectedDate: expectedDate && expectedDate >= todayInIndia() ? expectedDate : '', notes: notes ?? '' } } : {};
    return <OrderDialog start={{ party: { id: partyId, name: party }, lines: next.lines, ...changed }} onClose={onClose} onDone={onDone} />;
  }
  const open = async (task: 'receive' | 'copy' | 'change', order: PurchaseOrder) => {
    try {
      const lines = await draftsFrom(path, order.lines);
      setNext({
        task,
        order,
        lines:
          task === 'copy'
            ? lines.map((line) => ({ ...line, sourceId: null }))
            : lines.flatMap((line, index) => {
                const quantity = order.lines[index]?.pending ?? '0';
                if (quantity === '0') return [];
                // A receipt with an empty price takes the order's price. A changed order keeps it, to be edited.
                return [task === 'change' ? { ...line, quantity, sourceId: null } : { ...line, quantity, price: '' }];
              }),
      });
    } catch (e) {
      setFailed(toApiError(e));
    }
  };
  const act = async (order: PurchaseOrder, action: 'close' | 'cancel') => {
    if (await run('POST', `${path}/purchase-orders/${id}/${action}`)) {
      onDone(action === 'cancel' ? t('documents.cancelled', { number: order.number ?? '' }) : t('money.saved', { number: order.number ?? '' }));
    }
  };
  return (
    <DocumentDialog<PurchaseOrder> path={`purchase-orders/${id}`} title={(order) => order.party} onClose={onClose}>
      {(order) => {
        const waiting = order.state === 'open' || order.state === 'part';
        return (
          <>
            <p>
              {[order.warehouse, order.expectedDate ? `${t('fields.expectedDate')} ${format.date(order.expectedDate)}` : null].filter(Boolean).join('. ')}
            </p>
            {order.salesOrder ? <p>{t('direct.for', { customer: order.salesOrder.customer, number: order.salesOrder.number ?? '' })}</p> : null}
            {order.agreement ? <p>{t('agreements.from', { number: order.agreement })}</p> : null}
            <LinesTable
              lines={order.lines}
              name={(line) => line.item}
              columns={[
                { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
                { label: t('purchases.pending'), cell: (line) => line.pending },
                order.total !== null && { label: t('fields.price'), cell: (line) => rupees(line.price ?? '0') },
                order.total !== null && { label: t('fields.discountPercent'), cell: (line) => line.discount },
                order.total !== null && { label: t('fields.amount'), cell: (line) => rupees(line.amount ?? '0') },
              ]}
            />
            {order.total !== null ? <Totals rows={[[t('dues.total'), order.total]]} /> : null}
            <ErrorNote error={error ?? failed} />
            <div className="row">
              {waiting && can('goods_receipts.post') ? (
                <button type="button" className="primary" onClick={() => void open('receive', order)}>
                  {t('purchases.receive')}
                </button>
              ) : null}
              {waiting && order.salesOrder && can('goods_receipts.post') && can('deliveries.post') ? (
                <button type="button" onClick={() => setDirect(order)}>
                  {t('direct.sent')}
                </button>
              ) : null}
              <ShareButtons resource="purchase-orders" mayShare={order.state !== 'cancelled' && order.total !== null && can('purchase_orders.post')} document={order} />
              {can('purchase_orders.post') ? (
                <button type="button" onClick={() => void open('copy', order)}>
                  {t('documents.copy')}
                </button>
              ) : null}
              {waiting && !order.salesOrder && order.total !== null && can('purchase_orders.post') ? (
                <button type="button" onClick={() => void open('change', order)}>
                  {t('documents.change')}
                </button>
              ) : null}
              {order.state === 'part' && can('purchase_orders.post') ? (
                <button type="button" disabled={busy} onClick={() => void act(order, 'close')}>
                  {t('purchases.close')}
                </button>
              ) : null}
              {order.state === 'open' && can('purchase_orders.post') ? (
                <button type="button" className="danger" disabled={busy} onClick={() => void act(order, 'cancel')}>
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
