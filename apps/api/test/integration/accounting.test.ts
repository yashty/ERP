import { financialYearOf, Money, todayInIndia } from '@erp/shared';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { postJournal } from '../../src/modules/accounting/index.ts';
import { runImport } from '../../src/modules/masters/index.ts';
import { makeExcel, upload } from '../excel-helpers.ts';
import { addMember, asTenant, Company, ownerDb, Person } from '../helpers.ts';

const today = todayInIndia();
const YEAR = financialYearOf(today);
/** Books start a year early, so there is always a finished year to close. */
const START = `${YEAR - 1}-04-01`;
const day = (monthDay: string) => `${Number(monthDay.slice(0, 2)) >= 4 ? YEAR - 1 : YEAR}-${monthDay}`;
const ALL = [START, today] as const;

type OpenItem = { id: string; side: string; reference: string; outstanding: string };
type Result = { status: string; id?: string; approvalId?: string; number?: string };

async function newBooks(): Promise<Company> {
  const company = await Company.create();
  await company.send('put', 'opening/start', { booksFrom: START, rowVersion: 1 });
  return company;
}
const voucher = (kind: string, accounts: Record<string, string>, more: object) => ({
  kind, date: day('05-10'), moneyAccountId: accounts.bank, partyId: null, accountId: null, mode: 'bank_transfer',
  reference: null, narration: null, ...more,
});
const journal = (lines: [string | undefined, string, string][], more: object = {}) => ({
  date: day('05-10'), narration: 'Test', ...more,
  lines: lines.map(([accountId, debit, credit]) => ({ accountId, debit, credit })),
});
const bill = (partyId: string, side: string, amount: string, more: object = {}) => ({
  partyId, side, reference: 'OLD-1', date: `${YEAR - 1}-03-01`, dueDate: `${YEAR - 1}-03-31`, amount, ...more,
});

