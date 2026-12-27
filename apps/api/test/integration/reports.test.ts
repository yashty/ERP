import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type BalanceSheet, type ExportJob, financialYearOf, type Home, Money, type ProfitAndLoss, type ReportList, type ReportResult, REPORTS,
  type SearchResult, type Setup,
} from '@erp/shared';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { handlers } from '../../src/handlers.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { processEvent } from '../../src/kernel/jobs.ts';
import { loadPermissions } from '../../src/modules/identity/index.ts';
import { exportedTables, csvCell, NOT_EXPORTED } from '../../src/modules/reporting/full-export.ts';
import { tallyBooks } from '../../src/modules/reporting/tally.ts';
import { asBuffer, readSheetOrEmpty, unzipAll } from '../excel-helpers.ts';
import { addMember, app, asTenant, Company, ownerDb, type Person, Seller } from '../helpers.ts';

const { TODAY } = Seller;
const YEAR = financialYearOf(TODAY);
const RANGE = `from=${YEAR}-04-01&to=${TODAY}`;

let seller: Seller;
let company: Company;
let asha: string;
let mills: string;
let rice: { itemId: string; unitId: string };
let invoiceId: string;
let salesperson: Person;

/** Sells 10 at 100, takes 2 back, receives 500, pays 300 rent and buys 5 for 250. */
beforeAll(async () => {
  seller = await Seller.create();
  ({ company } = seller);
  asha = await seller.registered('Asha Stores');
  mills = await company.party('=Bharat "Mills", Pune', 'supplier');
  rice = await seller.goods('Basmati rice', '50', '60');
  const invoice = await seller.invoice(asha, [{ itemId: rice.itemId, unitId: rice.unitId, quantity: '10', price: '100', discount: '0' }]);
  invoiceId = invoice.id;
  const { lines } = await company.get<{ lines: { id: string }[] }>(`invoices/${invoiceId}`);
  await seller.note(invoiceId, 'return', [{ lineId: lines[0]?.id, quantity: '2', restock: true }]);
  const accounts = await company.accounts();
  const voucher = { date: TODAY, moneyAccountId: accounts.cash, mode: 'cash', reference: null, narration: null, discount: '0', tds: '0', settlements: [] };
  await company.send('post', 'vouchers', { ...voucher, kind: 'receipt', partyId: asha, accountId: null, amount: '500' });
  await company.send('post', 'journals', {
    date: TODAY, narration: 'Rent & power', lines: [{ accountId: accounts.Rent, debit: '300' }, { accountId: accounts.cash, credit: '300' }],
  });
  salesperson = await addMember(company.owner, company.id, ['sales']);
});

const run = (key: string, query = RANGE, who = company.owner) => company.get<ReportResult>(`reports/${key}?${query}`, who);
const table = (result: ReportResult) => result.rows.map((row) => Object.fromEntries(result.columns.map((column, i) => [column.key, row.cells[i]])));

describe('profit and loss, and balance sheet', () => {
  it('shows trade, expenses and the year before', async () => {
    const report = await company.get<ProfitAndLoss>(`profit-and-loss?${RANGE}`);
    // 1000 sold, 200 back, 8 left at 60 each.
    expect(report.grossProfit).toEqual({ amount: '320.00', previous: '0.00' });
    const gain = 3000; // The 50 found at 60 are a stock gain.
    expect(report.netProfit.amount).toBe(`${320 + gain - 300}.00`);
    const before = await company.get<ProfitAndLoss>(`profit-and-loss?from=${YEAR + 1}-04-01&to=${YEAR + 2}-03-31`);
    expect(before.netProfit).toEqual({ amount: '0.00', previous: report.netProfit.amount });
  });

  it('balances on every day, before and after the year is closed', async () => {
    const other = await Company.create();
    const accounts = await other.accounts();
    const opening = await other.get<{ rowVersion: number }>('opening');
    await other.send('put', 'opening/start', { booksFrom: '2024-04-01', rowVersion: opening.rowVersion });
    const post = (date: string, debit: string, credit: string, amount: string) =>
      other.send('post', 'journals', { date, narration: null, lines: [{ accountId: accounts[debit], debit: amount }, { accountId: accounts[credit], credit: amount }] });
    await post('2024-05-01', 'cash', 'sales', '1000');
    await post('2025-02-28', 'Rent', 'cash', '400');
    await post('2025-05-01', 'cash', 'sales', '70');
    const sheet = (asOf: string) => other.get<BalanceSheet>(`balance-sheet?asOf=${asOf}`);
    const capital = (s: BalanceSheet) => s.liabilities.find((group) => group.category === 'capital');
    const check = async () => {
      for (const day of ['2024-04-30', '2024-05-01', '2025-03-31', '2025-04-01', '2025-06-30']) {
        const s = await sheet(day);
        expect(s.totalAssets, day).toEqual(s.totalLiabilities);
      }
    };
    await check();
    const later = await sheet('2025-06-30');
    expect([later.profit.amount, capital(later)?.total, later.totalAssets.amount]).toEqual(['70.00', '600.00', '670.00']);
    expect(later.previousAsOf).toBe('2024-06-30');
    expect(later.totalAssets.previous).toBe('1000.00');

    const years = await other.get<{ year: number; periods: { id: string; rowVersion: number }[] }[]>('financial-years');
    const year = years.find((y) => y.year === 2024);
    expect(year?.periods).toHaveLength(12);
    for (const period of year?.periods ?? []) {
      await other.send('put', `periods/${period.id}`, { status: 'closed', reason: null, rowVersion: period.rowVersion });
    }
    await check();
    const after = await sheet('2025-06-30');
    expect([after.profit.amount, capital(after)?.total]).toEqual(['70.00', '600.00']);
    const profit = await other.get<ProfitAndLoss>('profit-and-loss?from=2024-04-01&to=2025-03-31');
    expect(profit.netProfit.amount).toBe('600.00');
  });
});

