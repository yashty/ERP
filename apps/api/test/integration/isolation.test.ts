import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { routes } from '../../src/app.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { issueNumber } from '../../src/kernel/numbering.ts';
import { addMember, asTenant, errorCode, Person } from '../helpers.ts';

let alice: Person;
let bob: Person;
let companyA: string;
let companyB: string;
/** Ids that belong to company B, by path parameter. */
let idsOfB: Record<string, string>;

const first = <T>(rows: T[]): T => {
  const row = rows[0];
  if (row === undefined) throw new Error('Expected a row');
  return row;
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
    issueNumber(tx, companyB, { type: 'journal', id: randomUUID(), date: '2026-12-24' }),
  );
  idsOfB = {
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
      route.method === 'get' ? alice.get(path) : alice.send(route.method, path, BODIES[name]);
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
    for (const route of companyRoutes.filter((r) => r.method === 'get')) {
      const res = await alice.get(route.path.replace('{companyId}', companyA)).expect(200);
      for (const id of Object.values(idsOfB)) expect(JSON.stringify(res.body)).not.toContain(id);
    }
    const session = await alice.get('/session').expect(200);
    expect(JSON.stringify(session.body)).not.toContain(companyB);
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
    expect(colleagues).toHaveLength(2);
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
