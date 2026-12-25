'use client';
import { PRIVACY_VERSION, type Session } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { createContext, type ReactNode, use, useEffect } from 'react';
import { setCsrfToken, authUrl } from '../lib/api.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { ErrorNote, Loading } from './ui.tsx';

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error('useSession needs SessionGate');
  return session;
}

/** Shows its children only to a signed-in person; sends anyone else to sign in. */
export function SessionGate({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { data, error, reload } = useLoad<Session>('/session', { keep: true });
  const signedOut = error?.code === 'not_signed_in';
  useEffect(() => {
    if (signedOut) window.location.assign(authUrl('sign-in', path));
  }, [signedOut, path]);
  if (error && !signedOut) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  // A copy kept on the phone has none.
  if (data.csrfToken) setCsrfToken(data.csrfToken);
  return <SessionContext value={data}>{data.privacyAccepted ? children : <NewNotice onDone={reload} />}</SessionContext>;
}

/** The privacy notice changed, or the account is older than the notice. */
function NewNotice({ onDone }: { onDone: () => void }) {
  const t = useTranslations('privacy');
  const { busy, error, run } = useChange();
  const agree = async () => {
    if (await run('POST', '/account/privacy', { privacyVersion: PRIVACY_VERSION })) onDone();
  };
  return (
    <main id="main" className="narrow">
      <h1>{t('changed')}</h1>
      <p>
        <a href="/privacy" target="_blank">
          {t('read')}
        </a>
      </p>
      <ErrorNote error={error} />
      <div>
        <button type="button" className="primary" disabled={busy} onClick={() => void agree()}>
          {t('accept')}
        </button>
      </div>
      <p className="small muted">{t('refuse')}</p>
    </main>
  );
}
