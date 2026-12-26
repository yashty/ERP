import { COMPANIES, COPIES, COPIES_BIG, OWNER_URL } from './settings.ts';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/**
 * Fills a database with about 100 companies and a million ledger lines.
 *
 * One company is made through the API, like a real one: customers, items, purchases, invoices and
 * payments. Its documents are then copied inside it, and the whole company is copied 99 times, with new
 * ids. The foreign keys stay on, so a wrong copy fails. At the end the books must still agree.
 */
const say = (text: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${text}`);

const url = new URL(OWNER_URL);
const name = url.pathname.slice(1);
url.pathname = '/postgres';
const admin = new pg.Client({ connectionString: url.href });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${name}`);
await admin.end();
const cwd = fileURLToPath(new URL('../..', import.meta.url));
const env = { ...process.env, MIGRATION_DATABASE_URL: OWNER_URL };
execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd, env, stdio: 'pipe' });
execFileSync('npx', ['tsx', 'src/load-tax-rules.ts', 'test/fixtures/fictional-rules.json'], { cwd, env, stdio: 'pipe' });
execFileSync('npx', ['tsx', 'src/load-plans.ts', 'test/fixtures/fictional-plans.json'], { cwd, env, stdio: 'pipe' });

process.env.TEST_OWNER_DATABASE_URL = OWNER_URL;
const { Company, Seller, appDb, ownerDb } = await import('../helpers.ts');
const { redis } = await import('../../src/kernel/redis.ts');
const { withTenant, disconnectDatabase } = await import('../../src/kernel/db.ts');
const { recordsThatDiffer } = await import('../../src/modules/accounting/reports.ts');

// One company, made by hand ----------------------------------------------------------------------
await redis.flushdb();
const company = await Company.create();
// 600 requests a minute is plenty for a person, and too few for this.
const noLimit = setInterval(() => void redis.del(`rate:user:${company.owner.userId}`), 200);
const seller = await Seller.of(company);
const START = Date.UTC(new Date().getUTCMonth() < 3 ? new Date().getUTCFullYear() - 1 : new Date().getUTCFullYear(), 3, 1);
const DAYS = Math.floor((Date.now() - START) / 86_400_000);
/** The nth of `total` days, evenly from April to today. */
const dateOf = (n: number, total: number) => new Date(START + Math.floor((n / total) * DAYS) * 86_400_000).toISOString().slice(0, 10);
const pick = <T>(list: T[], n: number): T => list[(n * 7919) % list.length] as T;

const WORDS = ['Lotus', 'Ganga', 'Star', 'Royal', 'Shakti', 'Deluxe', 'Mango', 'Silver', 'Nova', 'Prime'];
const customers: string[] = [];
for (let n = 0; n < 400; n++) {
  customers.push(await seller.registered(`${pick(WORDS, n)} Stores ${n}`, n % 5 === 0 ? '24' : '27', { phone: `98${String(10_000_000 + n)}` }));
}
const suppliers: string[] = [];
for (let n = 0; n < 40; n++) suppliers.push(await company.party(`${pick(WORDS, n)} Mills ${n}`, 'supplier'));
const items: { itemId: string; unitId: string }[] = [];
for (let n = 0; n < 600; n++) {
  const item = await company.item(`${pick(WORDS, n)} Tea ${n} g`, { hsnCode: '0902', sku: `SKU${n}`, salePrice: '120' });
  items.push(item);
}
for (const part of [items.slice(0, 300), items.slice(300)]) {
  await company.send('put', 'gst-rates', { itemIds: part.map((i) => i.itemId), from: '2020-04-01', treatment: 'taxable', gstRate: '20', cessRate: '0' });
}
for (let n = 0; n < items.length; n += 50) {
  await company.send('post', 'adjustments', {
    date: dateOf(0, 1), warehouseId: seller.warehouse, reason: 'found', notes: null,
    lines: items.slice(n, n + 50).map((i) => ({ ...only(i), quantity: '1000', unitCost: '80', batch: null })),
  });
}
function only({ itemId, unitId }: { itemId: string; unitId: string }) {
  return { itemId, unitId };
}
say('Customers, items and stock are there');

