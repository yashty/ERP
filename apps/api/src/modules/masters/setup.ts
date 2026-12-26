import type {
  CompanyDetails,
  ItemGroup,
  PriceList,
  PriceListLine,
  StateCode,
  Unit,
  Warehouse,
} from '@erp/shared';
import { onCompanyCreated } from '../../kernel/company-hooks.ts';
import type { Actor, Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { priceText, stale } from './common.ts';
import { assertGstinFits, lockRegistrations, mainRegistration, placeRegistration } from './registrations.ts';

/** Company details, units, item groups, warehouses and price lists: things set up once. */

type New<T> = Omit<T, 'id' | 'rowVersion'>;
type Change<T> = Omit<T, 'id'>;

const STARTING_UNITS: [code: string, name: string, decimals: number][] = [
  ['PCS', 'Pieces', 0],
  ['BOX', 'Box', 0],
  ['CTN', 'Carton', 0],
  ['PKT', 'Packet', 0],
  ['BAG', 'Bag', 0],
  ['DOZ', 'Dozen', 0],
  ['SET', 'Set', 0],
  ['KG', 'Kilogram', 3],
  ['LTR', 'Litre', 3],
  ['MTR', 'Metre', 3],
];

onCompanyCreated(async (tx, tenantId, { userId: createdBy }) => {
  await tx.companyProfile.create({ data: { tenantId, createdBy } });
  await tx.warehouse.create({ data: { tenantId, name: 'Main Godown', isDefault: true, createdBy } });
  await tx.warehouse.create({ data: { tenantId, name: 'On the way (system)', isDefault: false, isTransit: true, createdBy } });
  await tx.unit.createMany({
    data: STARTING_UNITS.map(([code, name, decimals]) => ({ tenantId, code, name, decimals, createdBy })),
  });
});

/** Stops people adding the same name twice with different capitals. */
async function assertNameFree(
  tx: Tx,
  table: 'warehouse' | 'itemGroup' | 'priceList',
  tenantId: string,
  name: string,
  id?: string,
): Promise<void> {
  const where = {
    tenantId,
    name: { equals: name.replaceAll(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const },
    ...(id ? { NOT: { id } } : {}),
  };
  const taken =
    table === 'warehouse'
      ? await tx.warehouse.count({ where })
      : table === 'itemGroup'
        ? await tx.itemGroup.count({ where })
        : await tx.priceList.count({ where });
  if (taken > 0) throw new AppError('name_taken', 'This name is already used');
}

// Company -----------------------------------------------------------------------------

/** The company, as it signs with its main GSTIN or with another one. */
export async function getCompanyDetails(tx: Tx, tenantId: string, gstRegistrationId: string | null = null): Promise<CompanyDetails> {
  const profile = await tx.companyProfile.findUnique({ where: { tenantId } });
  if (!profile) throw notFound();
  if (gstRegistrationId) {
    const other = await tx.gstRegistration.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: gstRegistrationId } } });
    if (!other.isMain) {
      const { gstin, line1, line2, city, pincode } = other;
      return { ...profile, gstScheme: 'regular', gstin, line1, line2, city, pincode, stateCode: other.stateCode as StateCode };
    }
  }
  const gst = await mainRegistration(tx, tenantId);
  return {
    ...profile,
    stateCode: profile.stateCode as StateCode | null,
    gstScheme: (gst?.scheme ?? null) as CompanyDetails['gstScheme'],
    gstin: gst?.gstin ?? null,
  };
}

