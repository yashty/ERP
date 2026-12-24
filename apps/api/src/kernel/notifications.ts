import type { Notification, NOTIFICATION_TYPES, Permission } from '@erp/shared';
import type { Tx } from './db.ts';

export interface NotificationData {
  documentType?: string;
  name?: string | null;
  amount?: string | null;
}

/** Active members who hold a permission through any of their roles. */
export async function membersWith(tx: Tx, permission: Permission, except?: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ user_id: string }[]>`
    SELECT DISTINCT m.user_id FROM membership m
    JOIN membership_role mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
    JOIN role r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
    WHERE m.tenant_id = app_tenant_id() AND m.status = 'active' AND ${permission} = ANY (r.permissions)`;
  return rows.map((row) => row.user_id).filter((id) => id !== except);
}

export async function listNotifications(tx: Tx, tenantId: string, userId: string, held: ReadonlySet<Permission>) {
  const where = { tenantId, userId };
  const rows = await tx.notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: 30 });
  return {
    items: rows.map((row) => {
      const data = row.data as NotificationData;
      return {
        id: row.id,
        type: row.type as Notification['type'],
        documentType: (data.documentType ?? null) as Notification['documentType'],
        name: data.name ?? null,
        amount: data.amount ?? null,
        createdAt: row.createdAt.toISOString(),
        read: row.readAt !== null,
      };
    }),
    unread: await tx.notification.count({ where: { ...where, readAt: null } }),
    approvals: await tx.approvalRequest.count({
      where: { tenantId, status: 'waiting', createdBy: { not: userId }, permission: { in: [...held] } },
    }),
  };
}

export async function markNotificationsRead(tx: Tx, tenantId: string, userId: string): Promise<void> {
  await tx.notification.updateMany({ where: { tenantId, userId, readAt: null }, data: { readAt: new Date() } });
}

export async function notify(
  tx: Tx,
  tenantId: string,
  userIds: readonly string[],
  type: (typeof NOTIFICATION_TYPES)[number],
  data: NotificationData,
): Promise<void> {
  await tx.notification.createMany({
    data: userIds.map((userId) => ({ tenantId, userId, type, data: { ...data } })),
  });
}
