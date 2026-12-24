import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/**
 * The old program still runs while a new version is rolled out, and again after a rollback. So a migration
 * must not take away what the old one uses. Do it in two releases: first stop using it, later remove it.
 * Everything before this date was written before there were customers.
 */
const SINCE = '20270101000000';
const DESTRUCTIVE = [
  /\bDROP\s+(TABLE|COLUMN|TYPE|FUNCTION|VIEW)\b/i,
  /\bRENAME\s+(TO|COLUMN|CONSTRAINT)\b/i,
  /\bALTER\s+COLUMN\s+\w+\s+(TYPE|SET\s+DATA\s+TYPE|SET\s+NOT\s+NULL|DROP\s+DEFAULT)\b/i,
  /\bREVOKE\b(?!\s+ALL\s+ON\s+FUNCTION)/i,
  /\bTRUNCATE\b/i,
];
/** Removals that a second release makes on purpose: "<migration>": why no running version needs it. */
const ALLOWED: Record<string, string> = {};

const dir = new URL('../../prisma/migrations/', import.meta.url);
const withoutComments = (sql: string) => sql.replaceAll(/--.*$/gm, '');
/** A new column that must be filled breaks the old program's inserts. */
const needsValue = (sql: string) =>
  [...sql.matchAll(/ADD\s+COLUMN\s+[^,;]*/gi)].some(([column]) => /NOT\s+NULL/i.test(column) && !/DEFAULT|GENERATED/i.test(column));

it('new migrations keep the previous release working', () => {
  const names = readdirSync(dir).filter((name) => /^\d{14}_/.test(name) && name >= SINCE);
  expect(names.length).toBeGreaterThan(0);
  const wrong = names.filter((name) => {
    const sql = withoutComments(readFileSync(new URL(`${name}/migration.sql`, dir), 'utf8'));
    return !(name in ALLOWED) && (needsValue(sql) || DESTRUCTIVE.some((pattern) => pattern.test(sql)));
  });
  expect(wrong).toEqual([]);
});

it('the check finds what it should', () => {
  const bad = ['ALTER TABLE a DROP COLUMN b', 'ALTER TABLE a RENAME TO b', 'ALTER TABLE a ALTER COLUMN b SET NOT NULL', 'REVOKE UPDATE ON a FROM erp_app'];
  for (const sql of bad) expect(DESTRUCTIVE.some((pattern) => pattern.test(sql))).toBe(true);
  expect(needsValue('ALTER TABLE a ADD COLUMN b text NOT NULL')).toBe(true);
  expect(needsValue("ALTER TABLE a ADD COLUMN b text NOT NULL DEFAULT ''")).toBe(false);
});
