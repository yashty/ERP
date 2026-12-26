import { decimal, type DocumentQuery, type DocumentState, Money, type ProductionOrder, type ProductionOrderInput } from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, listDocuments, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { onRecordCheck } from '../accounting/index.ts';
import { readItemLines, readWarehouse, registrationOf, stale } from '../masters/index.ts';
import { liveEntries, lockOrder, madeSoFar, moveOrder, netUsed, readEntries } from './entries.ts';
import { jobWorkOn, placeOf } from './job-work.ts';
import { goodsOf, NO_SUPPLY, scale, supplyOf } from './need.ts';
import { currentRecipe } from './recipes.ts';
import { assertOn } from './settings.ts';

/** Work that takes days: draft, released, started, closed. What happens in between is in entries.ts. */

/** Work in progress in the accounts is what the started orders have in work, and entries are worth what their lines say. */
onRecordCheck(async ({ tx, tenantId }) => {
  const [row] = await tx.$queryRaw<{ count: number }[]>`
    WITH orders AS (SELECT id, status, production_wip(tenant_id, id) AS wip FROM production_order WHERE tenant_id = ${tenantId}::uuid),
      sums AS (SELECT entry_id, coalesce(sum(value) FILTER (WHERE role = 'material'), 0) - coalesce(sum(value) FILTER (WHERE role = 'returned'), 0) AS material,
          coalesce(sum(value) FILTER (WHERE role = 'product'), 0) AS goods, coalesce(sum(value) FILTER (WHERE role = 'byproduct'), 0) AS byproduct
        FROM production_entry_line WHERE tenant_id = ${tenantId}::uuid GROUP BY entry_id)
    SELECT ((SELECT count(*) FROM orders WHERE status <> 'started' AND wip <> 0)
      + (SELECT count(*) FROM production_entry e LEFT JOIN sums s ON s.entry_id = e.id WHERE e.tenant_id = ${tenantId}::uuid
          AND (coalesce(s.material, 0), coalesce(s.goods, 0), coalesce(s.byproduct, 0)) <> (e.material_value, e.goods_value, e.byproduct_value))
      + (SELECT count(*) FROM (SELECT
          (SELECT coalesce(sum(l.debit - l.credit), 0) FROM journal_line l JOIN account_role r
            ON r.tenant_id = l.tenant_id AND r.account_id = l.account_id AND r.role = 'work_in_progress' WHERE l.tenant_id = ${tenantId}::uuid) AS ledger,
          (SELECT coalesce(sum(wip), 0) FROM orders) AS work) both_sides WHERE ledger <> work))::int AS count`;
  return row?.count ?? 0;
});

/** The order and its plan, from the recipe as it is now. */
async function planOf(ctx: Ctx, input: ProductionOrderInput) {
  await readWarehouse(ctx, input.warehouseId);
  if (input.dueDate && input.dueDate < input.date) throw invalid('dueDate', 'Before the date of the order');
  const recipe = await currentRecipe(ctx, input.recipeId);
  if (recipe.kind !== 'make') throw invalid('recipeId', 'Choose a recipe that makes something');
  const [main] = await readItemLines(ctx, [{ itemId: recipe.itemId, unitId: input.unitId, quantity: input.quantity }], { stocked: true });
  if (!main) throw invalid('recipeId', 'Choose a recipe');
  const scaled = scale(recipe.version, main.quantity);
  const byproducts = scaled.filter((line) => line.role === 'byproduct');
  let materials = scaled.filter((line) => line.role === 'material').map((line) => ({ itemId: line.itemId, quantity: line.needed }));
  if (input.materials) {
    const given = await readItemLines(ctx, input.materials, { stocked: true });
    materials = given.map((line, index) => {
      if (line.item.id === recipe.itemId || byproducts.some((other) => other.itemId === line.item.id)) {
        throw invalid(`materials.${index}.itemId`, 'This comes out of the order');
      }
      return { itemId: line.item.id, quantity: line.quantity };
    });
  }
  const { jobWork } = input;
  if (jobWork) await jobWorkOn(ctx, input.date, await registrationOf(ctx, [input.warehouseId]));
  return {
    order: {
      recipeVersionId: recipe.version.id, itemId: recipe.itemId, warehouseId: input.warehouseId, orderDate: toDate(input.date),
      dueDate: input.dueDate ? toDate(input.dueDate) : null, unitId: main.unitId, unitQuantity: main.unitQuantity, quantity: main.quantity,
      // The recipe's rate is for our own work.
      workRate: jobWork ? (decimal(jobWork.rate).isZero() ? null : jobWork.rate) : recipe.version.workRate,
      jobPlaceId: jobWork ? await placeOf(ctx, jobWork.partyId) : null, jobNature: jobWork?.nature ?? null, notes: input.notes,
    },
    lines: [
      ...materials.map((line) => ({ ...line, role: 'material', rate: null })),
      ...byproducts.map((line) => ({ itemId: line.itemId, quantity: line.needed, role: 'byproduct', rate: line.rate })),
    ].map((line, index) => ({ ...line, lineNo: index + 1 })),
  };
}

