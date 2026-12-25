import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { percentSchema, quantitySchema } from './documents.ts';
import { nameSchema } from './masters.ts';
import { decimal } from './money.ts';

/** Offers of the seller: "buy 10, get 1 free" or "5% off from 100 pieces". */

const id = z.uuid();
const fields = {
  name: nameSchema,
  /** What must be bought, in the item's own unit. */
  itemId: id,
  buyQuantity: quantitySchema,
  /** Free goods for every full `buyQuantity`. Otherwise a discount on all of it. */
  freeItemId: id.nullable(),
  freeQuantity: quantitySchema.nullable(),
  discount: percentSchema.refine((v) => Number(v) > 0 && Number(v) < 100).nullable(),
  /** Only for customers with this price list. `null`: for everyone. */
  priceListId: id.nullable(),
  validFrom: dateSchema,
  validTo: dateSchema.nullable(),
  isActive: z.boolean(),
};
type Fields = z.infer<z.ZodObject<typeof fields>>;
const checkScheme = (scheme: Fields, ctx: z.RefinementCtx) => {
  const wrong = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (scheme.discount === null) {
    if (!scheme.freeItemId) wrong('freeItemId', 'Choose what is free');
    if (!scheme.freeQuantity) wrong('freeQuantity', 'How many are free?');
  } else if (scheme.freeItemId || scheme.freeQuantity) wrong('discount', 'Either free goods or a discount');
  if (scheme.validTo && scheme.validTo < scheme.validFrom) wrong('validTo', 'Before the first day');
};
const rowVersion = z.number().int();
export const createSchemeSchema = z.strictObject(fields).superRefine(checkScheme);
export const updateSchemeSchema = z.strictObject({ ...fields, rowVersion }).superRefine(checkScheme);
export type SchemeInput = z.infer<typeof createSchemeSchema>;
export const schemeSchema = z.object({
  id,
  ...fields,
  rowVersion,
  item: z.string(),
  unit: z.string(),
  freeItem: z.string().nullable(),
  freeUnit: z.string().nullable(),
  priceList: z.string().nullable(),
});
export type Scheme = z.infer<typeof schemeSchema>;

export const applySchemesSchema = z.strictObject({
  partyId: id.nullable(),
  date: dateSchema,
  /** What is paid for. Free lines are left out. */
  lines: z.array(z.strictObject({ itemId: id, unitId: id, quantity: quantitySchema })).max(200),
});
export const schemeResultSchema = z.object({
  /** A discount on every line of this item. */
  discounts: z.array(z.object({ itemId: id, discount: z.string(), scheme: z.string() })),
  /** In the item's own unit. */
  free: z.array(z.object({ itemId: id, quantity: z.string(), scheme: z.string() })),
});
export type SchemeResult = z.infer<typeof schemeResultSchema>;

export type SchemeRule = Pick<Fields, 'name' | 'itemId' | 'buyQuantity' | 'freeItemId' | 'freeQuantity' | 'discount' | 'priceListId'>;

/**
 * What the schemes give for these goods. Lines of one item count together. Of several schemes of one
 * kind for an item, the one with the highest step reached counts, and it does not add to a lower step.
 */
export function applySchemes(rules: readonly SchemeRule[], bought: readonly { itemId: string; quantity: string }[]): SchemeResult {
  const totals = new Map<string, ReturnType<typeof decimal>>();
  for (const { itemId, quantity } of bought) totals.set(itemId, (totals.get(itemId) ?? decimal('0')).plus(quantity));
  const discounts: SchemeResult['discounts'] = [];
  const free = new Map<string, SchemeResult['free'][number]>();
  for (const [itemId, total] of totals) {
    const best = (ofFreeGoods: boolean) =>
      rules
        .filter((rule) => rule.itemId === itemId && (rule.discount === null) === ofFreeGoods && total.greaterThanOrEqualTo(rule.buyQuantity))
        // At the same step, an offer made to the customer's own price list comes first.
        .toSorted((a, b) => decimal(b.buyQuantity).comparedTo(a.buyQuantity) || Number(b.priceListId !== null) - Number(a.priceListId !== null) || a.name.localeCompare(b.name))[0];
    const cut = best(false);
    if (cut?.discount) discounts.push({ itemId, discount: cut.discount, scheme: cut.name });
    const gift = best(true);
    if (!gift?.freeItemId || !gift.freeQuantity) continue;
    const quantity = total.dividedBy(gift.buyQuantity).floor().times(gift.freeQuantity);
    const before = free.get(gift.freeItemId);
    free.set(gift.freeItemId, {
      itemId: gift.freeItemId,
      quantity: quantity.plus(before?.quantity ?? '0').toFixed(),
      scheme: before && before.scheme !== gift.name ? `${before.scheme}, ${gift.name}` : gift.name,
    });
  }
  return { discounts, free: [...free.values()] };
}
