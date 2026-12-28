import { type AccountState, accountState } from '@erp/shared';
import pg from 'pg';
import { config } from '../kernel/config.ts';
import { AppError, notFound } from '../kernel/errors.ts';
import { logger } from '../kernel/logger.ts';
import type { Kind } from './rule-forms.ts';

/**
 * What the staff console may see and do. It connects as erp_admin, which the database lets read
 * companies, plans, payments and the health of jobs, and nothing of a company's business.
 */
const pool = new pg.Pool({ connectionString: config.ADMIN_DATABASE_URL, max: 4 });
pool.on('error', (error) => logger.error({ err: error }, 'Console database error'));
export const closeStore = () => pool.end();
export const pingStore = () => pool.query('SELECT 1');

export interface Staff {
  id: string;
  name: string;
}
interface Credentials extends Staff {
  password_hash: string;
  secret: string;
  last_step: string;
}
export async function findStaff(email: string): Promise<Credentials | undefined> {
  const sql = 'SELECT id, name, password_hash, secret, last_step FROM platform_staff WHERE email = $1 AND is_active';
  return (await pool.query<Credentials>(sql, [email])).rows[0];
}
/** False when the code was used already, also by a request at the same moment. */
export async function useStep(id: string, step: number): Promise<boolean> {
  const { rowCount } = await pool.query('UPDATE platform_staff SET last_step = $2 WHERE id = $1 AND last_step < $2', [id, step]);
  return rowCount === 1;
}
export async function isActive(id: string): Promise<boolean> {
  return (await pool.query('SELECT 1 FROM platform_staff WHERE id = $1 AND is_active', [id])).rowCount === 1;
}

type Action = 'sign_in' | 'trial_extended' | 'jobs_retried' | 'support_opened' | 'rules_added';
async function log(db: pg.Pool | pg.PoolClient, staff: Staff, action: Action, companyId: string | null, detail = '') {
  await db.query('INSERT INTO staff_action (staff_id, company_id, action, detail) VALUES ($1, $2, $3, $4)', [staff.id, companyId, action, detail]);
}
export const logSignIn = (staff: Staff) => log(pool, staff, 'sign_in', null);

/** One change to one company, in its audit log and in ours. */
async function change<T>(staff: Staff, companyId: string, action: Action, detail: string, work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.request_id', 'console', true)`,
      [companyId, staff.id],
    );
    const result = await work(db);
    await log(db, staff, action, companyId, detail);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

export interface CompanyRow {
  id: string;
  name: string;
  created_at: Date;
  people: number;
  failed: number;
  trial_ends_at: Date;
  paid_until: Date | null;
  plan: string | null;
  users: number | null;
  status: string;
  state: AccountState;
}
const COMPANIES = `
  SELECT t.id, t.name, t.created_at, s.trial_ends_at, s.paid_until, p.name AS plan, s.users, s.status,
    (SELECT count(*)::int FROM membership m WHERE m.tenant_id = t.id AND m.status = 'active') AS people,
    (SELECT count(*)::int FROM outbox_event e WHERE e.tenant_id = t.id AND e.failed_at IS NOT NULL) AS failed
  FROM tenant t JOIN subscription s ON s.tenant_id = t.id LEFT JOIN plan p ON p.code = s.plan_code`;
const withState = (row: CompanyRow): CompanyRow => ({
  ...row,
  state: config.BILLING_PROVIDER === 'none' ? 'off' : accountState({ trialEndsAt: row.trial_ends_at, paidUntil: row.paid_until }, new Date()).state,
});

export async function listCompanies(search: string): Promise<CompanyRow[]> {
  const sql = `${COMPANIES} WHERE position(lower($1) IN lower(t.name)) > 0 ORDER BY failed DESC, t.created_at DESC LIMIT 200`;
  return (await pool.query<CompanyRow>(sql, [search])).rows.map(withState);
}