export async function createProductionOrder(ctx: Ctx, input: ProductionOrderInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  await assertOn(ctx);
  const { order, lines } = await planOf(ctx, input);
  const id = uuidv7();
  await tx.productionOrder.create({ data: { ...order, id, tenantId, createdBy: actor.userId } });
  await tx.productionOrderLine.createMany({ data: lines.map((line) => ({ ...line, tenantId, orderId: id })) });
  const { formatted } = await issueNumber(tx, tenantId, { type: 'production_order', id, date: input.date });
  return { id, number: formatted };
}

const stage = () => new AppError('production_stage', 'This order is at another stage');

export async function updateProductionOrder(ctx: Ctx, id: string, { rowVersion, ...input }: ProductionOrderInput & { rowVersion: number }): Promise<void> {
  const { tx, tenantId } = ctx;
  await assertOn(ctx);
  const seen = await lockOrder(ctx, id);
  if (seen.status !== 'draft') throw stage();
  if (seen.rowVersion !== rowVersion) throw stale();
  const { order, lines } = await planOf(ctx, input);
  await tx.productionOrder.update({ where: { tenantId_id: { tenantId, id } }, data: { ...order, rowVersion: { increment: 1 } } });
  await tx.productionOrderLine.deleteMany({ where: { tenantId, orderId: id } });
  await tx.productionOrderLine.createMany({ data: lines.map((line) => ({ ...line, tenantId, orderId: id })) });
}

export async function releaseProductionOrder(ctx: Ctx, id: string): Promise<void> {
  await assertOn(ctx);
  if ((await lockOrder(ctx, id)).status !== 'draft') throw stage();
  await moveOrder(ctx, id, 'released');
}

/** Only before anything was used. After that the order is closed. */
export async function cancelProductionOrder(ctx: Ctx, id: string): Promise<void> {
  const { status } = await lockOrder(ctx, id);
  if (status !== 'draft' && status !== 'released') throw stage();
  await moveOrder(ctx, id, 'cancelled');
}

