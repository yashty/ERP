import {
  IMPORT_COLUMNS,
  type ImportColumn,
  type ImportJob,
  type ImportKind,
  type ImportMapping,
  type ImportRow,
  type ImportSummary,
  type Permission,
  REQUIRED_COLUMNS,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { ImportJobRow as JobRow } from '../../kernel/db.ts';
import type { Actor, Tx } from '../../kernel/db.ts';
import { assertPaid } from '../../kernel/entitlements.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { emit } from '../../kernel/outbox.ts';
import { limitRate } from '../../kernel/rate-limit.ts';
import { loadPermissions } from '../identity/index.ts';
import { guessMapping, TITLES } from './columns.ts';
import { type Permissions, requirePermission } from './common.ts';
import { readSheet, writeSheet } from './excel.ts';
import { updateItem } from './items.ts';
import { creditData, updateParty } from './parties.ts';
import { chosenRegistration } from './registrations.ts';
import { extensionFor, type PlannedRow, planRows, type Values, valuesOf } from './plan.ts';

/**
 * Upload, match columns, fix rows, confirm. Nothing reaches the real tables until the person
 * confirms, and then all rows are written in one transaction, or none.
 */

function manageRight(kind: ImportKind): Permission {
  if (kind === 'customers' || kind === 'suppliers' || kind === 'items') return `${kind}.manage`;
  return extensionFor(kind).manage;
}
const SAMPLE_ROWS = 3;
const PAGE = 50;
const CHUNK = 500;

function columnsFor(kind: ImportKind, permissions: Permissions): ImportColumn[] {
  const credit: ImportColumn[] = ['creditLimit', 'creditDays'];
  return IMPORT_COLUMNS[kind].filter(
    (column) => !credit.includes(column) || permissions.has('credit.manage'),
  );
}

export async function uploadImport(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  permissions: Permissions,
  input: { kind: ImportKind; fileName: string; gstRegistrationId?: string | undefined; file: Buffer },
): Promise<ImportJob> {
  requirePermission(permissions, manageRight(input.kind));
  if (input.kind === 'gstr2b') await assertPaid(tx, tenantId, 'gst_matching');
  await limitRate(`import:${tenantId}`, 30, 3600);
  const { headers, rows } = await readSheet(input.file);
  const guess = guessMapping(input.kind, headers);
  const allowed = columnsFor(input.kind, permissions);
  const { id } = await tx.importJob.create({
    data: {
      tenantId,
      createdBy: actor.userId,
      kind: input.kind,
      fileName: input.fileName,
      gstRegistrationId: await chosenRegistration({ tx, tenantId }, input.gstRegistrationId),
      headers,
      mapping: Object.fromEntries(Object.entries(guess).filter(([c]) => allowed.includes(c as ImportColumn))),
    },
  });
  for (const chunk of chunks(rows)) {
    await tx.importRow.createMany({
      data: chunk.map((row) => ({ tenantId, jobId: id, rowNumber: row.rowNumber, raw: row.cells })),
    });
  }
  return getImport(tx, tenantId, permissions, id);
}

function* chunks<T>(rows: T[]): Generator<T[]> {
  for (let i = 0; i < rows.length; i += CHUNK) yield rows.slice(i, i + CHUNK);
}

/** A confirmed import whose job gave up is shown as failed, and can be confirmed again. */
async function statusOf(tx: Tx, job: JobRow): Promise<ImportJob['status']> {
  if (job.status === 'importing' && job.eventId) {
    const event = await tx.outboxEvent.findUnique({ where: { id: job.eventId } });
    if (event?.failedAt) return 'failed';
  }
  return job.status as ImportJob['status'];
}

async function findJob(tx: Tx, tenantId: string, id: string): Promise<JobRow> {
  const job = await tx.importJob.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!job) throw notFound();
  return job;
}

