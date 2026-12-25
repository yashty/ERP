'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ApiError, toApiError } from './api.ts';

/** `null`: nothing to load. */
export function useLoad<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: ApiError }>({ path });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let current = true;
    api<T>(path).then(
      (data) => current && setState({ path, data }),
      (error: unknown) => current && setState({ path, error: toApiError(error) }),
    );
    return () => {
      current = false;
    };
  }, [path, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  // Never show the previous page's data under a new path.
  const fresh = state.path === path;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, reload };
}

/**
 * Runs one change at a time and keeps its error. If the reply is lost, the next try of the same
 * change reuses the key, so the server cannot do it twice.
 */
export function useChange() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const pending = useRef<{ change: string; key: string }>(undefined);
  const run = async <T>(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T | undefined> => {
    const change = JSON.stringify([
      method,
      path,
      body instanceof File ? [body.name, body.size, body.lastModified] : body,
    ]);
    if (pending.current?.change !== change) pending.current = { change, key: crypto.randomUUID() };
    setBusy(true);
    setError(undefined);
    try {
      const result = await api<T>(path, { method, body, key: pending.current.key });
      pending.current = undefined;
      return result;
    } catch (e) {
      setError(toApiError(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, clearError: () => setError(undefined) };
}

interface Page<T> {
  items: T[];
  nextAfter: string | number | null;
}

/** A list that arrives in pages. `path` must already have a query string. */
export function usePages<T>(path: string) {
  const first = useLoad<Page<T>>(path);
  const [rest, setRest] = useState<{ start?: Page<T>; pages: Page<T>[] }>({ pages: [] });
  const [error, setError] = useState<ApiError>();
  // Pages loaded for an earlier search, or before a reload, belong to another first page.
  const pages = first.data ? [first.data, ...(rest.start === first.data ? rest.pages : [])] : undefined;
  const next = pages?.at(-1)?.nextAfter;
  const more = async () => {
    setError(undefined);
    try {
      const page = await api<Page<T>>(`${path}&after=${next}`);
      setRest({ start: first.data, pages: [...(pages ?? []).slice(1), page] });
    } catch (e) {
      setError(toApiError(e));
    }
  };
  return {
    items: pages?.flatMap((page) => page.items),
    error: first.error ?? error,
    reload: first.reload,
    more: next === null || next === undefined ? undefined : () => void more(),
  };
}
