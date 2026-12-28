'use client';
import { PRIVACY_VERSION } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useChange } from '../lib/hooks.ts';
import { INVITATION } from '../lib/invitation.ts';
import { AuthLink, AuthPage, useAppLocale, useReturnTo, WelcomePage } from './auth.tsx';
import { Done, ErrorNote } from './ui.tsx';

/** Sign-up and "forgot password" both end with a link in an email. */
export function EmailLinkForm({ kind }: { kind: 'sign-up' | 'forgot-password' }) {
  const t = useTranslations();
  const locale = useAppLocale();
  const returnTo = useReturnTo();
  const { busy, error, run } = useChange();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const signUp = kind === 'sign-up';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const invitation = localStorage.getItem(INVITATION);
    const body = { email, locale, returnTo, ...(signUp ? { name, privacyVersion: PRIVACY_VERSION, ...(invitation ? { invitation } : {}) } : {}) };
    if (await run('POST', `/auth/${kind}`, body)) setSentTo(email);
  };
  const Page = signUp ? WelcomePage : AuthPage;
  return (
    <Page title={signUp ? t('app.signUp') : t('auth.forgotTitle')}>
      <Done>{sentTo ? t('auth.sent', { email: sentTo }) : undefined}</Done>
      {sentTo ? null : (
        <form className="panel stack" onSubmit={(event) => void submit(event)}>
          {signUp ? (
            <label className="field">
              {t('auth.yourName')}
              <input
                required
                autoFocus
                minLength={2}
                maxLength={100}
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
          ) : null}
          <label className="field">
            {t('users.email')}
            <input
              type="email"
              required
              autoFocus={!signUp}
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          {signUp ? (
            <label className="check">
              <input type="checkbox" required checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
              <span>
                {t.rich('privacy.agree', {
                  link: (text) => (
                    <a href="/privacy" target="_blank">
                      {text}
                    </a>
                  ),
                })}
              </span>
            </label>
          ) : null}
          {signUp ? <p className="small muted">{t('welcome.next')}</p> : null}
          <ErrorNote error={error} />
          <button type="submit" className="primary" disabled={busy}>
            {t('auth.sendLink')}
          </button>
        </form>
      )}
      <div>
        <AuthLink to="sign-in">{t('auth.haveAccount')}</AuthLink>
      </div>
    </Page>
  );
}
