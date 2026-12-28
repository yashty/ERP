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

const POINTS = ['pointBills', 'pointStock', 'pointReports'] as const;

/** The form card. It sizes every control inside, so each screen need not. */
export const authCard = [
  'grid gap-4 rounded-xl border border-line bg-white p-5 shadow-sm sm:p-7 *:min-w-0',
  '[&_input:not([type=checkbox])]:min-h-12 [&_input:not([type=checkbox])]:rounded-lg',
  '[&_button]:min-h-12 [&_button]:rounded-lg [&_button]:font-semibold',
].join(' ');

export const authField = 'grid gap-1.5 font-semibold *:w-full *:font-normal';

/** The mark from app/icon.svg, turned round for a dark background. */
function Mark() {
  return (
    <svg viewBox="0 0 32 32" className="size-10 shrink-0" aria-hidden="true">
      <rect width="32" height="32" rx="6" className="fill-white" />
      <path d="M9 8h14v3H12v4h9v3h-9v4h11v3H9z" className="fill-accent" />
    </svg>
  );
}

export function AuthPage({ title, children }: { title: string; children: ReactNode }) {
  const t = useTranslations();
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-[5fr_7fr] lg:grid-rows-1">
      <div className="grid content-between gap-6 bg-accent px-5 py-6 text-white lg:p-12">
        <div className="flex items-center gap-3">
          <Mark />
          <span className="text-xl font-bold">{t('app.name')}</span>
        </div>
        <div className="grid gap-6">
          <p className="text-balance text-lg font-semibold lg:text-4xl lg:leading-tight">{t('app.tagline')}</p>
          <ul className="m-0 hidden list-none gap-3 p-0 lg:grid">
            {POINTS.map((point) => (
              <li key={point} className="flex items-center gap-3">
                <span aria-hidden="true">✓</span>
                {t(`auth.${point}`)}
              </li>
            ))}
          </ul>
        </div>
        {/* Holds the tagline in the middle of the tall panel. */}
        <div className="hidden lg:block" />
      </div>
      <main id="main" className="m-0 flex w-full max-w-none flex-col gap-0 px-5 pt-4 pb-10 lg:px-12 lg:pt-6">
        <div className="flex justify-end">
          <LanguagePicker />
        </div>
        <div className="m-auto grid w-full max-w-[420px] gap-5 pt-6 *:min-w-0">
          <h1 className="text-balance text-[1.75rem]">{title}</h1>
          {children}
        </div>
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
