'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ApiError, toApiError } from './api.ts';

export function useLoad<T>(path: string) {
  const [state, setState] = useState<{ path: string; data?: T; error?: ApiError }>({ path });
  const [version, setVersion] = useState(0);
  useEffect(() => {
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
    const change = JSON.stringify([method, path, body]);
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
