'use client';
import { GST_PARTS, type SelfInvoice, selfInvoiceIrnSchema, type SelfInvoicesDue, type SelfInvoicesWaiting, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DocumentDialog, DocumentPage, LinesTable, Totals } from '../../../../components/documents.tsx';
import { ShareButtons } from '../../../../components/sales.tsx';
import { SelfInvoiceDialog } from '../../../../components/supplier-credits.tsx';
import { TextField, useForm } from '../../../../components/form.tsx';
import { Done, ErrorNote } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function SelfInvoicesPage() {
  const t = useTranslations();
  const { path } = useCompany();
  const due = useLoad<SelfInvoicesDue>(`${path}/self-invoices-due`);
  const waiting = useLoad<SelfInvoicesWaiting>(`${path}/self-invoices-waiting`);
  const [making, setMaking] = useState<SelfInvoicesDue[number]>();
  /** The list below loads again after each one that is made. */
  const [made, setMade] = useState<{ count: number; message?: string }>({ count: 0 });
  return (
    <DocumentPage
      key={made.count}
      title={t('nav.selfInvoices')}
      resource="self-invoices"
      empty={t('selfInvoices.empty')}
      above={
        <>
          <Done>{made.message}</Done>
          <p className="muted">{t('selfInvoices.help')}</p>
          <ErrorNote error={due.error} onRetry={due.reload} />
          <DueList due={due.data ?? []} onPick={setMaking} />
          <WaitingList waiting={waiting.data ?? []} />
          {making ? (
            <SelfInvoiceDialog
              due={making}
              onClose={() => setMaking(undefined)}
              onDone={(message) => {
                setMaking(undefined);
                setMade({ count: made.count + 1, message });
                due.reload();
                waiting.reload();
              }}
            />
          ) : null}
        </>
      }
      view={(id, close, done) => (
        <View
          key={id}
          id={id}
          onClose={close}
          onDone={(message) => {
            due.reload();
            waiting.reload();
            // Otherwise the message about making it stays above the new one.
            setMade(({ count }) => ({ count }));
            done(message);
          }}
        />
      )}
    />
  );
}

function DueList({ due, onPick }: { due: SelfInvoicesDue; onPick: (row: SelfInvoicesDue[number]) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { can } = useCompany();
  if (due.length === 0) return null;
  return (
    <section className="panel stack tight">
      <h2>{t('selfInvoices.due')}</h2>
      <ul className="list">
        {due.map((row) => (
          <li key={row.billId} className="row between">
            <span>
              {row.party}, {row.supplierNumber}{' '}
              <span className={row.lastDay && row.lastDay < todayInIndia() ? 'small hint-error' : 'small muted'}>
                {row.lastDay ? t(row.lastDay < todayInIndia() ? 'selfInvoices.late' : 'selfInvoices.until', { date: format.date(row.lastDay) }) : t('selfInvoices.unconfirmed')}
              </span>
            </span>
            <span className="row">
              <span className="num">{t('selfInvoices.gst', { amount: rupees(row.gst) })}</span>
              {can('bills.post') ? (
                <button type="button" aria-label={t('selfInvoices.makeFor', { name: row.party, bill: row.supplierNumber })} onClick={() => onPick(row)}>
                  {t('selfInvoices.make')}
                </button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function WaitingList({ waiting }: { waiting: SelfInvoicesWaiting }) {
  const t = useTranslations();
  const format = useFormat();
  if (waiting.length === 0) return null;
  return (
    <section className="panel stack tight">
      <h2>{t('selfInvoices.waiting')}</h2>
      <p className="small muted">{t('selfInvoices.needsEInvoice')}</p>
      <ul className="list">
        {waiting.map((row) => (
          <li key={row.id} className="row between">
            <span>
              {row.number}, {row.party} <span className="small muted">{format.date(row.date)}</span>
            </span>
            <span className="num">₹{rupees(row.total)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function IrnForm({ invoice, onDone }: { invoice: SelfInvoice; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ irn: '', date: todayInIndia() });
  const send = async (input: { irn: string | null; date: string | null }) => {
    if (await run('POST', `${path}/self-invoices/${invoice.id}/irn`, input)) onDone(t('money.saved', { number: invoice.number ?? '' }));
  };
  if (invoice.irn) {
    return (
      <div className="row">
        <button type="button" disabled={busy} onClick={() => void send({ irn: null, date: null })}>
          {t('selfInvoices.removeIrn')}
        </button>
        <ErrorNote error={error} />
      </div>
    );
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { irn: values.irn.trim(), date: values.date };
    if (check(selfInvoiceIrnSchema, input)) await send(input);
  };
  return (
    <form className="stack tight" noValidate onSubmit={(event) => void submit(event)}>
      <TextField name="irn" value={values.irn} wrong={wrong.has('irn')} onText={(irn) => set({ irn })} />
      <TextField name="irnDate" type="date" min={invoice.date} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
      <ErrorNote error={error} />
      <div className="row">
        <button type="submit" disabled={busy}>
          {t('selfInvoices.saveIrn')}
        </button>
      </div>
    </form>
  );
}

function View({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  return (
    <DocumentDialog<SelfInvoice> path={`self-invoices/${id}`} title={(row) => row.party} onClose={onClose}>
      {(row) => (
        <>
          <p>{t('purchases.against', { number: `${row.bill.number ?? ''} (${row.bill.supplierNumber})` })}</p>
          <LinesTable
            lines={row.lines}
            name={(line) => (
              <>
                {line.name} <span className="small muted">{line.hsnCode}</span>
              </>
            )}
            columns={[
              { label: t('fields.amountBeforeGst'), cell: (line) => rupees(line.taxable) },
              { label: t('fields.gstRate'), cell: (line) => `${line.gstRate}${line.cessRate === '0' ? '' : ` + ${line.cessRate}`}` },
            ]}
          />
          <Totals rows={GST_PARTS.map((part) => row[part] !== '0.00' && [t(`gst.parts.${part}`), row[part]])} />
          {row.needsEInvoice && row.state === 'posted' && !row.irn ? <p className="note">{t('selfInvoices.needsEInvoice')}</p> : null}
          {row.irn ? <p className="small">{t('selfInvoices.irnIs', { irn: row.irn })}</p> : null}
          {(row.needsEInvoice || row.irn) && row.state === 'posted' && can('bills.post') ? <IrnForm invoice={row} onDone={onDone} /> : null}
          <ErrorNote error={error} />
          <div className="row">
            <ShareButtons resource="self-invoices" mayShare={false} document={row} />
            {row.state === 'posted' && can('bills.post') ? (
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => void run('POST', `${path}/self-invoices/${id}/cancel`).then((ok) => ok && onDone(t('documents.cancelled', { number: row.number ?? '' })))}
              >
                {t('documents.cancel')}
              </button>
            ) : null}
          </div>
        </>
      )}
    </DocumentDialog>
  );
}
