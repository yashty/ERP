import type { createExportSchema, ExportJob } from '@erp/shared';
import { EXPORT_DAYS, todayInIndia } from '@erp/shared';
import type { z } from 'zod';
import { type Ctx, need } from '../../kernel/context.ts';
import type { Actor, Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { notify } from '../../kernel/notifications.ts';
import { emit } from '../../kernel/outbox.ts';
import { loadPermissions } from '../identity/index.ts';
import { fullExport } from './full-export.ts';
import { tallyExport } from './tally.ts';

/** Large files are made in the background and kept for a week. */

const mayMake = (ctx: Ctx, kind: string) => {
  if (kind === 'full') need(ctx, 'data.export_all');
  else {
    need(ctx, 'data.export');
    need(ctx, 'accounts.view');
  }
};

export async function listExports({ tx, tenantId, permissions }: Ctx): Promise<ExportJob[]> {
  const jobs = await tx.exportJob.findMany({
    where: { tenantId, ...(permissions.has('data.export_all') ? {} : { kind: { not: 'full' } }) },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  const people = await tx.appUser.findMany({ where: { id: { in: jobs.map((job) => job.createdBy) } } });
  const names = new Map(people.map((person) => [person.id, person.name]));
  const events = await tx.outboxEvent.findMany({
    where: { id: { in: jobs.flatMap((job) => (job.finishedAt || !job.eventId ? [] : [job.eventId])) }, failedAt: { not: null } },
  });
  const failed = new Set(events.map((event) => event.id));
  return jobs.map((job) => ({
    id: job.id,
    kind: job.kind as ExportJob['kind'],
    year: job.year,
    status: job.expiresAt
      ? job.expiresAt > new Date() ? 'ready' : 'expired'
      : failed.has(job.eventId ?? '') ? 'failed' : 'working',
    size: job.size,
    createdAt: job.createdAt.toISOString(),
    createdBy: names.get(job.createdBy) ?? '',
    expiresAt: job.expiresAt?.toISOString() ?? null,
  }));
}

export async function requestExport(ctx: Ctx, input: z.output<typeof createExportSchema>): Promise<{ id: string }> {
  const { tx, tenantId, actor } = ctx;
  mayMake(ctx, input.kind);
  // One at a time per company, so that nobody can fill the disk by pressing the button.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`export:${tenantId}`}, 0))`;
  if ((await listExports(ctx)).some((job) => job.status === 'working')) {
    throw new AppError('export_running', 'An export is already being made');
  }
  await deleteExpired(tx, tenantId);
  const { id } = await tx.exportJob.create({
    data: { tenantId, kind: input.kind, year: input.kind === 'tally' ? input.year : null, createdBy: actor.userId },
  });
  const eventId = await emit(tx, { tenantId, actorId: actor.userId }, 'export.requested', { exportId: id });
  await tx.exportJob.update({ where: { tenantId_id: { tenantId, id } }, data: { eventId } });
  return { id };
}

/** The job. Rights are read again: they may have been taken away since. */
export async function makeExport(tx: Tx, tenantId: string, { exportId }: { exportId: string }, actor: Actor): Promise<void> {
  const key = { tenantId_id: { tenantId, id: exportId } };
  const job = await tx.exportJob.findUnique({ where: key });
  if (!job || job.finishedAt) return;
  const permissions = (await loadPermissions(tx, actor.userId)) ?? new Set();
  const ctx: Ctx = { tx, tenantId, actor, permissions };
  mayMake(ctx, job.kind);
  const withPayroll = job.kind === 'full' && permissions.has('payroll.view');
  const data = job.kind === 'full' ? await fullExport(tx, tenantId, { withPayroll }) : await tallyExport(ctx, job.year ?? 0);
  await tx.exportFile.create({ data: { tenantId, exportId, data: new Uint8Array(data) } });
  await tx.exportJob.update({
    where: key,
    data: {
      fileName: `${job.kind === 'full' ? 'full-copy' : `tally-${job.year}`}-${todayInIndia()}.zip`,
      size: data.length,
      withPayroll,
      finishedAt: new Date(),
      expiresAt: new Date(Date.now() + EXPORT_DAYS * 86_400_000),
    },
  });
  await notify(tx, tenantId, [actor.userId], 'export_ready', {});
}

export async function downloadExport(ctx: Ctx, id: string) {
  const { tx, tenantId } = ctx;
  const job = await tx.exportJob.findUnique({ where: { tenantId_id: { tenantId, id } }, include: { file: true } });
  if (!job) throw notFound();
  mayMake(ctx, job.kind);
  if (job.withPayroll) need(ctx, 'payroll.view');
  if (!job.file || !job.expiresAt || job.expiresAt <= new Date()) throw new AppError('export_gone', 'This file is no longer here');
  return { fileName: job.fileName ?? 'export.zip', data: Buffer.from(job.file.data) };
}

export async function deleteExpired(tx: Tx, tenantId: string): Promise<number> {
  const { count } = await tx.exportFile.deleteMany({ where: { tenantId, job: { expiresAt: { lte: new Date() } } } });
  return count;
}
