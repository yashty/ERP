import {
  decimal,
  type DocumentQuery,
  type GoodsReceipt,
  type GoodsReceiptInput,
  lineAmount,
  type LowInWarehouse,
  Money,
  type PurchaseOrder,
  type PurchaseOrderInput,
  type ReorderList,
  type Unbilled,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, inLineUnit, listDocuments, lockDocument, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { postJournalIfAny } from '../accounting/index.ts';
import { batchFor, planStock, undoPosted } from '../inventory/index.ts';
import { type Drawn, drawOnAgreement, readItemLines, readParty, readWarehouse } from '../masters/index.ts';
import { assertQuoteKept } from './quotes.ts';

type Decimal = ReturnType<typeof decimal>;

// Purchase orders ---------------------------------------------------------------------

const orderTotal = (input: PurchaseOrderInput) =>
  Money.sum(input.lines.map((line) => lineAmount(line.quantity, line.price, line.discount))).toString();

export const orderCommand = defineCommand<PurchaseOrderInput>({
  type: 'purchase_order',
  postPermission: () => 'purchase_orders.post',
  approvePermission: () => 'purchase_orders.approve',
  triggers: (input) => Promise.resolve([{ trigger: 'purchase_order', amount: orderTotal(input) }]),
  summary: async (input, ctx) => ({
    amount: orderTotal(input),
    date: input.date,
    name: (await readParty(ctx, input.partyId, 'supplier')).name,
    text: input.notes,
  }),
  post: async (input, ctx) => {
    const { tx, tenantId, actor } = ctx;
    await readParty(ctx, input.partyId, 'supplier');
    await readWarehouse(ctx, input.warehouseId);
    if (input.replacesId) await replaceOrder(ctx, input.replacesId, input.partyId);
    const lines = await readItemLines(ctx, input.lines);
    const { supplierQuoteId } = input;
    if (supplierQuoteId) await assertQuoteKept(ctx, { ...input, supplierQuoteId });
    if (input.salesOrderId) await checkDirect(ctx, { ...input, salesOrderId: input.salesOrderId });
    if (input.agreementId) {
      await drawOnAgreement(ctx, 'purchase', drawnByPurchases, {
        agreementId: input.agreementId,
        partyId: input.partyId,
        date: input.date,
        lines: input.lines.map((given, index) => ({ ...given, free: false, quantity: lines[index]?.quantity ?? '' })),
      });
    }
    const id = uuidv7();
    await tx.purchaseOrder.create({
      data: {
        id,
        tenantId,
        partyId: input.partyId,
        warehouseId: input.warehouseId,
        orderDate: toDate(input.date),
        expectedDate: input.expectedDate ? toDate(input.expectedDate) : null,
        notes: input.notes,
        total: orderTotal(input),
        supplierQuoteId,
        agreementId: input.agreementId ?? null,
        salesOrderId: input.salesOrderId ?? null,
        choiceReason: supplierQuoteId ? input.choiceReason : null,
        createdBy: actor.userId,
      },
    });
    await tx.purchaseOrderLine.createMany({
      data: input.lines.map((given, index) => ({
        tenantId,
        orderId: id,
        lineNo: index + 1,
        itemId: given.itemId,
        unitId: given.unitId,
        unitQuantity: given.quantity,
        quantity: lines[index]?.quantity ?? '',
        price: given.price,
        discount: given.discount,
        amount: lineAmount(given.quantity, given.price, given.discount).toString(),
        salesOrderLineId: input.salesOrderId ? given.salesOrderLineId : null,
      })),
    });
    const { formatted } = await issueNumber(tx, tenantId, { type: 'purchase_order', id, date: input.date });
    return { id, number: formatted };
  },
});

/** A direct order repeats lines of an open order of a customer, and arrives where that order is from. */
async function checkDirect({ tx, tenantId }: Ctx, input: PurchaseOrderInput & { salesOrderId: string }): Promise<void> {
  const sale = await tx.salesOrder.findFirst({
    where: { tenantId, id: input.salesOrderId, kind: 'order' },
    include: { salesOrderLine_order: true },
  });
  if (!sale) throw invalid('salesOrderId', "Choose a customer's order");
  if (sale.isCancelled || sale.isClosed) throw new AppError('nothing_to_post', "The customer's order is closed");
  if (sale.warehouseId !== input.warehouseId) throw invalid('warehouseId', "Use the warehouse of the customer's order");
  for (const [index, line] of input.lines.entries()) {
    const sold = sale.salesOrderLine_order.find((l) => l.id === line.salesOrderLineId);
    if (sold?.itemId !== line.itemId || sold.unitId !== line.unitId) {
      throw invalid(`lines.${index}.itemId`, "Not on the customer's order");
    }
  }
}

/** Received so far by order line, in the item's unit. Cancelled receipts do not count. */
async function receivedByLine({ tx, tenantId }: Ctx, orderIds: string[]): Promise<Map<string, Decimal>> {
  const rows = await tx.$queryRaw<{ id: string; quantity: string }[]>`
    SELECT l.order_line_id AS id, sum(l.quantity)::text AS quantity FROM goods_receipt_line l
    JOIN goods_receipt r ON r.tenant_id = l.tenant_id AND r.id = l.receipt_id AND NOT r.is_cancelled
    WHERE l.tenant_id = ${tenantId}::uuid AND r.order_id = ANY (${orderIds}::uuid[]) AND l.order_line_id IS NOT NULL
    GROUP BY l.order_line_id`;
  return new Map(rows.map((row) => [row.id, decimal(row.quantity)]));
}

/** What orders took of an agreement, by item. A closed order counts only what really came. */
export const drawnByPurchases: Drawn = async ({ tx, tenantId }, agreementId) => {
  const rows = await tx.$queryRaw<{ id: string; quantity: string }[]>`
    SELECT l.item_id AS id, sum(CASE WHEN o.is_closed THEN (SELECT coalesce(sum(g.quantity), 0) FROM goods_receipt_line g
          JOIN goods_receipt h ON h.tenant_id = g.tenant_id AND h.id = g.receipt_id AND NOT h.is_cancelled
          WHERE g.tenant_id = l.tenant_id AND g.order_line_id = l.id)
        ELSE l.quantity END)::text AS quantity
    FROM purchase_order_line l JOIN purchase_order o ON o.tenant_id = l.tenant_id AND o.id = l.order_id AND NOT o.is_cancelled
    WHERE l.tenant_id = ${tenantId}::uuid AND o.agreement_id = ${agreementId}::uuid
    GROUP BY l.item_id`;
  return new Map(rows.map((row) => [row.id, decimal(row.quantity)]));
};

const ORDER_STATE = sql`CASE WHEN o.is_cancelled THEN 'cancelled' WHEN o.is_closed THEN 'closed'
  WHEN got.received IS NULL THEN 'open' WHEN got.pending > 0 THEN 'part' ELSE 'done' END`;

export const listOrders = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT o.id, o.party_id, o.order_date AS date, p.name, o.notes AS reference, o.total, ${ORDER_STATE} AS state
      FROM purchase_order o
      JOIN party p ON p.tenant_id = o.tenant_id AND p.id = o.party_id
      LEFT JOIN LATERAL (
        SELECT sum(r.quantity) AS received, sum(greatest(l.quantity - coalesce(r.quantity, 0), 0)) AS pending
        FROM purchase_order_line l LEFT JOIN LATERAL (
          SELECT sum(g.quantity) AS quantity FROM goods_receipt_line g
          JOIN goods_receipt h ON h.tenant_id = g.tenant_id AND h.id = g.receipt_id AND NOT h.is_cancelled
          WHERE g.tenant_id = l.tenant_id AND g.order_line_id = l.id) r ON true
        JOIN item i ON i.tenant_id = l.tenant_id AND i.id = l.item_id AND i.kind = 'stocked'
        WHERE l.tenant_id = o.tenant_id AND l.order_id = o.id) got ON true
      WHERE o.tenant_id = ${ctx.tenantId}::uuid`,
    { showTotal: ctx.permissions.has('costs.view') },
  );

export async function getOrder(ctx: Ctx, id: string): Promise<PurchaseOrder> {
  const { tx, tenantId, permissions } = ctx;
  const row = await tx.purchaseOrder.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      party: true,
      warehouse: true,
      purchaseOrderLine_order: { include: { item: true, unit: true }, orderBy: { lineNo: 'asc' } },
      salesOrder: { include: { party: true } },
    },
  });
  if (!row) throw notFound();
  const received = await receivedByLine(ctx, [id]);
  const seesCost = permissions.has('costs.view');
  const lines = row.purchaseOrderLine_order.map((line) => {
    const pending = decimal(plain(line.quantity)).minus(received.get(line.id) ?? '0');
    return {
      id: line.id,
      itemId: line.itemId,
      item: line.item.name,
      unitId: line.unitId,
      unit: line.unit.code,
      quantity: plain(line.unitQuantity),
      batch: null,
      price: seesCost ? plain(line.price) : null,
      discount: plain(line.discount),
      amount: seesCost ? line.amount.toFixed(2) : null,
      pending: line.item.kind === 'stocked' ? inLineUnit(pending, line) : '0',
      trackBatch: line.item.trackBatch,
      trackExpiry: line.item.trackExpiry,
      salesOrderLineId: line.salesOrderLineId,
    };
  });
  const saleNumber = row.salesOrderId ? await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.salesOrderId } }) : null;
  const state = row.isCancelled
    ? 'cancelled'
    : row.isClosed
      ? 'closed'
      : received.size === 0
        ? 'open'
        : lines.some((line) => line.pending !== '0')
          ? 'part'
          : 'done';
  const agreement = row.agreementId ? await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.agreementId } }) : null;
  return {
    ...(await headOf(ctx, row)),
    agreementId: row.agreementId,
    agreement: agreement?.formatted ?? null,
    salesOrder: row.salesOrder ? { id: row.salesOrder.id, number: saleNumber?.formatted ?? null, customer: row.salesOrder.party.name } : null,
    date: fromDate(row.orderDate),
    notes: row.notes,
    state,
    partyId: row.partyId,
    party: row.party.name,
    phone: row.party.phone,
    warehouseId: row.warehouseId,
    warehouse: row.warehouse.name,
    expectedDate: row.expectedDate ? fromDate(row.expectedDate) : null,
    total: seesCost ? row.total.toFixed(2) : null,
    lines,
  };
}

/** Nothing more will come for this order. */
/** Takes the old order away, in the same step that saves the new one. */
async function replaceOrder(ctx: Ctx, id: string, partyId: string): Promise<void> {
  await lockDocument(ctx, 'purchase_order', id);
  const old = await ctx.tx.purchaseOrder.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  if (old.partyId !== partyId) throw invalid('partyId', 'The order is for another supplier');
  if (old.isClosed) throw new AppError('nothing_to_post', 'This order is closed');
  if ((await receivedByLine(ctx, [id])).size > 0) await closeOrder(ctx, id);
  else await cancelOrder(ctx, id);
}

export async function closeOrder(ctx: Ctx, id: string): Promise<void> {
  await lockDocument(ctx, 'purchase_order', id);
  await ctx.tx.purchaseOrder.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data: { isClosed: true } });
}

export async function cancelOrder(ctx: Ctx, id: string): Promise<void> {
  await lockDocument(ctx, 'purchase_order', id);
  if ((await receivedByLine(ctx, [id])).size > 0) {
    throw new AppError('has_later_documents', 'Goods have come for this order');
  }
  await ctx.tx.purchaseOrder.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data: { isCancelled: true } });
}

// Goods receipts ----------------------------------------------------------------------

export async function createReceipt(
  ctx: Ctx,
  input: GoodsReceiptInput,
  { direct = false }: { direct?: boolean } = {},
): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  await readParty(ctx, input.partyId, 'supplier');
  await readWarehouse(ctx, input.warehouseId);
  if (input.orderId) await lockDocument(ctx, 'purchase_order', input.orderId);
  const order = input.orderId
    ? await tx.purchaseOrder.findFirst({
        where: { tenantId, id: input.orderId, partyId: input.partyId },
        include: { purchaseOrderLine_order: true },
      })
    : null;
  if (input.orderId && !order) throw invalid('orderId', 'Choose an order of this supplier');
  if (order?.isClosed) throw new AppError('nothing_to_post', 'This order is closed');
  const orderLines = new Map(order?.purchaseOrderLine_order.map((line) => [line.id, line]));
  const received = order ? await receivedByLine(ctx, [order.id]) : new Map<string, Decimal>();

  const lines = await readItemLines(ctx, input.lines, { stocked: true });
  const id = uuidv7();
  const rows = [];
  for (const [index, given] of input.lines.entries()) {
    const line = lines[index];
    if (!line) throw new Error('Line lost');
    let price = given.price ?? '0';
    let discount = '0';
    let amount = lineAmount(given.quantity, price);
    if (given.orderLineId) {
      const ordered = orderLines.get(given.orderLineId);
      if (ordered?.itemId !== given.itemId) throw invalid(`lines.${index}.orderLineId`, 'Not on this order');
      const total = (received.get(ordered.id) ?? decimal('0')).plus(line.quantity);
      if (total.greaterThan(plain(ordered.quantity))) {
        const left = decimal(plain(ordered.quantity)).minus(received.get(ordered.id) ?? '0');
        throw new AppError('quantity_left', 'More than ordered', [{ path: line.item.name, message: left.toFixed() }]);
      }
      received.set(ordered.id, total);
      if (given.price === null) {
        // The order's price, for whatever unit the goods are counted in now.
        amount = Money.round(decimal(ordered.amount.toFixed(2)).times(line.quantity).dividedBy(plain(ordered.quantity)));
        const sameUnit = ordered.unitId === line.unitId;
        price = sameUnit
          ? plain(ordered.price)
          : decimal(plain(ordered.price)).times(plain(ordered.unitQuantity)).times(line.factor).dividedBy(plain(ordered.quantity)).toDecimalPlaces(4).toFixed();
        discount = plain(ordered.discount);
      }
    }
    rows.push({
      id: uuidv7(),
      tenantId,
      receiptId: id,
      lineNo: index + 1,
      orderLineId: given.orderLineId,
      itemId: line.item.id,
      batchId: await batchFor(ctx, line.item, given.batch, `lines.${index}`),
      unitId: line.unitId,
      unitQuantity: line.unitQuantity,
      quantity: line.quantity,
      price,
      discount,
      amount,
    });
  }
  const total = Money.sum(rows.map((row) => row.amount));
  await tx.goodsReceipt.create({
    data: {
      id,
      tenantId,
      partyId: input.partyId,
      warehouseId: input.warehouseId,
      receiptDate: toDate(input.date),
      orderId: input.orderId,
      isDirect: direct,
      reference: input.reference,
      notes: input.notes,
      total: total.toString(),
      createdBy: actor.userId,
    },
  });
  await tx.goodsReceiptLine.createMany({ data: rows.map((row) => ({ ...row, amount: row.amount.toString() })) });
  const plan = await planStock(
    ctx,
    rows.map((row) => ({
      kind: 'in',
      itemId: row.itemId,
      warehouseId: input.warehouseId,
      batchId: row.batchId,
      lineId: row.id,
      quantity: row.quantity,
      value: row.amount,
    })),
  );
  const journalId = await postJournalIfAny(ctx, {
    date: input.date,
    source: { type: 'goods_receipt', id },
    narration: input.notes,
    lines: [...plan.lines, { account: 'goods_received', credit: total }],
  });
  await plan.save({ type: 'goods_receipt', id }, input.date, journalId);
  const { formatted } = await issueNumber(tx, tenantId, { type: 'goods_receipt', id, date: input.date });
  return { id, number: formatted };
}

/** For each received line, how much is billed and how much went back before billing, in the item's unit. */
export async function usedOfReceipts({ tx, tenantId }: Ctx, lineIds: string[]) {
  const rows = await tx.$queryRaw<{ id: string; billed: string; returned: string }[]>`
    SELECT l.id,
      (SELECT coalesce(sum(b.quantity), 0) FROM supplier_bill_line b
        JOIN supplier_bill h ON h.tenant_id = b.tenant_id AND h.id = b.bill_id AND NOT h.is_cancelled
        WHERE b.tenant_id = l.tenant_id AND b.receipt_line_id = l.id)::text AS billed,
      (SELECT coalesce(sum(b.quantity), 0) FROM purchase_return_line b
        JOIN purchase_return h ON h.tenant_id = b.tenant_id AND h.id = b.return_id AND NOT h.is_cancelled
        WHERE b.tenant_id = l.tenant_id AND b.receipt_line_id = l.id)::text AS returned
    FROM goods_receipt_line l WHERE l.tenant_id = ${tenantId}::uuid AND l.id = ANY (${lineIds}::uuid[])`;
  return new Map(rows.map((row) => [row.id, decimal(row.billed).plus(row.returned)]));
}

export async function cancelReceipt(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'goods_receipt', id);
  const lines = await tx.goodsReceiptLine.findMany({ where: { tenantId, receiptId: id } });
  const used = await usedOfReceipts(ctx, lines.map((line) => line.id));
  if ([...used.values()].some((quantity) => !quantity.isZero())) {
    throw new AppError('has_later_documents', 'A bill or return uses this receipt');
  }
  await undoPosted(ctx, 'goods_receipt', id, input);
  await tx.goodsReceipt.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

export const listReceipts = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT r.id, r.party_id, r.receipt_date AS date, p.name, r.reference, r.total,
        CASE WHEN r.is_cancelled THEN 'cancelled' WHEN used.used IS NULL OR used.used = 0 THEN 'open'
          WHEN used.used < used.quantity THEN 'part' ELSE 'done' END AS state
      FROM goods_receipt r JOIN party p ON p.tenant_id = r.tenant_id AND p.id = r.party_id
      LEFT JOIN LATERAL (SELECT sum(l.quantity) AS quantity, sum(
          (SELECT coalesce(sum(b.quantity), 0) FROM supplier_bill_line b
            JOIN supplier_bill h ON h.tenant_id = b.tenant_id AND h.id = b.bill_id AND NOT h.is_cancelled
            WHERE b.tenant_id = l.tenant_id AND b.receipt_line_id = l.id)
          + (SELECT coalesce(sum(b.quantity), 0) FROM purchase_return_line b
            JOIN purchase_return h ON h.tenant_id = b.tenant_id AND h.id = b.return_id AND NOT h.is_cancelled
            WHERE b.tenant_id = l.tenant_id AND b.receipt_line_id = l.id)) AS used
        FROM goods_receipt_line l WHERE l.tenant_id = r.tenant_id AND l.receipt_id = r.id) used ON true
      WHERE r.tenant_id = ${ctx.tenantId}::uuid`,
    { showTotal: ctx.permissions.has('costs.view') },
  );

