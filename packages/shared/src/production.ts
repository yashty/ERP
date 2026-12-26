import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { batchInputSchema, documentHead, documentTextSchema, percentSchema, priceSchema, quantitySchema } from './documents.ts';
import { decimal } from './money.ts';

/** Recipes, goods made in one step, and production orders. */

const id = z.uuid();
const rowVersion = z.number().int();
const after = z.string().regex(/^\d{1,9}$/).optional();
const page = <T extends z.ZodType>(row: T) => z.object({ items: z.array(row), nextAfter: z.string().nullable() });
const emptyIsNull = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? null : v), schema.nullable());

export const productionSettingSchema = z.strictObject({ on: z.boolean(), rowVersion });
export type ProductionSetting = z.infer<typeof productionSettingSchema>;

// Recipes -----------------------------------------------------------------------------

/** `make`: materials become the item. `apart`: the item becomes its parts. */
export const RECIPE_KINDS = ['make', 'apart'] as const;
export type RecipeKind = (typeof RECIPE_KINDS)[number];
export const RECIPE_ROLES = ['material', 'byproduct', 'part'] as const;
export type RecipeRole = (typeof RECIPE_ROLES)[number];

const recipeLineInput = z.strictObject({
  role: z.enum(RECIPE_ROLES),
  itemId: id,
  unitId: id,
  quantity: quantitySchema,
  /** Materials: how much more is used than the quantity says, in percent. */
  waste: z.preprocess((v) => (v === '' ? '0' : v), percentSchema).default('0'),
  /** By-products: what one unit is worth. */
  rate: emptyIsNull(priceSchema).default(null),
  /** Parts: their share of the cost, in percent. */
  share: emptyIsNull(percentSchema).default(null),
});
const recipeContent = {
  name: z.string().trim().min(1).max(100),
  itemId: id,
  /** For this many finished, or taken apart. */
  unitId: id,
  quantity: quantitySchema,
  /** Own labour and machines for one finished unit. `null`: not counted. */
  workRate: emptyIsNull(priceSchema).default(null).transform((v) => (v !== null && decimal(v).isZero() ? null : v)),
  notes: documentTextSchema(500).default(null),
  lines: z.array(recipeLineInput).min(1).max(100),
};
interface Content {
  kind: RecipeKind;
  itemId: string;
  workRate: string | null;
  lines: { role: RecipeRole; itemId: string; rate: string | null; share: string | null; waste: string }[];
}
function checkRecipe(recipe: Content, ctx: z.RefinementCtx): void {
  const wrong = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  const seen = new Set([recipe.itemId]);
  for (const [index, line] of recipe.lines.entries()) {
    if ((line.role === 'part') !== (recipe.kind === 'apart')) wrong(['lines', index, 'role'], 'Does not fit this kind of recipe');
    if (seen.has(line.itemId)) wrong(['lines', index, 'itemId'], 'An item can be in a recipe once');
    seen.add(line.itemId);
    if (line.role === 'byproduct' && line.rate === null) wrong(['lines', index, 'rate'], 'Enter what one is worth');
    if (line.role === 'part' && line.share === null) wrong(['lines', index, 'share'], 'Enter its share of the cost');
  }
  if (recipe.kind === 'make' && !recipe.lines.some((line) => line.role === 'material')) wrong(['lines'], 'Add a material');
  const shares = recipe.lines.reduce((sum, line) => sum.plus(line.share ?? '0'), decimal('0'));
  if (recipe.kind === 'apart' && !shares.equals(100)) wrong(['shares'], 'The shares must add up to 100');
}
export const createRecipeSchema = z.strictObject({ kind: z.enum(RECIPE_KINDS), ...recipeContent }).superRefine(checkRecipe);
export type RecipeInput = z.output<typeof createRecipeSchema>;
/** Another quantity or material makes a new version. Earlier orders keep theirs. */
export const updateRecipeSchema = z
  .strictObject({ kind: z.enum(RECIPE_KINDS), ...recipeContent, isActive: z.boolean(), rowVersion })
  .superRefine(checkRecipe);
export type RecipeUpdate = z.output<typeof updateRecipeSchema>;

export const recipeQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  kind: z.enum(RECIPE_KINDS).optional(),
  show: z.enum(['active', 'all']).default('active'),
  after,
});
export type RecipeQuery = z.infer<typeof recipeQuerySchema>;
export const recipeRowSchema = z.object({
  id,
  name: z.string(),
  kind: z.enum(RECIPE_KINDS),
  itemId: id,
  item: z.string(),
  version: z.number().int(),
  isActive: z.boolean(),
});
export type RecipeRow = z.infer<typeof recipeRowSchema>;
export const recipePageSchema = page(recipeRowSchema);
export type RecipePage = z.infer<typeof recipePageSchema>;
export const recipeSchema = recipeRowSchema.extend({
  rowVersion,
  /** Newest first. */
  versions: z.array(z.object({ number: z.number().int(), at: z.iso.datetime(), by: z.string() })),
  /** The version shown here. */
  shown: z.number().int(),
  unitId: id,
  unit: z.string(),
  quantity: z.string(),
  /** Rates are `null` too when the reader may not see costs. */
  workRate: z.string().nullable(),
  notes: z.string().nullable(),
  lines: z.array(
    z.object({
      id,
      role: z.enum(RECIPE_ROLES),
      itemId: id,
      item: z.string(),
      unitId: id,
      unit: z.string(),
      quantity: z.string(),
      waste: z.string(),
      rate: z.string().nullable(),
      share: z.string().nullable(),
    }),
  ),
});
export type Recipe = z.infer<typeof recipeSchema>;
export const recipeVersionQuerySchema = z.object({ version: z.coerce.number().int().min(1).max(100000).optional() });

