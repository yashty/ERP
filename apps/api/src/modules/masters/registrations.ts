import { type CompanyDetails, panOfGstin, type Registration, type StateCode, stateOfGstin } from '@erp/shared';
import { type Ctx, invalid } from '../../kernel/context.ts';
import type { Actor, Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { startGstinSeries } from '../../kernel/numbering.ts';
import { stale } from './common.ts';

/**
 * The GSTINs of a company (docs/adr/0028-several-gstins.md). The main one belongs to the company details.
 * Outside this module an empty registration id always means the main one.
 */

export const mainRegistration = (tx: Tx, tenantId: string) => tx.gstRegistration.findFirst({ where: { tenantId, isMain: true } });

/** Changes take turns, so two people cannot add GSTINs that do not fit together. */
export const lockRegistrations = (tx: Tx, tenantId: string) =>
  tx.$queryRaw`SELECT 1 FROM company_profile WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;

export async function assertGstinFits(
  tx: Tx,
  tenantId: string,
  own: { id?: string | undefined; isMain: boolean; scheme: CompanyDetails['gstScheme']; gstin: string | null },
): Promise<void> {
  const others = await tx.gstRegistration.findMany({ where: { tenantId, ...(own.id ? { NOT: { id: own.id } } : {}) } });
  if (others.length === 0) return;
  const main = own.isMain ? own : others.find((row) => row.isMain);
  if (main?.scheme !== 'regular' || !own.gstin) throw new AppError('needs_regular', 'Only regular GST taxpayers can have several GSTINs here');
  const { gstin } = own;
  if (others.some((row) => row.gstin === gstin)) throw new AppError('gstin_taken', 'This GSTIN is already here');
  if (others.some((row) => row.gstin && panOfGstin(row.gstin) !== panOfGstin(gstin))) {
    throw new AppError('gstin_other_pan', 'This GSTIN belongs to another PAN');
  }
}

/** Those that something was posted for. */
const usedRegistrations = (tx: Tx, tenantId: string) => tx.$queryRaw<{ id: string }[]>`
  SELECT r.id FROM gst_registration r WHERE r.tenant_id = ${tenantId}::uuid AND (
    EXISTS (SELECT 1 FROM warehouse w WHERE w.tenant_id = r.tenant_id AND w.gst_registration_id = r.id
      AND (EXISTS (SELECT 1 FROM stock_movement m WHERE m.tenant_id = w.tenant_id AND m.warehouse_id = w.id)
        OR EXISTS (SELECT 1 FROM sales_invoice i WHERE i.tenant_id = w.tenant_id AND i.warehouse_id = w.id)))
    OR EXISTS (SELECT 1 FROM supplier_bill b WHERE b.tenant_id = r.tenant_id AND b.gst_registration_id = r.id)
    OR EXISTS (SELECT 1 FROM journal_line l WHERE l.tenant_id = r.tenant_id AND l.gst_registration_id = r.id))`;

export async function listRegistrations(tx: Tx, tenantId: string): Promise<Registration[]> {
  const rows = await tx.gstRegistration.findMany({ where: { tenantId }, orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }] });
  const profile = await tx.companyProfile.findUniqueOrThrow({ where: { tenantId } });
  const used = new Set((await usedRegistrations(tx, tenantId)).map((row) => row.id));
  return rows.map((row) => {
    const { line1, line2, city, pincode, stateCode } = row.isMain ? profile : row;
    return {
      id: row.id,
      gstin: row.gstin,
      line1,
      line2,
      city,
      pincode,
      stateCode: stateCode as StateCode | null,
      isMain: row.isMain,
      isActive: row.isActive,
      inUse: used.has(row.id),
      rowVersion: row.rowVersion,
    };
  });
}

type Fields = Pick<Registration, 'line1' | 'line2' | 'city' | 'pincode'> & { gstin: string };

async function find(tx: Tx, tenantId: string, id: string): Promise<Registration> {
  const row = (await listRegistrations(tx, tenantId)).find((registration) => registration.id === id);
  if (!row) throw notFound();
  return row;
}

export async function createRegistration(tx: Tx, tenantId: string, actor: Actor, input: Fields): Promise<Registration> {
  await lockRegistrations(tx, tenantId);
  if (!(await mainRegistration(tx, tenantId))) throw new AppError('needs_regular', 'Fill in the main GSTIN first');
  await assertGstinFits(tx, tenantId, { isMain: false, scheme: 'regular', gstin: input.gstin });
  const stateCode = stateOfGstin(input.gstin) ?? '';
  const { id } = await tx.gstRegistration.create({
    data: { ...input, tenantId, isMain: false, scheme: 'regular', stateCode, createdBy: actor.userId },
  });
  await startGstinSeries(tx, { tenantId, userId: actor.userId, gstRegistrationId: id, stateCode });
  return find(tx, tenantId, id);
}

export async function updateRegistration(
  tx: Tx,
  tenantId: string,
  id: string,
  { rowVersion, ...input }: Fields & { isActive: boolean; rowVersion: number },
): Promise<Registration> {
  await lockRegistrations(tx, tenantId);
  const current = await find(tx, tenantId, id);
  if (current.isMain) throw invalid('id', 'Change the main GSTIN with the company details');
  if (current.rowVersion !== rowVersion) throw stale();
  if (current.gstin !== input.gstin) {
    if (current.inUse) throw new AppError('registration_in_use', 'This GSTIN was used, so it cannot change');
    await assertGstinFits(tx, tenantId, { id, isMain: false, scheme: 'regular', gstin: input.gstin });
  }
  if (!input.isActive && (await tx.warehouse.count({ where: { tenantId, gstRegistrationId: id, isActive: true } })) > 0) {
    throw new AppError('registration_in_use', 'Switch off its warehouses first');
  }
  await tx.gstRegistration.update({
    where: { tenantId_id: { tenantId, id } },
    data: { ...input, stateCode: stateOfGstin(input.gstin) ?? '', rowVersion: rowVersion + 1 },
  });
  return find(tx, tenantId, id);
}

/** The registration a warehouse is put under: the chosen one, or the main one. */
export async function placeRegistration(
  tx: Tx,
  tenantId: string,
  warehouse: { gstRegistrationId: string | null; stateCode: string | null; isActive: boolean },
): Promise<string | null> {
  if (!warehouse.gstRegistrationId) return (await mainRegistration(tx, tenantId))?.id ?? null;
  const row = await tx.gstRegistration.findUnique({ where: { tenantId_id: { tenantId, id: warehouse.gstRegistrationId } } });
  if (!row || (warehouse.isActive && !row.isActive)) throw invalid('gstRegistrationId', 'Choose a GSTIN');
  if (!row.isMain && warehouse.stateCode && warehouse.stateCode !== row.stateCode) {
    throw invalid('stateCode', 'This warehouse is in another state than its GSTIN');
  }
  return row.id;
}

type Reader = Pick<Ctx, 'tx' | 'tenantId'>;

/** Checks a registration that somebody chose. The main one, or none, gives nothing. */
export async function chosenRegistration({ tx, tenantId }: Reader, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const row = await tx.gstRegistration.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!row) throw invalid('gstRegistrationId', 'Choose a GSTIN');
  return row.isMain ? null : row.id;
}

/** The one registration of the warehouses of a document. Nothing for the main one. */
export async function registrationOf({ tx, tenantId }: Reader, warehouseIds: readonly string[]): Promise<string | null> {
  const rows = await tx.warehouse.findMany({ where: { tenantId, id: { in: [...warehouseIds] } }, include: { gstRegistration: true } });
  const ids = new Set(rows.map((row) => (row.gstRegistration && !row.gstRegistration.isMain ? row.gstRegistration.id : null)));
  if (ids.size > 1) throw new AppError('different_gstins', 'These warehouses have different GSTINs');
  return [...ids][0] ?? null;
}
