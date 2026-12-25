import {
  type createShelvesSchema,
  decimal,
  type MoveOnShelves,
  type Shelf,
  type ShelfMovement,
  type ShelfStockQuery,
  type ShelfStockRow,
  type updateShelfSchema,
  type WarehouseLevelInput,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { type Ctx, invalid } from '../../kernel/context.ts';
import { isUniqueViolation } from '../../kernel/db.ts';
import { likeText, PAGE, pageOf } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { onRecordCheck } from '../accounting/index.ts';
import { readWarehouse, stale } from '../masters/index.ts';

/**
 * Shelves say where goods are inside a warehouse. They hold quantities only, so they never touch
 * the accounts. What is on no shelf is unsorted: the difference between the stock and the shelves.
 * Database triggers keep the totals and take sold goods off the shelves (docs/adr/0029-shelves.md).
 */

/** The shelves are what their movements say, and never hold more than the warehouse. */
onRecordCheck(async ({ tx, tenantId }) => {
  const [row] = await tx.$queryRaw<{ count: number }[]>`
    WITH moved AS (SELECT shelf_id, item_id, batch_id, sum(quantity) AS quantity FROM shelf_movement
        WHERE tenant_id = ${tenantId}::uuid GROUP BY 1, 2, 3),
      placed AS (SELECT * FROM shelf_position WHERE tenant_id = ${tenantId}::uuid),
      held AS (SELECT warehouse_id, item_id, batch_id, sum(quantity) AS quantity FROM placed GROUP BY 1, 2, 3)
    SELECT ((SELECT count(*) FROM placed p LEFT JOIN moved m ON m.shelf_id = p.shelf_id AND m.item_id = p.item_id
          AND m.batch_id IS NOT DISTINCT FROM p.batch_id WHERE p.quantity IS DISTINCT FROM m.quantity OR p.quantity < 0)
      + (SELECT count(*) FROM held h LEFT JOIN stock_position s ON s.tenant_id = ${tenantId}::uuid AND s.item_id = h.item_id
          AND s.warehouse_id = h.warehouse_id AND s.batch_id IS NOT DISTINCT FROM h.batch_id
          WHERE h.quantity > greatest(coalesce(s.quantity, 0), 0)))::int AS count`;
  return row?.count ?? 0;
});

/** The warehouse must be this company's own; goods on the way have no shelves. */
async function findWarehouse({ tx, tenantId }: Ctx, id: string) {
  const row = await tx.warehouse.findFirst({ where: { tenantId, id, isTransit: false } });
  if (!row) throw notFound();
  return row;
}

export async function listShelves(ctx: Ctx, warehouseId: string): Promise<Shelf[]> {
  await findWarehouse(ctx, warehouseId);
  return ctx.tx.$queryRaw<Shelf[]>`
    SELECT s.id, s.code, s.is_active AS "isActive", s.row_version AS "rowVersion", coalesce(p.goods, 0)::int AS goods
    FROM shelf s LEFT JOIN (SELECT shelf_id, count(*) AS goods FROM shelf_position
      WHERE tenant_id = ${ctx.tenantId}::uuid AND quantity > 0 GROUP BY shelf_id) p ON p.shelf_id = s.id
    WHERE s.tenant_id = ${ctx.tenantId}::uuid AND s.warehouse_id = ${warehouseId}::uuid ORDER BY s.code COLLATE "C"`;
}

/** Names that are there already are left as they are. */
export async function createShelves(ctx: Ctx, warehouseId: string, { codes }: z.output<typeof createShelvesSchema>): Promise<{ added: number }> {
  const { tx, tenantId, actor } = ctx;
  await findWarehouse(ctx, warehouseId);
  const { count } = await tx.shelf.createMany({
    data: [...new Set(codes)].map((code) => ({ tenantId, warehouseId, code, createdBy: actor.userId })),
    skipDuplicates: true,
  });
  return { added: count };
}

export async function updateShelf({ tx, tenantId }: Ctx, id: string, { rowVersion, ...data }: z.output<typeof updateShelfSchema>): Promise<void> {
  if (!(await tx.shelf.findUnique({ where: { tenantId_id: { tenantId, id } } }))) throw notFound();
  try {
    const { count } = await tx.shelf.updateMany({ where: { tenantId, id, rowVersion }, data: { ...data, rowVersion: { increment: 1 } } });
    if (count === 0) throw stale();
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError('name_taken', 'There is a shelf with this name', [{ path: 'code', message: data.code }]);
    throw error;
  }
}

/** What lies where in a warehouse: one row for each shelf an item is on, and one for what is unsorted. */
export async function shelfStock(ctx: Ctx, warehouseId: string, query: ShelfStockQuery) {
  const { tx, tenantId } = ctx;
  await findWarehouse(ctx, warehouseId);
  const { q, place = null } = query;
  const shelfId = place === 'unsorted' ? null : place;
  const rows = await tx.$queryRaw<ShelfStockRow[]>`
    WITH on_shelves AS (SELECT * FROM shelf_position
        WHERE tenant_id = ${tenantId}::uuid AND warehouse_id = ${warehouseId}::uuid AND quantity > 0),
      placed AS (
        SELECT item_id, batch_id, shelf_id, quantity FROM on_shelves
        UNION ALL
        SELECT p.item_id, p.batch_id, NULL, p.quantity - picked_waiting(p.tenant_id, p.item_id, p.warehouse_id, p.batch_id) - coalesce((SELECT sum(o.quantity) FROM on_shelves o
            WHERE o.item_id = p.item_id AND o.batch_id IS NOT DISTINCT FROM p.batch_id), 0)
          FROM stock_position p WHERE p.tenant_id = ${tenantId}::uuid AND p.warehouse_id = ${warehouseId}::uuid)
    SELECT i.id AS "itemId", i.name AS item, i.sku, u.code AS unit, p.batch_id AS "batchId", b.batch_number AS batch,
      b.expiry_date::text AS "expiryDate", p.shelf_id AS "shelfId", s.code AS shelf, trim_scale(p.quantity)::text AS quantity,
      CASE WHEN p.shelf_id IS NULL THEN (SELECT o.shelf_id FROM on_shelves o JOIN shelf os ON os.tenant_id = o.tenant_id AND os.id = o.shelf_id
        WHERE o.item_id = p.item_id ORDER BY o.batch_id IS NOT DISTINCT FROM p.batch_id DESC, o.quantity DESC, os.code LIMIT 1) END AS "suggestedId"
    FROM placed p
    JOIN item i ON i.tenant_id = ${tenantId}::uuid AND i.id = p.item_id
    JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    LEFT JOIN batch b ON b.tenant_id = i.tenant_id AND b.id = p.batch_id
    LEFT JOIN shelf s ON s.tenant_id = i.tenant_id AND s.id = p.shelf_id
    WHERE p.quantity <> 0
      AND (${place}::text IS NULL OR (${shelfId}::uuid IS NULL AND p.shelf_id IS NULL) OR p.shelf_id = ${shelfId}::uuid)
      AND (${q} = '' OR i.name ILIKE ${likeText(q)} OR i.sku ILIKE ${likeText(q)} OR i.barcode = ${q} OR s.code = upper(${q}))
    ORDER BY i.name, i.id, b.expiry_date, b.id, s.code COLLATE "C" NULLS FIRST LIMIT ${PAGE + 1} OFFSET ${Number(query.after ?? 0)}`;
  return pageOf(rows, query.after);
}

interface Goods {
  itemId: string;
  batchId: string | null;
}
/** Every document that moves stock takes these locks, sorted, so that two never wait for each other. */
export async function lockItems({ tx }: Pick<Ctx, 'tx'>, itemIds: readonly string[]): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM lock_item_costs(${[...new Set(itemIds)]}::uuid[])`;
}

/** On one shelf, or on all shelves of the warehouse together. */
export async function heldOnShelves({ tx, tenantId }: Ctx, warehouseId: string, { itemId, batchId }: Goods, shelfId?: string): Promise<string> {
  const { _sum } = await tx.shelfPosition.aggregate({
    where: { tenantId, warehouseId, itemId, batchId, ...(shelfId ? { shelfId } : {}) },
    _sum: { quantity: true },
  });
  return _sum.quantity?.toFixed() ?? '0';
}
/** Picked for orders and not sent yet: neither on a shelf nor unsorted. By item and batch. */
export async function waitingIn({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, warehouseId: string, itemIds: readonly string[]): Promise<Map<string, string>> {
  const rows = await tx.$queryRaw<{ key: string; quantity: string }[]>`
    SELECT concat(item_id, '|', coalesce(batch_id::text, 'null')) AS key, sum(least(picked, kept))::text AS quantity FROM pick_line
    WHERE tenant_id = ${tenantId}::uuid AND warehouse_id = ${warehouseId}::uuid AND item_id = ANY(${itemIds}::uuid[]) AND kept > 0 AND picked > 0
    GROUP BY item_id, batch_id`;
  return new Map(rows.map((row) => [row.key, row.quantity]));
}
export async function unsortedOf(ctx: Ctx, warehouseId: string, { itemId, batchId }: Goods): Promise<string> {
  const { tx, tenantId } = ctx;
  const position = await tx.stockPosition.findFirst({ where: { tenantId, warehouseId, itemId, batchId } });
  const waiting = (await waitingIn(ctx, warehouseId, [itemId])).get(`${itemId}|${batchId}`) ?? '0';
  const left = decimal(position?.quantity.toFixed() ?? '0').minus(await heldOnShelves(ctx, warehouseId, { itemId, batchId })).minus(waiting);
  return left.isNegative() ? '0' : left.toFixed();
}

interface ShelfChange {
  shelfId: string;
  itemId: string;
  batchId: string | null;
  quantity: string;
}
/** Goods come off shelves before they go on others, so nothing is ever counted twice. */
export async function changeShelves(
  { tx, tenantId, actor }: Ctx,
  warehouseId: string,
  source: { type: 'shelf_move' | 'stock_count' | 'pick'; id: string },
  changes: readonly ShelfChange[],
): Promise<void> {
  const rank = (change: ShelfChange) => (decimal(change.quantity).isNegative() ? 0 : 1);
  await tx.shelfMovement.createMany({
    data: changes
      .filter((change) => !decimal(change.quantity).isZero())
      .toSorted((a, b) => rank(a) - rank(b))
      .map((change) => ({ ...change, tenantId, warehouseId, sourceType: source.type, sourceId: source.id, createdBy: actor.userId })),
  });
}

export async function moveOnShelves(ctx: Ctx, warehouseId: string, { lines }: MoveOnShelves): Promise<void> {
  const { tx, tenantId } = ctx;
  await findWarehouse(ctx, warehouseId);
  const shelfIds = [...new Set(lines.flatMap((line) => [line.fromShelfId, line.toShelfId]).filter((id) => id !== null))];
  const known = new Set((await tx.shelf.findMany({ where: { tenantId, warehouseId, id: { in: shelfIds } } })).map((shelf) => shelf.id));
  const itemIds = [...new Set(lines.map((line) => line.itemId))];
  const items = new Set((await tx.item.findMany({ where: { tenantId, id: { in: itemIds } } })).map((item) => item.id));
  const batches = new Map((await tx.batch.findMany({ where: { tenantId, id: { in: lines.flatMap((line) => line.batchId ?? []) } } })).map((b) => [b.id, b.itemId]));
  lines.forEach((line, index) => {
    if (!items.has(line.itemId)) throw invalid(`lines.${index}.itemId`, 'Choose an item');
    if (line.batchId && batches.get(line.batchId) !== line.itemId) throw invalid(`lines.${index}.batchId`, 'Choose a batch');
    for (const end of ['fromShelfId', 'toShelfId'] as const) {
      const id = line[end];
      if (id !== null && !known.has(id)) throw invalid(`lines.${index}.${end}`, 'Choose a shelf');
    }
  });
  await lockItems(ctx, itemIds);
  await changeShelves(
    ctx,
    warehouseId,
    { type: 'shelf_move', id: uuidv7() },
    lines.flatMap(({ itemId, batchId, fromShelfId, toShelfId, quantity }) => [
      ...(fromShelfId ? [{ itemId, batchId, shelfId: fromShelfId, quantity: decimal(quantity).negated().toFixed() }] : []),
      ...(toShelfId ? [{ itemId, batchId, shelfId: toShelfId, quantity }] : []),
    ]),
  );
}

export async function listShelfMovements(ctx: Ctx, warehouseId: string, after?: string) {
  const { tx, tenantId } = ctx;
  await findWarehouse(ctx, warehouseId);
  const rows = await tx.$queryRaw<(Omit<ShelfMovement, 'at'> & { at: Date })[]>`
    SELECT m.id, m.created_at AS at, coalesce(a.name, '') AS who, i.name AS item, u.code AS unit, b.batch_number AS batch,
      s.code AS shelf, trim_scale(m.quantity)::text AS quantity, m.source_type AS source, n.formatted AS number
    FROM shelf_movement m
    JOIN shelf s ON s.tenant_id = m.tenant_id AND s.id = m.shelf_id
    JOIN item i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
    JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    LEFT JOIN batch b ON b.tenant_id = m.tenant_id AND b.id = m.batch_id
    LEFT JOIN app_user a ON a.id = m.created_by
    LEFT JOIN document_number n ON n.tenant_id = m.tenant_id AND n.document_id = m.source_id
    WHERE m.tenant_id = ${tenantId}::uuid AND m.warehouse_id = ${warehouseId}::uuid
    ORDER BY m.seq DESC LIMIT ${PAGE + 1} OFFSET ${Number(after ?? 0)}`;
  return pageOf(rows.map((row) => ({ ...row, at: row.at.toISOString() })), after);
}

// Minimum stock in each warehouse -----------------------------------------------------

export async function setWarehouseLevel(ctx: Ctx, itemId: string, { warehouseId, rule }: WarehouseLevelInput): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const item = await tx.item.findUnique({ where: { tenantId_id: { tenantId, id: itemId } } });
  if (item?.kind !== 'stocked') throw notFound();
  if (!rule) {
    await tx.warehouseLevel.deleteMany({ where: { tenantId, itemId, warehouseId } });
    return;
  }
  await readWarehouse(ctx, warehouseId);
  await tx.warehouseLevel.upsert({
    where: { tenantId_itemId_warehouseId: { tenantId, itemId, warehouseId } },
    create: { ...rule, tenantId, itemId, warehouseId, createdBy: actor.userId },
    update: rule,
  });
}
