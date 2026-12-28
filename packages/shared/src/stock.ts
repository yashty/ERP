import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { batchInputSchema, documentHead, documentTextSchema, gstAmounts, lineHead, priceSchema, quantitySchema } from './documents.ts';

const id = z.uuid();
const page = <T extends z.ZodType>(row: T) => z.object({ items: z.array(row), nextAfter: z.string().nullable() });
const after = z.string().regex(/^\d{1,9}$/).optional();

export const stockQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  warehouseId: id.optional(),
  /** `low`: under the reorder level. */
  show: z.enum(['in_stock', 'all', 'low']).default('in_stock'),
  after,
});
export type StockQuery = z.infer<typeof stockQuerySchema>;
export const stockRowSchema = z.object({
  itemId: id,
  name: z.string(),
  sku: z.string().nullable(),
  unit: z.string(),
  quantity: z.string(),
  /** On sales orders and not sent yet. */
  promised: z.string(),
  /** `null` when the reader may not see costs. */
  value: z.string().nullable(),
  reorderLevel: z.string().nullable(),
});
export type StockRow = z.infer<typeof stockRowSchema>;
export const stockPageSchema = page(stockRowSchema);

export const STOCK_SOURCES = [
  'goods_receipt',
  'supplier_bill',
  'purchase_return',
  'supplier_credit',
  'freight_charge',
  'stock_transfer',
  'stock_adjustment',
  'production',
  'job_work_challan',
  'job_work_return',
  'delivery',
  'sales_invoice',
  'credit_note',
] as const;
export type StockSource = (typeof STOCK_SOURCES)[number];
export const batchSchema = z.object({
  batchId: id.nullable(),
  number: z.string().nullable(),
  expiryDate: dateSchema.nullable(),
  mrp: z.string().nullable(),
});
export const stockCardSchema = z.object({
  itemId: id,
  name: z.string(),
  unit: z.string(),
  trackBatch: z.boolean(),
  quantity: z.string(),
  value: z.string().nullable(),
  averageCost: z.string().nullable(),
  reorder: z.object({ level: z.string(), orderQuantity: z.string() }).nullable(),
  places: z.array(
    batchSchema.extend({
      warehouseId: id,
      warehouse: z.string(),
      quantity: z.string(),
      /** What is on shelves. The rest of the quantity is unsorted. */
      shelves: z.array(z.object({ code: z.string(), quantity: z.string() })),
      /** Picked for orders and not sent yet. These are on no shelf. */
      waiting: z.string(),
    }),
  ),
  /** The least each warehouse should hold. */
  levels: z.array(z.object({ warehouseId: id, minimum: z.string(), fillTo: z.string() })),
});
export type StockCard = z.infer<typeof stockCardSchema>;
export const movementSchema = z.object({
  id,
  date: dateSchema,
  source: z.enum(STOCK_SOURCES),
  sourceId: id,
  number: z.string().nullable(),
  warehouse: z.string(),
  batch: z.string().nullable(),
  quantity: z.string(),
  value: z.string().nullable(),
  /** Company stock after this movement, in posting order. */
  balance: z.string(),
  cancels: z.boolean(),
});
export type Movement = z.infer<typeof movementSchema>;
export const movementQuerySchema = z.object({ after });
export const movementPageSchema = page(movementSchema);

export const expiringQuerySchema = z.object({ days: z.coerce.number().int().min(0).max(730).default(90) });
export const expiringSchema = z.array(
  z.object({
    itemId: id,
    item: z.string(),
    unit: z.string(),
    warehouse: z.string(),
    batch: z.string(),
    expiryDate: dateSchema,
    quantity: z.string(),
  }),
);
export type Expiring = z.infer<typeof expiringSchema>;
export const reorderSchema = z.strictObject({
  /** `null` stops the reminders. */
  rule: z.strictObject({ level: z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/), orderQuantity: quantitySchema }).nullable(),
});

export const stockSettingSchema = z.object({ allowNegativeStock: z.boolean(), rowVersion: z.number().int() });
export type StockSetting = z.infer<typeof stockSettingSchema>;

/** Goods leaving. Without a batch, the batches that expire first are used. */
export const issueLineSchema = z.strictObject({
  itemId: id,
  unitId: id,
  quantity: quantitySchema,
  batchId: id.nullable().default(null),
});
export type IssueLine = z.infer<typeof issueLineSchema>;

export const createTransferSchema = z
  .strictObject({
    date: dateSchema,
    fromWarehouseId: id,
    toWarehouseId: id,
    /** False when the goods are still on the way. */
    received: z.boolean(),
    notes: documentTextSchema(500),
    /** Prices are needed when the two warehouses have different GSTINs: it is then a taxed supply. */
    lines: z.array(issueLineSchema.extend({ price: priceSchema.nullable().default(null) })).min(1).max(200),
  })
  .refine((t) => t.fromWarehouseId !== t.toWarehouseId, { path: ['toWarehouseId'], message: 'Choose another warehouse' });