export async function getReceipt(ctx: Ctx, id: string): Promise<GoodsReceipt> {
  const { tx, tenantId, permissions } = ctx;
  const row = await tx.goodsReceipt.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      party: true,
      warehouse: true,
      goodsReceiptLine_receipt: { include: { item: true, unit: true, batch: true }, orderBy: { lineNo: 'asc' } },
    },
  });
  if (!row) throw notFound();
  const seesCost = permissions.has('costs.view');
  const used = await usedOfReceipts(ctx, row.goodsReceiptLine_receipt.map((line) => line.id));
  const left = row.goodsReceiptLine_receipt.map((line) => decimal(plain(line.quantity)).minus(used.get(line.id) ?? '0'));
  const order = row.orderId
    ? await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.orderId } })
    : null;
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.receiptDate),
    notes: row.notes,
    state: row.isCancelled
      ? 'cancelled'
      : left.every((quantity) => quantity.isZero())
        ? 'done'
        : [...used.values()].some((quantity) => !quantity.isZero())
          ? 'part'
          : 'open',
    partyId: row.partyId,
    party: row.party.name,
    warehouse: row.warehouse.name,
    order: row.orderId ? { id: row.orderId, number: order?.formatted ?? null } : null,
    reference: row.reference,
    total: seesCost ? row.total.toFixed(2) : null,
    lines: row.goodsReceiptLine_receipt.map((line, index) => ({
      id: line.id,
      itemId: line.itemId,
      item: line.item.name,
      unitId: line.unitId,
      unit: line.unit.code,
      quantity: plain(line.unitQuantity),
      batch: line.batch?.batchNumber ?? null,
      price: seesCost ? plain(line.price) : null,
      amount: seesCost ? line.amount.toFixed(2) : null,
      left: inLineUnit(left[index] ?? decimal('0'), line),
    })),
  };
}

