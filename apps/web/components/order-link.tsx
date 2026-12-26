'use client';
import type { OrderLink } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { whatsappUrl } from './sales.tsx';
import { Done, ErrorNote } from './ui.tsx';

/** The link a customer orders with. It sits under the customer's own form. */
export function OrderLinkPanel({ partyId, phone }: { partyId: string; phone: string | null }) {
  const t = useTranslations('orderLink');
  const { path, company } = useCompany();
  const base = `${path}/parties/${partyId}/order-link`;
  const { data, error, reload } = useLoad<OrderLink>(base);
  const change = useChange();
  const [copied, setCopied] = useState(false);
  const act = async (method: 'POST' | 'DELETE') => {
    setCopied(false);
    if (await change.run(method, base)) reload();
  };
  const url = data?.url;
  return (
    <section className="stack tight panel">
      <h3>{t('title')}</h3>
      <p className="small muted">{t('help')}</p>
      <ErrorNote error={error ?? change.error} />
      {url ? (
        <>
          <input readOnly aria-label={t('title')} value={url} onFocus={(event) => event.target.select()} />
          <div className="row">
            <a className="button" target="_blank" rel="noreferrer" href={whatsappUrl(phone, t('message', { company: company.name, url }))}>
              WhatsApp
            </a>
            <button type="button" onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}>
              {t('copy')}
            </button>
            <button type="button" className="danger" disabled={change.busy} onClick={() => void act('DELETE')}>
              {t('off')}
            </button>
          </div>
          <Done>{copied ? t('copied') : undefined}</Done>
        </>
      ) : data ? (
        <div>
          <button type="button" disabled={change.busy} onClick={() => void act('POST')}>
            {t('make')}
          </button>
        </div>
      ) : null}
    </section>
  );
}
