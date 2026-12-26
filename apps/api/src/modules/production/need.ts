import { decimal, type Need, type NeedQuery, type RecipeKind, type RecipeRole, todayInIndia } from '@erp/shared';
import { type Ctx, invalid } from '../../kernel/context.ts';
import { sql } from '../../kernel/documents.ts';
import { notFound } from '../../kernel/errors.ts';
import { onPromised, promisedQuantities } from '../inventory/index.ts';
import { readItemLines, readWarehouse } from '../masters/index.ts';
import { currentRecipe, type Version } from './recipes.ts';

/** What a recipe needs for a quantity, and whether it is there. */

type Decimal = ReturnType<typeof decimal>;

/** Used and not brought back, of the item of plan line `l`. */
export const USED = sql`coalesce((SELECT sum(CASE e.role WHEN 'material' THEN e.quantity ELSE -e.quantity END)
  FROM production_entry_line e JOIN production_entry h ON h.tenant_id = e.tenant_id AND h.id = e.entry_id AND NOT h.is_cancelled
  WHERE e.tenant_id = l.tenant_id AND h.order_id = l.order_id AND e.item_id = l.item_id AND e.role IN ('material', 'returned')), 0)`;

/** A released order needs its materials, so they are shown as promised, like goods on a sales order. */
onPromised(async ({ tx, tenantId }, itemIds, warehouseId) => {
  const rows = await tx.$queryRaw<{ id: string; quantity: string }[]>`
    SELECT l.item_id AS id, trim_scale(sum(greatest(l.quantity - ${USED}, 0)))::text AS quantity
    FROM production_order_line l JOIN production_order o ON o.tenant_id = l.tenant_id AND o.id = l.order_id AND o.status IN ('released', 'started')
    WHERE l.tenant_id = ${tenantId}::uuid AND l.role = 'material' AND l.item_id = ANY (${itemIds}::uuid[])
      AND (${warehouseId}::uuid IS NULL OR coalesce(o.job_place_id, o.warehouse_id) = ${warehouseId}::uuid)
    GROUP BY l.item_id`;
  return new Map(rows.map((row) => [row.id, row.quantity]));
});

/**
 * The lines of a recipe for `quantity` of its item. Waste comes on top. Half a bottle cannot be used, so materials are
 * rounded up to what their unit allows, and what comes out is rounded down.
 */
export function scale(version: Version, quantity: string) {
  return version.recipeLine_version.map((line) => {
    const exact = decimal(line.quantity.toFixed())
      .times(quantity)
      .dividedBy(version.quantity.toFixed())
      .times(decimal(line.waste.toFixed()).dividedBy(100).plus(1));
    // 0 rounds up and 1 rounds down. First to 9 places, so that a division that never ends does not add a whole piece.
    const amount = exact.toDecimalPlaces(9).toDecimalPlaces(line.item.unit.decimals, line.role === 'material' ? 0 : 1);
    return { ...line, role: line.role as RecipeRole, needed: amount.toFixed() };
  });
}

export interface Supply {
  here: string;
  free: string;
  short: string;
}
/** `own`: what this order itself has promised, which is not in its own way. */
export async function supplyOf(
  ctx: Ctx,
  warehouseId: string,
  wanted: readonly { itemId: string; quantity: string }[],
  own: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, Supply>> {
  const { tx, tenantId } = ctx;
  const ids = wanted.map((line) => line.itemId);
  const rows = await tx.$queryRaw<{ id: string; here: string }[]>`
    SELECT p.item_id AS id, sum(p.quantity)::text AS here FROM stock_position p
    LEFT JOIN batch b ON b.tenant_id = p.tenant_id AND b.id = p.batch_id
    WHERE p.tenant_id = ${tenantId}::uuid AND p.warehouse_id = ${warehouseId}::uuid AND p.item_id = ANY (${ids}::uuid[])
      AND (b.expiry_date IS NULL OR b.expiry_date >= ${todayInIndia()}::date)
    GROUP BY p.item_id`;
  const promised = await promisedQuantities(ctx, ids, warehouseId);
  const most = (a: Decimal, b: Decimal) => (a.greaterThan(b) ? a : b);
  return new Map(
    wanted.map(({ itemId, quantity }) => {
      const here = decimal(rows.find((row) => row.id === itemId)?.here ?? '0');
      const others = decimal(promised.get(itemId) ?? '0').minus(own.get(itemId) ?? '0');
      const free = most(here.minus(most(others, decimal('0'))), decimal('0'));
      return [itemId, { here: here.toFixed(), free: free.toFixed(), short: most(decimal(quantity).minus(free), decimal('0')).toFixed() }];
    }),
  );
}
export const NO_SUPPLY: Supply = { here: '0', free: '0', short: '0' };

export const goodsOf = (item: { id: string; name: string; unitId: string; unit: { code: string }; trackBatch: boolean; trackExpiry: boolean }) => ({
  itemId: item.id, item: item.name, unitId: item.unitId, unit: item.unit.code, trackBatch: item.trackBatch, trackExpiry: item.trackExpiry,
});

export async function whatIsNeeded(ctx: Ctx, recipeId: string, query: NeedQuery): Promise<Need> {
  if ((await ctx.tx.recipe.count({ where: { tenantId: ctx.tenantId, id: recipeId } })) === 0) throw notFound();
  await readWarehouse(ctx, query.warehouseId);
  const recipe = await currentRecipe(ctx, recipeId);
  const [main] = await readItemLines(ctx, [{ itemId: recipe.itemId, unitId: query.unitId, quantity: query.quantity }], { stocked: true });
  if (!main) throw invalid('recipeId', 'Choose a recipe');
  const lines = scale(recipe.version, main.quantity);
  const apart = recipe.kind === 'apart';
  // Only what goes in can be short.
  const goesIn = apart
    ? [{ itemId: recipe.itemId, quantity: main.quantity }]
    : lines.filter((line) => line.role === 'material').map((line) => ({ itemId: line.itemId, quantity: line.needed }));
  const supply = await supplyOf(ctx, query.warehouseId, goesIn);
  return {
    kind: recipe.kind as RecipeKind,
    main: { ...goodsOf(recipe.item), ...(supply.get(recipe.itemId) ?? NO_SUPPLY), quantity: main.quantity },
    lines: lines.map((line) => ({ ...goodsOf(line.item), ...(supply.get(line.itemId) ?? NO_SUPPLY), role: line.role, quantity: line.needed })),
  };
}
