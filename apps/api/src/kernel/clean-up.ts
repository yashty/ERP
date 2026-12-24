import type { Tx } from './db.ts';

/** How long plumbing is kept, in days. Business records and the audit log are never deleted here. */
export const KEEP_DAYS = { idempotencyKeys: 30, finishedJobs: 30, notifications: 180, importedRows: 90 } as const;

const before = (days: number, now: Date) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

export async function cleanUp(tx: Tx, tenantId: string, now = new Date()): Promise<void> {
  await tx.idempotencyKey.deleteMany({ where: { tenantId, createdAt: { lt: before(KEEP_DAYS.idempotencyKeys, now) } } });
  await tx.outboxEvent.deleteMany({
    where: { tenantId, createdAt: { lt: before(KEEP_DAYS.finishedJobs, now) }, completedAt: { not: null } },
  });
  await tx.notification.deleteMany({ where: { tenantId, createdAt: { lt: before(KEEP_DAYS.notifications, now) } } });
  // The uploaded lines. What was made from them, and the count, stay.
  await tx.importRow.deleteMany({ where: { tenantId, job: { createdAt: { lt: before(KEEP_DAYS.importedRows, now) } } } });
}
