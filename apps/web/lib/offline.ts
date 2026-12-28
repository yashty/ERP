import type { CartLine, CollectInput, FieldOrder, Session } from '@erp/shared';

/**
 * What a phone keeps for taking orders without internet: answers of the server that open the page
 * again, and orders that are not sent yet. Removed at sign-out.
 */

/** After three days without the server, names and prices are too old to show, or the phone was lost. */
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;

/** Lines as people see them, to show or change an order that waits. */
export interface Wanted extends CartLine {
  name: string;
  unit: string;
}
interface Waiting {
  /** Also the key that makes the server save it once, however often it is sent. */
  id: string;
  /** Company and person: a phone can be shared. */
  owner: string;
  customer: string;
  takenAt: string;
  /** It may have reached the server already, and only the answer was lost. Then nobody may change it. */
  tried?: boolean;
  /** Why the server refused it. It waits for a person then. */
  problem?: string;
}
export interface UnsentOrder extends Waiting {
  order: FieldOrder;
  lines: Wanted[];
  /** Before GST, by the prices on the phone. */
  total: string;
  money?: undefined;
}
/** Money taken in a shop. */
export interface UnsentMoney extends Waiting {
  money: CollectInput;
  order?: undefined;
}
export type Unsent = UnsentOrder | UnsentMoney;
interface Kept {
  path: string;
  at: number;
  data: unknown;
}

let opened: Promise<IDBDatabase> | undefined;
function database(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('erp', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('kept', { keyPath: 'path' });
      request.result.createObjectStore('unsent', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('No storage'));
  });
  opened.catch(() => (opened = undefined));
  return opened;
}
/** Resolves when it is really stored, not when it was asked for. */
async function inStore<T>(name: 'kept' | 'unsent', mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(name, mode);
    const request = work(transaction.objectStore(name));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = transaction.onabort = () => reject(transaction.error ?? new Error('Not stored'));
  });
}

// Answers of the server ------------------------------------------------------------------------

const SESSION = '/session';
/** Another person on the same phone must not see what was kept for the one before. */
export async function keepAnswer(path: string, data: unknown): Promise<void> {
  let kept = data;
  try {
    if (path === SESSION) {
      const session = data as Session;
      const before = await keptAnswer<Session>(SESSION);
      if (before && before.user.id !== session.user.id) await forgetAnswers();
      // The key for changes is not needed again: sending asks for a new one.
      kept = { ...session, csrfToken: '' } satisfies Session;
    }
    await inStore('kept', 'readwrite', (store) => store.put({ path, at: Date.now(), data: kept } satisfies Kept));
  } catch {
    // Storage is full or switched off. The page works, only not without internet.
  }
}
const forgetAnswers = () => inStore('kept', 'readwrite', (store) => store.clear());
/** The server said no. Signed out, nothing may stay readable. */
export async function dropAnswer(path: string): Promise<void> {
  await (path === SESSION ? forgetAnswers() : inStore('kept', 'readwrite', (store) => store.delete(path))).catch(() => undefined);
}
export async function keptAnswer<T>(path: string): Promise<T | undefined> {
  const row = await inStore<Kept | undefined>('kept', 'readonly', (store) => store.get(path) as IDBRequest<Kept | undefined>).catch(() => undefined);
  return row && Date.now() - row.at < KEEP_MS ? (row.data as T) : undefined;
}

// Orders and money not sent yet ----------------------------------------------------------------------------

const CHANGED = 'erp:unsent';
export const tellUnsent = () => window.dispatchEvent(new Event(CHANGED));
export function onUnsentChange(tell: () => void): () => void {
  window.addEventListener(CHANGED, tell);
  return () => window.removeEventListener(CHANGED, tell);
}

/** In all companies of this person, oldest first. */
export async function unsentOf(userId: string): Promise<Unsent[]> {
  const all = await inStore<Unsent[]>('unsent', 'readonly', (store) => store.getAll() as IDBRequest<Unsent[]>).catch(() => []);
  return all.filter((row) => row.owner.endsWith(`:${userId}`)).toSorted((a, b) => a.takenAt.localeCompare(b.takenAt));
}
/** Throws when the phone cannot store it. */
export async function saveUnsent(row: Unsent): Promise<void> {
  await inStore('unsent', 'readwrite', (store) => store.put(row));
}
export async function dropUnsent(id: string): Promise<void> {
  await inStore('unsent', 'readwrite', (store) => store.delete(id));
  tellUnsent();
}

// The page itself --------------------------------------------------------------------------------

/** Called while there is internet, so that the page opens without it later. */
export async function keepPage(path: string): Promise<void> {
  // While developing, files change under the same name.
  if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('/sw.js');
    const { active } = await navigator.serviceWorker.ready;
    active?.postMessage({ keep: path });
    // Asks the browser not to throw the orders away when space runs low.
    await navigator.storage.persist();
  } catch {
    // Works as before, only not without internet.
  }
}

/** At sign-out: what this person had not sent, and everything kept from the server. */
export async function forgetOffline(userId: string): Promise<void> {
  try {
    for (const { id } of await unsentOf(userId)) await dropUnsent(id);
    await forgetAnswers();
    for (const name of await caches.keys()) if (name.startsWith('erp-')) await caches.delete(name);
  } catch {
    // Nothing was kept, or storage is switched off.
  }
}
