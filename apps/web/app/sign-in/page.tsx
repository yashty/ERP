'use client';
import { useTranslations } from 'next-intl';
import { type FormEvent, Suspense, useState } from 'react';
import { AuthLink, AuthPage, PasswordField, useReturnTo } from '../../components/auth.tsx';
import { ErrorNote } from '../../components/ui.tsx';
import { useChange } from '../../lib/hooks.ts';

export default function SignInPage() {
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}

function SignIn() {
  const t = useTranslations();
  const returnTo = useReturnTo();
  const { busy, error, run } = useChange();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // A full page load, so nothing from an earlier session stays in memory.
    if (await run('POST', '/auth/sign-in', { email, password })) window.location.assign(returnTo);
  };
  return (
    <AuthPage title={t('app.signIn')}>
      <form className="panel stack" onSubmit={(event) => void submit(event)}>
        <label className="field">
          {t('users.email')}
          <input
            type="email"
            required
            autoFocus
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <PasswordField
          label={t('auth.password')}
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
        />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.signIn')}
        </button>
      </form>
      <div className="row between">
        <AuthLink to="forgot-password">{t('auth.forgot')}</AuthLink>
        <AuthLink to="sign-up">{t('app.signUp')}</AuthLink>
      </div>
    </AuthPage>
  );
}
