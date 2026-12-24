import { randomUUID } from 'node:crypto';
import { todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { routes } from '../../src/app.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { issueNumber } from '../../src/kernel/numbering.ts';
import { runImport } from '../../src/modules/masters/index.ts';
import { addMember, asTenant, Company, errorCode, Person } from '../helpers.ts';
import { asBuffer, makeExcel, readSheetOrEmpty, upload } from '../excel-helpers.ts';

let alice: Person;
let bob: Person;
let companyA: string;
let companyB: string;
let excel: Buffer;
/** Ids that belong to company B, by path parameter. */
let idsOfB: Record<string, string>;

const first = <T>(rows: T[]): T => {
  const row = rows[0];
  if (row === undefined) throw new Error('Expected a row');
  return row;
};

const NIL = '00000000-0000-0000-0000-000000000000';
const PLACE = { line1: null, city: null, stateCode: null, pincode: null };
const ITEM = {
  name: 'Taken over', sku: null, barcode: null, kind: 'stocked', hsnCode: null, groupId: null, unitId: NIL,
  packs: [], mrp: null, salePrice: null, trackBatch: false, trackExpiry: false, isActive: true,
};
const PARTY = {
  name: 'Taken over', isCustomer: true, isSupplier: false, gstTreatment: 'unregistered', gstin: null,
  contactName: null, phone: null, email: null, priceListId: null, addresses: [], isActive: true,
};
const WAREHOUSE = { name: 'Taken over', ...PLACE, isDefault: false, isActive: true };
const UNIT = { code: 'EVIL', name: 'Evil', decimals: 0, isActive: true };
const DETAILS = { legalName: 'Taken over', gstScheme: null, gstin: null, phone: null, email: null, ...PLACE, line2: null };
const C = '/companies/{companyId}';
const TODAY = todayInIndia();
const DATES = `from=${TODAY.slice(0, 8)}01&to=${TODAY}`;
const SETTLE = [{ openItemId: NIL, amount: '1' }];
/** Query values for the endpoints that need them. */
const QUERIES: Record<string, string> = {
  [`get ${C}/parties`]: '?kind=customer&status=all',
  [`get ${C}/parties/export`]: '?kind=customer&status=all',
  [`get ${C}/search`]: '?q=secret',
  [`get ${C}/imports/template`]: '?kind=items',
  [`post ${C}/imports`]: '?kind=items&fileName=a.xlsx',
  [`get ${C}/journals`]: `?${DATES}`,
  [`get ${C}/ledger`]: `?${DATES}&partyId=${NIL}`,
  [`get ${C}/ledger/export`]: `?${DATES}&partyId=${NIL}`,
  [`get ${C}/trial-balance`]: `?${DATES}`,
  [`get ${C}/trial-balance/export`]: `?${DATES}`,
  [`get ${C}/dues`]: '?side=receivable',
  [`get ${C}/dues/export`]: '?side=receivable',
  [`get ${C}/vouchers`]: '?kind=receipt',
};

const UPLOADS: Record<string, string | undefined> = {
  [`post ${C}/bank-statements`]: `bank-statements?accountId=${NIL}&fileName=a.xlsx`,
};

/** Valid bodies, so a request fails because of isolation and not validation. */
const BODIES: Record<string, object> = {
  'put /companies/{companyId}': { name: 'Taken over', rowVersion: 1 },
  'put /companies/{companyId}/members/{memberId}': { roles: ['sales'] },
  'post /companies/{companyId}/invitations': { email: 'x@example.test', roles: ['owner'] },
  'post /companies/{companyId}/number-series': {
    documentType: 'journal',
    prefix: 'EVIL',
    padWidth: 4,
    isDefault: false,
  },
  'put /companies/{companyId}/number-series/{seriesId}': {
    prefix: 'EVIL',
    padWidth: 4,
    isDefault: true,
    isActive: true,
    rowVersion: 1,
  },
  [`put ${C}/details`]: { ...DETAILS, rowVersion: 1 },
  [`post ${C}/units`]: UNIT,
  [`put ${C}/units/{unitId}`]: { ...UNIT, rowVersion: 1 },
  [`post ${C}/item-groups`]: { name: 'Taken over' },
  [`put ${C}/item-groups/{groupId}`]: { name: 'Taken over', rowVersion: 1 },
  [`post ${C}/warehouses`]: WAREHOUSE,
  [`put ${C}/warehouses/{warehouseId}`]: { ...WAREHOUSE, rowVersion: 1 },
  [`post ${C}/price-lists`]: { name: 'Taken over', isActive: true },
  [`put ${C}/price-lists/{priceListId}`]: { name: 'Taken over', isActive: true, rowVersion: 1 },
  [`put ${C}/price-lists/{priceListId}/prices/{itemId}`]: { price: '1' },
  [`post ${C}/items`]: ITEM,
  [`put ${C}/items/{itemId}`]: { ...ITEM, rowVersion: 1 },
  [`post ${C}/parties`]: PARTY,
  [`put ${C}/parties/{partyId}`]: { ...PARTY, rowVersion: 1 },
  [`put ${C}/imports/{importId}/mapping`]: { mapping: { name: 0, unit: 1 }, updateExisting: true },
  [`put ${C}/imports/{importId}/rows/{rowNumber}`]: { values: { name: 'Taken over' }, skip: false },
  [`post ${C}/accounts`]: { name: 'Taken over', category: 'indirect_expense', moneyKind: null },
  [`put ${C}/accounts/{accountId}`]: { name: 'Taken over', category: 'cash_bank', moneyKind: 'bank', isActive: true, rowVersion: 1 },
  [`post ${C}/journals`]: { date: TODAY, narration: null, lines: [{ accountId: NIL, debit: '1' }, { accountId: NIL, credit: '1' }] },
  [`post ${C}/journals/{journalId}/cancel`]: { date: TODAY, reason: 'Taken over' },
  [`post ${C}/vouchers`]: {
    kind: 'receipt', date: TODAY, moneyAccountId: NIL, partyId: NIL, accountId: null, mode: 'cash', reference: null,
    amount: '1', narration: null,
  },
  [`post ${C}/advances/allocate`]: { date: TODAY, advanceId: NIL, settlements: SETTLE },
  [`post ${C}/write-offs`]: { date: TODAY, partyId: NIL, settlements: SETTLE, reason: 'Taken over' },
  [`put ${C}/opening/start`]: { booksFrom: '2020-04-01', rowVersion: 1 },
  [`post ${C}/opening`]: { lines: [{ accountId: NIL, debit: '1' }], bills: [] },
  [`put ${C}/parties/{partyId}/bank`]: { holderName: 'Taken over', ifsc: 'EVIL0000001', accountNumber: '123456789' },
  [`put ${C}/periods/{periodId}`]: { status: 'soft_closed', reason: null, rowVersion: 1 },
  [`post ${C}/bank-matches`]: { statementLineId: NIL, journalLineIds: [NIL] },
  [`post ${C}/approvals/{approvalId}/decision`]: { decision: 'approve', note: null },
  [`put ${C}/approval-limits`]: { trigger: 'payment_amount', enabled: false, threshold: '1', rowVersion: 0 },
  [`put ${C}/roles`]: { code: 'sales', permissions: ['audit.view'], rowVersion: 1 },
};

const TABLES = [
  'tenant',
  'role',
  'membership',
  'membership_role',
  'invitation',
  'number_series',
  'number_counter',
  'document_number',
  'audit_event',
  'outbox_event',
  'idempotency_key',
  'company_profile',
  'gst_registration',
  'warehouse',
  'unit',
  'item_group',
  'item',
  'item_pack',
  'price_list',
  'price_list_line',
  'party',
  'party_address',
  'import_job',
  'import_row',
  'approval_limit',
  'approval_request',
  'notification',
  'account',
  'account_role',
  'accounting_setting',
  'accounting_period',
  'journal',
  'journal_line',
  'open_item',
  'settlement',
  'money_voucher',
  'party_bank',
  'bank_statement',
  'bank_statement_line',
  'bank_match',
];

async function snapshot(tenantId: string, userId: string): Promise<string> {
  const parts = await Promise.all(
    TABLES.map((table) =>
      asTenant<{ rows: string }>(
        tenantId,
        userId,
        `SELECT coalesce(string_agg(t::text, '|' ORDER BY t::text), '') AS rows FROM ${table} t`,
      ),
    ),
  );
  return JSON.stringify(parts);
}

beforeAll(async () => {
  [alice, bob] = await Promise.all([Person.create(), Person.create()]);
  [companyA, companyB] = await Promise.all([alice.createCompany(), bob.createCompany()]);
  await addMember(bob, companyB, ['accountant']);
  const invited = await bob
    .send('post', `/companies/${companyB}/invitations`, { email: 'c@example.test', roles: ['sales'] })
    .expect(201);
  await withTenant(companyB, { userId: bob.userId }, (tx) =>
    issueNumber(tx, companyB, { type: 'journal', id: randomUUID(), date: TODAY }),
  );
  const made = async (path: string, body: object) =>
    ((await bob.send('post', `/companies/${companyB}/${path}`, body).expect(201)).body as { id: string }).id;
  const units = await asTenant<{ id: string }>(companyB, null, 'SELECT id FROM unit ORDER BY code');
  const unitId = first(units).id;
  const groupId = await made('item-groups', { name: 'Secret group' });
  const itemId = await made('items', {
    ...ITEM, name: 'Secret item', groupId, unitId, packs: [{ unitId: units[1]?.id, quantity: '12' }],
  });
  const priceListId = await made('price-lists', { name: 'Secret prices', isActive: true });
  await bob.send('put', `/companies/${companyB}/price-lists/${priceListId}/prices/${itemId}`, { price: '9' }).expect(200);
  const partyId = await made('parties', {
    ...PARTY, name: 'Secret customer', priceListId, addresses: [{ label: 'Main', ...PLACE, line2: null, city: 'Pune' }],
  });
  await bob
    .send('put', `/companies/${companyB}/details`, { ...DETAILS, gstScheme: 'unregistered', rowVersion: 1 })
    .expect(200);
  excel = await makeExcel([['Name', 'Unit'], ['Secret import', 'PCS']]);
  const importId = ((await upload(bob, companyB, 'items', excel).expect(201)).body as { id: string }).id;
  const b = new Company(companyB, bob);
  const accounts = await b.accounts();
  const receipt = {
    kind: 'receipt', date: TODAY, moneyAccountId: accounts.bank, partyId, accountId: null, mode: 'cash',
    reference: 'Secret', amount: '25', narration: null,
  };
  await b.send('post', 'vouchers', receipt);
  const before = await b.get<{ booksFrom: string }>('opening');
  const billDate = `${Number(before.booksFrom.slice(0, 4)) - 1}-12-01`;
  await b.send('post', 'opening', {
    lines: [], bills: [{ partyId, side: 'receivable', reference: 'Secret bill', date: billDate, dueDate: billDate, amount: '40' }],
  });
  const open = await b.get<{ id: string; side: string }[]>(`parties/${partyId}/open-items`);
  await b.send('post', 'advances/allocate', {
    date: TODAY,
    advanceId: open.find((i) => i.side === 'customer_advance')?.id,
    settlements: [{ openItemId: open.find((i) => i.side === 'receivable')?.id, amount: '5' }],
  });
  await b.send('put', 'approval-limits', { trigger: 'journal_amount', enabled: true, threshold: '1', rowVersion: 0 });
  await addMember(bob, companyB, ['owner']);
  const supplierId = await b.party('Secret supplier', 'supplier');
  // Alone Bob would post this at once, so B has a bank account and a waiting request.
  await b.send('put', 'approval-limits', { trigger: 'supplier_bank', enabled: false, threshold: null, rowVersion: 0 });
  await b.send('put', `parties/${supplierId}/bank`, { holderName: 'Secret', ifsc: 'HDFC0001234', accountNumber: '123456789' });
  const waiting = await b.send<{ approvalId: string }>('post', 'journals', {
    date: TODAY, narration: 'Secret journal',
    lines: [{ accountId: accounts.Rent, debit: '9' }, { accountId: accounts.cash, credit: '9' }],
  });
  await upload(bob, companyB, 'items', await makeExcel([['Date', 'Description', 'Amount'], [TODAY, 'Secret line', '25']]), undefined,
    `bank-statements?accountId=${accounts.bank}&fileName=secret.xlsx`).expect(201);
  const pick = async (sql: string) => first(await asTenant<{ id: string }>(companyB, null, sql)).id;
  idsOfB = {
    accountId: accounts.bank ?? '',
    journalId: await pick(`SELECT id FROM journal WHERE source_type = 'receipt'`),
    approvalId: waiting.approvalId,
    periodId: await pick('SELECT id FROM accounting_period LIMIT 1'),
    statementLineId: await pick('SELECT id FROM bank_statement_line'),
    unitId,
    groupId,
    itemId,
    priceListId,
    partyId,
    importId,
    // Not an id, but the row exists only in B's import.
    rowNumber: '2',
    warehouseId: first(await asTenant<{ id: string }>(companyB, null, 'SELECT id FROM warehouse')).id,
    companyId: companyB,
    invitationId: (invited.body as { id: string }).id,
    memberId: first(
      await asTenant<{ id: string }>(companyB, null, 'SELECT id FROM membership ORDER BY id DESC LIMIT 1'),
    ).id,
    seriesId: first(
      await asTenant<{ id: string }>(companyB, null, `SELECT id FROM number_series WHERE prefix = 'QT'`),
    ).id,
  };
});

const companyRoutes = routes.filter((route) => route.scope === 'company');

describe('every company endpoint keeps companies apart', () => {
  it('the generated list covers real endpoints, each with a body where needed', () => {
    expect(companyRoutes.length).toBeGreaterThanOrEqual(12);
    for (const route of companyRoutes) {
      if (route.body) expect(BODIES, `${route.method} ${route.path}`).toHaveProperty([`${route.method} ${route.path}`]);
    }
  });

  for (const route of companyRoutes) {
    const name = `${route.method} ${route.path}`;
    const call = (path: string) =>
      route.method === 'get'
        ? alice.get(path + (QUERIES[name] ?? ''))
        : route.upload
          ? upload(alice, companyB, 'items', excel, undefined, UPLOADS[name])
          : alice.send(route.method, path, BODIES[name]);
    const fill = (ids: Record<string, string>) =>
      route.path.replaceAll(/\{(\w+)\}/g, (_match, key: string) => {
        const id = ids[key];
        if (!id) throw new Error(`Add an id for {${key}} to this test`);
        return id;
      });

    it(`${name}: another company looks like it does not exist`, async () => {
      const before = await snapshot(companyB, bob.userId);
      const res = await call(fill(idsOfB));
      expect([res.status, errorCode(res)]).toEqual([404, 'not_found']);
      expect(await snapshot(companyB, bob.userId)).toBe(before);
    });

    if (/\{(?!companyId)\w+\}/.test(route.path)) {
      it(`${name}: ids from another company do not work inside your own`, async () => {
        const before = await snapshot(companyB, bob.userId);
        const res = await call(fill({ ...idsOfB, companyId: companyA }));
        expect([res.status, errorCode(res)]).toEqual([404, 'not_found']);
        expect(await snapshot(companyB, bob.userId)).toBe(before);
      });
    }
  }

  it('answers contain nothing from another company', async () => {
    const ownParty = await new Company(companyA, alice).party('Mine');
    for (const route of companyRoutes.filter((r) => r.method === 'get' && !/\{(?!companyId)/.test(r.path))) {
      const query = (QUERIES[`get ${route.path}`] ?? '').replace(NIL, ownParty);
      const path = route.path.replace('{companyId}', companyA) + query;
      const res = await alice.get(path).buffer(true).expect(200);
      if (route.download) continue; // Files are opened in the next test.
      const ids = Object.entries(idsOfB).filter(([name]) => name !== 'rowNumber');
      for (const [, id] of ids) expect(JSON.stringify(res.body)).not.toContain(id);
      expect(JSON.stringify(res.body)).not.toContain('Secret');
    }
    const session = await alice.get('/session').expect(200);
    expect(JSON.stringify(session.body)).not.toContain(companyB);
  });
});

describe('links and files', () => {
  it('exports hold only your own company', async () => {
    const download = async (who: Person, company: string, path: string) => {
      const res = await who.get(`/companies/${company}/${path}`).buffer(true).parse(asBuffer).expect(200);
      return JSON.stringify((await readSheetOrEmpty(res.body as Buffer)).rows);
    };
    for (const path of [
      'items/export?status=all',
      'parties/export?kind=customer&status=all',
      'dues/export?side=receivable',
    ]) {
      expect(await download(bob, companyB, path)).toContain('Secret');
      expect(await download(alice, companyA, path)).not.toContain('Secret');
    }
  });

  it('refuses to link a record to something in another company', async () => {
    const own = first(await asTenant<{ id: string }>(companyA, null, 'SELECT id FROM unit')).id;
    const { unitId, groupId, priceListId } = idsOfB;
    for (const [path, body] of [
      ['items', { ...ITEM, unitId }],
      ['items', { ...ITEM, unitId: own, groupId }],
      ['items', { ...ITEM, unitId: own, packs: [{ unitId, quantity: '2' }] }],
      ['parties', { ...PARTY, priceListId }],
    ] as const) {
      const res = await alice.send('post', `/companies/${companyA}/${path}`, body);
      expect([path, res.status, errorCode(res)]).toEqual([path, 400, 'validation_failed']);
    }
  });

  it('an import job named with another company cannot reach its rows', async () => {
    await expect(
      withTenant(companyA, { userId: alice.userId }, (tx) =>
        runImport(tx, companyA, { importId: idsOfB.importId ?? '' }, { userId: alice.userId }),
      ),
    ).rejects.toThrow(/not found/i);
  });
});

describe('the database refuses even if the code is wrong', () => {
  it('shows nothing when no company is set', async () => {
    for (const table of TABLES) {
      expect(await asTenant(null, null, `SELECT 1 FROM ${table}`), table).toEqual([]);
    }
    expect(await asTenant(null, null, 'SELECT 1 FROM app_user')).toEqual([]);
    expect(await asTenant(null, null, 'SELECT 1 FROM user_credential')).toEqual([]);
  });

  it('shows no rows of another company, even when asked by id', async () => {
    for (const table of TABLES) {
      const column = table === 'tenant' ? 'id' : 'tenant_id';
      expect(
        await asTenant(companyA, alice.userId, `SELECT 1 FROM ${table} WHERE ${column} = $1`, [companyB]),
        table,
      ).toEqual([]);
      expect(
        await asTenant(companyB, bob.userId, `SELECT 1 FROM ${table} WHERE ${column} = $1`, [companyB]),
        `${table} should have rows, or this test proves nothing`,
      ).not.toEqual([]);
    }
  });

  it('shows colleagues by name, but never their password hash', async () => {
    const colleagues = await asTenant(companyB, bob.userId, 'SELECT 1 FROM app_user');
    expect(colleagues).toHaveLength(3);
    const credentials = await asTenant<{ user_id: string }>(
      companyB,
      bob.userId,
      'SELECT user_id FROM user_credential',
    );
    expect(credentials).toEqual([{ user_id: bob.userId }]);
  });

  it('refuses to insert into, or move rows to, another company', async () => {
    await expect(
      asTenant(
        companyA,
        alice.userId,
        `INSERT INTO number_series (id, tenant_id, document_type, prefix, pad_width, is_default, created_by)
         VALUES (gen_random_uuid(), $1, 'journal', 'EVIL', 4, false, $2)`,
        [companyB, alice.userId],
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asTenant(companyA, alice.userId, `UPDATE number_series SET tenant_id = $1 WHERE prefix = 'QT'`, [companyB]),
    ).rejects.toThrow(/row-level security/);
  });

  it('refuses links to rows of another company', async () => {
    const membership = first(
      await asTenant<{ id: string }>(
        companyA,
        null,
        'SELECT id FROM membership WHERE tenant_id = app_tenant_id()',
      ),
    );
    const role = first(await asTenant<{ id: string }>(companyB, null, `SELECT id FROM role WHERE code = 'owner'`));
    await expect(
      asTenant(companyA, alice.userId, 'INSERT INTO membership_role VALUES ($1, $2, $3)', [
        companyA,
        membership.id,
        role.id,
      ]),
    ).rejects.toThrow(/foreign key/);
  });

  it('forgets the company when the transaction ends', async () => {
    await withTenant(companyA, { userId: alice.userId }, async (tx) => {
      expect(await tx.role.count()).toBeGreaterThan(0);
    });
    const leaked = await Promise.all(
      Array.from({ length: 10 }, () =>
        asTenant<{ t: string | null }>(null, null, 'SELECT app_tenant_id()::text AS t'),
      ),
    );
    expect(leaked.flat().every((row) => row.t === null)).toBe(true);
  });
});