export async function updateCompanyDetails(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  input: CompanyDetails,
): Promise<CompanyDetails> {
  const { gstScheme: scheme, gstin, rowVersion, ...details } = input;
  const { count } = await tx.companyProfile.updateMany({
    where: { tenantId, rowVersion },
    data: { ...details, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  await lockRegistrations(tx, tenantId);
  const current = await mainRegistration(tx, tenantId);
  await assertGstinFits(tx, tenantId, { id: current?.id, isMain: true, scheme, gstin });
  if (scheme === null) {
    if (current) throw new AppError('validation_failed', 'Choose a GST type');
  } else if (!current) {
    const { id } = await tx.gstRegistration.create({
      data: { tenantId, scheme, gstin, isMain: true, createdBy: actor.userId },
    });
    await tx.warehouse.updateMany({
      where: { tenantId, gstRegistrationId: null, isTransit: false },
      data: { gstRegistrationId: id },
    });
  } else if (current.scheme !== scheme || current.gstin !== gstin) {
    await tx.gstRegistration.update({
      where: { tenantId_id: { tenantId, id: current.id } },
      data: { scheme, gstin, rowVersion: { increment: 1 } },
    });
  }
  return getCompanyDetails(tx, tenantId);
}

// Units -------------------------------------------------------------------------------

export const listUnits = (tx: Tx, tenantId: string): Promise<Unit[]> =>
  tx.unit.findMany({ where: { tenantId }, orderBy: { code: 'asc' } });

async function assertCodeFree(tx: Tx, tenantId: string, code: string, id?: string): Promise<void> {
  const other = await tx.unit.findUnique({ where: { tenantId_code: { tenantId, code } } });
  if (other && other.id !== id) throw new AppError('name_taken', 'This unit already exists');
}

export async function createUnit(tx: Tx, tenantId: string, actor: Actor, input: New<Unit>): Promise<Unit> {
  await assertCodeFree(tx, tenantId, input.code);
  return tx.unit.create({ data: { ...input, tenantId, createdBy: actor.userId } });
}

export async function updateUnit(tx: Tx, tenantId: string, id: string, input: Change<Unit>): Promise<Unit> {
  await assertCodeFree(tx, tenantId, input.code, id);
  const { rowVersion, ...data } = input;
  const key = { tenantId_id: { tenantId, id } };
  if (!(await tx.unit.findUnique({ where: key }))) throw notFound();
  const { count } = await tx.unit.updateMany({
    where: { tenantId, id, rowVersion },
    data: { ...data, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  return tx.unit.findUniqueOrThrow({ where: key });
}

// Item groups -------------------------------------------------------------------------

export const listGroups = (tx: Tx, tenantId: string): Promise<ItemGroup[]> =>
  tx.itemGroup.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });

export async function createGroup(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  input: New<ItemGroup>,
): Promise<ItemGroup> {
  await assertNameFree(tx, 'itemGroup', tenantId, input.name);
  return tx.itemGroup.create({ data: { ...input, tenantId, createdBy: actor.userId } });
}

export async function updateGroup(
  tx: Tx,
  tenantId: string,
  id: string,
  { name, rowVersion }: Change<ItemGroup>,
): Promise<ItemGroup> {
  const key = { tenantId_id: { tenantId, id } };
  if (!(await tx.itemGroup.findUnique({ where: key }))) throw notFound();
  await assertNameFree(tx, 'itemGroup', tenantId, name, id);
  const { count } = await tx.itemGroup.updateMany({
    where: { tenantId, id, rowVersion },
    data: { name, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  return tx.itemGroup.findUniqueOrThrow({ where: key });
}

// Warehouses --------------------------------------------------------------------------

export async function listWarehouses(tx: Tx, tenantId: string): Promise<Warehouse[]> {
  // The system's own place for goods on the way is never offered.
  const rows = await tx.warehouse.findMany({ where: { tenantId, isTransit: false }, orderBy: { name: 'asc' } });
  return rows.map((row) => ({ ...row, stateCode: row.stateCode as StateCode | null }));
}

async function findWarehouse(tx: Tx, tenantId: string, id: string): Promise<Warehouse> {
  const row = (await listWarehouses(tx, tenantId)).find((w) => w.id === id);
  if (!row) throw notFound();
  return row;
}

/** Changes take turns, so there is always exactly one default warehouse. */
const lockWarehouses = (tx: Tx, tenantId: string) =>
  tx.$queryRaw`SELECT 1 FROM warehouse WHERE tenant_id = ${tenantId}::uuid ORDER BY id FOR UPDATE`;

const clearDefaultWarehouse = (tx: Tx, tenantId: string) =>
  tx.warehouse.updateMany({
    where: { tenantId, isDefault: true },
    data: { isDefault: false, rowVersion: { increment: 1 } },
  });

export async function createWarehouse(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  input: New<Warehouse>,
): Promise<Warehouse> {
  await lockRegistrations(tx, tenantId);
  await lockWarehouses(tx, tenantId);
  await assertNameFree(tx, 'warehouse', tenantId, input.name);
  if (input.isDefault && !input.isActive) throw new AppError('needs_default', 'The default must be on');
  if (input.isDefault) await clearDefaultWarehouse(tx, tenantId);
  const gstRegistrationId = await placeRegistration(tx, tenantId, input);
  const { id } = await tx.warehouse.create({
    data: { ...input, gstRegistrationId, tenantId, createdBy: actor.userId },
  });
  return findWarehouse(tx, tenantId, id);
}

export async function updateWarehouse(
  tx: Tx,
  tenantId: string,
  id: string,
  input: Change<Warehouse>,
): Promise<Warehouse> {
  await lockRegistrations(tx, tenantId);
  await lockWarehouses(tx, tenantId);
  const current = await findWarehouse(tx, tenantId, id);
  const { rowVersion, ...data } = input;
  if (current.rowVersion !== rowVersion) throw stale();
  await assertNameFree(tx, 'warehouse', tenantId, input.name, id);
  if ((current.isDefault && !input.isDefault) || (input.isDefault && !input.isActive)) {
    throw new AppError('needs_default', 'Make another warehouse the default first');
  }
  if (input.isDefault && !current.isDefault) await clearDefaultWarehouse(tx, tenantId);
  // The database refuses another GSTIN once the warehouse was used.
  const gstRegistrationId = await placeRegistration(tx, tenantId, { ...input, gstRegistrationId: input.gstRegistrationId ?? current.gstRegistrationId });
  await tx.warehouse.update({
    where: { tenantId_id: { tenantId, id } },
    data: { ...data, gstRegistrationId, rowVersion: rowVersion + 1 },
  });
  return findWarehouse(tx, tenantId, id);
}

// Price lists -------------------------------------------------------------------------

export const listPriceLists = (tx: Tx, tenantId: string): Promise<PriceList[]> =>
  tx.priceList.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });

export async function createPriceList(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  input: New<PriceList>,
): Promise<PriceList> {
  await assertNameFree(tx, 'priceList', tenantId, input.name);
  return tx.priceList.create({ data: { ...input, tenantId, createdBy: actor.userId } });
}

export async function updatePriceList(
  tx: Tx,
  tenantId: string,
  id: string,
  { rowVersion, ...data }: Change<PriceList>,
): Promise<PriceList> {
  const current = await findPriceList(tx, tenantId, id);
  await assertNameFree(tx, 'priceList', tenantId, data.name, current.id);
  const { count } = await tx.priceList.updateMany({
    where: { tenantId, id, rowVersion },
    data: { ...data, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  return findPriceList(tx, tenantId, id);
}

async function findPriceList(tx: Tx, tenantId: string, id: string): Promise<PriceList> {
  const row = await tx.priceList.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!row) throw notFound();
  return row;
}

export async function listPrices(tx: Tx, tenantId: string, id: string): Promise<PriceListLine[]> {
  await findPriceList(tx, tenantId, id);
  const rows = await tx.priceListLine.findMany({
    where: { tenantId, priceListId: id },
    include: { item: true },
    orderBy: { item: { name: 'asc' } },
  });
  return rows.map((row) => ({
    itemId: row.itemId,
    itemName: row.item.name,
    standardPrice: priceText(row.item.salePrice),
    price: priceText(row.price) ?? '',
  }));
}

export async function setPrice(
  tx: Tx,
  tenantId: string,
  { priceListId, itemId }: { priceListId: string; itemId: string },
  price: string,
): Promise<void> {
  await findPriceList(tx, tenantId, priceListId);
  const item = await tx.item.findUnique({ where: { tenantId_id: { tenantId, id: itemId } } });
  if (!item) throw notFound();
  await tx.priceListLine.upsert({
    where: { tenantId_priceListId_itemId: { tenantId, priceListId, itemId } },
    create: { tenantId, priceListId, itemId, price },
    update: { price },
  });
}

export async function removePrice(
  tx: Tx,
  tenantId: string,
  { priceListId, itemId }: { priceListId: string; itemId: string },
): Promise<void> {
  const { count } = await tx.priceListLine.deleteMany({ where: { tenantId, priceListId, itemId } });
  if (count === 0) throw notFound();
}
