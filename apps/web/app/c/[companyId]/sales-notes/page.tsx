'use client';
import { GST_PARTS, type SalesNote } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useCompany } from '../../../../components/company.tsx';
import { DocumentDialog, DocumentPage, LinesTable, Totals } from '../../../../components/documents.tsx';
import { OldReturnDialog } from '../../../../components/old-return.tsx';
import { ShareButtons } from '../../../../components/sales.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';

export default function SalesNotesPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.salesNotes')}
      resource="sales-notes"
      empty={t('sales.notesEmpty')}
      add={{ label: t('oldReturn.add'), permission: 'credit_notes.create' }}
      form={(close, done) => <OldReturnDialog onClose={close} onDone={done} />}
      view={(id, close) => <View key={id} id={id} onClose={close} />}
    />
  );
}

function View({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { can } = useCompany();
  return (
    <DocumentDialog<SalesNote> path={`sales-notes/${id}`} title={(note) => note.party} onClose={onClose}>
      {(note) => {
        const row = (label: string, amount: string): [string, string] | false => (amount === '0.00' ? false : [label, amount]);
        return (
          <>
            <p>
              <span className="tag">{t(`sales.noteKinds.${note.kind}`)}</span> {t(`sales.reasons.${note.reason}`)}.{' '}
              {note.invoice && note.invoiceDate ? t('sales.noteAgainst', { number: note.invoice, date: format.date(note.invoiceDate) }) : t('oldReturn.unknown')}
            </p>
            <LinesTable
              lines={note.lines}
              name={(line) => (
                <>
                  {line.item} {line.quantity && !line.restock ? <span className="tag">{t('sales.damaged')}</span> : null}
                </>
              )}
              columns={[
                { label: t('fields.quantity'), cell: (line) => (line.quantity ? `${line.quantity} ${line.unit ?? ''}` : '–') },
                { label: t('fields.amount'), cell: (line) => rupees(line.amount) },
              ]}
            />
            <Totals
              rows={[
                [t('sales.goods'), note.goodsTotal],
                ...GST_PARTS.map((part) => row(t(`gst.parts.${part}`), note[part])),
                row(t('purchases.roundOff'), note.roundOff),
                [t('dues.total'), note.total],
              ]}
            />
            {note.withGst || note.reason === 'discount' ? null : <p className="small">{t('sales.noGst')}</p>}
            <div className="row">
              <ShareButtons resource="sales-notes" mayShare={can('credit_notes.create')} document={note} />
            </div>
          </>
        );
      }}
    </DocumentDialog>
  );
}
