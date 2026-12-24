'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { AuthPage } from '../../components/auth.tsx';
import { ErrorNote, Loading } from '../../components/ui.tsx';
import { useChange } from '../../lib/hooks.ts';

/** Our support staff arrive here from their console, with a pass after the #. */
export default function SupportPage() {
  const t = useTranslations('support');
  const { error, run } = useChange();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const token = window.location.hash.slice(1) || '-';
    window.history.replaceState(null, '', '/support');
    void run<{ companyId: string }>('POST', '/auth/support', { token }).then((opened) => {
      if (opened) window.location.assign(`/c/${opened.companyId}/home`);
    });
  }, [run]);
  return <AuthPage title={t('title')}>{error ? <ErrorNote error={error} /> : <Loading />}</AuthPage>;
}
