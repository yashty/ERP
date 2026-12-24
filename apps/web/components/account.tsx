'use client';
import { useTranslations } from 'next-intl';
import { clearDrafts } from '../lib/drafts.ts';
import { useChange } from '../lib/hooks.ts';
import { LanguagePicker } from './language.tsx';
import { useSession } from './session.tsx';
import { ErrorNote } from './ui.tsx';

export function Account() {
  const t = useTranslations('app');
  const { user } = useSession();
  const { busy, error, run } = useChange();
  const signOut = async () => {
    if (!(await run('POST', '/auth/sign-out'))) return;
    clearDrafts();
    window.location.assign('/');
  };
  return (
    <div className="row">
      <LanguagePicker signedIn />
      <span className="muted wide-only">{user.name}</span>
      <button type="button" disabled={busy} onClick={() => void signOut()}>
        {t('signOut')}
      </button>
      <ErrorNote error={error} />
    </div>
  );
}
