import type { ErrorCode } from '@erp/shared';

/** Message keys under `errors` in messages/*.json. */
export type ErrorKey = ErrorCode | 'network';

export class ApiError extends Error {
  constructor(
    readonly code: ErrorKey,
    readonly requestId?: string,
    /** Which field, and for some errors how much is left. */
    readonly fields: { path: string; message: string }[] = [],
  ) {
    super(code);
  }
}

let csrfToken = '';
export function setCsrfToken(token: string): void {
  csrfToken = token;
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface Options {
  method?: 'POST' | 'PUT' | 'DELETE';
  /** Sent as JSON, or as it is when it is a file. */
  body?: unknown;
  /** Keep the same key when the user retries the same change. */
  key?: string;
  /** Milliseconds, where there is something better to do than wait. */
  timeout?: number;
}

/** The server cannot be reached, or cannot answer now. */
export const isAway = ({ code }: ApiError): boolean => code === 'network' || code === 'internal_error' || code === 'service_down';

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const { method, body, key, timeout } = options;
  let res: Response;
  let text: string;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: method ?? 'GET',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': body instanceof File ? (body.type.startsWith('image/') || body.type === 'application/pdf' ? body.type : XLSX) : 'application/json' }),
        ...(method
          ? { 'X-CSRF-Token': csrfToken, 'Idempotency-Key': key ?? crypto.randomUUID() }
          : {}),
      },
      ...(body === undefined ? {} : { body: body instanceof File ? body : JSON.stringify(body) }),
      ...(timeout ? { signal: AbortSignal.timeout(timeout) } : {}),
    });
    // An answer that breaks off halfway is no answer.
    text = await res.text();
  } catch {
    throw new ApiError('network');
  }
  const data = jsonOf(text);
  if (res.ok) return data as T;
  throw errorOf(data);
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function errorOf(data: unknown): ApiError {
  const error = (data as { error?: { code?: ErrorCode; requestId?: string; fields?: ApiError['fields'] } } | null)?.error;
  return new ApiError(error?.code ?? 'internal_error', error?.requestId, error?.fields);
}

/** Saves a file from the API. Going through fetch lets us show an error on the page. */
export async function download(path: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`);
  } catch {
    throw new ApiError('network');
  }
  if (!res.ok) throw errorOf(await res.json().catch(() => null));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await res.blob());
  link.download = /filename="?([^";]+)/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'export.xlsx';
  link.click();
  URL.revokeObjectURL(link.href);
}

export const toApiError = (error: unknown): ApiError =>
  error instanceof ApiError ? error : new ApiError('internal_error');

export function authUrl(page: 'sign-in' | 'sign-up', returnTo: string): string {
  return `/${page}?${new URLSearchParams({ returnTo })}`;
}
