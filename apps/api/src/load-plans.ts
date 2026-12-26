import { readFile } from 'node:fs/promises';
import { planFileSchema } from '@erp/shared';
import pg from 'pg';

/**
 * Loads plans and prices. Run by an operator with the owner's database address:
 * npm run plans:load -- plans.json
 */
const [, , path] = process.argv;
const url =
  process.env.MIGRATION_DATABASE_URL ??
  (process.env.NODE_ENV === 'production' ? undefined : 'postgresql://erp_owner:dev-only-owner@localhost:5432/erp');
if (!path || !url) throw new Error('Usage: MIGRATION_DATABASE_URL=... npm run plans:load -- plans.json');

const parsed = planFileSchema.safeParse(JSON.parse(await readFile(path, 'utf8')));
if (!parsed.success) {
  throw new Error(`This file is not right:\n${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n')}`);
}
if (parsed.data.fictional && process.env.NODE_ENV === 'production') {
  throw new Error('These plans are made up for testing. They cannot be loaded in production.');
}

const db = new pg.Client({ connectionString: url });
await db.connect();
try {
  await db.query('BEGIN');
  for (const plan of parsed.data.plans) {
    const old = (
      await db.query<{ price: string; id: string }>('SELECT price_per_user::text AS price, razorpay_plan_id AS id FROM plan WHERE code = $1', [plan.code])
    ).rows[0];
    // People agreed to a price. A new price is a new plan, at Razorpay too.
    if (old && (old.price !== plan.pricePerUser || old.id !== plan.razorpayPlanId)) {
      throw new Error(`${plan.code} is loaded with another price. Give the new price a new code, and set isActive to false here.`);
    }
    await db.query(
      `INSERT INTO plan (code, name, name_hi, price_per_user, min_users, max_users, features, razorpay_plan_id, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (code) DO UPDATE SET name = excluded.name, name_hi = excluded.name_hi, min_users = excluded.min_users,
         max_users = excluded.max_users, features = excluded.features, is_active = excluded.is_active, loaded_at = now()`,
      [plan.code, plan.name, plan.nameHi, plan.pricePerUser, plan.minUsers, plan.maxUsers, plan.features, plan.razorpayPlanId, plan.isActive],
    );
    console.log(`Loaded ${plan.code}`);
  }
  await db.query('COMMIT');
} finally {
  await db.end();
}