describe('money in and out', () => {
  let company: Company;
  let accounts: Record<string, string>;
  let customer: string;
  let supplier: string;
  const items = (party: string) => company.get<OpenItem[]>(`parties/${party}/open-items`);

  beforeAll(async () => {
    company = await newBooks();
    accounts = await company.accounts();
    [customer, supplier] = await Promise.all([company.party('Asha Stores'), company.party('Bharat Mills', 'supplier')]);
    const status = await company.send<{ difference: string }>('post', 'opening', {
      lines: [{ accountId: accounts.bank, debit: '50000' }, { accountId: accounts.capital, credit: '54000' }],
      bills: [
        bill(customer, 'receivable', '10000'),
        bill(customer, 'receivable', '4000', { reference: 'OLD-2' }),
        bill(supplier, 'payable', '10000'),
      ],
    });
    expect(status.difference).toBe('0.00');
  });

  it('a receipt settles bills with discount and TDS, and keeps the rest as an advance', async () => {
    const [first, second] = await items(customer);
    const result = await company.send<Result>('post', 'vouchers', voucher('receipt', accounts, {
      partyId: customer, amount: '11500', discount: '100', tds: '400',
      settlements: [{ openItemId: first?.id, amount: '10000' }, { openItemId: second?.id, amount: '1000' }],
    }));
    expect(result).toMatchObject({ status: 'posted', number: expect.stringMatching(/\/00001$/) as string });
    expect((await items(customer)).map((i) => [i.side, i.outstanding])).toEqual([
      ['receivable', '3000.00'],
      ['customer_advance', '1000.00'],
    ]);
    expect(await company.balances(...ALL)).toMatchObject({
      'Bank account': '61500.00',
      'Trade receivables': '3000.00',
      'Advances from customers': '-1000.00',
      'Discount allowed': '100.00',
      'TDS receivable': '400.00',
    });
  });

  it('an advance is set against a bill, and the leftover can be written off', async () => {
    const open = await items(customer);
    const due = open.find((i) => i.side === 'receivable');
    const advance = open.find((i) => i.side === 'customer_advance');
    await company.send('post', 'advances/allocate', {
      date: day('05-12'), advanceId: advance?.id, settlements: [{ openItemId: due?.id, amount: '1000' }],
    });
    expect((await items(customer)).map((i) => i.outstanding)).toEqual(['2000.00']);
    await company.send('post', 'write-offs', {
      date: day('05-13'), partyId: customer, reason: 'Shop closed', settlements: [{ openItemId: due?.id, amount: '2000' }],
    });
    expect(await items(customer)).toEqual([]);
    expect((await company.balances(...ALL))['Bad debts']).toBe('2000.00');
  });

  it('refuses to settle too much, the wrong party, or before the bill', async () => {
    const [owed] = await items(supplier);
    const pay = (more: object) => company.try('post', 'vouchers', voucher('payment', accounts, {
      partyId: supplier, amount: '10001', settlements: [{ openItemId: owed?.id, amount: '10001' }], ...more,
    }));
    expect(await pay({})).toBe('validation_failed');
    expect(await pay({ amount: '1', settlements: [{ openItemId: owed?.id, amount: '2' }] })).toBe('validation_failed');
    expect(await pay({ partyId: customer, amount: '5', settlements: [{ openItemId: owed?.id, amount: '5' }] })).toBe('validation_failed');
    expect(await pay({ date: `${YEAR - 2}-03-31`, amount: '5', settlements: [] })).toBe('before_books');
    expect(await pay({ date: `${YEAR + 1}-04-01`, amount: '5', settlements: [] })).toBe('date_in_future');
    expect(await pay({ amount: '1.005', settlements: [] })).toBe('validation_failed');
  });

  it('a cancelled payment makes the bill due again', async () => {
    const [owed] = await items(supplier);
    await company.send('post', 'vouchers', voucher('payment', accounts, {
      partyId: supplier, amount: '9900', discount: '100', settlements: [{ openItemId: owed?.id, amount: '10000' }],
    }));
    expect(await items(supplier)).toEqual([]);
    const { items: paid } = await company.get<{ items: { journalId: string }[] }>('vouchers?kind=payment');
    const path = `journals/${paid[0]?.journalId}/cancel`;
    const both = await Promise.all([1, 2].map(() => company.try('post', path, { date: today, reason: 'Wrong supplier' })));
    expect(both.sort()).toEqual(['already_reversed', 'ok']);
    expect((await items(supplier)).map((i) => i.outstanding)).toEqual(['10000.00']);
    expect((await company.get<{ items: { cancelled: boolean }[] }>('vouchers?kind=payment')).items[0]?.cancelled).toBe(true);
  });

  it('two people paying the same bill at once pay it once', async () => {
    const [owed] = await items(supplier);
    const body = voucher('payment', accounts, {
      partyId: supplier, amount: '10000', settlements: [{ openItemId: owed?.id, amount: '10000' }],
    });
    const results = await Promise.all(Array.from({ length: 4 }, () => company.try('post', 'vouchers', body)));
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
    expect(await items(supplier)).toEqual([]);
    expect(await company.get(`dues?side=payable`)).toEqual({ rows: [] });
  });

  it('an opening bill with a payment against it cannot be cancelled first', async () => {
    const { items: entries } = await company.get<{ items: { id: string; source: string }[] }>(`journals?from=${START}&to=${START}`);
    const opening = entries.find((e) => e.source === 'opening');
    expect(await company.try('post', `journals/${opening?.id}/cancel`, { date: today, reason: 'Redo it' })).toBe('already_settled');
  });

  it('transfers move money, and only between own cash and bank accounts', async () => {
    const move = (accountId: string | undefined) =>
      company.try('post', 'vouchers', voucher('contra', accounts, { accountId, amount: '500', mode: 'cash' }));
    expect(await move(accounts.Rent)).toBe('validation_failed');
    expect(await move(accounts.cash)).toBe('ok');
    expect((await company.balances(...ALL)).Cash).toBe('500.00');
  });

  it('a party statement ends with what is due, and adds up line by line', async () => {
    const page = await company.get<{ opening: string; closing: string; items: { debit: string; credit: string; balance: string }[] }>(
      `ledger?partyId=${customer}&from=${START}&to=${today}`,
    );
    let balance = Money.of(page.opening);
    for (const row of page.items) {
      balance = balance.plus(Money.of(row.debit)).minus(Money.of(row.credit));
      expect(row.balance).toBe(balance.toString());
    }
    expect([page.closing, balance.toString()]).toEqual(['0.00', '0.00']);
  });
});