describe('report library', () => {
  it('sales reports agree with each other and with the ledger', async () => {
    const register = await run('sales_register');
    expect(table(register).map((row) => [row.taxable, row.gst, row.total])).toEqual([['1000.00', '200.00', '1200.00'], ['-200.00', '-40.00', '-240.00']]);
    expect(register.totals.slice(-3)).toEqual(['800.00', '160.00', '960.00']);
    expect(register.rows[0]?.open).toEqual({ page: 'invoices', id: invoiceId });
    for (const key of ['sales_by_customer', 'sales_by_item', 'sales_by_month']) {
      const [row] = table(await run(key));
      expect(row, key).toMatchObject({ taxable: '800.00', cost: '480.00', profit: '320.00', margin: '40.0' });
    }
    const pl = await company.get<ProfitAndLoss>(`profit-and-loss?${RANGE}`);
    expect(pl.groups.find((group) => group.category === 'sales')?.total).toBe('800.00');
  });

  it('stock reports agree with the stock account', async () => {
    const value = await run('stock_value', `to=${TODAY}`);
    expect(table(value)[0]).toMatchObject({ item: 'Basmati rice', quantity: '42', rate: '60.00', value: '2520.00' });
    expect((await company.balances(`${YEAR}-04-01`, TODAY)).Inventory).toBe('2520.00');
    expect(table(await run('stock_summary'))[0]).toMatchObject({ opening: '0', in: '52', out: '10', closing: '42' });
    expect(table(await run('slow_items', ''))[0]).toMatchObject({ quantity: '42', lastSold: TODAY, days: '0' });
    expect(table(await run('money_register'))[0]).toMatchObject({ party: 'Asha Stores', received: '500.00', paid: '0.00' });
  });

  it('every report runs, searches, totals what it found and downloads', async () => {
    const list = await company.get<ReportList>('reports');
    expect(list.map((report) => report.key)).toEqual([...REPORTS]);
    for (const { key } of list) {
      const all = await run(key);
      expect(all.count, key).toBe(all.rows.length);
      expect((await run(key, `${RANGE}&q=nothing-has-this-name`)).count, key).toBe(0);
      const file = (await company.owner.get(`/companies/${company.id}/reports/${key}/export?${RANGE}`).expect(200).buffer(true).parse(asBuffer)).body as Buffer;
      const { headers } = await readSheetOrEmpty(file);
      if (all.count > 0) expect(headers.length, key).toBe(all.columns.length);
    }
    const found = await run('sales_register', `${RANGE}&q=cn/`);
    expect([found.count, found.totals.at(-1)]).toEqual([1, '-240.00']);
  });

  it('hides costs, and reports of other work, from a salesperson', async () => {
    const list = await company.get<ReportList>('reports', salesperson);
    expect(list.map((r) => r.key)).toEqual(['sales_register', 'sales_by_customer', 'sales_by_item', 'sales_by_month', 'sales_by_salesperson', 'sales_by_route', 'stock_summary', 'slow_items', 'late_to_customers']);
    const result = await run('sales_by_item', RANGE, salesperson);
    expect(result.columns.map((column) => column.key)).toEqual(['item', 'quantity', 'unit', 'taxable']);
    expect(await company.try('get', `reports/stock_value?to=${TODAY}`, undefined, salesperson)).toBe('forbidden');
    expect(await company.try('get', `reports/sales_register/export?${RANGE}`, undefined, salesperson)).toBe('forbidden');
    expect(await company.try('get', 'reports/sales_register')).toBe('validation_failed');
  });
});

