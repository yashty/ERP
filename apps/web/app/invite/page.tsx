'use client';
import type { Session } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ErrorNote, Loading } from '../../components/ui.tsx';
import { setCsrfToken, authUrl } from '../../lib/api.ts';
import { useChange, useLoad } from '../../lib/hooks.ts';
import { INVITATION } from '../../lib/invitation.ts';

const STORE = INVITATION;

export default function InvitePage() {
  const t = useTranslations();
  const router = useRouter();
  const session = useLoad<Session>('/session');
  const { busy, error, run } = useChange();
  const [token, setToken] = useState<string | null>();

  // The secret is after the # in the link. Take it out of the address bar and
  // keep it in this browser, because confirming a new account opens another tab. The link works
  // only for the invited email address.
  useEffect(() => {
    const fromLink = window.location.hash.slice(1);
    if (fromLink) {
      localStorage.setItem(STORE, fromLink);
      window.history.replaceState(null, '', '/invite');
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- only the browser knows this value
    setToken(fromLink || localStorage.getItem(STORE));
  }, []);

  const join = async () => {
    if (session.data) setCsrfToken(session.data.csrfToken);
    const company = await run<{ id: string }>('POST', '/invitations/accept', { token });
    if (!company) return;
    localStorage.removeItem(STORE);
    router.push(`/c/${company.id}`);
  };

  const signedOut = session.error?.code === 'not_signed_in';
  const loading = token === undefined || (!session.data && !session.error);
  return (
    <main id="main" className="narrow">
      <h1>{t('invite.title')}</h1>
      {loading ? (
        <Loading />
      ) : !token ? (
        <p>{t('invite.missing')}</p>
      ) : (
        <>
          <p>{t('invite.body')}</p>
          {session.error && !signedOut ? (
            <ErrorNote error={session.error} onRetry={session.reload} />
          ) : null}
          {session.data ? (
            <>
              <p className="muted">{session.data.user.email}</p>
              <ErrorNote error={error} />
              <div>
                <button type="button" className="primary" disabled={busy} onClick={() => void join()}>
                  {t('invite.join')}
                </button>
              </div>
            </>
          ) : null}
          {signedOut ? (
            <>
              <p>{t('invite.signInFirst')}</p>
              <div className="row">
                <a className="button primary" href={authUrl('sign-in', '/invite')}>
                  {t('app.signIn')}
                </a>
                <a className="button" href={authUrl('sign-up', '/invite')}>
                  {t('app.signUp')}
                </a>
              </div>
            </>
          ) : null}
        </>
      )}
    </main>
  );
}
