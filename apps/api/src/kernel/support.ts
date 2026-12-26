import { createHash, randomBytes } from 'node:crypto';
import { type Permission, PERMISSIONS } from '@erp/shared';
import { z } from 'zod';
import type { Tx } from './db.ts';
import { AppError } from './errors.ts';
import { redis } from './redis.ts';
import type { SessionData } from './session.ts';

/**
 * Support employees look at a company only while its owner allows it, and only look: no change, no
 * file. The staff console gives them a pass that works once, for a minute, which the app swaps for a
 * session.
 */
const passSchema = z.object({ staffId: z.uuid(), staffName: z.string(), tenantId: z.uuid(), accessId: z.uuid() });
type Pass = z.infer<typeof passSchema>;
const keyOf = (pass: string) => `support-pass:${createHash('sha256').update(pass).digest('hex')}`;

export async function createPass(data: Pass): Promise<string> {
  const pass = randomBytes(32).toString('base64url');
  await redis.set(keyOf(pass), JSON.stringify(data), 'EX', 60);
  return pass;
}
export async function usePass(pass: string): Promise<Pass> {
  const raw = await redis.getdel(keyOf(pass));
  if (!raw) throw new AppError('link_invalid', 'This link has expired or was already used');
  return passSchema.parse(JSON.parse(raw));
}

const VIEW: ReadonlySet<Permission> = new Set(
  PERMISSIONS.filter((p) => p.endsWith('.view') && p !== 'supplier_bank.view' && p !== 'payroll.view'),
);

/** Asked again on every request, so withdrawing the permission works at once. */
export async function supportPermissions(
  tx: Tx,
  tenantId: string,
  support: NonNullable<SessionData['support']>,
): Promise<ReadonlySet<Permission> | null> {
  if (support.tenantId !== tenantId) return null;
  return (await activeAccess(tx, tenantId, support.accessId)) ? VIEW : null;
}
export const activeAccess = (tx: Tx, tenantId: string, accessId: string) =>
  tx.supportAccess.findFirst({ where: { tenantId, id: accessId, withdrawnAt: null, expiresAt: { gt: new Date() } } });