describe('journals', () => {
  it('posts, numbers and shows a manual journal, but not to system accounts', async () => {
    const company = await newBooks();
    const a = await company.accounts();
    expect(await company.send('post', 'journals', journal([[a.Rent, '700', '0'], [a.cash, '0', '700']]))).toMatchObject({ status: 'posted' });
    expect(await company.try('post', 'journals', journal([[a.Rent, '700', '0'], [a.cash, '0', '699.99']]))).toBe('validation_failed');
    expect(await company.try('post', 'journals', journal([[a.receivables, '7', '0'], [a.cash, '0', '7']]))).toBe('control_account');
    const { items } = await company.get<{ items: { number: string; total: string }[] }>(`journals?from=${START}&to=${today}`);
    expect(items).toMatchObject([{ total: '700.00', number: expect.stringContaining('/') as string }]);
  });

  it('any mix of journals leaves the trial balance equal on both sides', async () => {
    const company = await newBooks();
    const a = await company.accounts();
    const usable = ['Rent', 'Salaries', 'sales', 'cash', 'bank', 'capital'].map((name) => a[name]);
    const amount = fc.integer({ min: 1, max: 900_000_00 }).map((paise) => Money.of((BigInt(paise) / 100n).toString() + '.' + String(paise % 100).padStart(2, '0')));
    await fc.assert(
      fc.asyncProperty(fc.array(amount, { minLength: 1, maxLength: 6 }), fc.integer({ min: 0, max: 5 }), async (parts, at) => {
        const total = Money.sum(parts).toString();
        await company.send('post', 'journals', journal([
          ...parts.map((part, i): [string | undefined, string, string] => [usable[(at + i) % 5], part.toString(), '0']),
          [usable[5], '0', total],
        ]));
      }),
      { numRuns: 15 },
    );
    const tb = await company.get<{ totalDebit: string; totalCredit: string }>(`trial-balance?from=${START}&to=${today}`);
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect(tb.totalDebit).not.toBe('0.00');
  });
});

