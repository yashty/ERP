'use client';
import type { GoodsReceipt } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, ItemName, LinesTable, Totals } from '../../../../components/documents.tsx';
import { BillDialog, ReceiptDialog, ReturnDialog } from '../../../../components/purchases.tsx';
import { rupees } from '../../../../lib/format.ts';

export default function GoodsReceiptsPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.goodsReceipts')}
      resource="goods-receipts"
      empty={t('purchases.receiptsEmpty')}
      canBeOpen
      add={{ label: t('purchases.receive'), permission: 'goods_receipts.post' }}
      form={(close, done) => <ReceiptDialog onClose={close} onDone={done} />}
      view={(id, close, done) => <Receipt key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function Receipt({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { can } = useCompany();
  const [task, setTask] = useState<{ kind: 'bill' | 'return'; receipt: GoodsReceipt }>();
  if (task?.kind === 'bill') {
    return <BillDialog party={{ id: task.receipt.partyId, name: task.receipt.party }} onClose={onClose} onDone={onDone} />;
  }
  if (task) return <ReturnDialog source={{ receipt: task.receipt }} onClose={onClose} onDone={onDone} />;
  return (
    <DocumentDialog<GoodsReceipt> path={`goods-receipts/${id}`} title={(receipt) => receipt.party} onClose={onClose}>
      {(receipt) => {
        const waiting = receipt.state === 'open' || receipt.state === 'part';
        return (
          <>
            <p>{[receipt.warehouse, receipt.order?.number, receipt.reference].filter(Boolean).join(', ')}</p>
            <LinesTable
              lines={receipt.lines}
              name={(line) => <ItemName line={line} />}
              columns={[
                { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
                receipt.total !== null && { label: t('fields.price'), cell: (line) => rupees(line.price ?? '0') },
                receipt.total !== null && { label: t('fields.amount'), cell: (line) => rupees(line.amount ?? '0') },
              ]}
            />
            {receipt.total !== null ? <Totals rows={[[t('dues.total'), receipt.total]]} /> : null}
            <div className="row">
              {waiting && can('bills.create') ? (
                <button type="button" className="primary" onClick={() => setTask({ kind: 'bill', receipt })}>
                  {t('purchases.addBill')}
                </button>
              ) : null}
              {waiting && can('purchase_returns.post') ? (
                <button type="button" onClick={() => setTask({ kind: 'return', receipt })}>
                  {t('purchases.addReturn')}
                </button>
              ) : null}
              {receipt.state === 'open' && can('goods_receipts.post') ? (
                <CancelDocument path={`goods-receipts/${id}`} number={receipt.number} from={receipt.date} onDone={onDone} />
              ) : null}
            </div>
          </>
        );
      }}
    </DocumentDialog>
  );
}
