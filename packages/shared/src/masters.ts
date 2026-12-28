import { dateSchema } from './accounting.ts';
import { todayInIndia } from './dates.ts';
import { z } from 'zod';
import { isGstin, STATE_CODES, stateOfGstin } from './gst.ts';

/** Shapes for company details, parties, items and Excel import. */

const id = z.uuid();
const rowVersion = z.number().int();
const text = (max: number) => z.string().trim().max(max);
/** Optional text: an empty box means "not given". */
const optional = <S extends z.ZodType<string, string>>(schema: S) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), schema.nullable());
/** Zero or more, as text, so a value never passes through a floating-point number. */
const amount = (digits: number, places: number) =>
  z.string().trim().regex(new RegExp(`^\\d{1,${digits}}(\\.\\d{1,${places}})?$`));
const positive = (schema: z.ZodType<string, string>) => schema.refine((v) => /[1-9]/.test(v));

export const nameSchema = text(200).min(2);
export const stateSchema = z.enum(STATE_CODES);
const phone = z
  .string()
  .trim()
  .transform((v) => v.replaceAll(/[\s()-]/g, ''))
  .pipe(z.string().regex(/^\+?\d{6,15}$/));
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const pincode = z.string().trim().regex(/^[1-9]\d{5}$/);
const gstin = z.string().trim().toUpperCase().refine(isGstin);
const hsnCode = z.string().trim().regex(/^(\d{4}|\d{6}|\d{8})$/);

// Company ----------------------------------------------------------------------

export const GST_SCHEMES = ['regular', 'composition', 'unregistered'] as const;
const companyDetails = {
  legalName: optional(text(200).min(2)),
  gstScheme: z.enum(GST_SCHEMES).nullable(),
  gstin: optional(gstin),
  phone: optional(phone),
  email: optional(email),
  line1: optional(text(200)),
  line2: optional(text(200)),
  city: optional(text(100)),
  stateCode: stateSchema.nullable(),
  pincode: optional(pincode),
};
export const updateCompanyDetailsSchema = z
  .strictObject({ ...companyDetails, rowVersion })
  .refine((c) => (c.gstin !== null) === (c.gstScheme === 'regular' || c.gstScheme === 'composition'), {
    path: ['gstin'],
  });
export const companyDetailsSchema = z.object({ ...companyDetails, rowVersion });
export type CompanyDetails = z.infer<typeof companyDetailsSchema>;

/** A GSTIN besides the main one, which is part of the company details. Its state is read from the GSTIN. */
const registrationFields = {
  gstin,
  line1: optional(text(200)),
  line2: optional(text(200)),
  city: optional(text(100)),
  pincode: optional(pincode),
};
export const createRegistrationSchema = z.strictObject(registrationFields);
export const updateRegistrationSchema = z.strictObject({ ...registrationFields, isActive: z.boolean(), rowVersion });
export const registrationSchema = z.object({
  id,
  ...registrationFields,
  gstin: z.string().nullable(),
  stateCode: stateSchema.nullable(),
  isMain: z.boolean(),
  isActive: z.boolean(),
  /** A warehouse of it was used, so the GSTIN itself is fixed. */
  inUse: z.boolean(),
  rowVersion,
});
export type Registration = z.infer<typeof registrationSchema>;

// Units, groups, warehouses -------------------------------------------------------

const unitFields = {
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,8}$/),
  name: text(50).min(1),
  /** Decimals allowed in a quantity: 0 for pieces, 3 for kilograms. */
  decimals: z.number().int().min(0).max(3),
  isActive: z.boolean(),
};
export const createUnitSchema = z.strictObject(unitFields);
export const updateUnitSchema = z.strictObject({ ...unitFields, rowVersion });
export const unitSchema = z.object({ id, ...unitFields, rowVersion });
export type Unit = z.infer<typeof unitSchema>;

const groupFields = { name: text(100).min(1) };
export const createItemGroupSchema = z.strictObject(groupFields);
export const updateItemGroupSchema = z.strictObject({ ...groupFields, rowVersion });
export const itemGroupSchema = z.object({ id, ...groupFields, rowVersion });
export type ItemGroup = z.infer<typeof itemGroupSchema>;

