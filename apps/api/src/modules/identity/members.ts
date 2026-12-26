import { type Permission, PERMISSIONS, type RoleCode } from '@erp/shared';
import type { Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';

const KNOWN = new Set<string>(PERMISSIONS);

/** The caller's permissions in the current company, or null if they are not a member. */
export async function loadPermissions(
  tx: Tx,
  userId: string,
): Promise<ReadonlySet<Permission> | null> {
  // `own_memberships` also shows this person's other companies, so filter by tenant.
  const rows = await tx.$queryRaw<{ permissions: string[] | null }[]>`
    SELECT r.permissions
    FROM membership m
    LEFT JOIN membership_role mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
    LEFT JOIN role r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
    WHERE m.tenant_id = app_tenant_id() AND m.user_id = ${userId}::uuid AND m.status = 'active'`;
  if (rows.length === 0) return null;
  return new Set(
    rows.flatMap((row) => row.permissions ?? []).filter((p): p is Permission => KNOWN.has(p)),
  );
}

export async function listMembers(tx: Tx, tenantId: string, viewerId: string) {
  const rows = await tx.membership.findMany({
    where: { tenantId, status: 'active' },
    include: { user: true, roles: { include: { role: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.user.name,
    email: row.user.email,
    roles: row.roles.map((r) => r.role.code as RoleCode).sort(),
    isYou: row.userId === viewerId,
  }));
}

/** Membership changes in one company take turns, so two owners cannot remove each other. */
async function lockMembers(tx: Tx, tenantId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM tenant WHERE id = ${tenantId}::uuid FOR UPDATE`;
}

async function assertOwnerLeft(tx: Tx, tenantId: string): Promise<void> {
  const owners = await tx.membershipRole.count({
    where: { tenantId, role: { code: 'owner' }, membership: { status: 'active' } },
  });
  if (owners === 0) throw new AppError('last_owner', 'A company needs at least one owner');
}

export async function assignRoles(
  tx: Tx,
  tenantId: string,
  membershipId: string,
  codes: readonly RoleCode[],
): Promise<void> {
  const wanted = await tx.role.findMany({ where: { tenantId, code: { in: [...codes] } } });
  if (wanted.length !== codes.length) throw notFound();
  const wantedIds = wanted.map((role) => role.id);
  // Change only what differs, so the audit log shows only real changes.
  await tx.membershipRole.deleteMany({
    where: { tenantId, membershipId, roleId: { notIn: wantedIds } },
  });
  await tx.membershipRole.createMany({
    data: wantedIds.map((roleId) => ({ tenantId, membershipId, roleId })),
    skipDuplicates: true,
  });
}

async function findActive(tx: Tx, tenantId: string, id: string) {
  const member = await tx.membership.findFirst({ where: { tenantId, id, status: 'active' } });
  if (!member) throw notFound();
  return member;
}

export async function changeRoles(
  tx: Tx,
  tenantId: string,
  membershipId: string,
  codes: readonly RoleCode[],
): Promise<void> {
  await lockMembers(tx, tenantId);
  await findActive(tx, tenantId, membershipId);
  await assignRoles(tx, tenantId, membershipId, codes);
  await assertOwnerLeft(tx, tenantId);
}

export async function removeMember(tx: Tx, tenantId: string, membershipId: string): Promise<void> {
  await lockMembers(tx, tenantId);
  await findActive(tx, tenantId, membershipId);
  await tx.membershipRole.deleteMany({ where: { tenantId, membershipId } });
  await tx.membership.update({
    where: { tenantId_id: { tenantId, id: membershipId } },
    data: { status: 'removed' },
  });
  await assertOwnerLeft(tx, tenantId);
}