/** Changes to one import take turns. */
async function lockOpenJob(tx: Tx, tenantId: string, permissions: Permissions, id: string): Promise<JobRow> {
  await tx.$queryRaw`SELECT 1 FROM import_job WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const job = await findJob(tx, tenantId, id);
  requirePermission(permissions, manageRight(job.kind as ImportKind));
  if (!['mapping', 'review', 'failed'].includes(await statusOf(tx, job))) {
    throw new AppError('import_closed', 'This import is finished');
  }
  return job;
}

/** Older imports are kept as a short record, so the reader needs no more than the import right. */
export async function listImports(tx: Tx, tenantId: string): Promise<ImportSummary[]> {
  const jobs = await tx.importJob.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  const result: ImportSummary[] = [];
  for (const job of jobs) {
    result.push({
      id: job.id,
      kind: job.kind as ImportKind,
      fileName: job.fileName,
      status: await statusOf(tx, job),
      createdAt: job.createdAt.toISOString(),
    });
  }
  return result;
}

export async function getImport(
  tx: Tx,
  tenantId: string,
  permissions: Permissions,
  id: string,
): Promise<ImportJob> {
  const job = await findJob(tx, tenantId, id);
  const kind = job.kind as ImportKind;
  const [live] = await tx.$queryRaw<ImportJob['counts'][]>`
    SELECT count(*)::int AS total,
      (count(*) FILTER (WHERE status = 'ok' AND action = 'create'))::int AS create,
      (count(*) FILTER (WHERE status = 'ok' AND action = 'update'))::int AS update,
      (count(*) FILTER (WHERE status = 'error'))::int AS error,
      (count(*) FILTER (WHERE status = 'ok' AND problems <> '[]'))::int AS warning,
      (count(*) FILTER (WHERE status = 'skipped'))::int AS skipped
    FROM import_row WHERE tenant_id = ${tenantId}::uuid AND job_id = ${id}::uuid`;
  const none = { total: 0, create: 0, update: 0, error: 0, warning: 0, skipped: 0 };
  const sample = await tx.importRow.findMany({
    where: { tenantId, jobId: id },
    orderBy: { rowNumber: 'asc' },
    take: SAMPLE_ROWS,
  });
  return {
    id,
    kind,
    fileName: job.fileName,
    status: await statusOf(tx, job),
    headers: job.headers,
    sample: sample.map((row) => row.raw),
    columns: columnsFor(kind, permissions),
    mapping: job.mapping as ImportMapping,
    updateExisting: job.updateExisting,
    counts: (job.result as ImportJob['counts'] | null) ?? live ?? none,
    createdAt: job.createdAt.toISOString(),
  };
}

export async function mapImport(
  tx: Tx,
  tenantId: string,
  permissions: Permissions,
  id: string,
  input: { mapping: ImportMapping; updateExisting: boolean },
): Promise<ImportJob> {
  const job = await lockOpenJob(tx, tenantId, permissions, id);
  const kind = job.kind as ImportKind;
  const allowed = columnsFor(kind, permissions);
  const chosen = Object.entries(input.mapping) as [ImportColumn, number][];
  const bad = (path: string) =>
    new AppError('validation_failed', 'Check the columns', [{ path: `mapping.${path}`, message: 'Not valid' }]);
  for (const [column, index] of chosen) {
    if (!allowed.includes(column) || index >= job.headers.length) throw bad(column);
  }
  for (const column of REQUIRED_COLUMNS[kind]) {
    if (input.mapping[column] === undefined) throw bad(column);
  }
  await tx.importJob.update({
    where: { tenantId_id: { tenantId, id } },
    data: { mapping: input.mapping, updateExisting: input.updateExisting, status: 'review' },
  });
  await replan(tx, tenantId, permissions, id);
  return getImport(tx, tenantId, permissions, id);
}

/** Works out every row again, because fixing one row can clear or cause a duplicate in another. */
async function replan(
  tx: Tx,
  tenantId: string,
  permissions: Permissions,
  jobId: string,
): Promise<PlannedRow[]> {
  const job = await findJob(tx, tenantId, jobId);
  const rows = await tx.importRow.findMany({
    where: { tenantId, jobId, NOT: { status: 'skipped' } },
    orderBy: { rowNumber: 'asc' },
  });
  const planned = await planRows(
    tx,
    { tenantId, kind: job.kind as ImportKind, updateExisting: job.updateExisting, permissions },
    rows.map((row) => ({
      rowNumber: row.rowNumber,
      values: valuesOf(job.mapping as ImportMapping, row.raw, row.fixes as Values),
    })),
  );
  const before = new Map(rows.map((row) => [row.rowNumber, JSON.stringify([row.status, row.action, row.problems])]));
  const changed = planned
    .filter((row) => before.get(row.rowNumber) !== JSON.stringify([row.status, row.action, row.problems]))
    .map(({ rowNumber, status, action, problems }) => ({ row_number: rowNumber, status, action, problems }));
  if (changed.length > 0) {
    await tx.$executeRaw`
      UPDATE import_row r SET status = n.status, action = n.action, problems = n.problems
      FROM jsonb_to_recordset(${JSON.stringify(changed)}::jsonb)
        AS n (row_number integer, status text, action text, problems jsonb)
      WHERE r.tenant_id = ${tenantId}::uuid AND r.job_id = ${jobId}::uuid AND r.row_number = n.row_number`;
  }
  return planned;
}

export async function listImportRows(
  tx: Tx,
  tenantId: string,
  id: string,
  query: { show: 'problems' | 'all'; after: number },
): Promise<{ items: ImportRow[]; nextAfter: number | null }> {
  const job = await findJob(tx, tenantId, id);
  const rows = await tx.importRow.findMany({
    where: {
      tenantId,
      jobId: id,
      rowNumber: { gt: query.after },
      ...(query.show === 'problems' ? { status: { not: 'skipped' }, problems: { not: [] } } : {}),
    },
    orderBy: { rowNumber: 'asc' },
    take: PAGE + 1,
  });
  const items = rows.slice(0, PAGE).map((row) => ({
    rowNumber: row.rowNumber,
    status: row.status as ImportRow['status'],
    action: row.action as ImportRow['action'],
    values: valuesOf(job.mapping as ImportMapping, row.raw, row.fixes as Values),
    problems: row.problems as unknown as ImportRow['problems'],
  }));
  return { items, nextAfter: rows.length > PAGE ? (items.at(-1)?.rowNumber ?? null) : null };
}

export async function fixImportRow(
  tx: Tx,
  tenantId: string,
  permissions: Permissions,
  target: { importId: string; rowNumber: number },
  input: { values: Values; skip: boolean },
): Promise<ImportJob> {
  const { importId: jobId, rowNumber } = target;
  const job = await lockOpenJob(tx, tenantId, permissions, jobId);
  const where = { tenantId_jobId_rowNumber: { tenantId, jobId, rowNumber } };
  const row = await tx.importRow.findUnique({ where });
  if (!row) throw notFound();
  const allowed = columnsFor(job.kind as ImportKind, permissions);
  if (Object.keys(input.values).some((column) => !allowed.includes(column as ImportColumn))) {
    throw new AppError('forbidden', 'Your role cannot fill this column');
  }
  await tx.importRow.update({
    where,
    data: {
      fixes: { ...(row.fixes as Values), ...input.values },
      ...(input.skip ? { status: 'skipped', problems: [], action: null } : { status: 'ok' }),
    },
  });
  await replan(tx, tenantId, permissions, jobId);
  return getImport(tx, tenantId, permissions, jobId);
}

export async function confirmImport(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  permissions: Permissions,
  id: string,
): Promise<ImportJob> {
  const job = await lockOpenJob(tx, tenantId, permissions, id);
  if (job.status === 'mapping') throw new AppError('import_has_errors', 'Match the columns first');
  const planned = await replan(tx, tenantId, permissions, id);
  if (planned.length === 0 || planned.some((row) => row.status === 'error')) {
    throw new AppError('import_has_errors', 'Fix or skip the rows with problems first');
  }
  const eventId = await emit(tx, { tenantId, actorId: actor.userId }, 'import.confirmed', { importId: id });
  await tx.importJob.update({
    where: { tenantId_id: { tenantId, id } },
    data: { status: 'importing', eventId },
  });
  return getImport(tx, tenantId, permissions, id);
}

export async function cancelImport(
  tx: Tx,
  tenantId: string,
  permissions: Permissions,
  id: string,
): Promise<void> {
  await lockOpenJob(tx, tenantId, permissions, id);
  await tx.importRow.deleteMany({ where: { tenantId, jobId: id } });
  await tx.importJob.update({ where: { tenantId_id: { tenantId, id } }, data: { status: 'cancelled' } });
}

/** The background job: checks every row once more, then writes them all. */
export async function runImport(
  tx: Tx,
  tenantId: string,
  { importId: id }: { importId: string },
  actor: Actor,
): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM import_job WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const job = await findJob(tx, tenantId, id);
  if (job.status !== 'importing') return;
  const where = { tenantId_id: { tenantId, id } };
  // Someone removed from the company after confirming may do nothing, so every row is refused.
  const permissions = (await loadPermissions(tx, actor.userId)) ?? new Set<Permission>();
  const planned = await replan(tx, tenantId, permissions, id);
  if (!permissions.has(manageRight(job.kind as ImportKind)) || planned.some((row) => row.status === 'error')) {
    // Something changed since the person confirmed. Hand it back to them.
    await tx.importJob.update({ where, data: { status: 'review', eventId: null } });
    return;
  }
  const { counts } = await getImport(tx, tenantId, permissions, id);
  const others = planned.flatMap((row) => (row.write?.kind === 'other' ? [row.write.input] : []));
  if (others.length > 0) await extensionFor(job.kind as ImportKind).write(tx, tenantId, actor, permissions, others, job);
  await writeRows(tx, tenantId, actor, permissions, planned);
  await tx.importRow.deleteMany({ where: { tenantId, jobId: id } });
  await tx.importJob.update({ where, data: { status: 'done', result: counts } });
}

async function writeRows(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  permissions: Permissions,
  planned: PlannedRow[],
): Promise<void> {
  const own = { tenantId, createdBy: actor.userId };
  const writes = planned.flatMap((row) => (row.write ? [row.write] : []));

  const newGroups = new Map<string, { id: string; name: string }>();
  for (const write of writes) {
    if (write.kind !== 'item' || !write.newGroup) continue;
    const key = write.newGroup.toLowerCase();
    const group = newGroups.get(key) ?? { id: uuidv7(), name: write.newGroup };
    newGroups.set(key, group);
    write.input.groupId = group.id;
  }
  await tx.itemGroup.createMany({ data: [...newGroups.values()].map((group) => ({ ...own, ...group })) });

  for (const chunk of chunks(writes)) {
    const items = chunk.flatMap((w) => (w.kind === 'item' && !w.existing ? [{ id: uuidv7(), ...w.input }] : []));
    await tx.item.createMany({ data: items.map(({ packs: _packs, ...item }) => ({ ...own, ...item })) });
    await tx.itemPack.createMany({
      data: items.flatMap((item) => item.packs.map((pack) => ({ tenantId, itemId: item.id, ...pack }))),
    });
    const parties = chunk.flatMap((w) => (w.kind === 'party' && !w.existing ? [{ id: uuidv7(), ...w.input }] : []));
    await tx.party.createMany({
      data: parties.map(({ addresses: _addresses, credit, ...party }) => ({
        ...own,
        ...party,
        ...creditData(credit, permissions),
      })),
    });
    await tx.partyAddress.createMany({
      data: parties.flatMap((party) =>
        party.addresses.map((address, position) => ({ tenantId, partyId: party.id, position, ...address })),
      ),
    });
    for (const write of chunk) {
      if (write.kind === 'other' || !write.existing) continue;
      const { id, rowVersion } = write.existing;
      if (write.kind === 'item') await updateItem(tx, tenantId, id, { ...write.input, rowVersion });
      else await updateParty(tx, tenantId, permissions, id, { ...write.input, rowVersion });
    }
  }
}

export async function importTemplate(kind: ImportKind, permissions: Permissions) {
  return {
    fileName: `${kind}-template.xlsx`,
    data: await writeSheet(kind, columnsFor(kind, permissions).map((column) => TITLES[column]), []),
  };
}