const warehouseFields = {
  name: text(100).min(1),
  line1: optional(text(200)),
  city: optional(text(100)),
  stateCode: stateSchema.nullable(),
  pincode: optional(pincode),
  /** Empty: the main GSTIN for a new warehouse, and no change for another. */
  gstRegistrationId: id.nullable().default(null),
  isDefault: z.boolean(),
  isActive: z.boolean(),
};
export const createWarehouseSchema = z.strictObject(warehouseFields);
export const updateWarehouseSchema = z.strictObject({ ...warehouseFields, rowVersion });
export const warehouseSchema = z.object({ id, ...warehouseFields, rowVersion });
export type Warehouse = z.infer<typeof warehouseSchema>;

// Items ---------------------------------------------------------------------------

export const ITEM_KINDS = ['stocked', 'service'] as const;
const quantity = positive(amount(12, 3));
const price = amount(12, 4);
const itemFields = {
  name: nameSchema,
  sku: optional(z.string().trim().toUpperCase().max(50)),
  barcode: optional(text(50)),
  kind: z.enum(ITEM_KINDS),
  hsnCode: optional(hsnCode),
  groupId: id.nullable(),
  unitId: id,
  /** Larger packs, in stock units: a box of 12 pieces has quantity 12. */
  packs: z.array(z.strictObject({ unitId: id, quantity })).max(10),
  mrp: optional(amount(12, 2)),
  salePrice: optional(price),
  trackBatch: z.boolean(),
  trackExpiry: z.boolean(),
  /** Goods of this item are held on arrival until someone has checked them. */
  checkOnArrival: z.boolean().default(false),
  /** Each piece has a number of its own. */
  trackSerial: z.boolean().default(false),
  warrantyMonths: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().int().min(1).max(600).nullable()).default(null),
  isActive: z.boolean(),
};
type ItemFields = z.infer<z.ZodObject<typeof itemFields>>;
const itemRules = <S extends z.ZodType<ItemFields>>(schema: S) =>
  schema
    .refine((i) => !i.trackExpiry || i.trackBatch, { path: ['trackExpiry'] })
    .refine((i) => i.kind === 'stocked' || !i.trackBatch, { path: ['trackBatch'] })
    .refine((i) => i.kind === 'stocked' || !i.checkOnArrival, { path: ['checkOnArrival'] })
    .refine((i) => i.kind === 'stocked' || !i.trackSerial, { path: ['trackSerial'] })
    .refine((i) => new Set([i.unitId, ...i.packs.map((p) => p.unitId)]).size === i.packs.length + 1, {
      path: ['packs'],
    });
export const itemInputSchema = itemRules(z.strictObject(itemFields));
export type ItemInput = z.infer<typeof itemInputSchema>;
export const updateItemSchema = itemRules(z.strictObject({ ...itemFields, rowVersion }));
export const itemSchema = z.object({
  id,
  ...itemFields,
  groupName: z.string().nullable(),
  unitCode: z.string(),
  rowVersion,
});
export type Item = z.infer<typeof itemSchema>;

export const STATUS_FILTERS = ['active', 'inactive', 'all'] as const;
const listQuery = {
  q: z.string().trim().max(100).default(''),
  status: z.enum(STATUS_FILTERS).default('active'),
};
const paging = { after: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) };
const page = <S extends z.ZodType>(row: S) => z.object({ items: z.array(row), nextAfter: id.nullable() });

export const itemFilterSchema = z.object({ ...listQuery, groupId: id.optional() });
export const itemQuerySchema = itemFilterSchema.extend(paging);
export const itemPageSchema = page(itemSchema);

// Price lists -----------------------------------------------------------------------