const { bank } = await company.accounts();
const INVOICES = 150;
for (let n = 0; n < INVOICES; n++) {
  const date = dateOf(n, INVOICES);
  const partyId = pick(customers, n);
  const lines = Array.from({ length: 4 }, (_, i) => ({ ...only(pick(items, n * 4 + i)), quantity: String((n % 9) + 1), price: '120' }));
  const made = await seller.invoice(partyId, lines, { date, dueDate: date });
  if (n % 2 === 0) {
    const { outstanding } = await company.get<{ outstanding: string }>(`invoices/${made.id}`);
    const [open] = await company.get<{ id: string }[]>(`parties/${partyId}/open-items`).then((r) => (Array.isArray(r) ? r : (r as { items: { id: string }[] }).items));
    await company.send('post', 'vouchers', {
      kind: 'receipt', date, moneyAccountId: bank, partyId, accountId: null, mode: 'upi', reference: `UPI${n}`, amount: outstanding, narration: null,
      settlements: open ? [{ openItemId: open.id, amount: outstanding }] : [],
    });
  }
  if (n % 4 === 0) {
    const supplier = pick(suppliers, n);
    const item = pick(items, n);
    const receipt = await company.send<{ id: string }>('post', 'goods-receipts', {
      date, partyId: supplier, warehouseId: seller.warehouse, orderId: null, reference: null, notes: null,
      lines: [{ ...only(item), quantity: '100', price: '80', orderLineId: null, batch: null }],
    });
    const { lines: received } = await company.get<{ lines: { id: string }[] }>(`goods-receipts/${receipt.id}`);
    await company.send('post', 'bills', {
      date, partyId: supplier, supplierNumber: `B/${n}`, billDate: date, dueDate: date, warehouseId: seller.warehouse, notes: null,
      lines: [{ kind: 'receipt', receiptLineId: received[0]?.id, quantity: '100', price: '80' }], total: '8000',
    });
  }
}
clearInterval(noLimit);
say('Documents are there');

// Copies -----------------------------------------------------------------------------------------
const db = await ownerDb.connect();
const rowsOf = async <T extends pg.QueryResultRow>(sql: string, values: unknown[] = []) => (await db.query<T>(sql, values)).rows;
const tables = (
  await rowsOf<{ name: string }>(`SELECT c.relname AS name FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY 1`)
).map((row) => row.name);
const everything = ['app_user', 'tenant', ...tables];
// The same new id for the same old one, in the form that the API expects.
await db.query(`CREATE FUNCTION load_id(old uuid, salt text) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS
  $$ SELECT overlay(overlay(md5(old::text || salt) PLACING '7' FROM 13) PLACING '8' FROM 17)::uuid $$`);
await db.query('BEGIN');
for (const table of everything) {
  await db.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
  await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
}
await db.query('COMMIT');

const columns = new Map<string, { name: string; type: string }[]>();
for (const table of everything) {
  columns.set(
    table,
    await rowsOf(`SELECT column_name AS name, data_type AS type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND is_identity = 'NO' AND is_generated = 'NEVER' AND coalesce(column_default, '') NOT LIKE 'nextval%'`, [table]),
  );
}
/** Tables in an order that the foreign keys accept. */
const parents = await rowsOf<{ child: string; parent: string }>(
  `SELECT DISTINCT conrelid::regclass::text AS child, confrelid::regclass::text AS parent FROM pg_constraint
   WHERE contype = 'f' AND conrelid <> confrelid AND NOT condeferrable`,
);
const ordered: string[] = [];
while (ordered.length < everything.length) {
  const next = everything.filter((t) => !ordered.includes(t) && parents.every((p) => p.child !== t || !everything.includes(p.parent) || ordered.includes(p.parent)));
  if (next.length === 0) throw new Error(`Tables point at each other: ${everything.filter((t) => !ordered.includes(t)).join(', ')}`);
  ordered.push(...next);
}

/** What is copied again and again inside a company. The rest is there once. */
const DOCUMENTS = new Set([
  'journal', 'journal_line', 'open_item', 'settlement', 'money_voucher', 'sales_invoice', 'sales_invoice_line', 'tax_entry', 'e_document',
  'goods_receipt', 'goods_receipt_line', 'supplier_bill', 'supplier_bill_line', 'input_document', 'stock_adjustment', 'stock_adjustment_line',
  'stock_movement', 'document_number', 'outbox_event', 'idempotency_key', 'audit_event',
]);
const documentIds = new Set<string>();
for (const table of DOCUMENTS) {
  for (const { name: column } of (columns.get(table) ?? []).filter((c) => c.type === 'uuid')) documentIds.add(column);
}
for (const shared of ['tenant_id', 'created_by', 'actor_id', 'account_id', 'party_id', 'item_id', 'unit_id', 'warehouse_id', 'batch_id', 'period_id', 'series_id', 'money_account_id', 'other_account_id']) {
  documentIds.delete(shared);
}

