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

export function AuthPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main id="main" className="max-w-[520px] pt-[12vh]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>{title}</h1>
        <LanguagePicker />
      </div>
      {children}
    </main>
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
      <label className="grid gap-1 font-semibold *:w-full *:font-normal">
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
