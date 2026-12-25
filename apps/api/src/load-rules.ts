import { readFile } from 'node:fs/promises';
import pg from 'pg';
import type { z } from 'zod';

/** Loads a file of confirmed rules, for all companies. Run by an operator with the owner's database address. */
export async function loadRules<T extends { code: string; fictional: boolean; effectiveFrom: string }>(
  command: string,
  table: 'tax_rule_set' | 'payroll_rule_set',
  schema: z.ZodType<T>,
): Promise<void> {
  const [, , path] = process.argv;
  const url =
    process.env.MIGRATION_DATABASE_URL ??
    (process.env.NODE_ENV === 'production' ? undefined : 'postgresql://erp_owner:dev-only-owner@localhost:5432/erp');
  if (!path || !url) throw new Error(`Usage: MIGRATION_DATABASE_URL=... npm run ${command} -- rules.json`);

  const parsed = schema.safeParse(JSON.parse(await readFile(path, 'utf8')));
  if (!parsed.success) {
    throw new Error(`This file is not right:\n${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n')}`);
  }
  const rules = parsed.data;
  if (rules.fictional && process.env.NODE_ENV === 'production') {
    throw new Error('These rules are made up for testing. They cannot be loaded in production.');
  }

  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    const old = (await db.query<{ rules: unknown }>(`SELECT rules FROM ${table} WHERE code = $1`, [rules.code])).rows[0];
    if (old) {
      // Documents point to their rules by code, so a loaded file never changes.
      if (JSON.stringify(schema.parse(old.rules)) !== JSON.stringify(rules)) {
        throw new Error(`${rules.code} is loaded already with other content. Use a new code and date.`);
      }
      console.log(`${rules.code} was loaded before`);
    } else {
      await db.query(`INSERT INTO ${table} (code, effective_from, is_fictional, rules) VALUES ($1, $2, $3, $4)`, [
        rules.code,
        rules.effectiveFrom,
        rules.fictional,
        rules,
      ]);
      console.log(`Loaded ${rules.code}, in force from ${rules.effectiveFrom}${rules.fictional ? '. MADE UP: for testing only' : ''}`);
    }
  } finally {
    await db.end();
  }
}