const priceListFields = { name: text(100).min(1), isActive: z.boolean() };
export const createPriceListSchema = z.strictObject(priceListFields);
export const updatePriceListSchema = z.strictObject({ ...priceListFields, rowVersion });
export const priceListSchema = z.object({ id, ...priceListFields, rowVersion });
export type PriceList = z.infer<typeof priceListSchema>;
export const priceListLineSchema = z.object({
  itemId: id,
  itemName: z.string(),
  standardPrice: z.string().nullable(),
  price: z.string(),
});
export type PriceListLine = z.infer<typeof priceListLineSchema>;
export const setPriceSchema = z.strictObject({ price });

// Salespeople and routes ----------------------------------------------------------------

const routeFields = { name: text(100).min(2), isActive: z.boolean() };
export const createRouteSchema = z.strictObject(routeFields);
export const updateRouteSchema = z.strictObject({ ...routeFields, rowVersion });
export const routeSchema = z.object({ id, ...routeFields, rowVersion });
export type Route = z.infer<typeof routeSchema>;
const percent = z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/).refine((v) => Number(v) <= 100);
const salespersonFields = {
  name: nameSchema,
  phone: optional(phone),
  /** Their own login, for taking orders on the phone. */
  userId: id.nullable(),
  /** Percent of what they sold before GST. */
  commission: percent,
  isActive: z.boolean(),
};
export const createSalespersonSchema = z.strictObject(salespersonFields);
export const updateSalespersonSchema = z.strictObject({ ...salespersonFields, rowVersion });
export type SalespersonInput = z.infer<typeof createSalespersonSchema>;
export const salespersonSchema = z.object({
  id,
  ...salespersonFields,
  /** `null`: only people who manage salespeople see it. */
  commission: z.string().nullable(),
  rowVersion,
});
export type Salesperson = z.infer<typeof salespersonSchema>;
/** Members whose login can be given to a salesperson. */
export const salespersonLoginsSchema = z.array(z.object({ userId: id, name: z.string() }));

// Customers and suppliers --------------------------------------------------------------

export const PARTY_KINDS = ['customer', 'supplier'] as const;
export type PartyKind = (typeof PARTY_KINDS)[number];
/** Exports are outside v1, so there is no overseas type yet. */
export const GST_TREATMENTS = ['registered', 'composition', 'sez', 'unregistered'] as const;

const address = z.strictObject({
  label: text(50).min(1),
  line1: optional(text(200)),
  line2: optional(text(200)),
  city: optional(text(100)),
  stateCode: stateSchema.nullable(),
  pincode: optional(pincode),
});
export type PartyAddress = z.infer<typeof address>;
const credit = z.strictObject({
  /** `null` means no limit. */
  limit: optional(amount(12, 2)),
  days: z.number().int().min(0).max(365),
});
/** As the GST portal showed it, typed in by the person who looked. */
export const GSTIN_STATUSES = ['active', 'suspended', 'cancelled'] as const;
export type GstinStatus = (typeof GSTIN_STATUSES)[number];
const gstinCheck = z.strictObject({
  status: z.enum(GSTIN_STATUSES),
  checkedOn: dateSchema.refine((date) => date <= todayInIndia(), 'In the future'),
  legalName: optional(text(200)),
});

const partyFields = {
  name: nameSchema,
  isCustomer: z.boolean(),
  isSupplier: z.boolean(),
  gstTreatment: z.enum(GST_TREATMENTS),
  gstin: optional(gstin),
  contactName: optional(text(100)),
  phone: optional(phone),
  email: optional(email),
  priceListId: id.nullable(),
  /** The first address is the billing address. */
  addresses: z.array(address).max(20),
  isActive: z.boolean(),
};
type PartyFields = z.infer<z.ZodObject<typeof partyFields>>;
const partyRules = <S extends z.ZodType<PartyFields>>(schema: S) =>
  schema
    .refine((p) => p.isCustomer || p.isSupplier, { path: ['isCustomer'] })
    .refine((p) => (p.gstin !== null) === (p.gstTreatment !== 'unregistered'), { path: ['gstin'] })
    // Only the billing address. Goods may well be sent to another state.
    .refine((p) => !p.gstin || !p.addresses[0]?.stateCode || p.addresses[0].stateCode === stateOfGstin(p.gstin), {
      path: ['addresses', 0, 'stateCode'],
      message: 'Not the state of the GSTIN',
    });
