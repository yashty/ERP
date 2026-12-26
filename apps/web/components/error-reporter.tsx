'use client';
import { useEffect } from 'react';
import { api } from '../lib/api.ts';

const MOST = 5;

/** Tells our developers about errors in the browser. Sends no page content, and only the path. */
export function ErrorReporter() {
  useEffect(() => {
    let sent = 0;
    const report = (error: unknown) => {
      if (!(error instanceof Error) || sent >= MOST) return;
      sent += 1;
      const body = {
        message: error.message.slice(0, 500),
        stack: (error.stack ?? '').slice(0, 4000),
        path: window.location.pathname.slice(0, 300),
      };
      void api('/client-errors', { method: 'POST', body }).catch(() => undefined);
    };
    const onError = (event: ErrorEvent) => report(event.error);
    const onRejection = (event: PromiseRejectionEvent) => report(event.reason);
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
  return null;
}
