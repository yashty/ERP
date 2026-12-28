'use client';
import { LogOut } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { clearDrafts } from '../lib/drafts.ts';
import { useChange } from '../lib/hooks.ts';
import { forgetOffline, unsentOf } from '../lib/offline.ts';
import { sendOrders } from '../lib/send-orders.ts';
import { LanguagePicker } from './language.tsx';
import { useSession } from './session.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

export function Account() {
  const t = useTranslations('app');
  const { user, support } = useSession();
  const { busy, error, run } = useChange();
  const signOut = async () => {
    if (!(await run('POST', '/auth/sign-out'))) return;
    clearDrafts();
    await forgetOffline(user.id);
    window.location.assign('/');
  };
  const [left, setLeft] = useState(0);
  const ask = async () => {
    // Orders taken without internet would be lost, so they get one more chance to go.
    if ((await unsentOf(user.id)).length > 0) {
      await sendOrders(user.id);
      const { length } = await unsentOf(user.id);
      setLeft(length);
      if (length > 0) return;
    }
    await signOut();
  };
  return (
    <div className="row account">
      <LanguagePicker signedIn={!support} />
      {support ? <span className="muted">{user.name}</span> : <Link href="/account">{user.name}</Link>}
      <button type="button" disabled={busy} onClick={() => void ask()}>
        <LogOut aria-hidden className="size-4" />
        <span className="max-sm:sr-only">{t('signOut')}</span>
      </button>
      <ErrorNote error={error} />
      {left > 0 ? (
        <Dialog title={t('signOut')} onClose={() => setLeft(0)}>
          <p>{t('unsentLost', { count: left })}</p>
          <div className="row">
            <button type="button" className="primary" onClick={() => setLeft(0)}>
              {t('stay')}
            </button>
            <button type="button" disabled={busy} onClick={() => void signOut()}>
              {t('signOutAnyway')}
            </button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