describe('approvals', () => {
  let company: Company;
  let a: Record<string, string>;
  let accountant: Person;
  let manager: Person;
  let sales: Person;
  beforeAll(async () => {
    company = await newBooks();
    a = await company.accounts();
    accountant = await addMember(company.owner, company.id, ['accountant']);
    manager = await addMember(company.owner, company.id, ['manager']);
    sales = await addMember(company.owner, company.id, ['sales']);
  });
  const decide = (id: string | undefined, who: Person, decision = 'approve', note: string | null = null) =>
    company.try('post', `approvals/${id}/decision`, { decision, note }, who);

  it('a large payment waits, is posted once by someone else, and shows who made it', async () => {
    const body = voucher('payment', a, { accountId: a.Rent, amount: '60000' });
    const result = await company.send<Result>('post', 'vouchers', body, accountant);
    expect(result.status).toBe('waiting');
    expect(await company.balances(...ALL)).toEqual({});
    expect(await company.get('notifications', manager)).toMatchObject({ unread: 1, approvals: 1 });
    expect(await decide(result.approvalId, accountant)).toBe('forbidden');
    expect(await decide(result.approvalId, sales)).toBe('not_found');
    const both = await Promise.all([manager, company.owner].map((who) => decide(result.approvalId, who)));
    expect(both.sort()).toEqual(['already_decided', 'ok']);
    expect((await company.balances(...ALL)).Rent).toBe('60000.00');
    const [row] = await asTenant<{ created_by: string }>(company.id, null, 'SELECT created_by FROM money_voucher');
    expect(row?.created_by).toBe(accountant.userId);
    expect(await company.get('notifications', accountant)).toMatchObject({ items: [{ type: 'approval_approved', amount: '60000.00' }] });
  });

  it('nobody approves their own request, even with the right', async () => {
    const own = await company.send<Result>('post', 'vouchers', voucher('payment', a, { accountId: a.Rent, amount: '60000' }));
    expect(await decide(own.approvalId, company.owner)).toBe('own_request');
    expect(await decide(own.approvalId, manager, 'reject')).toBe('validation_failed');
    expect(await decide(own.approvalId, manager, 'reject', 'Too much')).toBe('ok');
    await expect(
      asTenant(company.id, company.owner.userId, `UPDATE approval_request SET status = 'approved'`),
    ).rejects.toThrow(/already_decided/);
  });

  it('a mistake is found when the request is sent', async () => {
    const before = await asTenant(company.id, null, 'SELECT id FROM approval_request');
    const bad = voucher('payment', a, { accountId: a.receivables, amount: '60000' });
    expect(await company.try('post', 'vouchers', bad, accountant)).toBe('validation_failed');
    expect(await asTenant(company.id, null, 'SELECT id FROM approval_request')).toEqual(before);
  });

  it('sales staff can enter a receipt, but someone else posts it', async () => {
    const customer = await company.party('Chitra Traders');
    const result = await company.send<Result>('post', 'vouchers', voucher('receipt', a, { partyId: customer, amount: '10' }), sales);
    expect(result.status).toBe('waiting');
    expect(await company.try('post', 'vouchers', voucher('payment', a, { accountId: a.Rent, amount: '1' }), sales)).toBe('forbidden');
    expect(await decide(result.approvalId, accountant)).toBe('ok');
  });

  it('the limit can be changed, and rights of a role too', async () => {
    const limits = await company.get<{ trigger: string; threshold: string; rowVersion: number }[]>('approval-limits');
    expect(limits.find((l) => l.trigger === 'payment_amount')).toMatchObject({ threshold: '50000.00', rowVersion: 0 });
    await company.send('put', 'approval-limits', { trigger: 'payment_amount', enabled: true, threshold: '100000', rowVersion: 0 });
    const body = voucher('payment', a, { accountId: a.Rent, amount: '60000' });
    expect((await company.send<Result>('post', 'vouchers', body, accountant)).status).toBe('posted');

    const roles = await company.get<{ code: string; permissions: string[]; rowVersion: number }[]>('roles');
    const role = roles.find((r) => r.code === 'sales');
    await company.send('put', 'roles', { ...role, permissions: [...(role?.permissions ?? []), 'journals.post'] });
    expect(await company.try('post', 'journals', journal([[a.Rent, '1', '0'], [a.cash, '0', '1']]), sales)).toBe('ok');
    expect(await company.try('put', 'roles', { code: 'sales', permissions: ['users.manage'], rowVersion: 2 })).toBe('forbidden');
    expect(await company.try('put', 'roles', { code: 'owner', permissions: [], rowVersion: 1 })).toBe('forbidden');
  });

  it('supplier bank details wait for approval and are stored encrypted', async () => {
    const supplier = await company.party('Deepak Oils', 'supplier');
    const body = { holderName: 'Deepak Oils', ifsc: 'hdfc0001234', accountNumber: '50100123456789' };
    const result = await company.send<Result>('put', `parties/${supplier}/bank`, body, accountant);
    expect(result.status).toBe('waiting');
    expect(await company.get(`parties/${supplier}/bank`)).toBeNull();
    expect(await decide(result.approvalId, manager)).toBe('ok');
    expect(await company.get(`parties/${supplier}/bank`)).toEqual({
      holderName: 'Deepak Oils', ifsc: 'HDFC0001234', last4: '6789', accountNumber: '50100123456789',
    });
    const stored = await asTenant<{ text: string }>(company.id, null,
      `SELECT string_agg(b::text, '') || (SELECT string_agg(r::text, '') FROM approval_request r)
        || (SELECT string_agg(e::text, '') FROM audit_event e) || (SELECT string_agg(k::text, '') FROM idempotency_key k) AS text
       FROM party_bank b`);
    expect(stored[0]?.text).not.toContain('50100123456789');
  });
});

