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
  const [code, setCode] = useState('');
  const [asksCode, setAsksCode] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // A full page load, so nothing from an earlier session stays in memory.
    if (await run('POST', '/auth/sign-in', { email, password, ...(code ? { code } : {}) })) window.location.assign(returnTo);
  };
  if (error?.code === 'code_required' && !asksCode) setAsksCode(true);
  return (
    <AuthPage title={t('app.signIn')}>
      <form className="grid gap-4 rounded-lg border border-line bg-white p-5 *:min-w-0" onSubmit={(event) => void submit(event)}>
        <label className="grid gap-1 font-semibold *:w-full *:font-normal">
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
        {asksCode ? (
          <label className="grid gap-1 font-semibold *:w-full *:font-normal">
            {t('auth.code')}
            <input
              required
              autoFocus
              autoComplete="one-time-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
            <span className="text-[0.875rem] text-muted">{t('auth.codeHint')}</span>
          </label>
        ) : null}
        {error?.code === 'code_required' ? null : <ErrorNote error={error} />}
        <button type="submit" className="primary" disabled={busy}>
          {t('app.signIn')}
        </button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <AuthLink to="forgot-password">{t('auth.forgot')}</AuthLink>
        <AuthLink to="sign-up">{t('app.signUp')}</AuthLink>
      </div>
    </AuthPage>
  );
}
