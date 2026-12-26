import type { EDocument } from '@erp/shared';
import { config } from '../../kernel/config.ts';
import type { Ctx } from '../../kernel/context.ts';
import type { Actor, Prisma, Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { emit } from '../../kernel/outbox.ts';
import { provider, Refused, type EDocumentPayload } from './provider.ts';

/**
 * E-invoices and e-way bills. The sale is posted first. The portal is asked afterwards by a job, so
 * a portal that is down never stops billing (docs/adr/0009-e-invoice-submission.md).
 */

type Source = 'sales_invoice' | 'sales_note' | 'stock_transfer';

export async function queueEDocument(
  { tx, tenantId, actor }: Ctx,
  document: { kind: EDocument['kind']; sourceType: Source; sourceId: string; payload: EDocumentPayload },
): Promise<string> {
  if (!provider) throw new AppError('service_down', 'No e-invoice provider is connected');
  const { id } = await tx.eDocument.create({
    data: {
      tenantId,
      kind: document.kind,
      sourceType: document.sourceType,
      sourceId: document.sourceId,
      documentNumber: document.payload.number,
      payload: document.payload as unknown as Prisma.InputJsonValue,
      provider: config.E_DOCUMENT_PROVIDER,
      isTest: provider.isTest,
      createdBy: actor.userId,
    },
  });
  const eventId = await emit(tx, { tenantId, actorId: actor.userId }, 'e_document.submit', { eDocumentId: id });
  await tx.eDocument.update({ where: { tenantId_id: { tenantId, id } }, data: { eventId } });
  return id;
}

/** Runs in the worker. An unreachable portal throws, and the job is tried again later. */
export async function submitEDocument(tx: Tx, tenantId: string, { eDocumentId: id }: { eDocumentId: string }, _actor: Actor): Promise<void> {
  const row = await tx.eDocument.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (row?.status !== 'waiting') return;
  if (!provider) throw new Error('No e-invoice provider is connected');
  const payload = row.payload as unknown as EDocumentPayload;
  const key = { where: { tenantId_id: { tenantId, id } } };
  try {
    const answer = await provider.submit(row.kind as EDocument['kind'], payload);
    await tx.eDocument.update({
      ...key,
      data: {
        status: 'accepted',
        referenceNumber: answer.referenceNumber,
        acknowledgedAt: answer.acknowledgedAt,
        validUntil: answer.validUntil,
        qrText: answer.qrText,
        problem: null,
      },
    });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    await tx.eDocument.update({ ...key, data: { status: 'refused', problem: error.message.slice(0, 1000) } });
  }
}

export async function cancelEDocumentJob(tx: Tx, tenantId: string, { eDocumentId: id }: { eDocumentId: string }): Promise<void> {
  const row = await tx.eDocument.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (row?.status !== 'cancelling' || !row.referenceNumber) return;
  if (!provider) throw new Error('No e-invoice provider is connected');
  const key = { where: { tenantId_id: { tenantId, id } } };
  try {
    await provider.cancel(row.kind as EDocument['kind'], row.referenceNumber, row.cancelReason ?? '');
    await tx.eDocument.update({ ...key, data: { status: 'cancelled', problem: null } });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    // Too late, for example. It is still valid at the portal.
    await tx.eDocument.update({ ...key, data: { status: 'accepted', problem: error.message.slice(0, 1000) } });
  }
}

export async function listEDocuments(
  { tx, tenantId }: Ctx,
  query: { show: 'problems' | 'all'; sourceId?: string | undefined },
): Promise<EDocument[]> {
  const rows = await tx.eDocument.findMany({
    where: {
      tenantId,
      ...(query.sourceId ? { sourceId: query.sourceId } : {}),
      ...(query.show === 'problems' ? { OR: [{ status: { in: ['waiting', 'refused', 'cancelling'] } }, { problem: { not: null } }] } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  const events = new Map(
    (await tx.outboxEvent.findMany({ where: { tenantId, id: { in: rows.flatMap((row) => row.eventId ?? []) } } })).map((e) => [e.id, e]),
  );
  return rows.map((row) => {
    const event = events.get(row.eventId ?? '');
    const busy = row.status === 'waiting' || row.status === 'cancelling';
    return {
      id: row.id,
      kind: row.kind as EDocument['kind'],
      sourceType: row.sourceType as Source,
      sourceId: row.sourceId,
      documentNumber: row.documentNumber,
      buyer: ((row.payload as { buyer?: { name?: string } }).buyer?.name ?? ''),
      status: row.status as EDocument['status'],
      referenceNumber: row.referenceNumber,
      acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
      validUntil: row.validUntil?.toISOString() ?? null,
      problem: row.problem ?? (busy ? (event?.lastError ?? null) : null),
      stuck: busy && (event?.failedAt ?? null) !== null,
      isTest: row.isTest,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

async function lockRow({ tx, tenantId }: Ctx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM e_document WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const row = await tx.eDocument.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!row) throw notFound();
  return row;
}

/** Tries again, for a document that was refused or gave up. */
export async function retryEDocument(ctx: Ctx, id: string): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const row = await lockRow(ctx, id);
  const event = row.eventId ? await tx.outboxEvent.findFirst({ where: { tenantId, id: row.eventId } }) : null;
  const gaveUp = (row.status === 'waiting' || row.status === 'cancelling') && event?.failedAt;
  if (row.status !== 'refused' && !gaveUp) throw new AppError('conflict', 'This is not waiting for you');
  const type = row.status === 'cancelling' ? 'e_document.cancel' : 'e_document.submit';
  const eventId = await emit(tx, { tenantId, actorId: actor.userId }, type, { eDocumentId: id });
  await tx.eDocument.update({
    where: { tenantId_id: { tenantId, id } },
    data: { eventId, problem: null, status: row.status === 'cancelling' ? 'cancelling' : 'waiting' },
  });
}

export async function cancelEDocument(ctx: Ctx, id: string, reason: string): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const row = await lockRow(ctx, id);
  if (row.status === 'cancelled' || row.status === 'cancelling') throw new AppError('already_reversed', 'This is already cancelled');
  if (row.status === 'waiting') {
    const event = row.eventId ? await tx.outboxEvent.findFirst({ where: { tenantId, id: row.eventId } }) : null;
    // The portal may be registering it right now. Only a job that gave up can be dropped.
    if (!event?.failedAt) throw new AppError('conflict', 'Wait for the answer first');
  }
  const key = { where: { tenantId_id: { tenantId, id } } };
  // Never accepted, so the portal knows nothing of it.
  if (row.status !== 'accepted') {
    await tx.eDocument.update({ ...key, data: { status: 'cancelled', cancelReason: reason } });
    return;
  }
  const eventId = await emit(tx, { tenantId, actorId: actor.userId }, 'e_document.cancel', { eDocumentId: id });
  await tx.eDocument.update({ ...key, data: { status: 'cancelling', cancelReason: reason, eventId, problem: null } });
}

/** A document that the portal knows cannot be cancelled here alone. */
export async function assertNoEDocument({ tx, tenantId }: Ctx, sourceId: string): Promise<void> {
  const live = await tx.eDocument.count({ where: { tenantId, sourceId, status: { not: 'cancelled' } } });
  if (live > 0) throw new AppError('e_document_active', 'Cancel its e-invoice or e-way bill first');
}

/** For printing on the invoice. */
export async function acceptedEDocuments({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, sourceId: string) {
  return tx.eDocument.findMany({ where: { tenantId, sourceId, status: 'accepted' }, orderBy: { kind: 'asc' } });
}