/** Received goods of one supplier that no bill has come for. */
export async function listUnbilled(ctx: Ctx, partyId: string): Promise<Unbilled> {
  const { tx, tenantId } = ctx;
  if (!(await tx.party.findFirst({ where: { tenantId, id: partyId } }))) throw notFound();
  const lines = await tx.goodsReceiptLine.findMany({
    where: { tenantId, receipt: { partyId, isCancelled: false } },
    include: { item: true, unit: true, batch: true, receipt: true },
    orderBy: [{ receipt: { receiptDate: 'asc' } }, { receiptId: 'asc' }, { lineNo: 'asc' }],
  });
  const used = await usedOfReceipts(ctx, lines.map((line) => line.id));
  const open = lines
    .map((line) => ({ line, left: decimal(plain(line.quantity)).minus(used.get(line.id) ?? '0') }))
    .filter(({ left }) => !left.isZero());
  const numbers = await tx.documentNumber.findMany({
    where: { tenantId, documentId: { in: open.map(({ line }) => line.receiptId) } },
  });
  return open.map(({ line, left }) => ({
    id: line.id,
    itemId: line.itemId,
    item: line.item.name,
    unitId: line.unitId,
    unit: line.unit.code,
    quantity: plain(line.unitQuantity),
    batch: line.batch?.batchNumber ?? null,
    receiptId: line.receiptId,
    receipt: numbers.find((n) => n.documentId === line.receiptId)?.formatted ?? null,
    date: fromDate(line.receipt.receiptDate),
    price: plain(line.price),
    discount: plain(line.discount),
    left: inLineUnit(left, line),
  }));
}

