import { ENV, OWNER_URL } from './settings.ts';
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { financialYearOf, REPORTS, todayInIndia } from '@erp/shared';
import pg from 'pg';

/**
 * Measures normal screens with the database of prepare.ts. Requests start at a fixed rate, whether or not
 * earlier ones are done, as people do; so a slow server shows as waiting time, not as fewer requests.
 *
 *   RATE=50 SECONDS=60 npx tsx apps/api/test/load/run.ts
 *
 * 100 companies with 15 people each, who all open a screen every 30 seconds, are 50 requests a second.
 */
const RATE = Number(process.env.RATE ?? 50);
const SECONDS = Number(process.env.SECONDS ?? 60);
const TARGET_MS = 500;
const BASE = `http://127.0.0.1:${ENV.PORT}`;

const { createSession, readSession, SESSION_COOKIE } = await import('../../src/kernel/session.ts');
const { redis } = await import('../../src/kernel/redis.ts');

const server: ChildProcess = spawn('node', ['dist/server.js'], {
  cwd: fileURLToPath(new URL('../..', import.meta.url)),
  env: { ...process.env, ...ENV },
  stdio: ['ignore', 'inherit', 'inherit'],
});
process.on('exit', () => server.kill('SIGTERM'));
for (let i = 0; ; i++) {
  if (await fetch(`${BASE}/health/ready`).then((r) => r.ok, () => false)) break;
  if (i > 50) throw new Error('The server does not start. Run npm run build first.');
  await new Promise((resolve) => setTimeout(resolve, 200));
}

const db = new pg.Client({ connectionString: OWNER_URL });
await db.connect();
interface Company {
  id: string;
  big: boolean;
  cookie: string;
  csrf: string;
  customers: string[];
  items: { id: string; unitId: string }[];
  invoices: string[];
  accounts: string[];
  warehouse: string;
}
const headers = (c: Pick<Company, 'cookie'>) => ({ Cookie: c.cookie });
const read = async <T>(c: { id: string; cookie: string }, path: string): Promise<T> => {
  const res = await fetch(`${BASE}/api/v1/companies/${c.id}/${path}`, { headers: headers(c) });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
};
type List = { items: { id: string; unitId?: string }[] };
const companies: Company[] = [];
for (const row of (await db.query<{ id: string; user_id: string; big: boolean }>('SELECT * FROM load_company')).rows) {
  const sessionId = await createSession(row.user_id);
  const session = await readSession(sessionId);
  const base = { id: row.id, big: row.big, cookie: `${SESSION_COOKIE}=${sessionId}`, csrf: session?.csrfToken ?? '' };
  const [customers, items, invoices, accounts, warehouses] = await Promise.all([
    read<List>(base, 'parties?kind=customer&status=active'),
    read<List>(base, 'items?status=active'),
    read<List>(base, 'invoices'),
    read<{ id: string }[]>(base, 'accounts'),
    read<{ id: string; isDefault: boolean }[]>(base, 'warehouses'),
  ]);
  companies.push({
    ...base,
    customers: customers.items.map((r) => r.id),
    items: items.items.map((r) => ({ id: r.id, unitId: r.unitId ?? '' })),
    invoices: invoices.items.map((r) => r.id),
    accounts: accounts.map((r) => r.id),
    warehouse: warehouses.find((w) => w.isDefault)?.id ?? '',
  });
}
await db.end();

const any = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)] as T;
const today = todayInIndia();
const year = `from=${financialYearOf(today)}-04-01&to=${today}`;
const invoiceBody = (c: Company) => {
  const lines = Array.from({ length: 4 }, () => any(c.items));
  return {
    date: today, dueDate: today, partyId: any(c.customers), warehouseId: c.warehouse, orderId: null, reference: null, notes: null,
    shipTo: null, sentToAnother: false, charges: '0',
    lines: lines.map(({ id, unitId }) => ({ itemId: id, unitId, quantity: '1', price: '120' })),
  };
};
/** What people open, and how often compared with each other. */
const SCREENS: { name: string; weight: number; path: (c: Company) => string; body?: (c: Company) => object }[] = [
  { name: 'Company, on every page', weight: 10, path: () => '' },
  { name: 'Home', weight: 6, path: () => 'home' },
  { name: 'Search', weight: 10, path: () => `search?q=${any(['lotus', 'ganga 12', 'tea', 'INV', 'royal st'])}` },
  { name: 'Customers', weight: 5, path: () => 'parties?kind=customer&status=active' },
  { name: 'Customers, searched', weight: 5, path: () => 'parties?kind=customer&status=active&q=star' },
  { name: 'Items', weight: 5, path: () => 'items?status=active' },
  { name: 'Invoices', weight: 8, path: () => 'invoices' },
  { name: 'One invoice', weight: 8, path: (c) => `invoices/${any(c.invoices)}` },
  { name: 'Terms of a customer', weight: 6, path: (c) => `customers/${any(c.customers)}/terms` },
  { name: 'Invoice preview', weight: 10, path: () => 'invoices/preview', body: invoiceBody },
  { name: 'Save an invoice', weight: 6, path: () => 'invoices', body: invoiceBody },
  { name: 'Customer dues', weight: 3, path: () => `dues?side=receivable&asOf=${today}` },
  { name: 'Payments', weight: 3, path: () => 'vouchers?kind=receipt' },
  { name: 'Ledger of a customer', weight: 4, path: (c) => `ledger?partyId=${any(c.customers)}&${year}` },
  { name: 'Ledger of an account', weight: 2, path: (c) => `ledger?accountId=${any(c.accounts)}&${year}` },
  { name: 'Journals', weight: 2, path: () => `journals?${year}` },
  { name: 'Stock', weight: 4, path: () => 'stock' },
  { name: 'Movements of an item', weight: 2, path: (c) => `stock/${any(c.items).id}/movements` },
  { name: 'Bills', weight: 2, path: () => 'bills' },
  { name: 'Notifications', weight: 6, path: () => 'notifications' },
];
/** Heavier. Shown apart, and only for the busiest company, one at a time. */
const REPORT_PATHS = [
  `trial-balance?${year}`, `profit-and-loss?${year}`, `balance-sheet?asOf=${today}`, `gst-month?month=${today.slice(0, 7)}`,
  ...REPORTS.map((report) => `reports/${report}?${year}`),
];

