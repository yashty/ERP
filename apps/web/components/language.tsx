'use client';
import type { Locale } from '@erp/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { api } from '../lib/api.ts';

export function saveLocale(locale: Locale): void {
  document.cookie = `locale=${locale}; path=/; max-age=31536000; samesite=lax`;
}

export function LanguagePicker({ signedIn = false }: { signedIn?: boolean }) {
  const t = useTranslations('app');
  const locale = useLocale();
  const router = useRouter();
  const change = async (next: Locale) => {
    saveLocale(next);
    router.refresh();
    // Emails use the saved language. The screen has already changed, so a failure can wait.
    if (signedIn) {
      await api('/profile', { method: 'PUT', body: { locale: next } }).catch(() => undefined);
    }
  };
  return (
    <select
      aria-label={t('language')}
      value={locale}
      onChange={(event) => void change(event.target.value as Locale)}
    >
      <option value="en">English</option>
      <option value="hi" lang="hi">
        हिन्दी
      </option>
    </select>
  );
}
