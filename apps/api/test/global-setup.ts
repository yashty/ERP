import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import pg from 'pg';

export const OWNER_URL =
  process.env.TEST_OWNER_DATABASE_URL ??
  'postgresql://erp_owner:dev-only-owner@localhost:5432/erp_test';

/** A fresh database for each run, built by the real migrations. */
export default async function setup(): Promise<void> {
  const url = new URL(OWNER_URL);
  const name = url.pathname.slice(1);
  if (!name.endsWith('_test')) throw new Error(`Refusing to recreate "${name}": not a test database`);
  url.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  // Limits on tries, counted in the last run, must not stop this one.
  const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15');
  if (!redis.options.db) throw new Error('Refusing to empty Redis database 0: give the tests a database of their own');
  await redis.flushdb();
  await redis.quit();
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, MIGRATION_DATABASE_URL: OWNER_URL },
    stdio: 'pipe',
  });
  for (const [program, file] of [['load-tax-rules', 'fictional-rules'], ['load-payroll-rules', 'fictional-payroll-rules'], ['load-plans', 'fictional-plans']]) {
    execFileSync('npx', ['tsx', `src/${program}.ts`, `test/fixtures/${file}.json`], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, MIGRATION_DATABASE_URL: OWNER_URL },
      stdio: 'pipe',
    });
  }
}
