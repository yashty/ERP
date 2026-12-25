import {
  type createPickListSchema,
  decimal,
  type finishPickSchema,
  type PackInput,
  type PickInput,
  type PickList,
  type PickListRow,
  type SalesOrder,
  type ShortReason,
  todayInIndia,
  type WaitingOrder,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { type Ctx, fromDate, invalid } from '../../kernel/context.ts';
import { PAGE, pageOf, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { ensureSeries, issueNumber } from '../../kernel/numbering.ts';
import { onRecordCheck } from '../accounting/index.ts';
import { changeShelves, lockItems } from '../inventory/index.ts';
import { stale } from '../masters/index.ts';
import { TAKEN } from './terms.ts';

/**
 * A pick list keeps goods for its orders until they are sent. Picking takes them off their shelf, to
 * wait where goods are packed. The invoice or the delivery changes the stock, as always, and lets go
 * of what was kept. See docs/adr/0030-picking-and-packing.md.
 *
 * Locks are taken in this order: the order or the pick list, then the items.
 */

type Decimal = ReturnType<typeof decimal>;

/** Goods that wait are in the warehouse and on no shelf, and only lists that are not over keep any. */
onRecordCheck(async ({ tx, tenantId }) => {
  const [row] = await tx.$queryRaw<{ count: number }[]>`
    SELECT ((SELECT count(*) FROM stock_position p WHERE p.tenant_id = ${tenantId}::uuid
          AND kept_for_orders(p.tenant_id, p.item_id, p.warehouse_id, p.batch_id) > 0
          AND (kept_for_orders(p.tenant_id, p.item_id, p.warehouse_id, p.batch_id) > p.quantity
            OR picked_waiting(p.tenant_id, p.item_id, p.warehouse_id, p.batch_id) + coalesce((SELECT sum(s.quantity) FROM shelf_position s
              WHERE s.tenant_id = p.tenant_id AND s.item_id = p.item_id AND s.warehouse_id = p.warehouse_id
                AND s.batch_id IS NOT DISTINCT FROM p.batch_id), 0) > p.quantity))
      + (SELECT count(*) FROM pick_line l JOIN pick_list h ON h.tenant_id = l.tenant_id AND h.id = l.pick_list_id
          WHERE l.tenant_id = ${tenantId}::uuid AND l.kept <> CASE h.status WHEN 'open' THEN l.quantity WHEN 'cancelled' THEN 0
            ELSE CASE WHEN l.kept = 0 THEN 0 ELSE l.picked END END))::int AS count`;
  return row?.count ?? 0;
});

const KEPT = sql`coalesce((SELECT sum(k.kept) FROM pick_line k WHERE k.tenant_id = l.tenant_id AND k.order_line_id = l.id AND k.kept > 0), 0)`;

interface Need {
  orderLineId: string;
  itemId: string;
  quantity: Decimal;
}
/** What is still to be picked for orders that are open. */
async function needsOf({ tx, tenantId }: Ctx, orderIds: readonly string[]): Promise<Need[]> {
  const rows = await tx.$queryRaw<{ id: string; itemId: string; quantity: string }[]>`
    SELECT l.id, l.item_id AS "itemId", (l.quantity - ${TAKEN} - ${KEPT})::text AS quantity
    FROM sales_order_line l JOIN item i ON i.tenant_id = l.tenant_id AND i.id = l.item_id AND i.kind = 'stocked'
    JOIN sales_order o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
    WHERE l.tenant_id = ${tenantId}::uuid AND l.order_id = ANY(${orderIds}::uuid[])
    ORDER BY o.due_date NULLS LAST, o.created_at, l.order_id, l.line_no`;
  return rows
    .map((row) => ({ orderLineId: row.id, itemId: row.itemId, quantity: decimal(row.quantity) }))
    .filter((row) => row.quantity.greaterThan(0));
}

export async function waitingOrders(ctx: Ctx, warehouseId: string): Promise<WaitingOrder[]> {
  const { tx, tenantId } = ctx;
  return tx.$queryRaw<WaitingOrder[]>`
    WITH wanted AS (
      SELECT o.id, l.item_id, sum(l.quantity - ${TAKEN} - ${KEPT}) AS quantity
      FROM sales_order o JOIN sales_order_line l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
      JOIN item i ON i.tenant_id = l.tenant_id AND i.id = l.item_id AND i.kind = 'stocked'
      WHERE o.tenant_id = ${tenantId}::uuid AND o.warehouse_id = ${warehouseId}::uuid AND o.kind = 'order'
        AND NOT o.is_cancelled AND NOT o.is_closed AND l.quantity > ${TAKEN} + ${KEPT}
      GROUP BY o.id, l.item_id),
    free AS (
      SELECT p.item_id, sum(greatest(p.quantity - kept_for_orders(p.tenant_id, p.item_id, p.warehouse_id, p.batch_id), 0)) AS quantity
      FROM stock_position p LEFT JOIN batch b ON b.tenant_id = p.tenant_id AND b.id = p.batch_id
      WHERE p.tenant_id = ${tenantId}::uuid AND p.warehouse_id = ${warehouseId}::uuid AND p.quantity > 0
        AND (b.expiry_date IS NULL OR b.expiry_date >= ${todayInIndia()}::date) AND p.item_id IN (SELECT item_id FROM wanted)
      GROUP BY p.item_id)
    SELECT o.id, n.formatted AS number, o.order_date::text AS date, o.due_date::text AS "dueDate", c.name AS party, count(*)::int AS items,
      CASE WHEN bool_and(coalesce(f.quantity, 0) >= w.quantity) THEN 'all' WHEN bool_or(coalesce(f.quantity, 0) > 0) THEN 'some' ELSE 'none' END AS stock
    FROM wanted w JOIN sales_order o ON o.tenant_id = ${tenantId}::uuid AND o.id = w.id
    JOIN party c ON c.tenant_id = o.tenant_id AND c.id = o.party_id
    LEFT JOIN document_number n ON n.tenant_id = o.tenant_id AND n.document_id = o.id
    LEFT JOIN free f ON f.item_id = w.item_id
    GROUP BY o.id, n.formatted, o.order_date, o.due_date, c.name, o.created_at
    ORDER BY o.due_date NULLS LAST, o.created_at LIMIT 200`;
}

/** Finds goods that nobody keeps: the batch that expires first, and shelves before what is unsorted. The items must be locked. */
async function plan({ tx, tenantId }: Ctx, pickListId: string, warehouseId: string, needs: readonly Need[]): Promise<number> {
  const itemIds = [...new Set(needs.map((need) => need.itemId))];
  const places = await tx.$queryRaw<{ itemId: string; batchId: string | null; shelfId: string | null; here: string; free: string }[]>`
    WITH stock AS (SELECT p.item_id, p.batch_id, b.expiry_date, p.quantity - picked_waiting(p.tenant_id, p.item_id, p.warehouse_id, p.batch_id) AS quantity,
        p.quantity - kept_for_orders(p.tenant_id, p.item_id, p.warehouse_id, p.batch_id) AS free
      FROM stock_position p LEFT JOIN batch b ON b.tenant_id = p.tenant_id AND b.id = p.batch_id
      WHERE p.tenant_id = ${tenantId}::uuid AND p.warehouse_id = ${warehouseId}::uuid AND p.item_id = ANY(${itemIds}::uuid[])
        AND (b.expiry_date IS NULL OR b.expiry_date >= ${todayInIndia()}::date)),
    placed AS (SELECT s.item_id, s.batch_id, s.shelf_id, h.code, s.quantity FROM shelf_position s
        JOIN shelf h ON h.tenant_id = s.tenant_id AND h.id = s.shelf_id
        WHERE s.tenant_id = ${tenantId}::uuid AND s.warehouse_id = ${warehouseId}::uuid AND s.item_id = ANY(${itemIds}::uuid[]) AND s.quantity > 0
      UNION ALL SELECT k.item_id, k.batch_id, NULL, NULL, k.quantity - coalesce((SELECT sum(s.quantity) FROM shelf_position s
        WHERE s.tenant_id = ${tenantId}::uuid AND s.warehouse_id = ${warehouseId}::uuid AND s.item_id = k.item_id
          AND s.batch_id IS NOT DISTINCT FROM k.batch_id), 0) FROM stock k)
    SELECT p.item_id AS "itemId", p.batch_id AS "batchId", p.shelf_id AS "shelfId", k.free::text AS free,
      (p.quantity - coalesce((SELECT sum(l.kept - l.picked) FROM pick_line l WHERE l.tenant_id = ${tenantId}::uuid AND l.item_id = p.item_id
        AND l.warehouse_id = ${warehouseId}::uuid AND l.batch_id IS NOT DISTINCT FROM p.batch_id AND l.shelf_id IS NOT DISTINCT FROM p.shelf_id
        AND l.kept > l.picked), 0))::text AS here
    FROM placed p JOIN stock k ON k.item_id = p.item_id AND k.batch_id IS NOT DISTINCT FROM p.batch_id
    ORDER BY k.expiry_date NULLS LAST, p.batch_id, p.code COLLATE "C" NULLS LAST`;
  const batchKey = (place: { itemId: string; batchId: string | null }) => `${place.itemId}|${place.batchId}`;
  const free = new Map(places.map((place) => [batchKey(place), decimal(place.free)]));
  const left = places.map((place) => ({ ...place, here: decimal(place.here) }));
  const lines = needs.flatMap((need) => {
    let wanted = need.quantity;
    return left.flatMap((place) => {
      if (place.itemId !== need.itemId) return [];
      const batchFree = free.get(batchKey(place)) ?? decimal('0');
      const take = [wanted, place.here, batchFree].reduce((a, b) => (b.lessThan(a) ? b : a));
      if (!take.greaterThan(0)) return [];
      wanted = wanted.minus(take);
      place.here = place.here.minus(take);
      free.set(batchKey(place), batchFree.minus(take));
      return [{ orderLineId: need.orderLineId, itemId: need.itemId, batchId: place.batchId, shelfId: place.shelfId, quantity: take.toFixed(), kept: take.toFixed() }];
    });
  });
  await tx.pickLine.createMany({ data: lines.map((line) => ({ ...line, tenantId, pickListId, warehouseId })) });
  return lines.length;
}

export async function createPickList(ctx: Ctx, input: z.output<typeof createPickListSchema>): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const orderIds = [...new Set(input.orderIds)].sort();
  await tx.$queryRaw`SELECT 1 FROM sales_order WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${orderIds}::uuid[]) ORDER BY id FOR UPDATE`;
  const found = await tx.salesOrder.count({
    where: { tenantId, id: { in: orderIds }, warehouseId: input.warehouseId, kind: 'order', isCancelled: false, isClosed: false },
  });
  if (found !== orderIds.length) throw invalid('orderIds', 'Choose open orders of this warehouse');
  const wanted = await needsOf(ctx, orderIds);
  await lockItems(ctx, wanted.map((need) => need.itemId));
  const id = uuidv7();
  await tx.pickList.create({ data: { id, tenantId, warehouseId: input.warehouseId, createdBy: actor.userId } });
  if ((await plan(ctx, id, input.warehouseId, wanted)) === 0) throw new AppError('nothing_to_pick', 'None of these goods are free');
  await ensureSeries(tx, { tenantId, userId: actor.userId }, 'pick_list');
  const { formatted } = await issueNumber(tx, tenantId, { type: 'pick_list', id, date: todayInIndia() });
  return { id, number: formatted };
}

const STATE = sql`CASE WHEN h.status = 'done' AND NOT EXISTS (SELECT 1 FROM pick_line k WHERE k.tenant_id = h.tenant_id
  AND k.pick_list_id = h.id AND k.kept > 0) THEN 'sent' ELSE h.status END`;

export async function listPickLists({ tx, tenantId }: Ctx, { show, after }: { show: 'all' | 'open'; after?: string | undefined }) {
  const rows = await tx.$queryRaw<(Omit<PickListRow, 'at'> & { at: Date })[]>`
    SELECT * FROM (SELECT h.id, n.formatted AS number, ${STATE} AS state, w.name AS warehouse, h.created_at AS at, coalesce(u.name, '') AS who,
      (SELECT count(*)::int FROM pick_line l WHERE l.tenant_id = h.tenant_id AND l.pick_list_id = h.id) AS lines,
      (SELECT count(*)::int FROM pick_line l WHERE l.tenant_id = h.tenant_id AND l.pick_list_id = h.id AND l.picked = l.quantity) AS ready,
      coalesce((SELECT string_agg(DISTINCT concat_ws(' ', c.name, d.formatted), ', ') FROM pick_line l
        JOIN sales_order_line s ON s.tenant_id = l.tenant_id AND s.id = l.order_line_id
        JOIN sales_order o ON o.tenant_id = l.tenant_id AND o.id = s.order_id
        JOIN party c ON c.tenant_id = l.tenant_id AND c.id = o.party_id
        LEFT JOIN document_number d ON d.tenant_id = l.tenant_id AND d.document_id = o.id
        WHERE l.tenant_id = h.tenant_id AND l.pick_list_id = h.id), '') AS orders
    FROM pick_list h JOIN warehouse w ON w.tenant_id = h.tenant_id AND w.id = h.warehouse_id
    LEFT JOIN document_number n ON n.tenant_id = h.tenant_id AND n.document_id = h.id
    LEFT JOIN app_user u ON u.id = h.created_by
    WHERE h.tenant_id = ${tenantId}::uuid) x
    WHERE ${show} = 'all' OR state IN ('open', 'done')
    ORDER BY at DESC, id DESC LIMIT ${PAGE + 1} OFFSET ${Number(after ?? 0)}`;
  return pageOf(rows.map((row) => ({ ...row, at: row.at.toISOString() })), after);
}

export async function getPickList({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, id: string): Promise<PickList> {
  const [head] = await tx.$queryRaw<(Pick<PickList, 'id' | 'number' | 'state' | 'rowVersion' | 'warehouse' | 'who'> & { at: Date })[]>`
    SELECT h.id, n.formatted AS number, ${STATE} AS state, h.row_version AS "rowVersion", w.name AS warehouse, h.created_at AS at, coalesce(u.name, '') AS who
    FROM pick_list h JOIN warehouse w ON w.tenant_id = h.tenant_id AND w.id = h.warehouse_id
    LEFT JOIN document_number n ON n.tenant_id = h.tenant_id AND n.document_id = h.id LEFT JOIN app_user u ON u.id = h.created_by
    WHERE h.tenant_id = ${tenantId}::uuid AND h.id = ${id}::uuid`;
  if (!head) throw notFound();
  const lines = await tx.pickLine.findMany({
    where: { tenantId, pickListId: id },
    include: { item: { include: { unit: true } }, batch: true, shelf: true, orderLine: { include: { order: { include: { party: true } } } } },
    orderBy: { id: 'asc' },
  });
  const boxes = await tx.package.findMany({ where: { tenantId, pickListId: id }, include: { packageLine_package: { orderBy: { id: 'asc' } } }, orderBy: { boxNo: 'asc' } });
  const orders = new Map(lines.map(({ orderLine: { order } }) => [order.id, order]));
  const numbers = await tx.documentNumber.findMany({ where: { tenantId, documentId: { in: [...orders.keys()] } } });
  // Goods on no shelf come last, as on the way they are found.
  const place = (code: string | undefined) => (code === undefined ? '1' : `0${code}`);
  const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    ...head,
    at: head.at.toISOString(),
    lines: lines
      .toSorted((a, b) => byText(place(a.shelf?.code), place(b.shelf?.code)) || a.item.name.localeCompare(b.item.name))
      .map((line) => ({
        id: line.id,
        orderId: line.orderLine.orderId,
        itemId: line.itemId,
        item: line.item.name,
        sku: line.item.sku,
        barcode: line.item.barcode,
        unit: line.item.unit.code,
        batchId: line.batchId,
        batch: line.batch?.batchNumber ?? null,
        expiryDate: line.batch?.expiryDate ? fromDate(line.batch.expiryDate) : null,
        shelf: line.shelf?.code ?? null,
        quantity: plain(line.quantity),
        picked: plain(line.picked),
        shortReason: line.shortReason as ShortReason | null,
      })),
    orders: [...orders.values()].map((order) => ({
      id: order.id,
      number: numbers.find((row) => row.documentId === order.id)?.formatted ?? null,
      party: order.party.name,
      sent: head.state !== 'open' && !lines.some((line) => line.orderLine.orderId === order.id && line.kept.greaterThan(0)),
      boxes: boxes
        .filter((box) => box.orderId === order.id)
        .map((box) => box.packageLine_package.map((line) => ({ lineId: line.pickLineId, quantity: plain(line.quantity) }))),
    })),
  };
}

/** Holds the list, and then its items, until commit. */
async function hold(ctx: Ctx, id: string, states: readonly string[], more: readonly string[] = []) {
  const { tx, tenantId } = ctx;
  const [list] = await tx.$queryRaw<{ status: string; warehouseId: string }[]>`
    SELECT status, warehouse_id AS "warehouseId" FROM pick_list WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  if (!list) throw notFound();
  if (!states.includes(list.status)) throw new AppError('picking_over', 'This pick list is not open any more');
  const items = await tx.pickLine.findMany({ where: { tenantId, pickListId: id }, select: { itemId: true } });
  await lockItems(ctx, [...items.map((line) => line.itemId), ...more]);
  return { ...list, lines: await tx.pickLine.findMany({ where: { tenantId, pickListId: id }, orderBy: { id: 'asc' } }) };
}
const changed = ({ tx, tenantId }: Ctx, id: string, status?: 'done' | 'cancelled') =>
  tx.pickList.update({ where: { tenantId_id: { tenantId, id } }, data: { rowVersion: { increment: 1 }, ...(status ? { status } : {}) } });

/** Goods come off their shelf, or go back to it. */
export async function pick(ctx: Ctx, id: string, input: PickInput): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const { lines, warehouseId } = await hold(ctx, id, ['open']);
  for (const { lineId, add } of input.lines) {
    const line = lines.find((row) => row.id === lineId);
    // Someone looked for the goods again, which gives new lines.
    if (!line) throw stale();
    const picked = decimal(plain(line.picked)).plus(add);
    if (picked.isNegative() || picked.greaterThan(plain(line.quantity))) throw new AppError('more_than_asked', 'More than this list asks for');
    const data = { picked: picked.toFixed(), pickedAt: new Date(), pickedBy: actor.userId };
    const save = () => tx.pickLine.update({ where: { tenantId_id: { tenantId, id: lineId } }, data });
    const { itemId, batchId, shelfId } = line;
    const move = async () => {
      if (shelfId) await changeShelves(ctx, warehouseId, { type: 'pick', id }, [{ itemId, batchId, shelfId, quantity: decimal(add).negated().toFixed() }]);
    };
    // Never in two places at once, not even inside the transaction.
    if (decimal(add).isNegative()) {
      await save();
      await move();
    } else {
      await move();
      await save();
    }
    line.picked = line.picked.plus(add);
  }
  await changed(ctx, id);
}

/** Looks again for what is not picked yet: goods may have moved, or arrived. */
export async function planAgain(ctx: Ctx, id: string): Promise<void> {
  const { tx, tenantId } = ctx;
  const orders = await tx.$queryRaw<{ id: string }[]>`
    SELECT o.id FROM sales_order o WHERE o.tenant_id = ${tenantId}::uuid AND o.id IN (SELECT s.order_id FROM pick_line l
      JOIN sales_order_line s ON s.tenant_id = l.tenant_id AND s.id = l.order_line_id WHERE l.tenant_id = o.tenant_id AND l.pick_list_id = ${id}::uuid)
    ORDER BY o.id FOR UPDATE`;
  const wanted = await tx.salesOrderLine.findMany({ where: { tenantId, orderId: { in: orders.map((order) => order.id) }, item: { kind: 'stocked' } } });
  const { lines, warehouseId } = await hold(ctx, id, ['open'], wanted.map((line) => line.itemId));
  for (const line of lines) {
    if (line.picked.equals(line.quantity)) continue;
    const where = { tenantId_id: { tenantId, id: line.id } };
    if (line.picked.isZero()) await tx.pickLine.delete({ where });
    else await tx.pickLine.update({ where, data: { quantity: line.picked, kept: line.picked } });
  }
  await plan(ctx, id, warehouseId, await needsOf(ctx, orders.map((order) => order.id)));
  if ((await tx.pickLine.count({ where: { tenantId, pickListId: id } })) === 0) throw new AppError('nothing_to_pick', 'None of these goods are free');
  await changed(ctx, id);
}

/** From now on only what was picked is kept. The rest stays on the order, with the reason. */
export async function finishPicking(ctx: Ctx, id: string, { short }: z.output<typeof finishPickSchema>): Promise<void> {
  const { tx, tenantId } = ctx;
  const { lines } = await hold(ctx, id, ['open']);
  if (lines.every((line) => line.picked.isZero())) throw new AppError('nothing_picked', 'Nothing was picked');
  for (const line of lines) {
    const missing = !line.picked.equals(line.quantity);
    const reason = short.find((row) => row.lineId === line.id)?.reason ?? null;
    if (missing && !reason) throw invalid('short', 'Say why goods are missing');
    await tx.pickLine.update({ where: { tenantId_id: { tenantId, id: line.id } }, data: { kept: line.picked, shortReason: missing ? reason : null } });
  }
  await changed(ctx, id, 'done');
}

/** What was picked and not sent becomes unsorted, to be put away again. */
export async function cancelPickList(ctx: Ctx, id: string): Promise<void> {
  const { tx, tenantId } = ctx;
  const { lines } = await hold(ctx, id, ['open', 'done']);
  if (lines.every((line) => line.kept.isZero())) throw new AppError('picking_over', 'These goods were sent');
  await tx.pickLine.updateMany({ where: { tenantId, pickListId: id, kept: { gt: 0 } }, data: { kept: '0' } });
  const partly = lines.some((line) => line.kept.isZero() && !line.picked.isZero());
  // What was sent before stays on record.
  await changed(ctx, id, partly ? 'done' : 'cancelled');
}

/**
 * An invoice or a delivery for these order lines is about to take the goods. It takes the locks on
 * its items here, so that they come after the order and before the lines that keep them.
 */
export async function releasePicks(ctx: Ctx, orderLineIds: readonly string[], itemIds: readonly string[]): Promise<void> {
  const { tx, tenantId } = ctx;
  if (orderLineIds.length === 0) return;
  await lockItems(ctx, itemIds);
  const kept = { tenantId, orderLineId: { in: [...orderLineIds] }, kept: { gt: 0 } };
  if ((await tx.pickLine.count({ where: { ...kept, pickList: { status: 'open' } } })) > 0) {
    throw new AppError('being_picked', 'Someone is picking these goods now');
  }
  await tx.pickLine.updateMany({ where: kept, data: { kept: '0' } });
}

/** The order ends, and with it what was kept for it. */
export async function releaseOrder(ctx: Ctx, orderId: string): Promise<void> {
  const lines = await ctx.tx.salesOrderLine.findMany({ where: { tenantId: ctx.tenantId, orderId } });
  await releasePicks(ctx, lines.map((line) => line.id), lines.map((line) => line.itemId));
}

export async function pack(ctx: Ctx, id: string, orderId: string, { boxes, rowVersion }: PackInput): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const [list] = await tx.$queryRaw<{ status: string; rowVersion: number }[]>`
    SELECT status, row_version AS "rowVersion" FROM pick_list WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const lines = await tx.pickLine.findMany({ where: { tenantId, pickListId: id, orderLine: { orderId } } });
  if (!list || lines.length === 0) throw notFound();
  if (list.status !== 'done') throw new AppError('not_picked_yet', 'Finish picking first');
  if (list.rowVersion !== rowVersion) throw stale();
  const known = new Set(lines.map((line) => line.id));
  const packed = boxes.map((box, index) => {
    const wrong = box.findIndex((line) => !known.has(line.lineId));
    if (wrong >= 0) throw invalid(`boxes.${index}.${wrong}.lineId`, 'Not picked for this order');
    if (new Set(box.map((line) => line.lineId)).size !== box.length) throw invalid(`boxes.${index}`, 'The same goods twice in one box');
    return { id: uuidv7(), tenantId, pickListId: id, orderId, boxNo: index + 1, createdBy: actor.userId };
  });
  await tx.packageLine.deleteMany({ where: { tenantId, package: { pickListId: id, orderId } } });
  await tx.package.deleteMany({ where: { tenantId, pickListId: id, orderId } });
  await tx.package.createMany({ data: packed });
  await tx.packageLine.createMany({
    data: boxes.flatMap((box, index) => box.map(({ lineId, quantity }) => ({ tenantId, packageId: packed[index]?.id ?? '', pickLineId: lineId, quantity }))),
  });
  await changed(ctx, id);
}

/** What an order sees of picking: lists at work, goods that are ready to send, and what was missing. */
export async function pickingOf({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, orderId: string): Promise<SalesOrder['picking']> {
  const lines = await tx.pickLine.findMany({
    where: { tenantId, orderLine: { orderId }, pickList: { status: { not: 'cancelled' } } },
    include: { pickList: true, batch: true, orderLine: { include: { unit: true } }, item: { include: { unit: true } } },
    orderBy: { id: 'asc' },
  });
  const numbers = await tx.documentNumber.findMany({ where: { tenantId, documentId: { in: lines.map((line) => line.pickListId) } } });
  const listOf = (id: string) => ({ id, number: numbers.find((row) => row.documentId === id)?.formatted ?? null });
  const groups = new Map<string, { line: (typeof lines)[number]; quantity: Decimal }>();
  for (const line of lines) {
    if (line.pickList.status !== 'done' || line.kept.isZero()) continue;
    const key = `${line.orderLineId}|${line.batchId}`;
    groups.set(key, { line, quantity: (groups.get(key)?.quantity ?? decimal('0')).plus(plain(line.kept)) });
  }
  return {
    lists: [...new Set(lines.filter((line) => line.kept.greaterThan(0)).map((line) => line.pickListId))].map((id) => ({
      ...listOf(id),
      open: lines.some((line) => line.pickListId === id && line.pickList.status === 'open'),
    })),
    ready: [...groups.values()].map(({ line, quantity }) => {
      const { orderLine, item } = line;
      const size = decimal(plain(orderLine.quantity)).dividedBy(plain(orderLine.unitQuantity));
      const inUnit = quantity.dividedBy(size);
      // Half a box cannot be written as boxes: then it is so many pieces, at the price of a piece.
      const whole = inUnit.decimalPlaces() <= orderLine.unit.decimals;
      const price = decimal(plain(orderLine.price));
      return {
        orderLineId: line.orderLineId,
        unitId: whole ? orderLine.unitId : item.unitId,
        quantity: (whole ? inUnit : quantity).toFixed(),
        price: (whole ? price : price.dividedBy(size).toDecimalPlaces(4)).toFixed(),
        batchId: line.batchId,
        batch: line.batch?.batchNumber ?? null,
      };
    }),
    missing: lines
      .filter((line) => line.shortReason !== null)
      .map((line) => ({
        list: listOf(line.pickListId).number,
        item: line.item.name,
        quantity: `${plain(line.quantity.minus(line.picked))} ${line.item.unit.code}`,
        reason: line.shortReason as ShortReason,
      })),
  };
}
