import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { encryptField } from './kernel/crypto.ts';
import { hashPassword } from './kernel/password.ts';
import { newSecret, setupLink } from './kernel/totp.ts';

/**
 * People who may use the staff console. Run by an operator with the owner's database address and DATA_KEY:
 * npm run operator -- add asha@example.com "Asha Kumar"   a new person, or a new password and phone
 * npm run operator -- off asha@example.com                 out at once
 */
const [, , command, rawEmail, name] = process.argv;
const url =
  process.env.MIGRATION_DATABASE_URL ??
  (process.env.NODE_ENV === 'production' ? undefined : 'postgresql://erp_owner:dev-only-owner@localhost:5432/erp');
const email = rawEmail?.trim().toLowerCase();
if (!url || !email?.includes('@') || !(command === 'off' || (command === 'add' && name))) {
  throw new Error('Usage: MIGRATION_DATABASE_URL=... npm run operator -- add <email> "<name>" | off <email>');
}
const db = new pg.Client({ connectionString: url });
await db.connect();
try {
  const old = (await db.query<{ id: string }>('SELECT id FROM platform_staff WHERE email = $1', [email])).rows[0];
  if (command === 'off') {
    if (!old) throw new Error(`Nobody has the email ${email}`);
    await db.query('UPDATE platform_staff SET is_active = false WHERE id = $1', [old.id]);
    console.log(`${email} can no longer sign in`);
  } else {
    // Made here, so it is never a weak one or one used elsewhere.
    const password = randomBytes(15).toString('base64url');
    const secret = newSecret();
    const id = old?.id ?? randomUUID();
    await db.query(
      `INSERT INTO platform_staff (id, email, name, password_hash, secret) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, password_hash = excluded.password_hash,
         secret = excluded.secret, last_step = 0, is_active = true`,
      [id, email, name, await hashPassword(password), encryptField(secret, id)],
    );
    console.log(`Give these to ${email} safely. They are not shown again.`);
    console.log(`Password: ${password}`);
    console.log(`For the authenticator app: ${secret}`);
    console.log(setupLink(secret, email, 'ERP staff'));
  }
} finally {
  await db.end();
}
