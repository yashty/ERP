import {
  gstinCheckDigitFits,
  IMPORT_WARNINGS,
  type ImportColumn,
  type ImportKind,
  type ImportMapping,
  type ImportRow,
  isGstin,
  type Item,
  type ItemInput,
  itemInputSchema,
  type Party,
  type PartyInput,
  partyInputSchema,
  type Permission,
  REQUIRED_COLUMNS,
  stateOfGstin,
} from '@erp/shared';
import type { z } from 'zod';
import type { Actor, Tx } from '../../kernel/db.ts';
import {
  readAmount,
  readGstTreatment,
  readHsn,
  readItemKind,
  readState,
  readUnit,
  readYesNo,
} from './columns.ts';
import type { Permissions } from './common.ts';
import { findItems } from './items.ts';
import { findParties } from './parties.ts';

/**
 * Decides what an import would do with each row, using the same rules as the forms. It runs when
 * columns are matched, after every fix, and once more in the job that writes the rows.
 */

type Problem = ImportRow['problems'][number];
export type Values = Partial<Record<ImportColumn, string>>;
export interface SourceRow {
  rowNumber: number;
  values: Values;
}
export type Write =
  | { kind: 'item'; input: ItemInput; newGroup: string | null; existing: Item | null }
  | { kind: 'party'; input: PartyInput; existing: Party | null }
  | { kind: 'other'; input: unknown; existing: null };
export interface PlannedRow {
  rowNumber: number;
  status: 'ok' | 'error';
  action: 'create' | 'update';
  problems: Problem[];
  write: Write | null;
}

export function valuesOf(mapping: ImportMapping, raw: string[], fixes: Values): Values {
  const values: Values = {};
  for (const [column, index] of Object.entries(mapping) as [ImportColumn, number][]) {
    values[column] = raw[index] ?? '';
  }
  return { ...values, ...fixes };
}

const ISSUE_COLUMN: Record<string, ImportColumn> = {
  'credit.limit': 'creditLimit',
  'credit.days': 'creditDays',
  packs: 'packUnit',
  unitId: 'unit',
};
function columnOf(path: PropertyKey[]): ImportColumn {
  const names = path.filter((part) => typeof part === 'string');
  if (names[0] === 'packs' && names[1] === 'quantity') return 'packQuantity';
  return ISSUE_COLUMN[names.join('.')] ?? (names.at(-1) as ImportColumn);
}

/** Collects problems for one row, at most one for each column. */
export class Row {
  readonly problems: Problem[] = [];
  constructor(private readonly values: Values) {}

  text(column: ImportColumn): string {
    return this.values[column]?.trim() ?? '';
  }

  add(column: ImportColumn, problem: Problem['problem']): void {
    if (!this.problems.some((p) => p.column === column)) this.problems.push({ column, problem });
  }

  /** The understood value; `otherwise` when the cell is blank or not understood. */
  read<T>(column: ImportColumn, reader: (text: string) => T | undefined, otherwise: T, problem: Problem['problem'] = 'invalid'): T {
    const text = this.text(column);
    if (text === '') return otherwise;
    const value = reader(text);
    if (value === undefined) this.add(column, problem);
    return value ?? otherwise;
  }

  check<S extends z.ZodType>(schema: S, input: unknown): z.output<S> | null {
    const result = schema.safeParse(input);
    if (result.success) return result.data;
    for (const issue of result.error.issues) this.add(columnOf(issue.path), 'invalid');
    return null;
  }
}

const same = (text: string) => text;
const key = (text: string) => text.trim().toLowerCase();
/** Marks every row after the first that repeats a value which must be unique. */
export class Seen {
  private readonly values = new Set<string>();
  repeated(value: string | null): boolean {
    if (!value) return false;
    const seen = this.values.has(key(value));
    this.values.add(key(value));
    return seen;
  }
}

export async function planRows(
  tx: Tx,
  options: { tenantId: string; kind: ImportKind; updateExisting: boolean; permissions: Permissions },
  sources: SourceRow[],
): Promise<PlannedRow[]> {
  const read =
    options.kind === 'items'
      ? await itemReader(tx, options.tenantId, sources)
      : options.kind === 'customers' || options.kind === 'suppliers'
        ? await partyReader(tx, options, options.kind, sources)
        : await extensionFor(options.kind).reader(tx, options.tenantId, options.permissions, sources);
  return sources.map(({ rowNumber, values }) => {
    const row = new Row(values);
    for (const column of REQUIRED_COLUMNS[options.kind]) {
      if (row.text(column) === '') row.add(column, 'required');
    }
    const { write, existing } = read(row);
    if (existing && !options.updateExisting) row.add(existing, 'exists');
    const bad = row.problems.some((p) => !IMPORT_WARNINGS.includes(p.problem));
    return {
      rowNumber,
      status: bad ? 'error' : 'ok',
      action: existing ? 'update' : 'create',
      problems: row.problems,
      write: bad ? null : write,
    };
  });
}

