'use client';
import type { PurchaseReturn } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, ItemName, LinesTable, Totals } from '../../../../components/documents.tsx';
import { ShareButtons } from '../../../../components/sales.tsx';
import { rupees } from '../../../../lib/format.ts';

export default function PurchaseReturnsPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.purchaseReturns')}
      resource="purchase-returns"
      empty={t('purchases.returnsEmpty')}
      view={(id, close, done) => <Return key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function Return({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { can } = useCompany();
  return (
    <DocumentDialog<PurchaseReturn> path={`purchase-returns/${id}`} title={(row) => row.party} onClose={onClose}>
      {(row) => (
        <>
          <p>{t('purchases.against', { number: row.against ?? '' })}</p>
          <LinesTable
            lines={row.lines}
            name={(line) => <ItemName line={line} />}
            columns={[
              { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
              row.total !== null && { label: t('fields.amount'), cell: (line) => rupees(line.amount ?? '0') },
            ]}
          />
          {row.total === null ? null : (
            <Totals
              rows={[
                row.cgst !== '0.00' && ['CGST', row.cgst],
                row.sgst !== '0.00' && ['SGST', row.sgst],
                row.igst !== '0.00' && ['IGST', row.igst],
                row.cess !== '0.00' && [t('fields.cess'), row.cess],
                [t('dues.total'), row.total],
              ]}
            />
          )}
          <div className="row">
            <ShareButtons resource="purchase-returns" mayShare={row.state === 'posted' && row.total !== null && can('purchase_returns.post')} document={row} />
            {row.state === 'posted' && can('purchase_returns.post') ? (
              <CancelDocument path={`purchase-returns/${id}`} number={row.number} from={row.date} onDone={onDone} />
            ) : null}
          </div>
        </>
      )}
    </DocumentDialog>
  );
}
