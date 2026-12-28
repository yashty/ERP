'use client';
import type { SecondStep, SecondStepSetup } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { Account } from '../../components/account.tsx';
import { PasswordField } from '../../components/auth.tsx';
import { SessionGate, useSession } from '../../components/session.tsx';
import { ErrorNote, Loading } from '../../components/ui.tsx';
import { clearDrafts } from '../../lib/drafts.ts';
import { forgetOffline } from '../../lib/offline.ts';
import { useChange, useLoad } from '../../lib/hooks.ts';

const PATH = '/account/second-step';

export default function AccountPage() {
  const t = useTranslations('account');
  return (
    <SessionGate>
      <header className="top">
        <div className="top-row">
          <Link href="/companies">{t('back')}</Link>
          <div className="tools">
            <Account />
          </div>
        </div>
      </header>
      <main id="main" className="narrow">
        <h1>{t('title')}</h1>
        <Person />
        <TwoSteps />
        <DeleteAccount />
      </main>
    </SessionGate>
  );
}

function Person() {
  const t = useTranslations('account');
  const { user } = useSession();
  const { busy, error, run } = useChange();
  const [name, setName] = useState(user.name);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('PUT', '/profile', { name })) window.location.reload();
  };
  return (
    <form className="panel stack" onSubmit={(event) => void save(event)}>
      <p>{user.email}</p>
      <label className="field">
        {t('name')}
        <input required minLength={2} maxLength={100} autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <ErrorNote error={error} />
      <div>
        <button type="submit" disabled={busy || name.trim() === user.name}>
          {t('save')}
        </button>
      </div>
      <a href="/privacy">{t('privacy')}</a>
    </form>
  );
}

function DeleteAccount() {
  const t = useTranslations('account');
  const { user } = useSession();
  const { busy, error, run } = useChange();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const remove = async (event: FormEvent) => {
    event.preventDefault();
    if (!(await run('POST', '/account/delete', { password, ...(code ? { code } : {}) }))) return;
    clearDrafts();
    await forgetOffline(user.id);
    window.location.assign('/');
  };
  return (
    <details className="panel">
      <summary>{t('delete')}</summary>
      <form className="stack" onSubmit={(event) => void remove(event)}>
        <p>{t('deleteHelp')}</p>
        <PasswordField label={t('password')} autoComplete="current-password" value={password} onChange={setPassword} />
        {error?.code.startsWith('code_') ? (
          <label className="field">
            {t('code')}
            <input required autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} />
          </label>
        ) : null}
        <ErrorNote error={error} />
        <div>
          <button type="submit" className="danger" disabled={busy}>
            {t('deleteYes')}
          </button>
        </div>
      </form>
    </details>
  );
}

function TwoSteps() {
  const t = useTranslations('account');
  const { data, error, reload } = useLoad<SecondStep>(PATH);
  const { busy, error: refused, run } = useChange();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<SecondStepSetup>();
  const [codes, setCodes] = useState<string[]>();
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;

  const clear = () => {
    setPassword('');
    setCode('');
    setSetup(undefined);
    reload();
  };
  const start = async (event: FormEvent) => {
    event.preventDefault();
    const made = await run<SecondStepSetup>('POST', `${PATH}/start`, { password });
    if (made) setSetup(made);
  };
  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    const done = await run<{ recoveryCodes: string[] }>('POST', `${PATH}/confirm`, { code });
    if (!done) return;
    setCodes(done.recoveryCodes);
    clear();
  };
  const stop = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('POST', `${PATH}/stop`, { password, code })) clear();
  };
  const passwordField = <PasswordField label={t('password')} autoComplete="current-password" value={password} onChange={setPassword} />;
  const codeField = (
    <label className="field">
      {t('code')}
      <input required autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} />
    </label>
  );
  return (
    <section className="panel stack">
      <h2>{t('twoSteps')}</h2>
      {codes ? (
        <div className="note done">
          <strong>{t('codesTitle')}</strong>
          <p>{t('codesHelp')}</p>
          <ul className="code">
            {codes.map((one) => (
              <li key={one}>{`${one.slice(0, 5)}-${one.slice(5)}`}</li>
            ))}
          </ul>
          <button type="button" onClick={() => setCodes(undefined)}>
            {t('codesSaved')}
          </button>
        </div>
      ) : data.on ? (
        <form className="stack" onSubmit={(event) => void stop(event)}>
          <p>{t('on', { count: data.recoveryCodesLeft })}</p>
          <details>
            <summary>{t('off')}</summary>
            <div className="stack">
              {passwordField}
              {codeField}
              <div>
                <button type="submit" className="danger" disabled={busy}>
                  {t('off')}
                </button>
              </div>
            </div>
          </details>
        </form>
      ) : setup ? (
        <form className="stack" onSubmit={(event) => void confirm(event)}>
          <p>{t('scan')}</p>
          <Qr rows={setup.qr} label={t('qr')} />
          <p>
            {t('typeIn')} <span className="code">{setup.secret.match(/.{4}/g)?.join(' ')}</span>
          </p>
          {codeField}
          <div>
            <button type="submit" className="primary" disabled={busy}>
              {t('turnOn')}
            </button>
          </div>
        </form>
      ) : (
        <form className="stack" onSubmit={(event) => void start(event)}>
          <p>{t('about')}</p>
          {passwordField}
          <div>
            <button type="submit" className="primary" disabled={busy}>
              {t('setUp')}
            </button>
          </div>
        </form>
      )}
      <ErrorNote error={refused} />
    </section>
  );
}

function Qr({ rows, label }: { rows: string[]; label: string }) {
  // Phones need an empty border of 4 squares.
  const size = rows.length + 8;
  const path = rows.flatMap((row, y) => [...row].map((dark, x) => (dark === '1' ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} width="220" height="220" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