describe('home and first steps', () => {
  it('adds up what needs attention, and each role sees its own part', async () => {
    const all = await company.get<Home>('home');
    expect(all.sales).toMatchObject({ today: '960.00', month: '960.00' });
    expect(all.receivable).toEqual({ total: '960.00', overdue: '0.00' });
    expect(all.money).toEqual({ cash: '200.00', bank: '0.00' });
    const part = await company.get<Home>('home', salesperson);
    expect([part.sales?.today, part.money, part.payable, part.setup]).toEqual(['960.00', null, null, null]);
  });

  it('marks steps done when the data is there, and can be hidden', async () => {
    const fresh = await Company.create();
    expect((await fresh.get<Setup>('setup')).steps.filter((step) => step.done)).toEqual([]);
    const done = (await company.get<Setup>('setup')).steps.filter((step) => step.done).map((step) => step.key);
    expect(done).toEqual(expect.arrayContaining(['company', 'items', 'customers', 'stock', 'rates', 'invoice']));
    expect((await fresh.send<Setup>('put', 'setup', { hidden: true })).hidden).toBe(true);
    expect((await fresh.get<Home>('home')).setup?.hidden).toBe(true);
  });

  it('the search box finds documents by number, for people who may see them', async () => {
    const find = (q: string, who?: Person) => company.get<SearchResult>(`search?q=${encodeURIComponent(q)}`, who);
    const { number } = await company.get<{ number: string }>(`invoices/${invoiceId}`);
    expect(await find(number)).toEqual([{ kind: 'sales_invoice', id: invoiceId, name: number, detail: null }]);
    const warehouse = await addMember(company.owner, company.id, ['warehouse']);
    expect(await find('CN/', warehouse)).toEqual([]);
    expect(await find('CN/26', warehouse)).toEqual([]);
  });
});

describe('customer statement', () => {
  it('prints, and a link shows only that account and those dates', async () => {
    const pdf = (await company.owner.get(`/companies/${company.id}/parties/${asha}/statement/pdf?${RANGE}&language=hi`).expect(200).buffer(true).parse(asBuffer)).body as Buffer;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const { url } = await company.send<{ url: string }>('post', `parties/${asha}/statement/link`, { from: `${YEAR}-04-01`, to: TODAY });
    const shared = (await request(app).get(new URL(url).pathname).expect(200).buffer(true).parse(asBuffer)).body as Buffer;
    expect(shared.subarray(0, 5).toString()).toBe('%PDF-');
    expect(await company.try('get', `parties/${mills}/statement/pdf?${RANGE}`)).toBe('not_found');
    expect(await company.try('post', `parties/${asha}/statement/link`, { from: TODAY, to: `${YEAR}-04-01` })).toBe('validation_failed');
  }, 30_000);
});

const eventOf = async (id: string) =>
  (await asTenant<{ event_id: string }>(company.id, null, 'SELECT event_id FROM export_job WHERE id = $1', [id]))[0]?.event_id ?? '';
async function unzip(id: string): Promise<(name: string) => string> {
  const res = await company.owner.get(`/companies/${company.id}/exports/${id}/file`).expect(200).buffer(true).parse(asBuffer);
  return (name) => unzipAll(res.body as Buffer, name);
}