/** What is still to come on order lines `ol`. */
const LEFT_TO_COME = sql`coalesce(sum(greatest(ol.quantity - coalesce(
          (SELECT sum(g.quantity) FROM goods_receipt_line g JOIN goods_receipt gr ON gr.tenant_id = g.tenant_id
            AND gr.id = g.receipt_id AND NOT gr.is_cancelled
            WHERE g.tenant_id = ol.tenant_id AND g.order_line_id = ol.id), 0), 0)), 0)`;

/** Items to buy: stock and open orders together are under the reorder level. */
export async function reorderList({ tx, tenantId }: Ctx): Promise<ReorderList> {
  const rows = await tx.$queryRaw<(Omit<ReorderList[number], 'lastSupplier'> & { supplierId: string | null; supplier: string; price: string })[]>`
    SELECT i.id AS "itemId", i.name, u.id AS "unitId", u.code AS unit, trim_scale(coalesce(c.quantity, 0))::text AS "inStock",
      trim_scale(o.quantity)::text AS "onOrder", trim_scale(r.level)::text AS level,
      trim_scale(r.order_quantity)::text AS "orderQuantity", last.id AS "supplierId", last.name AS supplier,
      trim_scale(last.price)::text AS price
    FROM reorder_rule r
    JOIN item i ON i.tenant_id = r.tenant_id AND i.id = r.item_id AND i.is_active
    JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    LEFT JOIN item_cost c ON c.tenant_id = i.tenant_id AND c.item_id = i.id
    CROSS JOIN LATERAL (SELECT ${LEFT_TO_COME} AS quantity
      FROM purchase_order_line ol JOIN purchase_order p ON p.tenant_id = ol.tenant_id AND p.id = ol.order_id
        AND NOT p.is_cancelled AND NOT p.is_closed
      WHERE ol.tenant_id = i.tenant_id AND ol.item_id = i.id) o
    LEFT JOIN LATERAL (SELECT s.id, s.name, round(l.amount / l.quantity, 4) AS price
      FROM purchase_order_line l JOIN purchase_order p ON p.tenant_id = l.tenant_id AND p.id = l.order_id AND NOT p.is_cancelled
      JOIN party s ON s.tenant_id = p.tenant_id AND s.id = p.party_id AND s.is_active
      WHERE l.tenant_id = i.tenant_id AND l.item_id = i.id ORDER BY p.order_date DESC, p.id DESC LIMIT 1) last ON true
    WHERE r.tenant_id = ${tenantId}::uuid AND coalesce(c.quantity, 0) + o.quantity < r.level
    ORDER BY i.name LIMIT 500`;
  return rows.map(({ supplierId, supplier, price, ...row }) => ({
    ...row,
    lastSupplier: supplierId ? { id: supplierId, name: supplier, price } : null,
  }));
}

