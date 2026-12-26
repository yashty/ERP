import type { SupportAccess } from '@erp/shared';
import type { Request, Response } from 'express';
import { type Actor, type Tx, withTenant } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { activeAccess, usePass } from '../../kernel/support.ts';
import { startSession } from './accounts.ts';

/** Who from support may look at this company, and who did. */
export async function listSupportAccess(tx: Tx, tenantId: string): Promise<SupportAccess[]> {
  const rows = await tx.supportAccess.findMany({
    where: { tenantId },
    include: { visits: { orderBy: { createdAt: 'desc' }, take: 50 } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  const people = await tx.appUser.findMany({ where: { id: { in: rows.map((row) => row.createdBy) } } });
  return rows.map((row) => ({
    id: row.id,
    reason: row.reason,
    allowedBy: people.find((person) => person.id === row.createdBy)?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    active: row.withdrawnAt === null && row.expiresAt > new Date(),
    visits: row.visits.map((visit) => ({ staffName: visit.staffName, at: visit.createdAt.toISOString() })),
  }));
}

export async function allowSupport(tx: Tx, tenantId: string, actor: Actor, input: { reason: string; hours: number }): Promise<void> {
  await tx.supportAccess.create({
    data: { tenantId, reason: input.reason, expiresAt: new Date(Date.now() + input.hours * 60 * 60 * 1000), createdBy: actor.userId },
  });
}

export async function withdrawSupport(tx: Tx, tenantId: string, id: string): Promise<void> {
  const { count } = await tx.supportAccess.updateMany({ where: { tenantId, id, withdrawnAt: null }, data: { withdrawnAt: new Date() } });
  if (count === 0) throw notFound();
}

/** Swaps the pass from the staff console for a session, and writes the visit into the company's log. */
export async function openSupportSession(req: Request, res: Response, token: string): Promise<{ companyId: string }> {
  const { staffId, staffName, tenantId, accessId } = await usePass(token);
  await withTenant(tenantId, { userId: staffId, requestId: `support:${accessId}` }, async (tx) => {
    if (!(await activeAccess(tx, tenantId, accessId))) throw new AppError('link_invalid', 'The permission has ended');
    await tx.supportVisit.create({ data: { tenantId, accessId, staffName, createdBy: staffId } });
  });
  await startSession(req, res, staffId, { tenantId, accessId, staffName });
  return { companyId: tenantId };
}