describe('exports', () => {
  it('makes a full copy in the background, once, and deletes it when it expires', async () => {
    await company.send('put', `parties/${mills}/bank`, { holderName: 'Bharat Mills', ifsc: 'HDFC0001234', accountNumber: '123456789012' });
    const { id } = await company.send<{ id: string }>('post', 'exports', { kind: 'full' });
    expect(await company.try('post', 'exports', { kind: 'full' })).toBe('export_running');
    expect(await company.try('get', `exports/${id}/file`)).toBe('export_gone');
    const job = { tenantId: company.id, eventId: await eventOf(id) };
    expect(await processEvent(handlers, job)).toBe('done');
    expect(await processEvent(handlers, job)).toBe('skipped');
    const [made] = await company.get<ExportJob[]>('exports');
    expect(made).toMatchObject({ id, kind: 'full', status: 'ready' });

    const read = await unzip(id);
    expect(read('party.csv')).toContain('"\'=Bharat ""Mills"", Pune"');
    expect(read('sales_invoice.csv')).toContain(invoiceId);
    expect(read('party_bank.csv')).toMatch(/account_number.*\r\n.*123456789012/s);
    expect(read('people.csv')).not.toContain('password');
    const lines = read('journal_line.csv').trim().split('\r\n').length - 1;
    const [count] = await asTenant<{ n: number }>(company.id, null, 'SELECT count(*)::int AS n FROM journal_line');
    expect(lines).toBe(count?.n);

    await asTenant(company.id, company.owner.userId, `UPDATE export_job SET expires_at = now() - interval '1 minute' WHERE id = $1`, [id]);
    expect(await company.try('get', `exports/${id}/file`)).toBe('export_gone');
    await company.send('post', 'exports', { kind: 'tally', year: YEAR });
    expect(await asTenant(company.id, null, 'SELECT 1 FROM export_file')).toEqual([]);
  }, 60_000);

  it('only the owner takes everything, and only people who see the accounts export to Tally', async () => {
    const other = await Seller.create();
    const manager = await addMember(other.company.owner, other.company.id, ['manager']);
    const sales = await addMember(other.company.owner, other.company.id, ['sales']);
    expect(await other.company.try('post', 'exports', { kind: 'full' }, manager)).toBe('forbidden');
    expect(await other.company.try('post', 'exports', { kind: 'tally', year: YEAR }, sales)).toBe('forbidden');
    expect(await other.company.try('post', 'exports', { kind: 'full' })).toBe('ok');
    expect(await other.company.get('exports', manager)).toEqual([]);
  });

  it('holds every table of the company, or says why not', async () => {
    const tables = await withTenant(company.id, { userId: company.owner.userId }, exportedTables);
    const { rows } = await ownerDb.query<{ name: string }>(`SELECT table_name AS name FROM information_schema.columns c
      WHERE table_schema = 'public' AND column_name = 'tenant_id' AND table_name !~ '_\\d|_default$' AND EXISTS (SELECT 1 FROM pg_class p
        WHERE p.relname = c.table_name AND NOT p.relispartition)`);
    expect(tables.map((t) => t.name).sort()).toEqual([...rows.map((r) => r.name).filter((name) => !(name in NOT_EXPORTED)), 'tenant'].sort());
    // Anything that looks like a secret must be looked at before it may leave in a file.
    expect(tables.flatMap((t) => t.columns.filter((c) => /hash|secret|token|encrypted|password/.test(c)).map((c) => `${t.name}.${c}`))).toEqual([
      // Those of staff leave only with the right to see pay: payroll.test.ts.
      'employee.bank_account_encrypted',
      'employee.pan_encrypted',
      'party_bank.account_number_encrypted',
      'payslip.bank_account_encrypted',
    ]);
  });

  it('cells that Excel would run as formulas are made harmless, numbers are not touched', () => {
    expect([csvCell('=1+1'), csvCell('-5.50'), csvCell('-5+2'), csvCell('@x'), csvCell('a,"b"'), csvCell(null)]).toEqual(["'=1+1", '-5.50', "'-5+2", "'@x", '"a,""b"""', '']);
  });

  it('gives Tally books that balance and end where ours end', async () => {
    const books = await withTenant(company.id, { userId: company.owner.userId }, async (tx) =>
      tallyBooks({ tx, tenantId: company.id, actor: { userId: company.owner.userId }, permissions: (await loadPermissions(tx, company.owner.userId)) ?? new Set() }, YEAR));
    const totals = new Map(books.ledgers.map((ledger) => [ledger.name, ledger.opening]));
    expect(new Set(books.ledgers.map((ledger) => ledger.name.toLowerCase())).size).toBe(books.ledgers.length);
    for (const voucher of books.vouchers) {
      expect(Money.sum(voucher.lines.map((line) => line.debit)).toString(), voucher.type).toBe('0.00');
      for (const line of voucher.lines) totals.set(line.ledger, (totals.get(line.ledger) ?? Money.ZERO).plus(line.debit));
    }
    const ours = await company.balances(`${YEAR}-04-01`, `${YEAR + 1}-03-31`);
    expect(totals.get('Asha Stores')?.toString()).toBe('460.00');
    for (const name of ['Cash', 'Sales', 'Inventory', 'Output CGST', 'Rent']) expect(totals.get(name)?.toString(), name).toBe(ours[name]);
    expect(books.vouchers.map((voucher) => voucher.type).sort()).toEqual(['Credit Note', 'Journal', 'Journal', 'Receipt', 'Sales']);

    const [job] = await company.get<ExportJob[]>('exports');
    await processEvent(handlers, { tenantId: company.id, eventId: await eventOf(job?.id ?? '') });
    const read = await unzip(job?.id ?? '');
    const file = join(mkdtempSync(join(tmpdir(), 'erp-')), 'v.xml');
    for (const name of ['1-ledgers.xml', '2-vouchers.xml']) {
      writeFileSync(file, read(name));
      execFileSync('python3', ['-I', '-c', 'import sys,xml.dom.minidom as m; m.parse(sys.argv[1])', file]);
    }
    expect(read('2-vouchers.xml')).toContain('<NARRATION>Rent &#38; power</NARRATION>');
  }, 60_000);
});
