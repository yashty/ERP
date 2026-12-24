import { type Permission, PERMISSIONS, type Role, type RoleCode, withNeededPermissions } from '@erp/shared';
import type { Tx } from '../../kernel/db.ts';
import { AppError } from '../../kernel/errors.ts';

const known = new Set<string>(PERMISSIONS);

export async function listRoles(tx: Tx, tenantId: string): Promise<Role[]> {
  const rows = await tx.role.findMany({ where: { tenantId } });
  return rows.map((row) => ({
    code: row.code as RoleCode,
    permissions: row.permissions.filter((p): p is Permission => known.has(p)),
    rowVersion: row.rowVersion,
  }));
}

/** The owner role always has every right, or a company could lock itself out. */
export async function updateRole(tx: Tx, tenantId: string, input: Role): Promise<Role[]> {
  if (input.code === 'owner' || input.permissions.includes('users.manage')) {
    throw new AppError('forbidden', 'Only owners can manage users');
  }
  const { count } = await tx.role.updateMany({
    where: { tenantId, code: input.code, rowVersion: input.rowVersion },
    data: { permissions: withNeededPermissions(input.permissions), rowVersion: { increment: 1 } },
  });
  if (count === 0) throw new AppError('stale_version', 'Someone else changed this. Reload first.');
  return listRoles(tx, tenantId);
}
