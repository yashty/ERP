'use client';
import { GST_PARTS, todayInIndia, type Transfer } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, ItemName, LinesTable, Totals } from '../../../../components/documents.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { EDocuments, useSharing } from '../../../../components/sales.tsx';
import { NewTransfer, type TransferFormProps as Props } from '../../../../components/transfers.tsx';
import { ErrorNote } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange } from '../../../../lib/hooks.ts';

export default function TransfersPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.stockTransfers')}
      resource="transfers"
      empty={t('transfers.empty')}
      canBeOpen
      add={{ label: t('transfers.add'), permission: 'stock.transfer' }}
      form={(close, done) => <NewTransfer onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function View({ id, onClose, onDone }: Props & { id: string }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const { print } = useSharing('transfers');
  const [date, setDate] = useState(todayInIndia());
  return (
    <DocumentDialog<Transfer> path={`transfers/${id}`} title={(row) => `${row.from} → ${row.to}`} onClose={onClose}>
      {(row) => (
        <>
          {row.receivedDate ? <p>{t('transfers.arrivedOn', { date: format.date(row.receivedDate) })}</p> : null}
          <LinesTable
            lines={row.lines}
            name={(line) => <ItemName line={line} />}
            columns={[
              { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
              row.supply !== null && { label: t('fields.price'), cell: (line) => rupees(line.price ?? '0') },
              row.supply !== null && { label: 'GST %', cell: (line) => line.gstRate ?? '–' },
              row.supply !== null && { label: t('fields.amount'), cell: (line) => rupees(line.amount ?? '0') },
            ]}
          />
          {row.supply ? <Supply id={id} supply={row.supply} onPrint={() => print(id, 'all')} /> : null}
          <ErrorNote error={error} />
          {row.state === 'sent' && can('stock.transfer') ? (
            <div className="row">
              <input type="date" aria-label={t('fields.date')} min={row.date} max={todayInIndia()} value={date} onChange={(event) => setDate(event.target.value)} />
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void run('POST', `${path}/transfers/${id}/receive`, { date }).then((ok) => ok && onDone(saved(row)))}
              >
                {t('transfers.receive')}
              </button>
              <CancelDocument path={`transfers/${id}`} number={row.number} from={row.date} onDone={onDone} />
            </div>
          ) : null}
        </>
      )}
    </DocumentDialog>
  );
}

/** Goods for another GSTIN travel with a tax invoice. */
function Supply({ id, supply, onPrint }: { id: string; supply: NonNullable<Transfer['supply']>; onPrint: () => void }) {
  const t = useTranslations();
  return (
    <>
      <p className="small muted">{t('transfers.between', { from: supply.fromGstin ?? '', to: supply.toGstin ?? '' })}</p>
      <Totals
        rows={[
          [t('sales.goods'), supply.goodsTotal],
          ...GST_PARTS.map((part): [string, string] | false => supply[part] !== '0.00' && [t(`gst.parts.${part}`), supply[part]]),
          [t('dues.total'), supply.total],
        ]}
      />
      <EDocuments sourceId={id} />
      <div>
        <button type="button" onClick={onPrint}>
          {t('sales.printAll')}
        </button>
      </div>
    </>
  );
}