/** Goods under the minimum of a warehouse. Another warehouse helps only with what it can spare. */
export async function lowInWarehouses({ tx, tenantId }: Ctx): Promise<LowInWarehouse> {
  const low = await tx.$queryRaw<(Omit<LowInWarehouse[number], 'from' | 'toBuy'> & { registrationId: string | null })[]>`
    SELECT * FROM (
      SELECT i.id AS "itemId", i.name AS item, u.id AS "unitId", u.code AS unit, w.id AS "warehouseId", w.name AS warehouse,
        w.gst_registration_id AS "registrationId", trim_scale(p.quantity)::text AS "inStock", trim_scale(o.quantity + b.quantity)::text AS "onTheWay",
        trim_scale(l.minimum)::text AS minimum, trim_scale(l.fill_to - p.quantity - o.quantity - b.quantity)::text AS needed,
        p.quantity + o.quantity + b.quantity < l.minimum AS is_low
      FROM warehouse_level l
      JOIN item i ON i.tenant_id = l.tenant_id AND i.id = l.item_id AND i.is_active
      JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
      JOIN warehouse w ON w.tenant_id = l.tenant_id AND w.id = l.warehouse_id AND w.is_active
      CROSS JOIN LATERAL (SELECT coalesce(sum(s.quantity), 0) AS quantity FROM stock_position s
        WHERE s.tenant_id = l.tenant_id AND s.item_id = l.item_id AND s.warehouse_id = l.warehouse_id) p
      CROSS JOIN LATERAL (SELECT coalesce(sum(tl.quantity), 0) AS quantity FROM stock_transfer_line tl
        JOIN stock_transfer t ON t.tenant_id = tl.tenant_id AND t.id = tl.transfer_id
          AND t.to_warehouse_id = l.warehouse_id AND t.received_date IS NULL AND NOT t.is_cancelled
        WHERE tl.tenant_id = l.tenant_id AND tl.item_id = l.item_id) o
      CROSS JOIN LATERAL (SELECT ${LEFT_TO_COME} AS quantity
        FROM purchase_order_line ol JOIN purchase_order po ON po.tenant_id = ol.tenant_id AND po.id = ol.order_id
          AND po.warehouse_id = l.warehouse_id AND NOT po.is_cancelled AND NOT po.is_closed
        WHERE ol.tenant_id = l.tenant_id AND ol.item_id = l.item_id) b
      WHERE l.tenant_id = ${tenantId}::uuid) x
    WHERE is_low ORDER BY warehouse, item, "itemId" LIMIT 500`;
  const others = await tx.$queryRaw<{ itemId: string; warehouseId: string; warehouse: string; registrationId: string | null; spare: string }[]>`
    SELECT s.item_id AS "itemId", w.id AS "warehouseId", w.name AS warehouse, w.gst_registration_id AS "registrationId",
      (sum(s.quantity) - coalesce(max(l.minimum), 0))::text AS spare
    FROM stock_position s
    JOIN warehouse w ON w.tenant_id = s.tenant_id AND w.id = s.warehouse_id AND w.is_active AND NOT w.is_transit
    LEFT JOIN batch b ON b.tenant_id = s.tenant_id AND b.id = s.batch_id
    LEFT JOIN warehouse_level l ON l.tenant_id = s.tenant_id AND l.item_id = s.item_id AND l.warehouse_id = s.warehouse_id
    WHERE s.tenant_id = ${tenantId}::uuid AND s.item_id = ANY (${low.map((row) => row.itemId)}::uuid[])
      AND (b.expiry_date IS NULL OR b.expiry_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date)
    GROUP BY s.item_id, w.id, w.name, w.gst_registration_id
    HAVING sum(s.quantity) > coalesce(max(l.minimum), 0)`;
  const free = others.map((row) => ({ ...row, spare: decimal(row.spare) }));
  return low.map(({ registrationId, ...row }) => {
    const { itemId, item, unitId, unit, warehouseId, warehouse, inStock, onTheWay, minimum, needed } = row;
    const base = { itemId, item, unitId, unit, warehouseId, warehouse, inStock, onTheWay, minimum, needed };
    // Under the same GSTIN no tax invoice is needed, so those come first.
    const [best] = free
      .filter((other) => other.itemId === itemId && other.warehouseId !== warehouseId && other.spare.greaterThan(0))
      .toSorted((a, b) => Number(b.registrationId === registrationId) - Number(a.registrationId === registrationId) || b.spare.comparedTo(a.spare));
    if (!best) return { ...base, from: null, toBuy: needed };
    const quantity = best.spare.lessThan(needed) ? best.spare : decimal(needed);
    // Two warehouses may not both be promised the same goods.
    best.spare = best.spare.minus(quantity);
    return {
      ...base,
      from: { warehouseId: best.warehouseId, warehouse: best.warehouse, quantity: quantity.toFixed() },
      toBuy: decimal(needed).minus(quantity).toFixed(),
    };
  });
}
