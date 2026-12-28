'use client';
import { MIN_PASSWORD_LENGTH } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useEffect, useState } from 'react';
import { AuthPage, authCard, PasswordField } from '../../components/auth.tsx';
import { ErrorNote, Loading } from '../../components/ui.tsx';
import { authUrl } from '../../lib/api.ts';
import { useChange } from '../../lib/hooks.ts';

export default function SetPasswordPage() {
  const t = useTranslations();
  const { busy, error, run } = useChange();
  const [token, setToken] = useState<string>();
  const [password, setPassword] = useState('');
  // The secret is after the # in the link. Take it out of the address bar and history.
  useEffect(() => {
    const fromLink = window.location.hash.slice(1);
    if (!fromLink) return;
    window.history.replaceState(null, '', '/set-password');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- only the browser knows this value
    setToken(fromLink);
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const result = await run<{ returnTo: string; signedIn: boolean }>('POST', '/auth/set-password', { token, password });
    if (result) window.location.assign(result.signedIn ? result.returnTo : authUrl('sign-in', result.returnTo));
  };
  return (
    <AuthPage title={t('auth.choosePassword')}>
      {token === undefined ? (
        <Loading />
      ) : (
        <form className={authCard} onSubmit={(event) => void submit(event)}>
          <PasswordField
            label={t('auth.newPassword')}
            autoComplete="new-password"
            hint={t('auth.passwordHint', { count: MIN_PASSWORD_LENGTH })}
            value={password}
            onChange={setPassword}
          />
          <ErrorNote error={error} />
          {error?.code === 'link_invalid' ? (
            <Link href="/forgot-password">{t('auth.newLink')}</Link>
          ) : null}
          <button
            type="submit"
            className="primary"
            disabled={busy || password.length < MIN_PASSWORD_LENGTH}
          >
            {t('auth.saveAndSignIn')}
          </button>
        </form>
      )}
    </AuthPage>
  );
}