export type Reader = (row: Row) => { write: Write | null; existing: ImportColumn | null };

/** Imports of data that another module owns, such as opening dues. */
export interface ImportExtension {
  manage: Permission;
  reader: (tx: Tx, tenantId: string, permissions: Permissions, sources: SourceRow[]) => Promise<Reader>;
  /** Writes every row, in one go. */
  write: (
    tx: Tx,
    tenantId: string,
    actor: Actor,
    permissions: Permissions,
    inputs: unknown[],
    job: { gstRegistrationId: string | null },
  ) => Promise<void>;
}
type ExtraKind = Exclude<ImportKind, 'customers' | 'suppliers' | 'items'>;
const extensions = new Map<ImportKind, ImportExtension>();
export const registerImport = (kind: ExtraKind, extension: ImportExtension) => extensions.set(kind, extension);
export function extensionFor(kind: ImportKind): ImportExtension {
  const extension = extensions.get(kind);
  if (!extension) throw new Error(`No import for ${kind}`);
  return extension;
}

async function itemReader(tx: Tx, tenantId: string, sources: SourceRow[]): Promise<Reader> {
  const wanted = (column: ImportColumn) => sources.map((s) => key(s.values[column] ?? '')).filter(Boolean);
  const ids = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM item WHERE tenant_id = ${tenantId}::uuid AND (
      lower(name) = ANY(${wanted('name')}) OR lower(sku) = ANY(${wanted('sku')})
      OR lower(barcode) = ANY(${wanted('barcode')}))`;
  const items = await findItems(tx, { tenantId, id: { in: ids.map((row) => row.id) } });
  const byName = new Map(items.map((item) => [key(item.name), item]));
  const bySku = new Map(items.flatMap((item) => (item.sku ? [[key(item.sku), item] as const] : [])));
  const byBarcode = new Map(items.flatMap((item) => (item.barcode ? [[key(item.barcode), item] as const] : [])));
  const units = await tx.unit.findMany({ where: { tenantId } });
  const groups = new Map(
    (await tx.itemGroup.findMany({ where: { tenantId } })).map((group) => [key(group.name), group.id]),
  );
  const seen = { name: new Seen(), sku: new Seen(), barcode: new Seen() };

  return (row) => {
    const sku = row.text('sku');
    // The item code says which item this is. Without one, the name does.
    const existing = (sku ? bySku.get(key(sku)) : undefined) ?? byName.get(key(row.text('name'))) ?? null;
    const matchedBy: ImportColumn = existing?.sku && key(existing.sku) === key(sku) ? 'sku' : 'name';

    const unit = row.read('unit', (text) => readUnit(text, units), null, 'unknown');
    const packUnit = row.read('packUnit', (text) => readUnit(text, units), null, 'unknown');
    const packQuantity = row.text('packQuantity');
    if (packUnit && !packQuantity) row.add('packQuantity', 'required');
    if (packQuantity && !row.text('packUnit')) row.add('packUnit', 'required');
    const group = row.text('group');
    const oldPacks = existing?.packs ?? [];
    const packs = packUnit
      ? [...oldPacks.filter((p) => p.unitId !== packUnit.id), { unitId: packUnit.id, quantity: readAmount(packQuantity) }]
      : oldPacks;
    const input = row.check(itemInputSchema, {
      name: row.text('name'),
      sku: sku || (existing?.sku ?? null),
      barcode: row.read('barcode', same, existing?.barcode ?? null),
      kind: row.read('kind', readItemKind, existing?.kind ?? 'stocked'),
      hsnCode: row.read('hsnCode', readHsn, existing?.hsnCode ?? null),
      groupId: group ? (groups.get(key(group)) ?? null) : (existing?.groupId ?? null),
      unitId: unit?.id ?? existing?.unitId ?? units[0]?.id,
      packs,
      mrp: row.read('mrp', readAmount, existing?.mrp ?? null),
      salePrice: row.read('salePrice', readAmount, existing?.salePrice ?? null),
      trackBatch: row.read('trackBatch', readYesNo, existing?.trackBatch ?? false),
      trackExpiry: row.read('trackExpiry', readYesNo, existing?.trackExpiry ?? false),
      isActive: existing?.isActive ?? true,
    });
    if (group.length > 100) row.add('group', 'invalid');

    for (const [column, others] of [['name', byName], ['sku', bySku], ['barcode', byBarcode]] as const) {
      const value = row.text(column);
      const holder = value ? others.get(key(value)) : undefined;
      if (seen[column].repeated(value)) row.add(column, 'duplicate');
      else if (holder && holder.id !== existing?.id) row.add(column, 'exists');
    }
    return {
      existing: existing ? matchedBy : null,
      write: input && {
        kind: 'item',
        input,
        existing,
        newGroup: group && !groups.has(key(group)) ? group : null,
      },
    };
  };
}

async function partyReader(
  tx: Tx,
  { tenantId, permissions }: { tenantId: string; permissions: Permissions },
  kind: 'customers' | 'suppliers',
  sources: SourceRow[],
): Promise<Reader> {
  const names = sources.map((s) => key(s.values.name ?? '')).filter(Boolean);
  const ids = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM party WHERE tenant_id = ${tenantId}::uuid AND lower(name) = ANY(${names})`;
  const parties = new Map(
    (await findParties(tx, { tenantId, id: { in: ids.map((row) => row.id) } }, permissions)).map((party) => [
      key(party.name),
      party,
    ]),
  );
  const priceLists = new Map(
    (await tx.priceList.findMany({ where: { tenantId } })).map((list) => [key(list.name), list.id]),
  );
  const salespeople = new Map(
    (await tx.salesperson.findMany({ where: { tenantId } })).map(({ name, id }) => [key(name), id]),
  );
  const routes = new Map((await tx.route.findMany({ where: { tenantId } })).map(({ name, id }) => [key(name), id]));
  const seen = new Seen();

  return (row) => {
    const name = row.text('name');
    const existing = parties.get(key(name)) ?? null;
    const isCustomer = kind === 'customers' || (existing?.isCustomer ?? false);
    const isSupplier = kind === 'suppliers' || (existing?.isSupplier ?? false);
    if ((isCustomer && !permissions.has('customers.manage')) || (isSupplier && !permissions.has('suppliers.manage'))) {
      row.add('name', 'not_allowed');
    }

    const gstin = row.read('gstin', (text) => text.replaceAll(/\s/g, '').toUpperCase(), existing?.gstin ?? null);
    if (row.text('gstin') && gstin && isGstin(gstin) && !gstinCheckDigitFits(gstin)) {
      row.add('gstin', 'check_gstin');
    }
    const usual = gstin ? 'registered' : 'unregistered';
    const kept = existing && (existing.gstin === null) === (gstin === null) ? existing.gstTreatment : usual;

    const old = existing?.addresses[0];
    const address = {
      label: old?.label ?? 'Main',
      line1: row.read('line1', same, old?.line1 ?? null),
      line2: row.read('line2', same, old?.line2 ?? null),
      city: row.read('city', same, old?.city ?? null),
      stateCode: row.read('stateCode', readState, old?.stateCode ?? (gstin ? (stateOfGstin(gstin) ?? null) : null)),
      pincode: row.read('pincode', (text) => text.replaceAll(/\s/g, ''), old?.pincode ?? null),
    };
    const hasAddress = Object.entries(address).some(([field, value]) => field !== 'label' && value !== null);

    const limit = row.text('creditLimit');
    const days = row.text('creditDays');
    const credit =
      limit || days
        ? {
            limit: limit ? readAmount(limit) : (existing?.credit?.limit ?? null),
            days: days ? (/^\d{1,3}$/.test(days) ? Number(days) : -1) : (existing?.credit?.days ?? 0),
          }
        : undefined;

    const input = row.check(partyInputSchema, {
      name,
      isCustomer,
      isSupplier,
      gstTreatment: row.read('gstTreatment', readGstTreatment, kept),
      gstin,
      contactName: row.read('contactName', same, existing?.contactName ?? null),
      phone: row.read('phone', same, existing?.phone ?? null),
      email: row.read('email', same, existing?.email ?? null),
      priceListId: row.read('priceList', (text) => priceLists.get(key(text)), existing?.priceListId ?? null, 'unknown'),
      salespersonId: row.read('salesperson', (text) => salespeople.get(key(text)), existing?.salespersonId ?? null, 'unknown'),
      routeId: row.read('route', (text) => routes.get(key(text)), existing?.routeId ?? null, 'unknown'),
      addresses: hasAddress ? [address, ...(existing?.addresses.slice(1) ?? [])] : (existing?.addresses ?? []),
      isActive: existing?.isActive ?? true,
      ...(credit ? { credit } : {}),
    });
    if (seen.repeated(name)) row.add('name', 'duplicate');
    return { existing: existing ? 'name' : null, write: input && { kind: 'party', input, existing } };
  };
}
