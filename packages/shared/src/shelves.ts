import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { quantitySchema } from './documents.ts';
import { STOCK_SOURCES } from './stock.ts';

const id = z.uuid();
const after = z.string().regex(/^\d{1,9}$/).optional();
const page = <T extends z.ZodType>(row: T) => z.object({ items: z.array(row), nextAfter: z.string().nullable() });

/** The name on the label, such as A-02-3. */
export const shelfCodeSchema = z.string().trim().toUpperCase().regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ./_-]{0,19}$/u);
export const MAX_NEW_SHELVES = 500;

/** Reads "A-01 to A-20, B-1". Gives nothing back when a part makes no sense, or there are too many. */
export function readShelfCodes(text: string): string[] | null {
  const codes = new Set<string>();
  for (const part of text.split(/[,;\n]/).map((p) => p.trim()).filter(Boolean)) {
    const [from = '', to, ...more] = part.split(/\s+(?:to|से)\s+/i);
    if (more.length > 0) return null;
    let found = [from];
    if (to !== undefined) {
      const [, before = '', first = ''] = /^(.*?)(\d{1,6})$/.exec(from) ?? [];
      const [, same = '', last = ''] = /^(.*?)(\d{1,6})$/.exec(to) ?? [];
      const count = Number(last) - Number(first) + 1;
      if (!first || !last || same.toUpperCase() !== before.toUpperCase() || count < 1 || count > MAX_NEW_SHELVES) return null;
      found = Array.from({ length: count }, (_, i) => before + String(Number(first) + i).padStart(first.length, '0'));
    }
    for (const code of found) {
      const read = shelfCodeSchema.safeParse(code);
      if (!read.success) return null;
      codes.add(read.data);
    }
  }
  return codes.size > 0 && codes.size <= MAX_NEW_SHELVES ? [...codes] : null;
}

export const shelfSchema = z.object({
  id,
  code: z.string(),
  isActive: z.boolean(),
  rowVersion: z.number().int(),
  /** How many different goods are on it. */
  goods: z.number().int(),
});
export type Shelf = z.infer<typeof shelfSchema>;
export const createShelvesSchema = z.strictObject({ codes: z.array(shelfCodeSchema).min(1).max(MAX_NEW_SHELVES) });
export const updateShelfSchema = z.strictObject({ code: shelfCodeSchema, isActive: z.boolean(), rowVersion: z.number().int() });

export const shelfStockQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  /** A shelf, or the goods on none. Empty: everything in the warehouse. */
  place: z.union([id, z.literal('unsorted')]).optional(),
  after,
});
export type ShelfStockQuery = z.infer<typeof shelfStockQuerySchema>;
export const shelfStockRowSchema = z.object({
  itemId: id,
  item: z.string(),
  sku: z.string().nullable(),
  unit: z.string(),
  batchId: id.nullable(),
  batch: z.string().nullable(),
  expiryDate: dateSchema.nullable(),
  /** `null`: unsorted. */
  shelfId: id.nullable(),
  shelf: z.string().nullable(),
  quantity: z.string(),
  /** For unsorted goods: a shelf that already holds this item. */
  suggestedId: id.nullable(),
});
export type ShelfStockRow = z.infer<typeof shelfStockRowSchema>;
export const shelfStockPageSchema = page(shelfStockRowSchema);

export const moveOnShelvesSchema = z.strictObject({
  lines: z
    .array(
      z
        .strictObject({
          itemId: id,
          batchId: id.nullable(),
          /** `null`: unsorted. */
          fromShelfId: id.nullable(),
          toShelfId: id.nullable(),
          /** In the item's own unit. */
          quantity: quantitySchema,
        })
        .refine((line) => line.fromShelfId !== line.toShelfId, { path: ['toShelfId'], message: 'Choose another shelf' }),
    )
    .min(1)
    .max(200),
});
export type MoveOnShelves = z.infer<typeof moveOnShelvesSchema>;

export const SHELF_SOURCES = ['shelf_move', 'stock_count', 'pick', ...STOCK_SOURCES] as const;
export const shelfMovementSchema = z.object({
  id,
  at: z.string(),
  who: z.string(),
  item: z.string(),
  unit: z.string(),
  batch: z.string().nullable(),
  shelf: z.string(),
  quantity: z.string(),
  source: z.enum(SHELF_SOURCES),
  number: z.string().nullable(),
});
export type ShelfMovement = z.infer<typeof shelfMovementSchema>;
export const shelfMovementPageSchema = page(shelfMovementSchema);
export const shelfMovementQuerySchema = z.object({ after });

// Minimum stock in each warehouse -----------------------------------------------------

export const warehouseLevelSchema = z.strictObject({
  warehouseId: id,
  /** `null` removes the minimum. */
  rule: z
    .strictObject({ minimum: quantitySchema, fillTo: quantitySchema })
    .refine((rule) => Number(rule.fillTo) >= Number(rule.minimum), { path: ['fillTo'], message: 'Not less than the minimum' })
    .nullable(),
});
export type WarehouseLevelInput = z.infer<typeof warehouseLevelSchema>;
/** Goods under the minimum of a warehouse, and where they could come from. */
export const lowInWarehouseSchema = z.array(
  z.object({
    itemId: id,
    item: z.string(),
    unitId: id,
    unit: z.string(),
    warehouseId: id,
    warehouse: z.string(),
    inStock: z.string(),
    /** Sent from another warehouse, or ordered for this one, and not here yet. */
    onTheWay: z.string(),
    minimum: z.string(),
    needed: z.string(),
    /** Another warehouse that can spare some and keep its own minimum. */
    from: z.object({ warehouseId: id, warehouse: z.string(), quantity: z.string() }).nullable(),
    /** What no warehouse can spare. */
    toBuy: z.string(),
  }),
);
export type LowInWarehouse = z.infer<typeof lowInWarehouseSchema>;
