'use client';
import { type Locale, returnPathSchema } from '@erp/shared';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { LanguagePicker } from './language.tsx';

/** Where to go after sign-in. Anything but a path on our own site is ignored. */
export function useReturnTo(): string {
  const parsed = returnPathSchema.safeParse(useSearchParams().get('returnTo'));
  return parsed.success ? parsed.data : '/companies';
}

export const useAppLocale = () => useLocale() as Locale;

/** The form. It sizes every control inside, so each screen need not. */
export const authCard = [
  'grid gap-4 *:min-w-0',
  '[&_input:not([type=checkbox])]:min-h-12 [&_input:not([type=checkbox])]:rounded-lg',
  '[&_button]:min-h-12 [&_button]:rounded-lg [&_button]:font-semibold',
].join(' ');

export const authField = 'grid gap-1.5 text-[0.9375rem] font-semibold *:w-full *:text-base *:font-normal';

export function AuthPage({ title, children }: { title: string; children: ReactNode }) {
  const t = useTranslations('app');
  return (
    <div className="flex min-h-dvh flex-col bg-white px-5 py-4">
      <div className="flex justify-end">
        <LanguagePicker />
      </div>
      <main id="main" className="m-auto flex w-full max-w-[360px] flex-col gap-6 px-0 py-8">
        <div className="grid justify-items-center gap-4 text-center">
          <img src="/icon.svg" alt={t('name')} className="size-12" />
          <h1 className="text-balance">{title}</h1>
        </div>
        {children}
      </main>
    </div>
  );
}

export function AuthLink(props: { to: 'sign-in' | 'sign-up' | 'forgot-password'; children: ReactNode }) {
  const returnTo = useReturnTo();
  return <Link href={`/${props.to}?${new URLSearchParams({ returnTo })}`}>{props.children}</Link>;
}

export function PasswordField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'current-password' | 'new-password';
  hint?: string;
}) {
  const t = useTranslations('auth');
  const [visible, setVisible] = useState(false);
  return (
    <div className="grid gap-1.5 *:min-w-0">
      <label className={authField}>
        {props.label}
        <input
          type={visible ? 'text' : 'password'}
          required
          maxLength={128}
          autoComplete={props.autoComplete}
          aria-describedby={props.hint ? 'password-hint' : undefined}
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
        />
      </label>
      {props.hint ? (
        <p id="password-hint" className="text-[0.875rem] text-muted">
          {props.hint}
        </p>
      ) : null}
      <label className="flex min-h-9 items-center gap-2.5">
        <input type="checkbox" checked={visible} onChange={(event) => setVisible(event.target.checked)} />
        {t('show')}
      </label>
    </div>
  );
}
