'use client';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useRef } from 'react';
import type { ApiError } from '../lib/api.ts';

/** The mark on a button that closes or removes. The button names what it does. */
export function Cross() {
  return (
    <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** Errors that can say what is short, and by how much. */
const DETAILED = ['hsn_too_short', 'not_enough_stock', 'quantity_left', 'total_differs', 'gst_rate_missing', 'office_number_missing'] as const;

export function ErrorNote({ error, onRetry }: { error?: ApiError | undefined; onRetry?: () => void }) {
  const t = useTranslations();
  if (!error) return null;
  const detail = DETAILED.find((code) => code === error.code);
  return (
    <div className="note error" role="alert">
      <p>{t(`errors.${error.code}`)}</p>
      {detail && error.fields.length > 0 ? (
        <ul>
          {error.fields.map(({ path, message }) => (
            <li key={`${path} ${message}`}>{t(`errorDetails.${detail}`, { name: path, left: message })}</li>
          ))}
        </ul>
      ) : null}
      {error.code === 'internal_error' && error.requestId ? (
        <p className="small">{t('app.reference', { id: error.requestId })}</p>
      ) : null}
      {onRetry ? (
        <button type="button" onClick={onRetry}>
          {t('app.retry')}
        </button>
      ) : null}
    </div>
  );
}

export function Done({ children }: { children?: ReactNode }) {
  return (
    <div role="status" className={children ? 'note done' : undefined}>
      {children}
    </div>
  );
}

export function Loading() {
  const t = useTranslations('app');
  return <p className="muted">{t('loading')}</p>;
}

export function Dialog(props: {
  title: string;
  onClose: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations('app');
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.querySelector<HTMLElement>('form :is(input, select):not(:disabled)')?.focus();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={props.title}
      className={props.wide ? 'wide' : undefined}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
    >
      <header className="row between">
        <h2>{props.title}</h2>
        <button type="button" className="plain" onClick={props.onClose} aria-label={t('close')}>
          <Cross />
        </button>
      </header>
      {props.children}
    </dialog>
  );
}