/** Leave `credit` out to keep it as it is; sending it needs its own permission. */
const partyInput = z.strictObject({
  ...partyFields,
  credit: credit.optional(),
  /** Who sells to this customer, and where they live on the round. Leave out to keep. */
  salespersonId: id.nullable().optional(),
  routeId: id.nullable().optional(),
  /** Whether they are reminded of overdue bills by themselves. Leave out to keep. */
  reminders: z.boolean().optional(),
  /** Leave out to keep, unless the GSTIN changes: then it is forgotten. */
  gstinCheck: gstinCheck.nullable().optional(),
});
export const partyInputSchema = partyRules(partyInput);
export type PartyInput = z.infer<typeof partyInputSchema>;
export const updatePartySchema = partyRules(
  partyInput.extend({ rowVersion }),
);
export const partySchema = z.object({
  id,
  ...partyFields,
  salespersonId: id.nullable(),
  routeId: id.nullable(),
  reminders: z.boolean(),
  gstinCheck: gstinCheck.nullable(),
  /** `null` when the reader may not see credit terms. */
  credit: credit.nullable(),
  rowVersion,
});
export type Party = z.infer<typeof partySchema>;
export const partyFilterSchema = z.object({ ...listQuery, kind: z.enum(PARTY_KINDS) });
export const partyQuerySchema = partyFilterSchema.extend(paging);
export const partyPageSchema = page(partySchema);

// Search ----------------------------------------------------------------------------------

export const searchQuerySchema = z.object({ q: z.string().trim().min(1).max(100) });
/** Documents that the search box finds by their number. */
export const FOUND_DOCUMENTS = [
  'sales_invoice', 'sales_order', 'quotation', 'delivery', 'credit_note', 'debit_note', 'purchase_requisition', 'rfq', 'purchase_order', 'goods_receipt',
  'supplier_bill', 'purchase_return', 'supplier_credit', 'freight_charge', 'self_invoice', 'pick_list', 'production_order', 'production_entry',
  'job_work_challan',
] as const;
export const searchResultSchema = z.array(
  z.object({
    kind: z.enum(['customer', 'supplier', 'item', ...FOUND_DOCUMENTS]),
    id,
    name: z.string(),
    /** Something to tell similar names apart: a GSTIN, phone or code. */
    detail: z.string().nullable(),
  }),
);
export type SearchResult = z.infer<typeof searchResultSchema>;

// Excel import --------------------------------------------------------------------------------

