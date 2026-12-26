'use client';
import type { QuotePage } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { LanguagePicker } from '../../components/language.tsx';
import { QuoteForm, type Reply } from '../../components/quote-form.tsx';
import { Done, ErrorNote, Loading } from '../../components/ui.tsx';
import { api, type ApiError, toApiError } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';

/** A supplier answers one request with the link they were given. The part after # is the key. */
export default function SupplierQuotePage() {
  const t = useTranslations();
  const format = useFormat();
  const [token, setToken] = useState<string>();
  const [page, setPage] = useState<QuotePage>();
  const [error, setError] = useState<ApiError>();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const load = useCallback(async (key: string) => {
    try {
      setPage(await api<QuotePage>('/quote/open', { method: 'POST', body: { token: key } }));
      setError(undefined);
    } catch (e) {
      setError(toApiError(e));
    }
  }, []);
  useEffect(() => {
    const read = () => {
      const key = window.location.hash.slice(1) || '-';
      setPage(undefined);
      setSent(false);
      setToken(key);
      void load(key);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [load]);
  if (!token || !page || error?.code === 'link_invalid') {
    return (
      <main id="main" className="narrow">
        <LanguagePicker />
        {error?.code === 'link_invalid' ? <p>{t('supplierPage.badLink')}</p> : error && token ? <ErrorNote error={error} onRetry={() => void load(token)} /> : <Loading />}
      </main>
    );
  }
  const send = async ({ date: _, ...reply }: Reply) => {
    setBusy(true);
    setSent(false);
    try {
      setPage(await api<QuotePage>('/quote/send', { method: 'POST', body: { token, ...reply } }));
      setError(undefined);
      setSent(true);
      window.scrollTo(0, 0);
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main id="main" className="stack">
      <div className="row between">
        <h1>{page.buyer.name}</h1>
        <LanguagePicker />
      </div>
      <p className="muted">
        {t('supplierPage.for', { name: page.supplier, number: page.number })}
        {page.buyer.contact ? `. ${page.buyer.contact}` : ''}
      </p>
      <p>
        {t('supplierPage.deliverTo', { place: page.deliverTo })}
        <br />
        {t('supplierPage.closes', { date: format.date(page.closesOn) })}
      </p>
      {page.notes ? <p>{page.notes}</p> : null}
      <Done>{sent ? t('supplierPage.sent', { name: page.buyer.name }) : undefined}</Done>
      {page.quote && !sent ? <p>{t('supplierPage.again')}</p> : null}
      <QuoteForm
        // Filled again with what was saved.
        key={page.quote?.sentAt ?? 'new'}
        bySupplier
        lines={page.lines}
        old={page.quote}
        busy={busy}
        error={error}
        sendLabel={t('supplierPage.send')}
        onSend={send}
      />
    </main>
  );
}