// What is needed ------------------------------------------------------------------------

export const needQuerySchema = z.object({ warehouseId: id, unitId: id, quantity: quantitySchema });
export type NeedQuery = z.infer<typeof needQuerySchema>;
const goods = {
  itemId: id,
  item: z.string(),
  /** The item's own unit, which all quantities here use. */
  unitId: id,
  unit: z.string(),
  trackBatch: z.boolean(),
  trackExpiry: z.boolean(),
};
const supply = {
  /** In this warehouse now, without batches that have expired. */
  here: z.string(),
  /** Of these, not promised to customers or to other production orders. */
  free: z.string(),
  /** Missing: what is needed less what is free. */
  short: z.string(),
};
export const needSchema = z.object({
  kind: z.enum(RECIPE_KINDS),
  /** What is made, or taken apart. */
  main: z.object({ ...goods, ...supply, quantity: z.string() }),
  lines: z.array(z.object({ ...goods, ...supply, role: z.enum(RECIPE_ROLES), quantity: z.string() })),
});
export type Need = z.infer<typeof needSchema>;

// Goods made or taken apart in one step ---------------------------------------------------

const batchId = id.nullable().default(null);
const newBatch = batchInputSchema.nullable().default(null);
/** Quantities are in the item's own unit. Without a batch, materials come from the ones that expire first. */
const usedLine = z.strictObject({ itemId: id, quantity: quantitySchema, batchId });
const gainedLine = z.strictObject({ itemId: id, quantity: quantitySchema, batch: newBatch });

export const makeGoodsSchema = z.strictObject({
  date: dateSchema,
  warehouseId: id,
  recipeId: id,
  unitId: id,
  quantity: quantitySchema,
  notes: documentTextSchema(500).default(null),
  /** The batch that is made. */
  batch: newBatch,
  /** The batch that is taken apart. */
  batchId,
  /** What was really used, and what else came out. `null`: as the recipe says. */
  used: z.array(usedLine).max(200).nullable().default(null),
  gained: z.array(gainedLine).max(100).nullable().default(null),
});
export type MakeGoods = z.output<typeof makeGoodsSchema>;

export const ENTRY_ROLES = ['material', 'returned', 'product', 'byproduct'] as const;
export type EntryRole = (typeof ENTRY_ROLES)[number];
const entryLine = z.object({
  id,
  role: z.enum(ENTRY_ROLES),
  itemId: id,
  item: z.string(),
  unit: z.string(),
  batchId: id.nullable(),
  batch: z.string().nullable(),
  quantity: z.string(),
  value: z.string().nullable(),
});
/** Where the money went. `null` when the reader may not see costs. */
const entryCost = z
  .object({ materials: z.string(), work: z.string(), goods: z.string(), byproducts: z.string(), loss: z.string() })
  .nullable();
export const productionEntrySchema = z.object({
  ...documentHead,
  kind: z.enum(['make', 'apart', 'order']),
  warehouse: z.string(),
  recipe: z.string(),
  order: z.object({ id, number: z.string().nullable() }).nullable(),
  closesOrder: z.boolean(),
  workerChallan: z.object({ number: z.string(), date: dateSchema }).nullable(),
  lostQuantity: z.string(),
  lines: z.array(entryLine),
  cost: entryCost,
});
export type ProductionEntry = z.infer<typeof productionEntrySchema>;

/** The job worker's own challan, when they sent one with the goods. */
export const workerChallanSchema = z.strictObject({ number: z.string().trim().min(1).max(50), date: dateSchema }).nullable().default(null);

// Production orders -----------------------------------------------------------------------

const orderContent = {
  date: dateSchema,
  dueDate: emptyIsNull(dateSchema).default(null),
  warehouseId: id,
  recipeId: id,
  unitId: id,
  quantity: quantitySchema,
  notes: documentTextSchema(500).default(null),
  /** Changed for this order only. `null`: as the recipe says. */
  materials: z
    .array(z.strictObject({ itemId: id, unitId: id, quantity: quantitySchema }))
    .min(1)
    .max(100)
    .refine((lines) => new Set(lines.map((line) => line.itemId)).size === lines.length, 'An item can be in the list once')
    .nullable()
    .default(null),
  /** Made by someone outside, from our materials. `rate`: what they charge for one finished unit. */
  jobWork: z
    .strictObject({ partyId: id, rate: priceSchema, nature: z.string().trim().min(1).max(100) })
    .nullable()
    .default(null),
};
export const createProductionOrderSchema = z.strictObject(orderContent);
export type ProductionOrderInput = z.output<typeof createProductionOrderSchema>;
export const updateProductionOrderSchema = z.strictObject({ ...orderContent, rowVersion });

