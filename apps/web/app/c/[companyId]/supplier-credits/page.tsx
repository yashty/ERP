'use client';
import { GST_PARTS, type SupplierCredit } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, LinesTable, Totals } from '../../../../components/documents.tsx';
import { ShareButtons } from '../../../../components/sales.tsx';
import { CreditDialog } from '../../../../components/supplier-credits.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';

export default function SupplierCreditsPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.supplierCredits')}
      resource="supplier-credits"
      empty={t('supplierCredits.empty')}
      add={{ label: t('supplierCredits.addGeneral'), permission: 'bills.post' }}
      form={(close, done) => <CreditDialog onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function View({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { can } = useCompany();
  return (
    <DocumentDialog<SupplierCredit> path={`supplier-credits/${id}`} title={(row) => row.party} onClose={onClose}>
      {(row) => {
        const live = row.state === 'posted' && can('bills.post');
        return (
          <>
            <p>
              <span className="tag">{t(`supplierCredits.reasons.${row.reason}`)}</span>{' '}
              {row.bill ? t('sales.noteAgainst', { number: `${row.bill.number ?? ''} (${row.bill.supplierNumber})`, date: format.date(row.bill.date) }) : t('supplierCredits.general')}
            </p>
            <p>
              {row.supplierNumber && row.supplierDate
                ? t('supplierCredits.theirs', { number: row.supplierNumber, date: format.date(row.supplierDate) })
                : t('supplierCredits.noNote')}
            </p>
            {row.lines.length ? (
              <LinesTable lines={row.lines} name={(line) => line.name} columns={[{ label: t('fields.amount'), cell: (line) => rupees(line.amount) }]} />
            ) : null}
            <Totals
              rows={[
                [t('fields.amountBeforeGst'), row.goodsTotal],
                ...GST_PARTS.map((part): [string, string] | false => row[part] !== '0.00' && [t(`gst.parts.${part}`), row[part]]),
                [t('dues.total'), row.total],
              ]}
            />
            <div className="row">
              <ShareButtons resource="supplier-credits" mayShare={live} document={row} />
              {live ? <CancelDocument path={`supplier-credits/${id}`} number={row.number} from={row.date} onDone={onDone} /> : null}
            </div>
          </>
        );
      }}
    </DocumentDialog>
  );
}
