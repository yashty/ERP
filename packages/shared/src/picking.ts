import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { quantitySchema } from './documents.ts';

/** Pick lists, boxes, and what a scanned code means. */

const id = z.uuid();

/** Why fewer goods were picked than asked for. */
export const SHORT_REASONS = ['not_found', 'damaged', 'later'] as const;
export type ShortReason = (typeof SHORT_REASONS)[number];
export const PICK_STATES = ['open', 'done', 'sent', 'cancelled'] as const;

export const waitingQuerySchema = z.object({ warehouseId: id });
/** Orders with goods that nobody was asked to pick yet. */
export const waitingOrdersSchema = z.array(
  z.object({
    id,
    number: z.string().nullable(),
    date: dateSchema,
    dueDate: dateSchema.nullable(),
    party: z.string(),
    items: z.number().int(),
    /** Whether the warehouse has the goods, and nobody else keeps them. */
    stock: z.enum(['all', 'some', 'none']),
  }),
);
export type WaitingOrder = z.infer<typeof waitingOrdersSchema>[number];

export const createPickListSchema = z.strictObject({ warehouseId: id, orderIds: z.array(id).min(1).max(50) });

export const pickListRowSchema = z.object({
  id,
  number: z.string().nullable(),
  state: z.enum(PICK_STATES),
  warehouse: z.string(),
  orders: z.string(),
  lines: z.number().int(),
  /** Lines with nothing left to pick. */
  ready: z.number().int(),
  at: z.string(),
  who: z.string(),
});
export type PickListRow = z.infer<typeof pickListRowSchema>;

export const pickLineSchema = z.object({
  id,
  orderId: id,
  itemId: id,
  item: z.string(),
  sku: z.string().nullable(),
  barcode: z.string().nullable(),
  /** The item's own unit. */
  unit: z.string(),
  batchId: id.nullable(),
  batch: z.string().nullable(),
  expiryDate: dateSchema.nullable(),
  /** `null`: on no shelf. */
  shelf: z.string().nullable(),
  quantity: z.string(),
  picked: z.string(),
  shortReason: z.enum(SHORT_REASONS).nullable(),
});
export type PickLine = z.infer<typeof pickLineSchema>;
const boxLines = z.array(z.strictObject({ lineId: id, quantity: quantitySchema }));
export const pickListSchema = z.object({
  id,
  number: z.string().nullable(),
  state: z.enum(PICK_STATES),
  rowVersion: z.number().int(),
  warehouse: z.string(),
  at: z.string(),
  who: z.string(),
  /** The way people walk: shelf by shelf. */
  lines: z.array(pickLineSchema),
  orders: z.array(
    z.object({
      id,
      number: z.string().nullable(),
      party: z.string(),
      /** All its goods left with an invoice or a delivery, or are free again. */
      sent: z.boolean(),
      boxes: z.array(boxLines),
    }),
  ),
});
export type PickList = z.infer<typeof pickListSchema>;

export const pickSchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        lineId: id,
        /** Picked now, on top of what was picked before. Less than zero puts goods back. */
        add: z.string().trim().regex(/^-?\d{1,12}(\.\d{1,3})?$/).refine((v) => /[1-9]/.test(v), 'Enter more than zero'),
      }),
    )
    .min(1)
    .max(500),
});
export type PickInput = z.infer<typeof pickSchema>;
export const finishPickSchema = z.strictObject({
  /** Needed for each line that was not picked in full. */
  short: z.array(z.strictObject({ lineId: id, reason: z.enum(SHORT_REASONS) })).max(500),
});
export const packSchema = z.strictObject({
  /** Replaces the boxes of this order. The first one is box 1. */
  boxes: z.array(boxLines.min(1).max(500)).max(200),
  rowVersion: z.number().int(),
});
export type PackInput = z.infer<typeof packSchema>;

export const LABEL_SIZES = ['sheet', 'roll'] as const;
export type LabelSize = (typeof LABEL_SIZES)[number];
/** Labels of 3 across and 8 down on A4, or one after the other on a roll of 50 × 25 mm. */
export const LABELS_ON_SHEET = 24;
export const labelQuerySchema = z.object({ size: z.enum(LABEL_SIZES).default('sheet') });
export const itemLabelQuerySchema = labelQuerySchema.extend({
  batchId: id.optional(),
  copies: z.coerce.number().int().min(1).max(500).default(LABELS_ON_SHEET),
});
export const shelfLabelQuerySchema = labelQuerySchema.extend({ shelfId: id.optional() });

// What a scanned code means -----------------------------------------------------------

/** The code on the label of a batch. */
export const batchCode = (itemCode: string, batch: string) => `${itemCode}/${batch}`;

const digits = /^\d+$/;
/** Some scanners give an American code (UPC) with a zero in front, and some without. */
export function sameCode(a: string, b: string | null): boolean {
  if (b === null) return false;
  if (a.toUpperCase() === b.toUpperCase()) return true;
  return digits.test(a) && digits.test(b) && a.length >= 12 && b.length >= 12 && a.replace(/^0+/, '') === b.replace(/^0+/, '');
}

interface Scannable {
  id: string;
  sku: string | null;
  barcode: string | null;
  batch: string | null;
  shelf: string | null;
  /** How many are still wanted here. */
  left: string;
}
export type Scanned<T> =
  | { is: 'line'; line: T }
  /** The item is right, and someone has to look at the batch. */
  | { is: 'batch'; line: T }
  | { is: 'shelf'; shelf: string }
  | { is: 'wrong_batch' | 'enough' | 'unknown' };

/** Finds the line a code belongs to. Lines of the shelf the person stands at come first. */
export function readScan<T extends Scannable>(code: string, lines: readonly T[], shelf: string | null = null): Scanned<T> {
  const text = code.trim();
  const open = (line: T) => Number(line.left) > 0;
  const best = (found: readonly T[]) => found.find((line) => open(line) && shelf !== null && line.shelf === shelf) ?? found.find(open);
  const codes = (line: T) => [line.barcode, line.sku].filter((c) => c !== null);
  const exact = lines.filter((line) => codes(line).some((c) => (line.batch === null ? sameCode(text, c) : sameCode(text, batchCode(c, line.batch)))));
  if (exact.length > 0) {
    const line = best(exact);
    return line ? { is: 'line', line } : { is: 'enough' };
  }
  const items = lines.filter((line) => line.batch !== null && codes(line).some((c) => sameCode(text, c)));
  if (items.length > 0) {
    const line = best(items);
    return line ? { is: 'batch', line } : { is: 'enough' };
  }
  if (lines.some((line) => line.batch !== null && codes(line).some((c) => text.toUpperCase().startsWith(batchCode(c, '').toUpperCase())))) return { is: 'wrong_batch' };
  const place = lines.find((line) => line.shelf !== null && sameCode(text, line.shelf))?.shelf;
  return place ? { is: 'shelf', shelf: place } : { is: 'unknown' };
}