export const productionEntryInputSchema = z
  .strictObject({
    date: dateSchema,
    notes: documentTextSchema(500).default(null),
    used: z.array(usedLine).max(200).default([]),
    returned: z.array(usedLine).max(200).default([]),
    /** Finished goods, in their own unit. */
    made: z.strictObject({ quantity: quantitySchema, batch: newBatch }).nullable().default(null),
    byproducts: z.array(gainedLine).max(100).default([]),
    /** Closes the order. What is left of its cost goes to the last goods, or to the loss. */
    close: z.boolean().default(false),
    /** Goods that were spoiled, in the unit of the finished item. */
    lost: emptyIsNull(quantitySchema).default(null),
    /** The paper that the job worker sent with the goods. */
    workerChallan: workerChallanSchema,
  })
  .refine((entry) => entry.close || entry.used.length + entry.returned.length + entry.byproducts.length > 0 || entry.made, {
    path: ['used'],
    message: 'Enter what was used or made',
  })
  .refine((entry) => entry.close || entry.lost === null, { path: ['lost'], message: 'Only when the order is closed' })
  .refine((entry) => !entry.used.some((line) => entry.returned.some(({ itemId }) => itemId === line.itemId)), {
    path: ['returned'],
    message: 'Enter what was used and what came back separately',
  });
export type ProductionEntryInput = z.output<typeof productionEntryInputSchema>;
/** The entry with the order it is for, as it is kept while it waits for approval. */
export type OrderEntry = ProductionEntryInput & { orderId: string };

export const productionOrderSchema = z.object({
  ...documentHead,
  ...goods,
  recipe: z.object({ id, name: z.string(), version: z.number().int() }),
  warehouseId: id,
  warehouse: z.string(),
  /** Who makes it outside. Its materials are then taken from `placeId`, the goods that are with them. */
  jobWork: z.object({ partyId: id, party: z.string(), placeId: id, rate: z.string(), nature: z.string() }).nullable(),
  dueDate: dateSchema.nullable(),
  /** As it was entered, for example 10 boxes. */
  entered: z.object({ unitId: id, quantity: z.string() }),
  quantity: z.string(),
  made: z.string(),
  rowVersion,
  materials: z.array(
    z.object({
      ...goods,
      ...supply,
      planned: z.string(),
      used: z.string(),
      /** Planned and not used yet. */
      left: z.string(),
      /** What can come back, by batch. */
      batches: z.array(z.object({ batchId: id.nullable(), number: z.string().nullable(), quantity: z.string() })),
    }),
  ),
  byproducts: z.array(z.object({ ...goods, planned: z.string(), made: z.string() })),
  entries: z.array(productionEntrySchema),
  /** What went in and came out, and what is still in work. */
  cost: entryCost.unwrap().extend({ inWork: z.string(), perUnit: z.string().nullable() }).nullable(),
});
export type ProductionOrder = z.infer<typeof productionOrderSchema>;

// Tracing ---------------------------------------------------------------------------------

const batchName = { itemId: id, item: z.string(), unit: z.string(), batchId: id.nullable(), number: z.string().nullable() };
export const batchSearchSchema = z.object({ q: z.string().trim().max(100).default('') });
export const batchFoundSchema = z.array(
  z.object({ ...batchName, batchId: id, number: z.string(), expiryDate: dateSchema.nullable() }),
);
export type BatchFound = z.infer<typeof batchFoundSchema>;
const tracedDocument = z.object({ number: z.string().nullable(), date: dateSchema });
const tracedParty = z.object({
  partyId: id,
  name: z.string(),
  phone: z.string().nullable(),
  ...batchName,
  quantity: z.string(),
  /** Sent back and taken off the quantity already. */
  returned: z.string(),
  documents: z.array(tracedDocument),
});
export const traceSchema = z.object({
  batch: z.object({ ...batchName, number: z.string(), expiryDate: dateSchema.nullable() }),
  /** Materials, and the materials of those. */
  madeFrom: z.array(z.object({ ...batchName, quantity: z.string() })),
  /** Goods that this batch went into, and what those went into. */
  wentInto: z.array(z.object({ ...batchName, quantity: z.string() })),
  /** Everyone who got this batch or something made with it. `null` when the reader may not see customers. */
  customers: z.array(tracedParty).nullable(),
  /** Where this batch or its materials were bought. `null` when the reader may not see suppliers. */
  suppliers: z.array(tracedParty).nullable(),
  /** Still here: this batch and what was made with it. */
  inStock: z.array(z.object({ ...batchName, warehouse: z.string(), quantity: z.string() })),
});
export type Trace = z.infer<typeof traceSchema>;
