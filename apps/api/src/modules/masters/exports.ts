import { IMPORT_COLUMNS, type ImportColumn, type Item, type Party, STATE_NAMES, todayInIndia } from '@erp/shared';
import type { Tx } from '../../kernel/db.ts';
import { TITLES } from './columns.ts';
import { type Permissions, requirePermission } from './common.ts';
import { writeSheet } from './excel.ts';
import { findItems, type ItemFilter, itemWhere } from './items.ts';
import { findParties, type PartyFilter, partyWhere } from './parties.ts';

/** Exports have the import columns, so a file can be edited in Excel and imported again. */

/** Excel stores amounts as numbers of its own kind; this is for display there, never for our books. */
const number = (text: string | null | undefined) => (text ? Number(text) : null);
const yesNo = (value: boolean) => (value ? 'Yes' : 'No');

async function build<T>(name: string, columns: readonly ImportColumn[], rows: T[], cell: (row: T) => Partial<Record<ImportColumn, string | number | null>>) {
  return {
    fileName: `${name}-${todayInIndia()}.xlsx`,
    data: await writeSheet(
      name,
      columns.map((column) => TITLES[column]),
      rows.map((row) => {
        const cells = cell(row);
        return columns.map((column) => cells[column] ?? null);
      }),
    ),
  };
}

export async function exportItems(tx: Tx, tenantId: string, permissions: Permissions, filter: ItemFilter) {
  requirePermission(permissions, 'items.view');
  const units = new Map((await tx.unit.findMany({ where: { tenantId } })).map((unit) => [unit.id, unit.code]));
  const items = await findItems(tx, itemWhere(tenantId, filter));
  return build<Item>('items', IMPORT_COLUMNS.items, items, (item) => ({
    ...item,
    group: item.groupName,
    unit: item.unitCode,
    packUnit: units.get(item.packs[0]?.unitId ?? '') ?? null,
    packQuantity: number(item.packs[0]?.quantity),
    mrp: number(item.mrp),
    salePrice: number(item.salePrice),
    trackBatch: yesNo(item.trackBatch),
    trackExpiry: yesNo(item.trackExpiry),
  }));
}

export async function exportParties(tx: Tx, tenantId: string, permissions: Permissions, filter: PartyFilter) {
  const lists = new Map((await tx.priceList.findMany({ where: { tenantId } })).map((list) => [list.id, list.name]));
  const names = async (rows: Promise<{ id: string; name: string }[]>) => new Map((await rows).map((row) => [row.id, row.name]));
  const salespeople = await names(tx.salesperson.findMany({ where: { tenantId } }));
  const routes = await names(tx.route.findMany({ where: { tenantId } }));
  const parties = await findParties(tx, partyWhere(tenantId, filter, permissions), permissions);
  const name = filter.kind === 'customer' ? 'customers' : 'suppliers';
  return build<Party>(name, IMPORT_COLUMNS[name], parties, (party) => {
    const address = party.addresses[0];
    return {
      name: party.name,
      gstin: party.gstin,
      gstTreatment: party.gstTreatment,
      contactName: party.contactName,
      phone: party.phone,
      email: party.email,
      line1: address?.line1 ?? null,
      line2: address?.line2 ?? null,
      city: address?.city ?? null,
      stateCode: address?.stateCode ? STATE_NAMES[address.stateCode] : null,
      pincode: address?.pincode ?? null,
      creditLimit: number(party.credit?.limit),
      creditDays: party.credit?.days ?? null,
      priceList: lists.get(party.priceListId ?? '') ?? null,
      salesperson: salespeople.get(party.salespersonId ?? '') ?? null,
      route: routes.get(party.routeId ?? '') ?? null,
    };
  });
}
