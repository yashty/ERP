'use client';
import type { Rfq, RfqQuote } from '@erp/shared';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DocumentDialog, DocumentPage } from '../../../../components/documents.tsx';
import { ChooseQuoteDialog, QuoteDialog, RfqDialog, useSupplierTask } from '../../../../components/sourcing.tsx';
import { whatsappUrl } from '../../../../components/sales.tsx';
import { Done, ErrorNote } from '../../../../components/ui.tsx';
import { type ApiError, download, toApiError } from '../../../../lib/api.ts';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange } from '../../../../lib/hooks.ts';

export default function RfqsPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.rfqs')}
      resource="rfqs"
      empty={t('sourcing.rfqsEmpty')}
      canBeOpen
      add={{ label: t('sourcing.addRfq'), permission: 'rfqs.manage' }}
      form={(close, done) => <RfqDialog onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

interface ViewProps {
  id: string;
  onClose: () => void;
  onDone: (message: string) => void;
}

function View({ id, onClose, onDone }: ViewProps) {
  const t = useTranslations();
  return (
    <DocumentDialog<Rfq> path={`rfqs/${id}`} title={() => t('sourcing.rfq')} onClose={onClose}>
      {(rfq, reload) => <Body rfq={rfq} reload={reload} onDone={onDone} />}
    </DocumentDialog>
  );
}

function Body({ rfq, reload, onDone }: { rfq: Rfq; reload: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const locale = useLocale();
  const { path, can, company } = useCompany();
  const { busy, error, run } = useChange();
  const [failed, setFailed] = useState<ApiError>();
  const { task, ask, end } = useSupplierTask();
  const open = rfq.state === 'open';
  const language = locale === 'hi' ? 'hi' : 'en';
  const chosen = rfq.suppliers.find((supplier) => supplier.partyId === task?.partyId);
  const quoted = rfq.suppliers.flatMap((supplier) => (supplier.quote ? [{ ...supplier, quote: supplier.quote }] : []));
  const send = async (partyId: string) => {
    if (await run('POST', `${path}/rfqs/${rfq.id}/send`, { partyId, language })) reload();
  };
  const link = async (partyId: string, action: '' | '/off') => {
    if (await run('POST', `${path}/rfqs/${rfq.id}/link${action}`, { partyId })) reload();
  };
  const print = (partyId: string) => {
    setFailed(undefined);
    download(`${path}/rfqs/${rfq.id}/pdf?partyId=${partyId}&language=${language}`).catch((e: unknown) => setFailed(toApiError(e)));
  };
  const cancel = async () => {
    if (await run('POST', `${path}/rfqs/${rfq.id}/cancel`, {})) onDone(t('documents.cancelled', { number: rfq.number ?? '' }));
  };
  const row = (label: string, cell: (quote: RfqQuote) => ReactNode) => (
    <tr>
      <th scope="row">{label}</th>
      {quoted.map((supplier) => (
        <td key={supplier.partyId} className="num">
          {cell(supplier.quote)}
        </td>
      ))}
    </tr>
  );
  return (
    <>
      <p>
        {[rfq.warehouse, rfq.replyBy ? `${t('fields.replyBy')} ${format.date(rfq.replyBy)}` : null].filter(Boolean).join('. ')}
        {rfq.requisition && can('requisitions.view') ? (
          <>
            {' '}
            <Link href={`/c/${company.id}/requisitions?open=${rfq.requisition.id}`}>{rfq.requisition.number}</Link>
          </>
        ) : null}
      </p>
      <ul>
        {rfq.lines.map((line) => (
          <li key={line.id}>
            {line.item}, {line.quantity} {line.unit}
          </li>
        ))}
      </ul>
      {rfq.order ? (
        <p>
          <Link href={`/c/${company.id}/purchase-orders?open=${rfq.order.id}`}>{t('sourcing.ordered', { number: rfq.order.number ?? '' })}</Link>
          {rfq.order.reason ? `. ${rfq.order.reason}` : ''}
        </p>
      ) : null}
      <ul className="list">
        {rfq.suppliers.map((supplier) => (
          <li key={supplier.partyId} className="stack tight">
            <div className="row between">
              <strong>{supplier.name}</strong>
              <span className="tag">
                {supplier.quote ? t(supplier.quote.bySupplier ? 'sourcing.answeredOnline' : 'sourcing.answered') : supplier.emailState === 'none' ? t('sourcing.notSent') : t(`sourcing.email.${supplier.emailState}`)}
              </span>
            </div>
            <div className="row">
              {open && can('rfqs.manage') && supplier.email ? (
                <button type="button" disabled={busy || supplier.emailState === 'waiting'} onClick={() => void send(supplier.partyId)}>
                  {t('sourcing.send')}
                </button>
              ) : null}
              <button type="button" onClick={() => print(supplier.partyId)}>
                PDF
              </button>
              {open && can('rfqs.manage') && can('costs.view') ? (
                <button type="button" onClick={() => ask('quote', supplier.partyId)}>
                  {supplier.quote ? t('sourcing.changeQuote') : t('sourcing.enterQuote')}
                </button>
              ) : null}
              {open && can('rfqs.manage') && !supplier.link ? (
                <button type="button" disabled={busy} onClick={() => void link(supplier.partyId, '')}>
                  {t('sourcing.makeLink')}
                </button>
              ) : null}
            </div>
            {supplier.link ? (
              <SupplierLinkRow supplier={supplier} url={supplier.link} number={rfq.number ?? ''} busy={busy} onOff={() => void link(supplier.partyId, '/off')} />
            ) : null}
          </li>
        ))}
      </ul>
      {quoted.length > 0 ? (
        <div className="scroll">
          <table>
            <caption className="small muted">{t('sourcing.compareHelp')}</caption>
            <thead>
              <tr>
                <th>{t('documents.item')}</th>
                {quoted.map((supplier) => (
                  <th key={supplier.partyId} className="num">
                    {supplier.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rfq.lines.map((line) => (
                <tr key={line.id}>
                  <th scope="row">{line.item}</th>
                  {quoted.map((supplier) => {
                    const given = supplier.quote.lines.find(({ rfqLineId }) => rfqLineId === line.id);
                    return (
                      <td key={supplier.partyId} className="num">
                        {given ? (
                          <>
                            ₹{rupees(given.price)}
                            {Number(given.discount) > 0 ? ` −${given.discount}%` : ''}
                            {given.lowest && quoted.length > 1 ? <span className="tag">{t('sourcing.lowest')}</span> : null}
                          </>
                        ) : (
                          '–'
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {row(t('sourcing.goods'), (quote) => `₹${rupees(quote.goods)}`)}
              {row('GST', (quote) => `₹${rupees(quote.gst)}`)}
              {row(t('fields.freight'), (quote) => `₹${rupees(quote.freight)}`)}
              {row(t('dues.total'), (quote) => (
                <>
                  <strong>₹{rupees(quote.total)}</strong>
                  {quote.lowest && quoted.length > 1 ? <span className="tag">{t('sourcing.lowest')}</span> : null}
                </>
              ))}
              {row(t('fields.deliveryDays'), (quote) => quote.deliveryDays ?? '–')}
              {row(t('fields.paymentTerms'), (quote) => quote.paymentTerms ?? '–')}
              {row(t('fields.validUntil'), (quote) =>
                quote.validUntil ? `${format.date(quote.validUntil)}${quote.expired ? ` (${t('sourcing.expired')})` : ''}` : '–',
              )}
              {open && can('purchase_orders.post') ? (
                <tr>
                  <td />
                  {quoted.map((supplier) => (
                    <td key={supplier.partyId} className="num">
                      <button type="button" className="primary" disabled={supplier.quote.expired} onClick={() => ask('order', supplier.partyId)}>
                        {t('sourcing.choose', { name: supplier.name })}
                      </button>
                    </td>
                  ))}
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}
      <ErrorNote error={error ?? failed} />
      {open && can('rfqs.manage') ? (
        <div>
          <button type="button" className="danger" disabled={busy} onClick={() => void cancel()}>
            {t('documents.cancel')}
          </button>
        </div>
      ) : null}
      {task?.kind === 'quote' && chosen ? (
        <QuoteDialog
          rfq={rfq}
          supplier={chosen}
          onClose={end}
          onSaved={() => {
            end();
            reload();
          }}
        />
      ) : null}
      {task?.kind === 'order' && chosen?.quote ? (
        <ChooseQuoteDialog rfq={rfq} supplier={{ ...chosen, quote: chosen.quote }} onClose={end} onDone={onDone} />
      ) : null}
    </>
  );
}

/** The supplier's own page: to copy, send on WhatsApp or switch off. */
function SupplierLinkRow(props: { supplier: Rfq['suppliers'][number]; url: string; number: string; busy: boolean; onOff: () => void }) {
  const t = useTranslations('sourcing');
  const { company } = useCompany();
  const [copied, setCopied] = useState(false);
  const { supplier, url } = props;
  return (
    <>
      <input readOnly aria-label={t('linkOf', { name: supplier.name })} value={url} onFocus={(event) => event.target.select()} />
      <div className="row">
        <a className="button" target="_blank" rel="noreferrer" href={whatsappUrl(supplier.phone, t('linkMessage', { company: company.name, number: props.number, url }))}>
          WhatsApp
        </a>
        <button type="button" onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}>
          {t('copyLink')}
        </button>
        <button type="button" className="danger" disabled={props.busy} onClick={props.onOff}>
          {t('linkOff')}
        </button>
      </div>
      <Done>{copied ? t('copied') : undefined}</Done>
    </>
  );
}