export type TransferInput = z.infer<typeof createTransferSchema>;
export const transferSchema = z.object({
  ...documentHead,
  from: z.string(),
  to: z.string(),
  receivedDate: dateSchema.nullable(),
  /** For goods sent to another GSTIN: the tax invoice. */
  supply: z
    .object({
      fromGstin: z.string().nullable(),
      toGstin: z.string().nullable(),
      goodsTotal: z.string(),
      cgst: z.string(),
      sgst: z.string(),
      igst: z.string(),
      cess: z.string(),
      total: z.string(),
    })
    .nullable(),
  lines: z.array(z.object({ ...lineHead, price: z.string().nullable(), amount: z.string().nullable(), gstRate: z.string().nullable() })),
});
export type Transfer = z.infer<typeof transferSchema>;
export const receiveTransferSchema = z.strictObject({ date: dateSchema });

export const ADJUSTMENT_REASONS = ['found', 'lost', 'damaged', 'expired', 'sample', 'opening'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];
/** These bring goods in. All other reasons take them out. */
export const INCOMING_REASONS: readonly string[] = ['found', 'opening'];
export const createAdjustmentSchema = z
  .strictObject({
    date: dateSchema,
    warehouseId: id,
    reason: z.enum(ADJUSTMENT_REASONS),
    notes: documentTextSchema(500),
    /** GST credit given back on these goods, if the company's CA says so. */
    ...gstAmounts,
    lines: z
      .array(
        z.strictObject({
          itemId: id,
          unitId: id,
          quantity: quantitySchema,
          batchId: id.nullable().default(null),
          /** For goods coming in with a batch that is new. */
          batch: batchInputSchema.nullable().default(null),
          /** Cost of one unit of the line. Empty: the present average. */
          unitCost: z.preprocess((v) => (v === '' ? null : v), priceSchema.nullable()).default(null),
        }),
      )
      .min(1)
      .max(200),
  })
  .superRefine((a, ctx) => {
    if (a.reason !== 'opening') return;
    a.lines.forEach((line, index) => {
      if (line.unitCost === null) ctx.addIssue({ code: 'custom', path: ['lines', index, 'unitCost'], message: 'Enter the cost' });
    });
  });
export type AdjustmentInput = z.infer<typeof createAdjustmentSchema>;
export const adjustmentSchema = z.object({
  ...documentHead,
  warehouse: z.string(),
  reason: z.enum([...ADJUSTMENT_REASONS, 'count']),
  total: z.string().nullable(),
  lines: z.array(z.object({ ...lineHead, value: z.string().nullable() })),
});
export type Adjustment = z.infer<typeof adjustmentSchema>;

export const createCountSchema = z.strictObject({
  date: dateSchema,
  warehouseId: id,
  groupId: id.nullable(),
  /** One shelf, or the goods on none. Empty: the whole warehouse. */
  place: z.union([id, z.literal('unsorted')]).nullable().default(null),
  notes: documentTextSchema(500),
});
export const countSchema = z.object({
  id,
  date: dateSchema,
  warehouse: z.string(),
  notes: z.string().nullable(),
  status: z.enum(['open', 'posted', 'cancelled']),
  rowVersion: z.number().int(),
  /** Each line is about one shelf, or about unsorted goods. */
  byShelf: z.boolean(),
  lines: z.array(
    z.object({
      shelf: z.string().nullable(),
      lineNo: z.number().int(),
      item: z.string(),
      sku: z.string().nullable(),
      unit: z.string(),
      batch: z.string().nullable(),
      expected: z.string(),
      counted: z.string().nullable(),
    }),
  ),
});
export type StockCount = z.infer<typeof countSchema>;
export const countListSchema = z.array(
  countSchema.omit({ lines: true, rowVersion: true, byShelf: true }).extend({ lines: z.number().int(), counted: z.number().int() }),
);
export type StockCountRow = z.infer<typeof countListSchema>[number];
export const saveCountSchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        lineNo: z.number().int(),
        counted: z.preprocess((v) => (v === '' ? null : v), z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/).nullable()),
      }),
    )
    .min(1)
    .max(5000),
});

// Quality checks on arrival ------------------------------------------------------------------

export const qualityQuerySchema = z.object({ show: z.enum(['open', 'all']).default('open') });
export const qualityResultSchema = z
  .strictObject({
    passed: z.preprocess((v) => (v === '' ? '0' : v), z.string().regex(/^\d{1,12}(\.\d{1,3})?$/)),
    rejected: z.preprocess((v) => (v === '' ? '0' : v), z.string().regex(/^\d{1,12}(\.\d{1,3})?$/)),
    /** Why goods were turned down. */
    note: z.string().trim().max(200).nullable().default(null),
  })
  .refine((r) => Number(r.passed) + Number(r.rejected) > 0, { path: ['passed'], message: 'Enter a quantity' })
  .refine((r) => Number(r.rejected) === 0 || !!r.note, { path: ['note'], message: 'Say what is wrong' });
export const qualityListSchema = z.array(
  z.object({
    id: z.uuid(),
    itemId: z.uuid(),
    item: z.string(),
    unit: z.string(),
    warehouse: z.string(),
    batch: z.string().nullable(),
    /** The receipt or bill the goods came with. */
    number: z.string().nullable(),
    supplier: z.string().nullable(),
    date: z.string(),
    quantity: z.string(),
    /** Not looked at yet. */
    pending: z.string(),
    /** Turned down and still here: send back to the supplier, or write off. */
    rejected: z.string(),
  }),
);
export type QualityList = z.infer<typeof qualityListSchema>;