describe('periods', () => {
  it('closes months in order, closes the year, and reopens with a reason', async () => {
    const company = await newBooks();
    const a = await company.accounts();
    await company.send('post', 'journals', journal([[a.cash, '900', '0'], [a.sales, '0', '900']]));
    await company.send('post', 'journals', journal([[a.Rent, '200', '0'], [a.cash, '0', '200']]));
    type Year = { year: number; closed: boolean; periods: { id: string; endsOn: string; status: string; rowVersion: number }[] };
    const lastYear = async () => (await company.get<Year[]>('financial-years')).find((y) => y.year === YEAR - 1);
    const months = (await lastYear())?.periods ?? [];
    expect(months).toHaveLength(12);
    const close = (i: number, status = 'closed', reason: string | null = null) =>
      company.try('put', `periods/${months[i]?.id}`, { status, reason, rowVersion: months[i]?.rowVersion });
    expect(await close(1)).toBe('period_order');
    for (let i = 0; i < 12; i++) expect(await close(i)).toBe('ok');
    expect((await lastYear())?.closed).toBe(true);
    expect(await company.try('post', 'journals', journal([[a.cash, '1', '0'], [a.sales, '0', '1']]))).toBe('period_closed');

    const newYear = `${YEAR}-04-01`;
    expect(await company.balances(newYear, today)).toEqual({ Cash: '700.00', 'Retained earnings': '-700.00' });
    // Last year's own report still shows its income and expenses.
    expect(await company.balances(START, `${YEAR}-03-31`)).toEqual({ Cash: '700.00', Sales: '-900.00', Rent: '200.00' });

    const march = (await lastYear())?.periods[11];
    const reopen = (reason: string | null) =>
      company.try('put', `periods/${march?.id}`, { status: 'open', reason, rowVersion: march?.rowVersion });
    expect(await reopen(null)).toBe('validation_failed');
    expect(await reopen('Late bill')).toBe('ok');
    expect((await lastYear())?.closed).toBe(false);
    // The report is the same whether or not the year is closed.
    expect(await company.balances(newYear, today)).toEqual({ Cash: '700.00', 'Retained earnings': '-700.00' });
  });

  it('nothing slips into a month while it is being closed', async () => {
    const company = await newBooks();
    const a = await company.accounts();
    const years = await company.get<{ year: number; periods: { id: string; rowVersion: number }[] }[]>('financial-years');
    const april = years.find((y) => y.year === YEAR - 1)?.periods[0];
    const post = () => company.try('post', 'journals', journal([[a.Rent, '1', '0'], [a.cash, '0', '1']], { date: START }));
    const [close, ...posts] = await Promise.all([
      company.try('put', `periods/${april?.id}`, { status: 'closed', reason: null, rowVersion: april?.rowVersion }),
      ...Array.from({ length: 6 }, post),
    ]);
    expect(close).toBe('ok');
    expect(new Set([...posts, 'ok', 'period_closed'])).toEqual(new Set(['ok', 'period_closed']));
    expect(await post()).toBe('period_closed');
  });
});

