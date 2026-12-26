import {
  type DocumentType,
  financialYearOf,
  formatDocumentNumber,
  type NumberSeries,
  todayInIndia,
} from '@erp/shared';
import { type Actor, isUniqueViolation, type Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';

export async function listSeries(tx: Tx, tenantId: string): Promise<NumberSeries[]> {
  const year = financialYearOf(todayInIndia());
  const rows = await tx.numberSeries.findMany({
    where: { tenantId },
    include: { counters: true },
    orderBy: [{ documentType: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.map((row) => {
    const last = row.counters.find((c) => c.financialYear === year)?.lastNumber ?? 0n;
    return {
      id: row.id,
      documentType: row.documentType as DocumentType,
      prefix: row.prefix,
      padWidth: row.padWidth,
      isDefault: row.isDefault,
      isActive: row.isActive,
      gstRegistrationId: row.gstRegistrationId,
      inUse: row.counters.length > 0,
      nextNumber: formatDocumentNumber(row, year, last + 1n),
      rowVersion: row.rowVersion,
    };
  });
}

async function findSeries(tx: Tx, tenantId: string, id: string): Promise<NumberSeries> {
  const series = (await listSeries(tx, tenantId)).find((s) => s.id === id);
  if (!series) throw notFound();
  return series;
}

/** Changes to one company's series take turns, so there is always exactly one default. */
async function lockSeries(tx: Tx, tenantId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM number_series WHERE tenant_id = ${tenantId}::uuid ORDER BY id FOR UPDATE`;
}

async function clearDefault(tx: Tx, tenantId: string, documentType: string, gstRegistrationId: string | null): Promise<void> {
  await tx.numberSeries.updateMany({
    where: { tenantId, documentType, gstRegistrationId, isDefault: true },
    data: { isDefault: false, rowVersion: { increment: 1 } },
  });
}

async function withPrefixCheck<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError('series_prefix_taken', 'Another series already uses this prefix');
    }
    throw error;
  }
}

export async function createSeries(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  input: { documentType: DocumentType; prefix: string; padWidth: number; isDefault: boolean; gstRegistrationId: string | null },
): Promise<NumberSeries> {
  await lockSeries(tx, tenantId);
  if (input.gstRegistrationId) {
    // The main GSTIN uses the general series.
    const other = await tx.gstRegistration.count({ where: { tenantId, id: input.gstRegistrationId, isMain: false } });
    if (other === 0) throw notFound();
  }
  if (input.isDefault) await clearDefault(tx, tenantId, input.documentType, input.gstRegistrationId);
  const row = await withPrefixCheck(() =>
    tx.numberSeries.create({ data: { ...input, tenantId, createdBy: actor.userId } }),
  );
  return findSeries(tx, tenantId, row.id);
}

export async function updateSeries(
  tx: Tx,
  tenantId: string,
  id: string,
  input: {
    prefix: string;
    padWidth: number;
    isDefault: boolean;
    isActive: boolean;
    rowVersion: number;
  },
): Promise<NumberSeries> {
  await lockSeries(tx, tenantId);
  const current = await findSeries(tx, tenantId, id);
  if (current.rowVersion !== input.rowVersion) {
    throw new AppError('stale_version', 'Someone else changed this. Reload first.');
  }
  if (
    current.inUse &&
    (current.prefix !== input.prefix || current.padWidth !== input.padWidth)
  ) {
    throw new AppError('series_in_use', 'This series has issued numbers, so its format is fixed');
  }
  if ((current.isDefault && !input.isDefault) || (input.isDefault && !input.isActive)) {
    throw new AppError('series_needs_default', 'Make another series the default first');
  }
  if (input.isDefault && !current.isDefault) {
    await clearDefault(tx, tenantId, current.documentType, current.gstRegistrationId);
  }
  const { rowVersion, ...data } = input;
  await withPrefixCheck(() =>
    tx.numberSeries.update({
      where: { tenantId_id: { tenantId, id } },
      data: { ...data, rowVersion: rowVersion + 1 },
    }),
  );
  return findSeries(tx, tenantId, id);
}
