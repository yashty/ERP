'use client';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { type ApiError, download, toApiError } from '../lib/api.ts';
import { useCompany } from './company.tsx';
import { ErrorNote } from './ui.tsx';

/** Shown only to people who may take data out of the app. */
export function DownloadButton({ path }: { path: string }) {
  const t = useTranslations('masters');
  const { can } = useCompany();
  const [error, setError] = useState<ApiError>();
  if (!can('data.export')) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(undefined);
          download(path).catch((e: unknown) => setError(toApiError(e)));
        }}
      >
        <Download aria-hidden className="size-4" />
        {t('export')}
      </button>
      <ErrorNote error={error} />
    </>
  );
}
