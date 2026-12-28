import { type CustomerTerms, decimal, Money, type SalePrice, type SalesSetting, todayInIndia, type updateSalesSettingSchema } from '@erp/shared';
import type { z } from 'zod';
import { config } from '../../kernel/config.ts';
import { onCompanyCreated } from '../../kernel/company-hooks.ts';
import type { Ctx } from '../../kernel/context.ts';
import { sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { openCheques, outstanding } from '../accounting/index.ts';
import { promisedQuantities } from '../inventory/index.ts';
import { salePrices, stale } from '../masters/index.ts';

/** What is agreed with customers: credit, prices, and the company's own sales settings. */

onCompanyCreated(async (tx, tenantId, { userId }) => {
  await tx.salesSetting.create({ data: { tenantId, createdBy: userId } });
});

export async function getSalesSetting({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>): Promise<SalesSetting> {
  const { roundTotal, overdueDays, terms, bankDetails, upiId, eInvoice, hsnDigits, rowVersion } = await tx.salesSetting.findUniqueOrThrow({
    where: { tenantId },
  });
  return { roundTotal, overdueDays, terms, bankDetails, upiId, eInvoice, hsnDigits: hsnDigits as SalesSetting['hsnDigits'], rowVersion };
}

export async function updateSalesSetting(ctx: Ctx, input: z.output<typeof updateSalesSettingSchema>): Promise<SalesSetting> {
  const { rowVersion, upiId, hsnDigits, ...rest } = input;
  const data = { ...rest, ...(upiId === undefined ? {} : { upiId }), ...(hsnDigits === undefined ? {} : { hsnDigits }) };
  if (data.eInvoice && config.E_DOCUMENT_PROVIDER === 'none') {
    throw new AppError('service_down', 'No e-invoice provider is connected');
  }
  const { count } = await ctx.tx.salesSetting.updateMany({
    where: { tenantId: ctx.tenantId, rowVersion },
    data: { ...data, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  return getSalesSetting(ctx);
}

/** A tax invoice names each item's HSN with as many digits as the company set. */
export async function assertHsn(ctx: Pick<Ctx, 'tx' | 'tenantId'>, items: readonly { name: string; hsnCode: string | null }[]): Promise<void> {
  const { hsnDigits } = await getSalesSetting(ctx);
  if (!hsnDigits) return;
  const short = items.filter((item) => (item.hsnCode?.length ?? 0) < hsnDigits);
  if (short.length === 0) return;
  const fields = [...new Map(short.map((item) => [item.name, { path: item.name, message: item.hsnCode ?? '-' }])).values()];
  throw new AppError('hsn_too_short', `HSN codes need at least ${hsnDigits} digits`, fields);
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** What a customer owes, with goods sent that are not on an invoice yet. */
export async function exposureOf(ctx: Pick<Ctx, 'tx' | 'tenantId'>, partyId: string) {
  const { tx, tenantId } = ctx;
  const items = await outstanding(ctx, { partyId });
  const today = todayInIndia();
  const sum = (side: string, late = false) =>
    Money.sum(items.filter((i) => i.side === side && (!late || i.dueDate < today)).map((i) => i.outstanding));
  const [sent] = await tx.$queryRaw<{ value: string }[]>`
    SELECT coalesce(sum(round(l.amount * (l.quantity - coalesce(b.quantity, 0)) / l.quantity, 2)), 0)::text AS value
    FROM delivery_line l JOIN delivery d ON d.tenant_id = l.tenant_id AND d.id = l.delivery_id AND NOT d.is_cancelled
    LEFT JOIN LATERAL (SELECT sum(i.quantity) AS quantity FROM sales_invoice_line i
      JOIN sales_invoice h ON h.tenant_id = i.tenant_id AND h.id = i.invoice_id AND NOT h.is_cancelled
      WHERE i.tenant_id = l.tenant_id AND i.delivery_line_id = l.id) b ON true
    WHERE l.tenant_id = ${tenantId}::uuid AND d.party_id = ${partyId}::uuid`;
  const oldest = items.filter((i) => i.side === 'receivable').map((i) => i.dueDate).sort()[0];
  const due = sum('receivable');
  const advance = sum('customer_advance');
  return {
    due,
    advance,
    overdue: sum('receivable', true),
    overdueDays: oldest && oldest < today ? daysBetween(oldest, today) : 0,
    total: due.plus(Money.of(decimal(sent?.value ?? '0'))).minus(advance),
  };
}

/**
 * Whether one more sale goes past what was agreed. Two sales to the same customer wait for each
 * other here, so they cannot both use the last of the credit.
 */
export async function creditProblems(
  ctx: Ctx,
  party: { id: string; creditLimit: { toFixed: (digits: number) => string } | null },
  sale: Money,
  hold = true,
): Promise<{ overCredit: Money | null; overdueDays: number | null }> {
  if (hold) await ctx.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`credit:${party.id}`}, 0))`;
  const exposure = await exposureOf(ctx, party.id);
  const setting = await getSalesSetting(ctx);
  const over = party.creditLimit ? exposure.total.plus(sale).minus(Money.of(party.creditLimit.toFixed(2))) : Money.ZERO;
  return {
    overCredit: over.compare(Money.ZERO) > 0 && sale.compare(Money.ZERO) > 0 ? over : null,
    overdueDays: setting.overdueDays !== null && exposure.overdueDays > setting.overdueDays ? exposure.overdueDays : null,
  };
}

export async function customerTerms(ctx: Ctx, partyId: string): Promise<CustomerTerms> {
  const party = await ctx.tx.party.findFirst({
    where: { tenantId: ctx.tenantId, id: partyId, isCustomer: true },
    include: { addresses: { orderBy: { position: 'asc' } } },
  });
  if (!party) throw notFound();
  const exposure = await exposureOf(ctx, partyId);
  return {
    due: exposure.due.toString(),
    overdue: exposure.overdue.toString(),
    overdueDays: exposure.overdueDays,
    advance: exposure.advance.toString(),
    creditLeft:
      party.creditLimit && ctx.permissions.has('credit.view')
        ? Money.of(party.creditLimit.toFixed(2)).minus(exposure.total).toString()
        : null,
    cheques: (await openCheques(ctx, 'received', { by: todayInIndia(), partyId })).total,
    creditDays: party.creditDays,
    gstinStatus: party.gstinStatus as CustomerTerms['gstinStatus'],
    addresses: party.addresses.map((a) => ({
      position: a.position,
      label: a.label,
      text: [a.line1, a.line2, a.city, a.pincode].filter(Boolean).join(', '),
    })),
  };
}

export async function salePrice(
  ctx: Ctx,
  { itemId, partyId, warehouseId }: { itemId: string; partyId?: string | undefined; warehouseId?: string | undefined },
): Promise<SalePrice> {
  const { tx, tenantId } = ctx;
  const item = await tx.item.findFirst({ where: { tenantId, id: itemId } });
  if (!item) throw notFound();
  const price = (await salePrices(ctx, partyId ?? null, [itemId])).get(itemId) ?? null;
  if (item.kind !== 'stocked') return { price, available: null };
  return { price, available: (await stockFree(ctx, [itemId], warehouseId ?? null)).get(itemId) ?? '0' };
}

/** In stock less what is promised, in each item's own unit. */
export async function stockFree(ctx: Pick<Ctx, 'tx' | 'tenantId'>, itemIds: string[], warehouseId: string | null): Promise<Map<string, string>> {
  const rows = await ctx.tx.$queryRaw<{ id: string; there: string }[]>`
    SELECT p.item_id AS id, sum(p.quantity - held_for_check(p.tenant_id, p.item_id, p.warehouse_id, p.batch_id))::text AS there
    FROM stock_position p
    JOIN warehouse w ON w.tenant_id = p.tenant_id AND w.id = p.warehouse_id AND NOT w.is_transit
    WHERE p.tenant_id = ${ctx.tenantId}::uuid AND p.item_id = ANY (${itemIds}::uuid[])
      AND (${warehouseId}::uuid IS NULL OR p.warehouse_id = ${warehouseId}::uuid)
    GROUP BY p.item_id`;
  const there = new Map(rows.map((row) => [row.id, row.there]));
  const kept = await promisedQuantities(ctx, itemIds, warehouseId);
  return new Map(itemIds.map((id) => [id, decimal(there.get(id) ?? '0').minus(kept.get(id) ?? '0').toFixed()]));
}

/** How much of order line `l` was delivered or invoiced, in the item's unit. An invoice for delivered goods does not count twice. */
export const TAKEN = sql`(
  (SELECT coalesce(sum(x.quantity), 0) FROM delivery_line x JOIN delivery h ON h.tenant_id = x.tenant_id AND h.id = x.delivery_id
    AND NOT h.is_cancelled WHERE x.tenant_id = l.tenant_id AND x.order_line_id = l.id)
  + (SELECT coalesce(sum(x.quantity), 0) FROM sales_invoice_line x JOIN sales_invoice h ON h.tenant_id = x.tenant_id
    AND h.id = x.invoice_id AND NOT h.is_cancelled WHERE x.tenant_id = l.tenant_id AND x.order_line_id = l.id))`;

/** Ordered by customers and not sent yet, by item, in the item's unit. */
export async function promisedAt({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, itemIds: string[], warehouseId: string | null) {
  const rows = await tx.$queryRaw<{ id: string; quantity: string }[]>`
    SELECT l.item_id AS id, trim_scale(sum(greatest(l.quantity - ${TAKEN}, 0)))::text AS quantity
    FROM sales_order_line l JOIN sales_order o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
      AND o.kind = 'order' AND NOT o.is_closed AND NOT o.is_cancelled
    WHERE l.tenant_id = ${tenantId}::uuid AND l.item_id = ANY (${itemIds}::uuid[])
      AND (${warehouseId}::uuid IS NULL OR o.warehouse_id = ${warehouseId}::uuid)
    GROUP BY l.item_id`;
  return new Map(rows.map((row) => [row.id, row.quantity]));
}