describe('the database refuses even if the code is wrong', () => {
  let company: Company;
  let a: Record<string, string>;
  beforeAll(async () => {
    company = await newBooks();
    a = await company.accounts();
    await company.send('post', 'journals', journal([[a.Rent, '5', '0'], [a.cash, '0', '5']]));
    await company.send('post', 'opening', { lines: [], bills: [bill(await company.party('Esha'), 'receivable', '100')] });
  });
  const raw = (sql: string, values: unknown[] = []) => asTenant(company.id, company.owner.userId, sql, values);

  it('an unbalanced or empty journal, and late lines', async () => {
    const insert = `WITH j AS (INSERT INTO journal (id, tenant_id, period_id, posting_date, kind, source_type, source_id, created_by)
      SELECT gen_random_uuid(), tenant_id, id, starts_on, 'normal', 'receipt', gen_random_uuid(), created_by
      FROM accounting_period ORDER BY starts_on LIMIT 1 RETURNING id, tenant_id)`;
    await expect(raw(`${insert} SELECT 1 FROM j`)).rejects.toThrow(/does not balance/);
    await expect(raw(`INSERT INTO journal_line (id, tenant_id, journal_id, line_no, account_id, debit, credit)
      SELECT gen_random_uuid(), tenant_id, id, 99, $1, 5, 0 FROM journal LIMIT 1`, [a.Rent])).rejects.toThrow(/more lines/);
  });

  it('changes or deletes in the ledger', async () => {
    for (const table of ['journal', 'journal_line', 'open_item', 'settlement', 'money_voucher']) {
      await expect(raw(`DELETE FROM ${table}`), table).rejects.toThrow(/permission denied/);
      await expect(raw(`UPDATE ${table} SET tenant_id = tenant_id`), table).rejects.toThrow(/permission denied/);
    }
  });

  it('a party account without a party, and over-settling', async () => {
    const post = (lines: Parameters<typeof postJournal>[1]['lines'], settlements: { openItemId: string; amount: Money }[] = []) =>
      withTenant(company.id, { userId: company.owner.userId }, (tx) =>
        postJournal(
          { tx, tenantId: company.id, actor: { userId: company.owner.userId }, permissions: new Set() },
          { date: today, source: { type: 'receipt', id: crypto.randomUUID() }, narration: null, lines, settlements },
        ),
      );
    const one = Money.of('1');
    await expect(post([{ account: 'receivables', debit: one }, { account: 'cash', credit: one }])).rejects.toThrow(/needs a customer/);
    const [item] = await raw('SELECT id, party_id FROM open_item') as { id: string; party_id: string }[];
    await expect(
      post(
        [{ account: 'cash', debit: one }, { account: 'receivables', partyId: item?.party_id ?? '', credit: one }],
        [{ openItemId: item?.id ?? '', amount: Money.of('100.01') }],
      ),
    ).rejects.toThrow(/settles_too_much/);
  });
});

