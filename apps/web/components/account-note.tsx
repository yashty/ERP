'use client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { useFormat } from '../lib/format.ts';
import { useCompany } from './company.tsx';
import { useSession } from './session.tsx';

const SOON_MS = 5 * 24 * 60 * 60 * 1000;

/** Says in time that a payment is needed, and why changes are refused when it is missing. */
export function AccountNote() {
  const t = useTranslations('billing');
  const format = useFormat();
  const { company, can } = useCompany();
  const [now] = useState(() => Date.now());
  const { state, until } = company.account;
  if (state === 'off' || state === 'active') return null;
  if (state === 'trial' && until && new Date(until).getTime() - now > SOON_MS) return null;
  return (
    <div className={state === 'trial' ? 'note' : 'note strong'} role="status">
      {t(`notes.${state}`, { date: until ? format.day(until) : '' })}{' '}
      {can('billing.manage') ? <Link href={`/c/${company.id}/billing`}>{t('choose')}</Link> : t('askOwner')}
    </div>
  );
}

/** Reminds a support employee where they are. */
export function SupportNote() {
  const t = useTranslations('support');
  const format = useFormat();
  const { support } = useSession();
  if (!support) return null;
  return (
    <div className="note strong" role="status">
      {t('looking', { until: format.moment(support.until) })}
    </div>
  );
}
