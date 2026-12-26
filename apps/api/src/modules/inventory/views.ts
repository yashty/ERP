import {
  decimal,
  type Expiring,
  type Movement,
  Money,
  type reorderSchema,
  type StockCard,
  type StockQuery,
  type StockRow,
  type StockSetting,
  todayInIndia,
} from '@erp/shared';
import type { z } from 'zod';
import { onCompanyCreated } from '../../kernel/company-hooks.ts';
import { addDays, type Ctx } from '../../kernel/context.ts';
import { likeText, PAGE, pageOf, plain } from '../../kernel/documents.ts';
import { notFound } from '../../kernel/errors.ts';
import { onRecordCheck } from '../accounting/index.ts';
import { stale, writeSheet } from '../masters/index.ts';

onCompanyCreated(async (tx, tenantId, { userId }) => {
  await tx.inventorySetting.create({ data: { tenantId, createdBy: userId } });
});

/** Quantities promised, by item, in one warehouse or in all. Sales knows its customers, and production its orders. */
type Promised = (ctx: Pick<Ctx, 'tx' | 'tenantId'>, itemIds: string[], warehouseId: string | null) => Promise<Map<string, string>>;
const promises: Promised[] = [];
export const onPromised = (find: Promised) => {
  promises.push(find);
};
export const promisedQuantities: Promised = async (ctx, itemIds, warehouseId) => {
  const sum = new Map<string, string>();
  for (const find of promises) {
    for (const [id, quantity] of await find(ctx, itemIds, warehouseId)) sum.set(id, decimal(sum.get(id) ?? '0').plus(quantity).toFixed());
  }
  return sum;
};

/** Stock movements, both totals and the ledger must agree to the paisa. */
onRecordCheck(async ({ tx, tenantId }) => {
  const [row] = await tx.$queryRaw<{ count: number }[]>`
    WITH moved AS (SELECT item_id, sum(quantity) AS quantity, sum(value) AS value FROM stock_movement
        WHERE tenant_id = ${tenantId}::uuid GROUP BY item_id),
      placed AS (SELECT item_id, sum(quantity) AS quantity FROM stock_position
        WHERE tenant_id = ${tenantId}::uuid GROUP BY item_id)
    SELECT ((SELECT count(*) FROM moved FULL JOIN (SELECT * FROM item_cost WHERE tenant_id = ${tenantId}::uuid) c USING (item_id)
          LEFT JOIN placed USING (item_id)
        WHERE coalesce(moved.quantity, 0) <> coalesce(c.quantity, 0) OR coalesce(moved.value, 0) <> coalesce(c.value, 0)
          OR coalesce(moved.quantity, 0) <> coalesce(placed.quantity, 0))
      + (SELECT count(*) FROM (SELECT
          (SELECT coalesce(sum(l.debit - l.credit), 0) FROM journal_line l JOIN account_role r
            ON r.tenant_id = l.tenant_id AND r.account_id = l.account_id AND r.role = 'inventory'
            WHERE l.tenant_id = ${tenantId}::uuid) AS ledger,
          (SELECT coalesce(sum(value), 0) FROM moved) AS stock) both_sides WHERE ledger <> stock))::int AS count`;
  return row?.count ?? 0;
});