describe('bank statement', () => {
  it('reads a file, matches the obvious, skips lines seen before and accepts a new entry', async () => {
    const company = await newBooks();
    const a = await company.accounts();
    const customer = await company.party('Farhan & Sons');
    for (const amount of ['1500', '700', '700']) {
      await company.send('post', 'vouchers', voucher('receipt', a, { partyId: customer, amount }));
    }
    const d = (monthDay: string) => { const [y, m, dd] = day(monthDay).split('-'); return `${dd}/${m}/${y}`; };
    const head = ['Txn Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'];
    const rows = [
      [d('05-11'), 'UPI FARHAN', '111', '', '1,500.00', '1,500.00'],
      [d('05-11'), 'UPI FARHAN', '112', '', '1,400.00', '2,900.00'],
      [d('05-31'), 'SMS CHARGES', '', '17.70', '', '2,882.30'],
    ];
    const send = async (cells: string[][]) =>
      (await upload(company.owner, company.id, 'items', await makeExcel([['Account statement', 'of ABC'], head, ...cells]), undefined, `bank-statements?accountId=${a.bank}&fileName=may.xlsx`).expect(201)).body as object;
    expect(await send(rows)).toEqual({ added: 3, alreadyThere: 0, matched: 1 });
    expect(await send([...rows, [d('06-01'), 'CASH', '', '', '5.00', '2,887.30']])).toEqual({ added: 1, alreadyThere: 3, matched: 0 });

    type Rec = Record<'statementLines' | 'bookLines', { id: string; amount: string }[]> & { bookBalance: string; expectedBankBalance: string };
    const read = () => company.get<Rec>(`bank-accounts/${a.bank}/reconciliation`);
    let now = await read();
    expect([now.bookBalance, now.expectedBankBalance]).toEqual(['2900.00', '1500.00']);
    const line = (amount: string) => now.statementLines.find((l) => l.amount === amount)?.id;
    const books = now.bookLines.map((l) => l.id);
    expect(await company.try('post', 'bank-matches', { statementLineId: line('1400.00'), journalLineIds: books.slice(0, 1) })).toBe('match_differs');
    await company.send('post', 'bank-matches', { statementLineId: line('1400.00'), journalLineIds: books });
    await company.send('post', 'vouchers', voucher('payment', a, { accountId: a.bank_charges, amount: '17.70', date: day('05-31'), statementLineId: line('-17.70') }));
    now = await read();
    expect(now.bookLines).toEqual([]);
    expect(now.expectedBankBalance).toBe('2882.30');
    expect(await company.try('post', 'bank-matches', { statementLineId: line('5.00'), journalLineIds: books })).toBe('conflict');
  });
});

describe('opening dues from Excel', () => {
  it('checks each row, then posts all bills together', async () => {
    const company = await newBooks();
    await company.party('Ganesh Store');
    const file = await makeExcel([
      ['Party Name', 'Bill No', 'Date', 'Due on', 'Pending amount'],
      ['ganesh store', 'A1', `15/02/${YEAR - 1}`, `15/03/${YEAR - 1}`, '1,250.50'],
      ['Ganesh Store', 'A1', `15/02/${YEAR - 1}`, '', '5'],
      ['Nobody', 'A2', `15/02/${YEAR - 1}`, '', '5'],
      ['Ganesh Store', 'A3', `15/05/${YEAR - 1}`, '', '5'],
    ]);
    const { id, mapping } = (await upload(company.owner, company.id, 'customer_dues', file).expect(201)).body as { id: string; mapping: object };
    const job = await company.send<{ id: string; counts: object }>('put', `imports/${id}/mapping`, { mapping, updateExisting: false });
    expect(job.counts).toMatchObject({ create: 1, error: 3 });
    const { items } = await company.get<{ items: { rowNumber: number; problems: object[] }[] }>(`imports/${job.id}/rows?show=problems`);
    expect(items.map((r) => r.problems)).toEqual([
      [{ column: 'billNumber', problem: 'duplicate' }],
      [{ column: 'partyName', problem: 'unknown' }],
      [{ column: 'billDate', problem: 'invalid' }],
    ]);
    for (const row of items) await company.send('put', `imports/${job.id}/rows/${row.rowNumber}`, { values: {}, skip: true });
    await company.send('post', `imports/${job.id}/confirm`);
    await withTenant(company.id, { userId: company.owner.userId }, (tx) =>
      runImport(tx, company.id, { importId: job.id }, { userId: company.owner.userId }));
    expect(await company.get('dues?side=receivable')).toMatchObject({ rows: [{ name: 'Ganesh Store', total: '1250.50', older: '1250.50' }] });
    expect(await company.get('opening')).toMatchObject({ difference: '-1250.50', canMoveStart: false });
  });
});

it('default accounts of the app and the database are the same list', async () => {
  const { ACCOUNT_ROLES } = await import('../../src/modules/accounting/ledger.ts');
  const { rows } = await ownerDb.query<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname = 'add_default_accounts'`);
  for (const role of ACCOUNT_ROLES) expect(rows[0]?.src).toContain(`('${role}',`);
});
