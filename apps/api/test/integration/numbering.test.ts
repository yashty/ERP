import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/kernel/db.ts';
import { issueNumber } from '../../src/kernel/numbering.ts';
import { asTenant, errorCode, Person } from '../helpers.ts';

let owner: Person;
let company: string;

beforeEach(async () => {
  owner = await Person.create();
  company = await owner.createCompany();
});

const issue = (date = '2026-12-24', fail = false, tenant = company, actor = owner) =>
  withTenant(tenant, { userId: actor.userId }, async (tx) => {
    const issued = await issueNumber(tx, tenant, { type: 'sales_invoice', id: randomUUID(), date });
    if (fail) throw new Error('posting failed');
    return issued.formatted;
  });

const numbersIn = async (year: number) =>
  (
    await asTenant<{ number: string }>(
      company,
      null,
      'SELECT number FROM document_number WHERE financial_year = $1 ORDER BY number',
      [year],
    )
  ).map((row) => Number(row.number));

const upTo = (n: number) => Array.from({ length: n }, (_v, i) => i + 1);

describe('document numbers', () => {
  it('starts at 1 in each financial year', async () => {
    expect(await issue('2027-03-31')).toBe('INV/26-27/00001');
    expect(await issue('2027-03-31')).toBe('INV/26-27/00002');
    expect(await issue('2027-04-01')).toBe('INV/27-28/00001');
    // The new year does not stop late entries in the old one.
    expect(await issue('2027-03-31')).toBe('INV/26-27/00003');
  });

  it('has no gaps or repeats when 100 postings run together and a third fail', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 100 }, (_v, i) => issue('2026-12-24', i % 3 === 0)),
    );
    const good = results.filter((r) => r.status === 'fulfilled');
    expect(good).toHaveLength(66);
    expect(new Set(good.map((r) => r.value)).size).toBe(66);
    expect(await numbersIn(2026)).toEqual(upTo(66));
  });

  it('keeps separate companies on separate counters', async () => {
    const other = await Person.create();
    const otherCompany = await other.createCompany();
    await Promise.all([
      ...upTo(10).map(() => issue()),
      ...upTo(10).map(() => issue('2026-12-24', false, otherCompany, other)),
    ]);
    expect(await numbersIn(2026)).toEqual(upTo(10));
    expect(await issue('2026-12-24', false, otherCompany, other)).toBe('INV/26-27/00011');
  });

  it('refuses an earlier date than the last one, and uses no number', async () => {
    await issue('2026-12-24');
    await expect(issue('2026-12-23')).rejects.toMatchObject({ code: 'number_date_order' });
    expect(await issue('2026-12-24')).toBe('INV/26-27/00002');
  });

  it('gives a document only one number', async () => {
    const id = randomUUID();
    const post = () =>
      withTenant(company, { userId: owner.userId }, (tx) =>
        issueNumber(tx, company, { type: 'payment', id, date: '2026-12-24' }),
      );
    await post();
    await expect(post()).rejects.toThrow();
  });
});

describe('number series settings', () => {
  const path = () => `/companies/${company}/number-series`;
  interface Series {
    id: string;
    documentType: string;
    prefix: string;
    isDefault: boolean;
    inUse: boolean;
    nextNumber: string;
    rowVersion: number;
  }
  const invoiceSeries = async () =>
    ((await owner.get(path()).expect(200)).body as Series[]).filter(
      (s) => s.documentType === 'sales_invoice',
    );

  it('swaps the default, and always keeps one', async () => {
    await owner
      .send('post', path(), { documentType: 'sales_invoice', prefix: 'b2b', padWidth: 4, isDefault: true })
      .expect(201);
    const series = await invoiceSeries();
    expect(series.filter((s) => s.isDefault).map((s) => s.prefix)).toEqual(['B2B']);
    const b2b = series.find((s) => s.prefix === 'B2B');
    const res = await owner.send('put', `${path()}/${b2b?.id}`, {
      prefix: 'B2B',
      padWidth: 4,
      isDefault: false,
      isActive: true,
      rowVersion: b2b?.rowVersion,
    });
    expect(errorCode(res)).toBe('series_needs_default');
  });

  it('fixes the format once a number is issued, in the API and the database', async () => {
    await issue();
    const [series] = await invoiceSeries();
    expect(series).toMatchObject({ inUse: true });
    const res = await owner.send('put', `${path()}/${series?.id}`, {
      prefix: 'NEW',
      padWidth: 5,
      isDefault: true,
      isActive: true,
      rowVersion: series?.rowVersion,
    });
    expect(errorCode(res)).toBe('series_in_use');
    await expect(
      asTenant(company, owner.userId, `UPDATE number_series SET prefix = 'NEW' WHERE id = $1`, [series?.id]),
    ).rejects.toThrow(/cannot change format/);
  });

  it('refuses a prefix in use, a number over 16 characters, and a stale edit', async () => {
    const add = (prefix: string, padWidth: number) =>
      owner.send('post', path(), { documentType: 'sales_invoice', prefix, padWidth, isDefault: false });
    expect(errorCode(await add('PO', 4))).toBe('series_prefix_taken');
    expect(errorCode(await add('INVOICE', 5))).toBe('validation_failed');
    const [series] = await invoiceSeries();
    const res = await owner.send('put', `${path()}/${series?.id}`, {
      prefix: 'NEW',
      padWidth: 5,
      isDefault: true,
      isActive: true,
      rowVersion: 99,
    });
    expect(errorCode(res)).toBe('stale_version');
  });
});