export const IMPORT_KINDS = ['customers', 'suppliers', 'items', 'customer_dues', 'supplier_dues', 'opening_stock', 'gstr2b'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

const PARTY_COLUMNS = [
  'name',
  'gstin',
  'gstTreatment',
  'contactName',
  'phone',
  'email',
  'line1',
  'line2',
  'city',
  'stateCode',
  'pincode',
] as const;
/** Columns an Excel file can fill, in the order used by the template and exports. */
const DUES_COLUMNS = ['partyName', 'billNumber', 'billDate', 'dueDate', 'dueAmount'] as const;
export const IMPORT_COLUMNS = {
  customer_dues: DUES_COLUMNS,
  supplier_dues: DUES_COLUMNS,
  opening_stock: ['itemName', 'warehouse', 'batchNumber', 'expiryDate', 'quantity', 'unitCost'],
  gstr2b: ['supplierGstin', 'supplierName', 'documentKind', 'billNumber', 'billDate', 'taxable', 'igst', 'cgst', 'sgst', 'cess'],
  customers: [...PARTY_COLUMNS, 'creditLimit', 'creditDays', 'priceList', 'salesperson', 'route'],
  suppliers: PARTY_COLUMNS,
  items: [
    'name',
    'sku',
    'barcode',
    'hsnCode',
    'group',
    'unit',
    'packUnit',
    'packQuantity',
    'mrp',
    'salePrice',
    'kind',
    'trackBatch',
    'trackExpiry',
  ],
} as const satisfies Record<ImportKind, readonly string[]>;
export type ImportColumn = (typeof IMPORT_COLUMNS)[ImportKind][number];
const ALL_COLUMNS = [...new Set(Object.values(IMPORT_COLUMNS).flat())] as [
  ImportColumn,
  ...ImportColumn[],
];
export const importColumnSchema = z.enum(ALL_COLUMNS);
export const REQUIRED_COLUMNS: Record<ImportKind, readonly ImportColumn[]> = {
  customers: ['name'],
  suppliers: ['name'],
  items: ['name', 'unit'],
  customer_dues: ['partyName', 'billNumber', 'billDate', 'dueAmount'],
  supplier_dues: ['partyName', 'billNumber', 'billDate', 'dueAmount'],
  opening_stock: ['itemName', 'quantity', 'unitCost'],
  gstr2b: ['supplierGstin', 'billNumber', 'billDate', 'taxable'],
};

export const IMPORT_STATUSES = ['mapping', 'review', 'importing', 'done', 'cancelled', 'failed'] as const;
export const IMPORT_PROBLEMS = [
  'required',
  'invalid',
  'unknown',
  'duplicate',
  'exists',
  'not_allowed',
  'check_gstin',
] as const;
/** Shown to the person, but does not stop the import. */
export const IMPORT_WARNINGS: readonly (typeof IMPORT_PROBLEMS)[number][] = ['check_gstin'];

/** For each of our columns, the position of the column in the file. */
const mapping = z.partialRecord(importColumnSchema, z.number().int().min(0).max(99));
export type ImportMapping = z.infer<typeof mapping>;
export const importJobSchema = z.object({
  id,
  kind: z.enum(IMPORT_KINDS),
  fileName: z.string(),
  status: z.enum(IMPORT_STATUSES),
  /** Column titles found in the file. */
  headers: z.array(z.string()),
  /** The first rows of the file, to help match the columns. */
  sample: z.array(z.array(z.string())),
  /** Columns this person may fill. */
  columns: z.array(importColumnSchema),
  mapping,
  updateExisting: z.boolean(),
  counts: z.object({
    total: z.number().int(),
    create: z.number().int(),
    update: z.number().int(),
    error: z.number().int(),
    warning: z.number().int(),
    skipped: z.number().int(),
  }),
  createdAt: z.iso.datetime(),
});
export type ImportJob = z.infer<typeof importJobSchema>;
export const importSummarySchema = importJobSchema.pick({
  id: true,
  kind: true,
  fileName: true,
  status: true,
  createdAt: true,
});
export type ImportSummary = z.infer<typeof importSummarySchema>;
export const importUploadQuerySchema = z.object({
  kind: z.enum(IMPORT_KINDS),
  fileName: z.string().trim().min(1).max(200),
  /** Whose GSTR-2B the file is. Empty: the main GSTIN. */
  gstRegistrationId: id.optional(),
});
export const importKindQuerySchema = z.object({ kind: z.enum(IMPORT_KINDS) });
export const importMappingSchema = z.strictObject({ mapping, updateExisting: z.boolean() });

export const importRowSchema = z.object({
  rowNumber: z.number().int(),
  status: z.enum(['ok', 'error', 'skipped']),
  action: z.enum(['create', 'update']).nullable(),
  values: z.partialRecord(importColumnSchema, z.string()),
  problems: z.array(z.object({ column: importColumnSchema, problem: z.enum(IMPORT_PROBLEMS) })),
});
export type ImportRow = z.infer<typeof importRowSchema>;
export const importRowsQuerySchema = z.object({
  show: z.enum(['problems', 'all']).default('all'),
  after: z.coerce.number().int().min(0).default(0),
});
export const importRowsPageSchema = z.object({
  items: z.array(importRowSchema),
  nextAfter: z.number().int().nullable(),
});
export const importRowFixSchema = z.strictObject({
  values: z.partialRecord(importColumnSchema, z.string().max(500)),
  skip: z.boolean(),
});
