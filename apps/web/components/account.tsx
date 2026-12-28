'use client';
import { LogOut, Settings } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useId, useState } from 'react';
import { clearDrafts } from '../lib/drafts.ts';
import { useChange } from '../lib/hooks.ts';
import { forgetOffline, unsentOf } from '../lib/offline.ts';
import { sendOrders } from '../lib/send-orders.ts';
import { LanguagePicker } from './language.tsx';
import { useSession } from './session.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

export function Account({ settingsHref, inSettings }: { settingsHref?: string; inSettings?: boolean }) {
  const t = useTranslations('app');
  const nav = useTranslations('nav.sections');
  const { user, support } = useSession();
  const { busy, error, run } = useChange();
  const signOut = async () => {
    if (!(await run('POST', '/auth/sign-out'))) return;
    clearDrafts();
    await forgetOffline(user.id);
    window.location.assign('/');
  };
  const [left, setLeft] = useState(0);
  const menu = useId();
  const initials = user.name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('')
    .toUpperCase();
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
    <div>
      <button type="button" className="avatar" aria-label={t('accountMenu')} popoverTarget={menu}>
        {initials}
      </button>
      {/* The browser closes it on Escape and on a click outside. */}
      <div id={menu} popover="auto" className="menu">
        {support ? <span className="muted">{user.name}</span> : <Link href="/account">{user.name}</Link>}
        {settingsHref ? (
          <Link
            href={settingsHref}
            aria-current={inSettings ? 'true' : undefined}
            // The menu stays on the page between company screens, so it has to be closed.
            onClick={(event) => event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()}
          >
            <Settings aria-hidden className="size-4" />
            {nav('settings')}
          </Link>
        ) : null}
        <LanguagePicker signedIn={!support} />
        <button type="button" className="plain" disabled={busy} onClick={() => void ask()}>
          <LogOut aria-hidden className="size-4" />
          {t('signOut')}
        </button>
        <ErrorNote error={error} />
      </div>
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