export const listProductionOrders = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT o.id, NULL::uuid AS party_id, o.order_date AS date, i.name,
        trim_scale((SELECT coalesce(sum(l.quantity), 0) FROM production_entry_line l JOIN production_entry e ON e.tenant_id = l.tenant_id
          AND e.id = l.entry_id AND NOT e.is_cancelled WHERE l.tenant_id = o.tenant_id AND e.order_id = o.id AND l.role = 'product'))
          || ' / ' || trim_scale(o.quantity) || ' ' || u.code AS reference,
        NULL::numeric AS total, o.status AS state
      FROM production_order o JOIN item i ON i.tenant_id = o.tenant_id AND i.id = o.item_id
      JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
      WHERE o.tenant_id = ${ctx.tenantId}::uuid`,
  );

export async function getProductionOrder(ctx: Ctx, id: string): Promise<ProductionOrder> {
  const { tx, tenantId, permissions } = ctx;
  const unit = { include: { unit: true } } as const;
  const row = await tx.productionOrder.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { item: unit, warehouse: true, jobPlace: { include: { jobWorker: true } }, recipeVersion: { include: { recipe: true } }, productionOrderLine_order: { include: { item: unit }, orderBy: { lineNo: 'asc' } } },
  });
  if (!row) throw notFound();
  const live = await liveEntries(ctx, id);
  const net = [...netUsed(live).values()].filter((at) => at.quantity.greaterThan(0));
  const batches = await tx.batch.findMany({ where: { tenantId, id: { in: net.flatMap((at) => at.batchId ?? []) } } });
  const usedOf = (itemId: string) => net.filter((at) => at.itemId === itemId).reduce((sum, at) => sum.plus(at.quantity), decimal('0'));

  const planned = row.productionOrderLine_order.filter((line) => line.role === 'material');
  // Used in place of a planned material.
  const others = await tx.item.findMany({
    where: { tenantId, id: { in: net.map((at) => at.itemId).filter((itemId) => !planned.some((line) => line.itemId === itemId)) } }, ...unit,
  });
  const open = row.status !== 'closed' && row.status !== 'cancelled';
  const materials = [...planned.map(({ item, quantity }) => ({ item, planned: decimal(plain(quantity)) })), ...others.map((item) => ({ item, planned: decimal('0') }))].map(
    (line) => {
      const used = usedOf(line.item.id);
      return { ...line, used, left: open && line.planned.greaterThan(used) ? line.planned.minus(used).toFixed() : '0' };
    },
  );
  const wanted = materials.map((line) => ({ itemId: line.item.id, quantity: line.left }));
  const promised = row.status === 'released' || row.status === 'started';
  const supply = await supplyOf(ctx, row.jobPlaceId ?? row.warehouseId, wanted, new Map(promised ? wanted.map((line) => [line.itemId, line.quantity]) : []));

  const made = madeSoFar(live, 'product', row.itemId);
  const sum = (key: 'materialValue' | 'workValue' | 'goodsValue' | 'byproductValue' | 'lossValue') =>
    Money.sum(live.map((entry) => Money.of(entry[key].toFixed(2))));
  const cost = { materials: sum('materialValue'), work: sum('workValue'), goods: sum('goodsValue'), byproducts: sum('byproductValue'), loss: sum('lossValue') };
  return {
    ...(await headOf(ctx, row)),
    ...goodsOf(row.item),
    date: fromDate(row.orderDate),
    dueDate: row.dueDate ? fromDate(row.dueDate) : null,
    notes: row.notes,
    state: row.status as DocumentState,
    recipe: { id: row.recipeVersion.recipeId, name: row.recipeVersion.recipe.name, version: row.recipeVersion.versionNo },
    warehouseId: row.warehouseId,
    warehouse: row.warehouse.name,
    jobWork: row.jobPlace?.jobWorker
      ? {
          partyId: row.jobPlace.jobWorker.id, party: row.jobPlace.jobWorker.name, placeId: row.jobPlace.id,
          rate: row.workRate ? plain(row.workRate) : '0', nature: row.jobNature ?? '',
        }
      : null,
    entered: { unitId: row.unitId, quantity: plain(row.unitQuantity) },
    quantity: plain(row.quantity),
    made: made.toFixed(),
    rowVersion: row.rowVersion,
    materials: materials.map((line) => ({
      ...goodsOf(line.item),
      ...(supply.get(line.item.id) ?? NO_SUPPLY),
      planned: line.planned.toFixed(),
      used: line.used.toFixed(),
      left: line.left,
      batches: net
        .filter((at) => at.itemId === line.item.id)
        .map((at) => ({ batchId: at.batchId, number: batches.find((batch) => batch.id === at.batchId)?.batchNumber ?? null, quantity: at.quantity.toFixed() })),
    })),
    byproducts: row.productionOrderLine_order
      .filter((line) => line.role === 'byproduct')
      .map((line) => ({ ...goodsOf(line.item), planned: plain(line.quantity), made: madeSoFar(live, 'byproduct', line.itemId).toFixed() })),
    entries: await readEntries(ctx, { orderId: id }),
    cost: permissions.has('costs.view')
      ? {
          materials: cost.materials.toString(),
          work: cost.work.toString(),
          goods: cost.goods.toString(),
          byproducts: cost.byproducts.toString(),
          loss: cost.loss.toString(),
          inWork: cost.materials.plus(cost.work).minus(cost.goods).minus(cost.byproducts).minus(cost.loss).toString(),
          perUnit: made.isZero() ? null : Money.round(decimal(cost.goods.toString()).dividedBy(made)).toString(),
        }
      : null,
  };
}
