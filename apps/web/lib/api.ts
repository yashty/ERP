import type { ErrorCode } from '@erp/shared';

/** Message keys under `errors` in messages/*.json. */
export type ErrorKey = ErrorCode | 'network';

export class ApiError extends Error {
  constructor(
    readonly code: ErrorKey,
    readonly requestId?: string,
  ) {
    super(code);
  }
}

let csrfToken = '';
export function setCsrfToken(token: string): void {
  csrfToken = token;
}

interface Options {
  method?: 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Keep the same key when the user retries the same change. */
  key?: string;
}

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const { method, body, key } = options;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: method ?? 'GET',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(method
          ? { 'X-CSRF-Token': csrfToken, 'Idempotency-Key': key ?? crypto.randomUUID() }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError('network');
  }
  const data: unknown = await res.json().catch(() => null);
  if (res.ok) return data as T;
  const error = (data as { error?: { code?: ErrorCode; requestId?: string } } | null)?.error;
  throw new ApiError(error?.code ?? 'internal_error', error?.requestId);
}

export const toApiError = (error: unknown): ApiError =>
  error instanceof ApiError ? error : new ApiError('internal_error');

export function authUrl(page: 'sign-in' | 'sign-up', returnTo: string): string {
  return `/${page}?${new URLSearchParams({ returnTo })}`;
}
