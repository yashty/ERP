'use client';
import type { Bill } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, LinesTable, Totals } from '../../../../components/documents.tsx';
import { useGstins } from '../../../../components/gstins.tsx';
import { CreditDialog } from '../../../../components/supplier-credits.tsx';
import { FromPhoto } from '../../../../components/bill-photos.tsx';
import { BillDialog, ReturnDialog, useSavedMessage } from '../../../../components/purchases.tsx';
import { VoucherDialog } from '../../../../components/voucher.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';

export default function BillsPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.bills')}
      resource="bills"
      empty={t('purchases.billsEmpty')}
      canBeOpen
      extra={(done) => <FromPhoto onDone={done} />}
      add={{ label: t('purchases.addBill'), permission: 'bills.create' }}
      form={(close, done) => <BillDialog onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function View({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { can, company } = useCompany();
  const saved = useSavedMessage();
  const gstins = useGstins();
  const [task, setTask] = useState<{ kind: 'pay' | 'return' | 'credit'; bill: Bill }>();
  if (task?.kind === 'pay') {
    const { partyId, party } = task.bill;
    return (
      <VoucherDialog
        kind="payment"
        start={{ party: { id: partyId, name: party, kind: 'supplier' }, amount: task.bill.outstanding }}
        onClose={onClose}
        onDone={(result) => onDone(saved(result))}
      />
    );
  }
  if (task?.kind === 'credit') return <CreditDialog bill={task.bill} onClose={onClose} onDone={onDone} />;
  if (task) return <ReturnDialog source={{ bill: task.bill }} onClose={onClose} onDone={onDone} />;
  return (
    <DocumentDialog<Bill> path={`bills/${id}`} title={(bill) => bill.party} onClose={onClose}>
      {(bill) => {
        const row = (label: string, amount: string): [string, string] | false => (amount === '0.00' ? false : [label, amount]);
        return (
          <>
            {bill.ownGstin && gstins.several ? <p className="small muted">{t('gstins.billOf', { gstin: bill.ownGstin })}</p> : null}
            <p>{t('purchases.billDates', { bill: `${bill.supplierNumber}, ${format.date(bill.billDate)}`, due: format.date(bill.dueDate) })}</p>
            <LinesTable
              lines={bill.lines}
              name={(line) => (
                <>
                  {line.name} {line.batch ? <span className="small muted">{line.batch}</span> : null}
                </>
              )}
              columns={[
                { label: t('fields.quantity'), cell: (line) => (line.quantity ? `${line.quantity} ${line.unit}` : '–') },
                { label: t('fields.price'), cell: (line) => (line.price ? rupees(line.price) : '–') },
                { label: t('fields.discountPercent'), cell: (line) => line.discount },
                { label: t('fields.amount'), cell: (line) => rupees(line.amount) },
              ]}
            />
            <Totals
              rows={[
                row(t('fields.charges'), bill.charges),
                row('CGST', bill.cgst),
                row('SGST', bill.sgst),
                row('IGST', bill.igst),
                row(t('fields.cess'), bill.cess),
                row(t('purchases.roundOff'), bill.roundOff),
                row(t('fields.tds'), bill.tds),
                [t('dues.total'), bill.total],
                [t('purchases.outstanding'), bill.outstanding],
              ]}
            />
            {bill.reverseCharge ? (
              <p className="small">
                {t('purchases.reverseCharge')}. <Link href={`/c/${company.id}/self-invoices`}>{t('nav.selfInvoices')}</Link>
              </p>
            ) : null}
            {bill.creditAllowed ? null : <p className="small">{t('purchases.noCredit')}</p>}
            {bill.state === 'cancelled' ? null : (
              <div className="row">
                {bill.outstanding !== '0.00' && can('payments.post') ? (
                  <button type="button" className="primary" onClick={() => setTask({ kind: 'pay', bill })}>
                    {t('purchases.pay')}
                  </button>
                ) : null}
                {can('purchase_returns.post') && bill.lines.some((line) => line.returnable && line.returnable !== '0') ? (
                  <button type="button" onClick={() => setTask({ kind: 'return', bill })}>
                    {t('purchases.addReturn')}
                  </button>
                ) : null}
                {can('bills.post') ? (
                  <button type="button" onClick={() => setTask({ kind: 'credit', bill })}>
                    {t('supplierCredits.add')}
                  </button>
                ) : null}
                {can('bills.post') ? <CancelDocument path={`bills/${id}`} number={bill.number} from={bill.date} onDone={onDone} /> : null}
              </div>
            )}
          </>
        );
      }}
    </DocumentDialog>
  );
}
