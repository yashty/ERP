'use client';
import { useTranslations } from 'next-intl';
import { useChange } from '../lib/hooks.ts';
import { LanguagePicker } from './language.tsx';
import { useSession } from './session.tsx';
import { ErrorNote } from './ui.tsx';

export function Account() {
  const t = useTranslations('app');
  const { user } = useSession();
  const { busy, error, run } = useChange();
  const signOut = async () => {
    const result = await run<{ redirectTo: string }>('POST', '/api/auth/logout');
    if (result) window.location.assign(result.redirectTo);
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