export async function stockSetting({ tx, tenantId }: Ctx): Promise<StockSetting> {
  const { allowNegativeStock, rowVersion } = await tx.inventorySetting.findUniqueOrThrow({ where: { tenantId } });
  return { allowNegativeStock, rowVersion };
}
export async function changeStockSetting(ctx: Ctx, { rowVersion, ...data }: StockSetting): Promise<StockSetting> {
  const { count } = await ctx.tx.inventorySetting.updateMany({
    where: { tenantId: ctx.tenantId, rowVersion },
    data: { ...data, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  return stockSetting(ctx);
}

async function stockRows(ctx: Ctx, query: StockQuery, limit: number): Promise<StockRow[]> {
  const { tx, tenantId, permissions } = ctx;
  const { q, warehouseId = null, show } = query;
  const rows = await tx.$queryRaw<(StockRow & { rate: string })[]>`
    SELECT i.id AS "itemId", i.name, i.sku, u.code AS unit, trim_scale(coalesce(p.quantity, 0))::text AS quantity,
      -- For one warehouse this is its share at the company's average cost.
      CASE WHEN ${warehouseId}::uuid IS NULL THEN coalesce(c.value, 0)
        WHEN coalesce(c.quantity, 0) = 0 THEN 0
        ELSE round(coalesce(p.quantity, 0) * c.value / c.quantity, 2) END::numeric(18,2)::text AS value,
      trim_scale(r.level)::text AS "reorderLevel"
    FROM item i
    JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    LEFT JOIN item_cost c ON c.tenant_id = i.tenant_id AND c.item_id = i.id
    LEFT JOIN reorder_rule r ON r.tenant_id = i.tenant_id AND r.item_id = i.id
    LEFT JOIN LATERAL (SELECT sum(quantity) AS quantity FROM stock_position s WHERE s.tenant_id = i.tenant_id
      AND s.item_id = i.id AND (${warehouseId}::uuid IS NULL OR s.warehouse_id = ${warehouseId}::uuid)) p ON true
    WHERE i.tenant_id = ${tenantId}::uuid AND i.kind = 'stocked'
      AND (${q} = '' OR i.name ILIKE ${likeText(q)} OR i.sku ILIKE ${likeText(q)} OR i.barcode = ${q})
      AND CASE ${show} WHEN 'in_stock' THEN coalesce(p.quantity, 0) <> 0
        WHEN 'low' THEN i.is_active AND coalesce(p.quantity, 0) < r.level ELSE i.is_active END
    ORDER BY i.name, i.id LIMIT ${limit} OFFSET ${Number(query.after ?? 0)}`;
  const kept = await promisedQuantities(ctx, rows.map((row) => row.itemId), null);
  return rows.map((row) => ({
    ...row,
    value: permissions.has('costs.view') ? row.value : null,
    promised: kept.get(row.itemId) ?? '0',
  }));
}

export const listStock = async (ctx: Ctx, query: StockQuery) => pageOf(await stockRows(ctx, query, PAGE + 1), query.after);

export async function exportStock(ctx: Ctx, query: StockQuery) {
  const rows = await stockRows(ctx, { ...query, after: undefined }, 50_000);
  const costs = ctx.permissions.has('costs.view');
  return {
    fileName: `stock-${todayInIndia()}.xlsx`,
    data: await writeSheet(
      'Stock',
      ['Item', 'Item code', 'Unit', 'In stock', 'Promised', ...(costs ? ['Value'] : [])],
      rows.map((r) => [r.name, r.sku, r.unit, Number(r.quantity), Number(r.promised), ...(costs ? [Number(r.value)] : [])]),
    ),
  };
}

export async function stockCard({ tx, tenantId, permissions }: Ctx, itemId: string): Promise<StockCard> {
  const item = await tx.item.findUnique({ where: { tenantId_id: { tenantId, id: itemId } }, include: { unit: true } });
  if (!item) throw notFound();
  const cost = await tx.itemCost.findUnique({ where: { tenantId_itemId: { tenantId, itemId } } });
  const rule = await tx.reorderRule.findUnique({ where: { tenantId_itemId: { tenantId, itemId } } });
  const places = await tx.stockPosition.findMany({
    where: { tenantId, itemId, quantity: { not: 0 } },
    include: { warehouse: true, batch: true },
    orderBy: [{ warehouse: { name: 'asc' } }, { batch: { expiryDate: 'asc' } }],
  });
  const onShelves = await tx.shelfPosition.findMany({
    where: { tenantId, itemId, quantity: { gt: 0 } },
    include: { shelf: true },
    orderBy: { shelf: { code: 'asc' } },
  });
  const picked = await tx.pickLine.findMany({ where: { tenantId, itemId, kept: { gt: 0 }, picked: { gt: 0 } } });
  const levels = await tx.warehouseLevel.findMany({ where: { tenantId, itemId } });
  const sees = permissions.has('costs.view');
  return {
    itemId,
    name: item.name,
    unit: item.unit.code,
    trackBatch: item.trackBatch,
    quantity: plain(cost?.quantity ?? decimal('0')),
    value: sees ? (cost?.value.toFixed(2) ?? '0.00') : null,
    averageCost: sees ? Money.round(decimal(cost?.lastRate.toFixed() ?? '0')).toString() : null,
    reorder: rule ? { level: plain(rule.level), orderQuantity: plain(rule.orderQuantity) } : null,
    places: places.map((place) => ({
      warehouseId: place.warehouseId,
      warehouse: place.warehouse.name,
      batchId: place.batchId,
      number: place.batch?.batchNumber ?? null,
      expiryDate: place.batch?.expiryDate?.toISOString().slice(0, 10) ?? null,
      mrp: place.batch?.mrp?.toFixed(2) ?? null,
      quantity: plain(place.quantity),
      shelves: onShelves
        .filter((row) => row.warehouseId === place.warehouseId && row.batchId === place.batchId)
        .map((row) => ({ code: row.shelf.code, quantity: plain(row.quantity) })),
      // While picking all is kept, and after it only what was picked.
      waiting: picked
        .filter((row) => row.warehouseId === place.warehouseId && row.batchId === place.batchId)
        .reduce((sum, row) => sum.plus(plain(row.picked)), decimal('0'))
        .toFixed(),
    })),
    levels: levels.map((level) => ({ warehouseId: level.warehouseId, minimum: plain(level.minimum), fillTo: plain(level.fillTo) })),
  };
}

export async function listMovements({ tx, tenantId, permissions }: Ctx, itemId: string, after?: string) {
  if (!(await tx.item.findUnique({ where: { tenantId_id: { tenantId, id: itemId } } }))) throw notFound();
  const rows = await tx.$queryRaw<Movement[]>`
    SELECT * FROM (
      SELECT m.id, m.seq, m.effective_date::text AS date, m.source_type AS source, m.source_id AS "sourceId",
        n.formatted AS number, w.name AS warehouse, b.batch_number AS batch, trim_scale(m.quantity)::text AS quantity,
        m.value::text AS value, trim_scale(sum(m.quantity) OVER (ORDER BY m.seq))::text AS balance,
        m.reverses_id IS NOT NULL AS cancels
      FROM stock_movement m
      JOIN warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      LEFT JOIN batch b ON b.tenant_id = m.tenant_id AND b.id = m.batch_id
      LEFT JOIN document_number n ON n.tenant_id = m.tenant_id AND n.document_id = m.source_id
      WHERE m.tenant_id = ${tenantId}::uuid AND m.item_id = ${itemId}::uuid) x
    ORDER BY seq DESC LIMIT ${PAGE + 1} OFFSET ${Number(after ?? 0)}`;
  return pageOf(
    rows.map((row) => ({
      id: row.id,
      date: row.date,
      source: row.source,
      sourceId: row.sourceId,
      number: row.number,
      warehouse: row.warehouse,
      batch: row.batch,
      quantity: row.quantity,
      value: permissions.has('costs.view') ? row.value : null,
      balance: row.balance,
      cancels: row.cancels,
    })),
    after,
  );
}

export async function expiring({ tx, tenantId }: Ctx, days: number): Promise<Expiring> {
  return tx.$queryRaw<Expiring>`
    SELECT i.id AS "itemId", i.name AS item, u.code AS unit, w.name AS warehouse, b.batch_number AS batch,
      b.expiry_date::text AS "expiryDate", trim_scale(p.quantity)::text AS quantity
    FROM stock_position p
    JOIN batch b ON b.tenant_id = p.tenant_id AND b.id = p.batch_id
    JOIN item i ON i.tenant_id = p.tenant_id AND i.id = p.item_id
    JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    JOIN warehouse w ON w.tenant_id = p.tenant_id AND w.id = p.warehouse_id
    WHERE p.tenant_id = ${tenantId}::uuid AND p.quantity > 0 AND b.expiry_date <= ${addDays(todayInIndia(), days)}::date
    ORDER BY b.expiry_date, i.name LIMIT 500`;
}

export async function setReorder({ tx, tenantId, actor }: Ctx, itemId: string, { rule }: z.output<typeof reorderSchema>) {
  const item = await tx.item.findUnique({ where: { tenantId_id: { tenantId, id: itemId } } });
  if (!item) throw notFound();
  const key = { tenantId_itemId: { tenantId, itemId } };
  if (!rule) await tx.reorderRule.deleteMany({ where: { tenantId, itemId } });
  else await tx.reorderRule.upsert({ where: key, create: { ...rule, tenantId, itemId, createdBy: actor.userId }, update: rule });
}