const mapped = (column: string, salt: string) => `load_id(${column}, ${salt})`;
/** Documents of one company, `from` to `to` times more. The number of copies is part of every new id. */
async function copyDocuments(tenant: string, from: number, to: number) {
  for (const table of ordered.filter((t) => DOCUMENTS.has(t))) {
    const list = columns.get(table) ?? [];
    const values = list.map(({ name: c, type }) => {
      if (type === 'uuid' && documentIds.has(c)) return mapped(`t.${c}`, `'c' || k`);
      if (table === 'document_number' && c === 'number') return 't.number + k * 10000';
      // A GST number has 16 characters at most: 'K' and the copy in place of the prefix.
      if (table === 'document_number' && c === 'formatted') return `left(t.formatted, 1) || right(md5(t.document_type), 2) || t.number || '/' || k`;
      if ((table === 'supplier_bill' && c === 'supplier_number') || (table === 'idempotency_key' && c === 'key')) return `t.${c} || '-' || k`;
      return `t.${c}`;
    });
    // Only the first ones, not the copies made before.
    await db.query(`INSERT INTO ${table} (${list.map((c) => c.name).join(', ')}) SELECT ${values.join(', ')}
      FROM first_${table} t CROSS JOIN generate_series(${from}, ${to}) k`);
  }
  const times = `${to + 1}::numeric / ${from}`;
  await db.query(`UPDATE item_cost SET quantity = quantity * ${times}, value = value * ${times} WHERE tenant_id = $1`, [tenant]);
  await db.query(`UPDATE stock_position SET quantity = quantity * ${times} WHERE tenant_id = $1`, [tenant]);
}
for (const table of DOCUMENTS) await db.query(`CREATE TEMP TABLE first_${table} AS SELECT * FROM ${table} WHERE tenant_id = '${company.id}'`);

await copyDocuments(company.id, 1, COPIES - 1);
say(`${COPIES} times the documents in one company`);

for (const table of ordered) {
  const list = columns.get(table) ?? [];
  const values = list.map(({ name: c, type }) => {
    if (type === 'uuid') return mapped(`t.${c}`, 'n::text');
    if (table === 'app_user' && c === 'email') return `n || '-' || t.email`;
    if (table === 'tenant' && c === 'name') return `'Load ' || n`;
    return `t.${c}`;
  });
  const owner = table === 'app_user' ? `t.id = '${company.owner.userId}'` : `t.${table === 'tenant' ? 'id' : 'tenant_id'} = '${company.id}'`;
  await db.query(`INSERT INTO ${table} (${list.map((c) => c.name).join(', ')}) SELECT ${values.join(', ')}
    FROM ${table} t CROSS JOIN generate_series(1, ${COMPANIES - 1}) n WHERE ${owner}`);
}
say(`${COMPANIES} companies`);
await copyDocuments(company.id, COPIES, COPIES_BIG - 1);
say('One of them is ten times as busy');
await db.query(`UPDATE number_counter SET last_number = last_number + ${COPIES_BIG * 10_000}`);

await db.query('BEGIN');
for (const table of everything) {
  await db.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  await db.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
}
await db.query('COMMIT');
await db.query('VACUUM ANALYZE');

// The proof that these are books, not only rows ----------------------------------------------------
const other = (await rowsOf<{ id: string; user_id: string }>(`SELECT load_id('${company.id}', '1') AS id, load_id('${company.owner.userId}', '1') AS user_id`))[0];
for (const [tenantId, userId] of [[company.id, company.owner.userId], [other?.id ?? '', other?.user_id ?? '']] as const) {
  const actor = { userId };
  const differ = await withTenant(tenantId, actor, (tx) => recordsThatDiffer({ tx, tenantId, actor, permissions: new Set() }), { timeout: 120_000 });
  if (differ !== 0) throw new Error(`The books of ${tenantId} do not agree: ${differ}`);
}
// As the superuser would see it: the statistics of the whole table.
const [size] = await rowsOf<{ lines: number; audit: number; size: string }>(
  `SELECT (SELECT reltuples::int FROM pg_class WHERE relname = 'journal_line') AS lines,
     (SELECT sum(reltuples)::int FROM pg_class WHERE relname LIKE 'audit_event_2%' AND relkind = 'r') AS audit,
     pg_size_pretty(pg_database_size(current_database())) AS size`,
);
say(`Ready: ${size?.lines} ledger lines, ${size?.audit} audit lines, ${size?.size}. The books agree.`);
await db.query('CREATE TABLE IF NOT EXISTS load_company (id uuid, user_id uuid, big boolean)');
await db.query(`INSERT INTO load_company SELECT '${company.id}', '${company.owner.userId}', true
  UNION ALL SELECT load_id('${company.id}', n::text), load_id('${company.owner.userId}', n::text), false FROM generate_series(1, ${COMPANIES - 1}) n`);
db.release();
await Promise.allSettled([appDb.end(), ownerDb.end(), redis.quit(), disconnectDatabase()]);
