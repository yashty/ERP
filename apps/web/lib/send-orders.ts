import type { FieldSaved, Session } from '@erp/shared';
import { api, ApiError, setCsrfToken, toApiError } from './api.ts';
import { dropUnsent, saveUnsent, tellUnsent, type UnsentMoney, type UnsentOrder, unsentOf } from './offline.ts';

/** The server remembers for 30 days that it saved an order. After that, sending again could save it twice. */
const LAST_MS = 25 * 24 * 60 * 60 * 1000;

const SENT = 'erp:sent';
export type Sent = { order: UnsentOrder; result: FieldSaved } | { order: UnsentMoney; result?: undefined };
export function tellSent(sent: Sent): void {
  window.dispatchEvent(new CustomEvent(SENT, { detail: sent }));
}
export function onSent(tell: (sent: Sent) => void): () => void {
  const listen = (event: Event) => tell((event as CustomEvent<Sent>).detail);
  window.addEventListener(SENT, listen);
  return () => window.removeEventListener(SENT, listen);
}

interface Outcome {
  /** Why the server refused an order, by its id. */
  refused: Map<string, ApiError>;
  /** The person must sign in again before the rest can go. */
  signIn: boolean;
}

export const postMoney = (companyId: string, { id, money }: Pick<UnsentMoney, 'id' | 'money'>) =>
  api<{ id: string }>(`/companies/${companyId}/field/collections`, { method: 'POST', key: id, body: money, timeout: 20_000 });

/** Sends what waits, in the order it was taken. One at a time, also when the program is open twice. */
export async function sendOrders(userId: string): Promise<Outcome> {
  const outcome: Outcome = { refused: new Map(), signIn: false };
  await navigator.locks.request('erp:send', () => sendAll(userId, outcome));
  tellUnsent();
  return outcome;
}

export const postOrder = (companyId: string, { id, order }: Pick<UnsentOrder, 'id' | 'order'>) =>
  api<FieldSaved>(`/companies/${companyId}/field/orders`, { method: 'POST', key: id, body: order, timeout: 20_000 });

async function sendAll(userId: string, outcome: Outcome): Promise<void> {
  const waiting = (await unsentOf(userId)).filter((row) => !row.problem);
  if (waiting.length === 0) return;
  try {
    // The page may have been opened without internet, so this is the first word with the server.
    const session = await api<Session>('/session', { timeout: 10_000 });
    if (session.user.id !== userId) {
      outcome.signIn = true;
      return;
    }
    setCsrfToken(session.csrfToken);
  } catch (e) {
    outcome.signIn = toApiError(e).code === 'not_signed_in';
    return;
  }
  for (const row of waiting) {
    if (row.order && row.tried && Date.now() - new Date(row.takenAt).getTime() > LAST_MS) {
      await saveUnsent({ ...row, problem: 'too_old' });
      continue;
    }
    try {
      await saveUnsent({ ...row, tried: true });
      const companyId = row.owner.split(':')[0] ?? '';
      // The server knows money by its own id, so one that is very old cannot be there twice.
      const sent: Sent = row.money ? (await postMoney(companyId, row), { order: row }) : { order: row, result: await postOrder(companyId, row) };
      await dropUnsent(row.id);
      tellSent(sent);
    } catch (e) {
      const error = toApiError(e);
      if (error.code === 'not_signed_in') {
        outcome.signIn = true;
        return;
      }
      if (error.code === 'network' || error.code === 'rate_limited') return;
      // Trouble of the server, perhaps only with this one: the others go on, and it is tried again.
      if (error.code === 'internal_error' || error.code === 'service_down' || error.code === 'csrf_failed') continue;
      outcome.refused.set(row.id, error);
      await saveUnsent({ ...row, problem: error.code });
    }
  }
}
