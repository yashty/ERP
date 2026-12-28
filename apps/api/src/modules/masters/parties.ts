import type { GstinStatus, Party, PartyInput, PartyKind, Permission, StateCode } from '@erp/shared';
import { fromDate, toDate } from '../../kernel/context.ts';
import type { Actor, Prisma, Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import {
  activeFilter,
  like,
  pageOf,
  type Permissions,
  priceText,
  requirePermission,
  stale,
  words,
} from './common.ts';

/** Customers and suppliers are one table, because one business can be both. */

const include = { addresses: { orderBy: { position: 'asc' } } } as const;
type Row = Prisma.PartyGetPayload<{ include: typeof include }>;

const toParty = (row: Row, permissions: Permissions): Party => ({
  id: row.id,
  name: row.name,
  isCustomer: row.isCustomer,
  isSupplier: row.isSupplier,
  gstTreatment: row.gstTreatment as Party['gstTreatment'],
  gstin: row.gstin,
  gstinCheck:
    row.gstinStatus && row.gstinCheckedOn
      ? {
          status: row.gstinStatus as GstinStatus,
          checkedOn: fromDate(row.gstinCheckedOn),
          legalName: row.gstinLegalName,
        }
      : null,
  contactName: row.contactName,
  phone: row.phone,
  email: row.email,
  priceListId: row.priceListId,
  salespersonId: row.salespersonId,
  routeId: row.routeId,
  reminders: row.reminders,
  addresses: row.addresses.map(({ label, line1, line2, city, stateCode, pincode }) => ({
    label,
    line1,
    line2,
    city,
    stateCode: stateCode as StateCode | null,
    pincode,
  })),
  credit: permissions.has('credit.view')
    ? { limit: priceText(row.creditLimit), days: row.creditDays }
    : null,
  isActive: row.isActive,
  rowVersion: row.rowVersion,
});

const PERMISSION: Record<PartyKind, { view: Permission; manage: Permission }> = {
  customer: { view: 'customers.view', manage: 'customers.manage' },
  supplier: { view: 'suppliers.view', manage: 'suppliers.manage' },
};
const kindsOf = (party: { isCustomer: boolean; isSupplier: boolean }): PartyKind[] => [
  ...(party.isCustomer ? (['customer'] as const) : []),
  ...(party.isSupplier ? (['supplier'] as const) : []),
];

/** Someone who is both customer and supplier can be changed only by a person allowed both. */
function assertCanManage(party: { isCustomer: boolean; isSupplier: boolean }, permissions: Permissions) {
  for (const kind of kindsOf(party)) requirePermission(permissions, PERMISSION[kind].manage);
}

export interface PartyFilter {
  q: string;
  status: 'active' | 'inactive' | 'all';
  kind: PartyKind;
}

export function partyWhere(
  tenantId: string,
  filter: PartyFilter,
  permissions: Permissions,
): Prisma.PartyWhereInput {
  requirePermission(permissions, PERMISSION[filter.kind].view);
  return {
    tenantId,
    ...activeFilter(filter.status),
    ...(filter.kind === 'customer' ? { isCustomer: true } : { isSupplier: true }),
    AND: words(filter.q).map((word) => ({
      OR: [
        { name: like(word) },
        { gstin: like(word) },
        { phone: like(word) },
        { addresses: { some: { city: like(word) } } },
      ],
    })),
  };
}

export async function listParties(
  tx: Tx,
  tenantId: string,
  permissions: Permissions,
  query: PartyFilter & { after?: string | undefined; limit: number },
) {
  const rows = await tx.party.findMany({
    where: partyWhere(tenantId, query, permissions),
    include,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: query.limit + 1,
    ...(query.after ? { cursor: { tenantId_id: { tenantId, id: query.after } }, skip: 1 } : {}),
  });
  return pageOf(
    rows.map((row) => toParty(row, permissions)),
    query.limit,
  );
}

export async function findParties(
  tx: Tx,
  where: Prisma.PartyWhereInput,
  permissions: Permissions,
): Promise<Party[]> {
  const rows = await tx.party.findMany({ where, include, orderBy: { name: 'asc' } });
  return rows.map((row) => toParty(row, permissions));
}

export async function getParty(
  tx: Tx,
  tenantId: string,
  permissions: Permissions,
  id: string,
): Promise<Party> {
  const row = await tx.party.findUnique({ where: { tenantId_id: { tenantId, id } }, include });
  if (!row || !kindsOf(row).some((kind) => permissions.has(PERMISSION[kind].view))) throw notFound();
  return toParty(row, permissions);
}

async function assertNameFree(tx: Tx, tenantId: string, name: string, id?: string): Promise<void> {
  const taken = await tx.party.count({
    where: {
      tenantId,
      name: { equals: name.replaceAll(/[\\%_]/g, '\\$&'), mode: 'insensitive' },
      ...(id ? { NOT: { id } } : {}),
    },
  });
  if (taken > 0) throw new AppError('name_taken', 'Another customer or supplier has this name');
}

/** Nothing to keep for a party without a GSTIN. */
const checkData = (check: PartyInput['gstinCheck']) =>
  check === undefined
    ? {}
    : {
        gstinStatus: check?.status ?? null,
        gstinCheckedOn: check ? toDate(check.checkedOn) : null,
        gstinLegalName: check?.legalName ?? null,
      };

export const creditData = (credit: PartyInput['credit'], permissions: Permissions) => {
  if (!credit) return {};
  requirePermission(permissions, 'credit.manage');
  return { creditLimit: credit.limit, creditDays: credit.days };
};

export async function createParty(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  permissions: Permissions,
  input: PartyInput,
): Promise<Party> {
  assertCanManage(input, permissions);
  await assertNameFree(tx, tenantId, input.name);
  const { addresses, credit, gstinCheck, ...data } = input;
  const { id } = await tx.party.create({
    data: { ...data, ...checkData(data.gstin ? gstinCheck : null), ...creditData(credit, permissions), tenantId, createdBy: actor.userId },
  });
  await saveAddresses(tx, tenantId, id, addresses);
  return getParty(tx, tenantId, permissions, id);
}

export async function updateParty(
  tx: Tx,
  tenantId: string,
  permissions: Permissions,
  id: string,
  input: PartyInput & { rowVersion: number },
): Promise<Party> {
  const current = await getParty(tx, tenantId, permissions, id);
  assertCanManage(current, permissions);
  assertCanManage(input, permissions);
  await assertNameFree(tx, tenantId, input.name, id);
  const { addresses, credit, rowVersion, gstinCheck, ...data } = input;
  // A check of one GSTIN says nothing about another.
  const check = !data.gstin ? null : gstinCheck === undefined && data.gstin !== current.gstin ? null : gstinCheck;
  const { count } = await tx.party.updateMany({
    where: { tenantId, id, rowVersion },
    data: { ...data, ...checkData(check), ...creditData(credit, permissions), rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  if (addressKey(addresses) !== addressKey(current.addresses)) {
    await tx.partyAddress.deleteMany({ where: { tenantId, partyId: id } });
    await saveAddresses(tx, tenantId, id, addresses);
  }
  return getParty(tx, tenantId, permissions, id);
}

const addressKey = (addresses: Party['addresses']) =>
  JSON.stringify(addresses.map((a) => [a.label, a.line1, a.line2, a.city, a.stateCode, a.pincode]));

async function saveAddresses(tx: Tx, tenantId: string, partyId: string, addresses: Party['addresses']) {
  await tx.partyAddress.createMany({
    data: addresses.map((address, position) => ({ ...address, position, tenantId, partyId })),
  });
}