export async function getCompany(id: string) {
  const company = (await pool.query<CompanyRow>(`${COMPANIES} WHERE t.id = $1`, [id])).rows[0];
  if (!company) throw notFound();
  const jobs = await pool.query<{ type: string; count: number; since: Date }>(
    'SELECT type, count(*)::int AS count, min(failed_at) AS since FROM outbox_event WHERE tenant_id = $1 AND failed_at IS NOT NULL GROUP BY type ORDER BY type',
    [id],
  );
  const payments = await pool.query<{ payment_id: string; amount: string | null; occurred_at: Date }>(
    'SELECT payment_id, amount, occurred_at FROM billing_event WHERE tenant_id = $1 AND payment_id IS NOT NULL ORDER BY occurred_at DESC LIMIT 12',
    [id],
  );
  const access = await pool.query<{ id: string; reason: string; expires_at: Date }>(
    'SELECT id, reason, expires_at FROM support_access WHERE tenant_id = $1 AND withdrawn_at IS NULL AND expires_at > now() ORDER BY expires_at',
    [id],
  );
  const actions = await listActions(id);
  return { company: withState(company), jobs: jobs.rows, payments: payments.rows, access: access.rows, actions };
}

export async function listActions(companyId: string | null) {
  const sql = `SELECT a.action, a.detail, a.created_at, s.name AS staff, t.name AS company
    FROM staff_action a JOIN platform_staff s ON s.id = a.staff_id LEFT JOIN tenant t ON t.id = a.company_id
    WHERE $1::uuid IS NULL OR a.company_id = $1 ORDER BY a.id DESC LIMIT 100`;
  return (await pool.query<{ action: Action; detail: string; created_at: Date; staff: string; company: string | null }>(sql, [companyId])).rows;
}

export const extendTrial = (staff: Staff, companyId: string, days: number, reason: string) =>
  change(staff, companyId, 'trial_extended', `${days} days: ${reason}`, async (db) => {
    const { rowCount } = await db.query(
      `UPDATE subscription SET trial_ends_at = greatest(trial_ends_at, now()) + make_interval(days => $2), row_version = row_version + 1
       WHERE tenant_id = $1`,
      [companyId, days],
    );
    if (rowCount !== 1) throw notFound();
  });

/** Jobs that failed for good get a fresh set of attempts. */
export const retryJobs = (staff: Staff, companyId: string) =>
  change(staff, companyId, 'jobs_retried', '', async (db) => {
    await db.query('UPDATE outbox_event SET failed_at = NULL, published_at = NULL WHERE tenant_id = $1 AND failed_at IS NOT NULL', [companyId]);
  });

export const openSupport = (staff: Staff, companyId: string, accessId: string) =>
  change(staff, companyId, 'support_opened', '', async (db) => {
    const { rowCount } = await db.query(
      'SELECT 1 FROM support_access WHERE tenant_id = $1 AND id = $2 AND withdrawn_at IS NULL AND expires_at > now()',
      [companyId, accessId],
    );
    if (rowCount !== 1) throw new AppError('forbidden', 'The company does not allow this now');
  });

// Rules for all companies -------------------------------------------------------------------

const TABLES = { tax: 'tax_rule_set', payroll: 'payroll_rule_set' } as const;
export interface RuleRow {
  code: string;
  effective_from: string;
  is_fictional: boolean;
  rules: unknown;
  loaded_at: Date;
}
/** Newest first. */
export async function listRules(kind: Kind): Promise<RuleRow[]> {
  const sql = `SELECT code, effective_from::text, is_fictional, rules, loaded_at FROM ${TABLES[kind]} ORDER BY effective_from DESC`;
  return (await pool.query<RuleRow>(sql)).rows;
}

/** Adds a set for every company. There is no way to change or remove one. */
export async function addRules(staff: Staff, kind: Kind, rules: { code: string; effectiveFrom: string; fictional: boolean }): Promise<void> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(`INSERT INTO ${TABLES[kind]} (code, effective_from, is_fictional, rules) VALUES ($1, $2, $3, $4)`, [
      rules.code,
      rules.effectiveFrom,
      rules.fictional,
      rules,
    ]);
    await log(db, staff, 'rules_added', null, `${kind} ${rules.code}, in force from ${rules.effectiveFrom}`);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    if ((error as { code?: string }).code === '23505') throw new AppError('conflict', 'A set with this code or this first day is there already.');
    throw error;
  } finally {
    db.release();
  }
}
