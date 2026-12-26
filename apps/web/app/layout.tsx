import type { Metadata, Viewport } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { ErrorReporter } from '../components/error-reporter.tsx';
import './globals.css';

export const metadata: Metadata = { title: 'ERP', manifest: '/app.webmanifest' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The security policy needs a new nonce on every page, so none is pre-built.
  await connection();
  const t = await getTranslations('app');
  return (
    <html lang={await getLocale()}>
      <body>
        <a className="skip" href="#main">
          {t('skip')}
        </a>
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
        <ErrorReporter />
      </body>
    </html>
  );
}