const times = new Map<string, number[]>();
const bigTimes: number[] = [];
const failures = new Map<string, number>();
async function visit(name: string, c: Company, path: string, body?: object): Promise<number> {
  const started = performance.now();
  const res = await fetch(`${BASE}/api/v1/companies/${c.id}${path ? `/${path}` : ''}`, body
    ? { method: 'POST', headers: { ...headers(c), 'Content-Type': 'application/json', 'X-CSRF-Token': c.csrf, 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) }
    : { headers: headers(c) });
  const text = await res.text();
  const ms = performance.now() - started;
  if (!res.ok) failures.set(`${name} ${res.status} ${text.slice(0, 200)}`, (failures.get(`${name} ${res.status} ${text.slice(0, 200)}`) ?? 0) + 1);
  return ms;
}
const p = (list: number[], share: number) => {
  const sorted = [...list].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);
};

const bag = SCREENS.flatMap((screen) => Array.from({ length: screen.weight }, () => screen));
const big = companies.filter((c) => c.big);
async function load(rate: number, seconds: number, keep: boolean): Promise<void> {
  const open: Promise<void>[] = [];
  const started = performance.now();
  for (let n = 0; n < rate * seconds; n++) {
    const wait = started + (n * 1000) / rate - performance.now();
    if (wait > 1) await new Promise((resolve) => setTimeout(resolve, wait));
    const screen = any(bag);
    // The busiest company has ten times the people too.
    const c = Math.random() < 0.09 ? any(big) : any(companies);
    open.push(
      visit(screen.name, c, screen.path(c), screen.body?.(c)).then((ms) => {
        if (!keep) return;
        times.set(screen.name, [...(times.get(screen.name) ?? []), ms]);
        if (c.big) bigTimes.push(ms);
      }),
    );
  }
  await Promise.all(open);
}

await load(20, 10, false);
await load(RATE, SECONDS, true);
const all = [...times.values()].flat();
const line = (name: string, list: number[]) => console.log(`| ${name} | ${list.length} | ${p(list, 0.5)} | ${p(list, 0.95)} | ${p(list, 0.99)} |`);
console.log(`\n${RATE} requests a second for ${SECONDS} seconds\n\n| Screen | Requests | Half within, ms | 95 of 100 within, ms | 99 of 100 within, ms |\n|---|---|---|---|---|`);
line('**All**', all);
line('**The busiest company**', bigTimes);
for (const { name } of SCREENS) line(name, times.get(name) ?? []);

console.log('\n| Report, busiest company | ms |\n|---|---|');
const slowReports: string[] = [];
for (const path of REPORT_PATHS) {
  const list = [];
  for (let i = 0; i < 5; i++) list.push(await visit(path, any(big), path));
  const name = path.split('?')[0] ?? '';
  console.log(`| ${name} | ${p(list, 0.5)} |`);
  if (p(list, 0.5) > 5000) slowReports.push(name);
}
const slow = SCREENS.filter(({ name }) => p(times.get(name) ?? [], 0.95) > TARGET_MS).map(({ name }) => name);
if (failures.size > 0) console.log('\nFailed:', Object.fromEntries(failures));
console.log(slow.length + slowReports.length === 0 && failures.size === 0 ? '\nEvery screen meets the target.' : `\nToo slow: ${[...slow, ...slowReports].join(', ') || 'nothing'}`);
await redis.quit();
process.exit(slow.length + slowReports.length + failures.size > 0 ? 1 : 0);
