import { priceSchema, quantitySchema } from '@erp/shared';
import { openingStatus } from '../accounting/index.ts';
import { readAmount, readDate, registerImport } from '../masters/index.ts';
import { type AdjustmentLine, writeAdjustment } from './documents.ts';

const key = (text: string) => text.trim().toLowerCase();

registerImport('opening_stock', {
  manage: 'accounts.manage',
  reader: async (tx, tenantId, _permissions, sources) => {
    const names = sources.map(({ values }) => key(values.itemName ?? ''));
    const items = await tx.$queryRaw<{ id: string; name: string; sku: string | null; trackBatch: boolean; trackExpiry: boolean; decimals: number }[]>`
      SELECT i.id, lower(i.name) AS name, lower(i.sku) AS sku, i.track_batch AS "trackBatch", i.track_expiry AS "trackExpiry", u.decimals
      FROM item i JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
      WHERE i.tenant_id = ${tenantId}::uuid AND i.kind = 'stocked' AND (lower(i.name) = ANY (${names}) OR lower(i.sku) = ANY (${names}))`;
    const byName = new Map(items.flatMap((item) => [...(item.sku ? [[item.sku, item] as const] : []), [item.name, item] as const]));
    const warehouses = await tx.warehouse.findMany({ where: { tenantId, isActive: true, isTransit: false } });
    const places = new Map(warehouses.map((w) => [key(w.name), w.id]));
    const usual = warehouses.find((w) => w.isDefault)?.id ?? '';
    // The same file sent twice must not double the stock.
    const old = await tx.stockAdjustmentLine.findMany({
      where: { tenantId, itemId: { in: items.map((item) => item.id) }, adjustment: { reason: 'opening', isCancelled: false } },
      include: { adjustment: true, batch: true },
    });
    const used = new Set(old.map((line) => `${line.itemId}|${line.adjustment.warehouseId}|${line.batch?.batchNumber ?? ''}`));
    return (row) => {
      const item = row.read('itemName', (text) => byName.get(key(text)), null, 'unknown');
      const warehouseId = row.read('warehouse', (text) => places.get(key(text)), usual, 'unknown');
      const number = row.text('batchNumber').toUpperCase();
      const expiryDate = row.read<string | null>('expiryDate', readDate, null);
      const quantity = row.read('quantity', (text) => quantitySchema.safeParse(readAmount(text)).data, '1');
      const unitCost = row.read('unitCost', (text) => priceSchema.safeParse(readAmount(text)).data, '0');
      if (item && (quantity.split('.')[1]?.length ?? 0) > item.decimals) row.add('quantity', 'invalid');
      if (item?.trackBatch && !number) row.add('batchNumber', 'required');
      if (item?.trackExpiry && !expiryDate) row.add('expiryDate', 'required');
      if (number.length > 40) row.add('batchNumber', 'invalid');
      const place = `${item?.id ?? ''}|${warehouseId}|${item?.trackBatch ? number : ''}`;
      if (item && used.has(place)) row.add('itemName', 'duplicate');
      used.add(place);
      const line: AdjustmentLine | null = item && {
        item,
        quantity,
        batchId: null,
        batch: number ? { number, expiryDate, mrp: null } : null,
        unitCost,
      };
      return { existing: null, write: { kind: 'other', input: { warehouseId, line }, existing: null } };
    };
  },
  write: async (tx, tenantId, actor, permissions, inputs) => {
    const ctx = { tx, tenantId, actor, permissions };
    const { booksFrom } = await openingStatus(ctx);
    const rows = inputs as { warehouseId: string; line: AdjustmentLine }[];
    for (const warehouseId of new Set(rows.map((row) => row.warehouseId))) {
      await writeAdjustment(ctx, {
        date: booksFrom,
        warehouseId,
        reason: 'opening',
        notes: null,
        lines: rows.filter((row) => row.warehouseId === warehouseId).map((row) => row.line),
      });
    }
  },
});
