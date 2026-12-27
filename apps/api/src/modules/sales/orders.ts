import {
  decimal,
  type Delivery,
  type DeliveryInput,
  type DocumentQuery,
  type DocumentState,
  lineAmount,
  Money,
  type SalesOrder,
  type SalesOrderInput,
  todayInIndia,
  type Uninvoiced,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, inLineUnit, listDocuments, lockDocument, money, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { onRecordCheck, postJournalIfAny } from '../accounting/index.ts';
import { chooseBatches, onPromised, planStock, undoPosted } from '../inventory/index.ts';
import { type Drawn, drawOnAgreement, type ItemLine, readItemLines, readParty, readWarehouse, salespersonFor } from '../masters/index.ts';
import { pickingOf, releaseOrder, releasePicks } from './picking.ts';
import { creditProblems, promisedAt, TAKEN } from './terms.ts';

type Decimal = ReturnType<typeof decimal>;
type Kind = SalesOrder['kind'];

onPromised(promisedAt);

// Quotations and orders ------------------------------------------------------------------

/** Also a request, which a customer sends through a link and which has no number. */
type NewOrder = Omit<SalesOrderInput, 'kind' | 'agreementId'> & { kind: Kind; id?: string; agreementId?: string | null };
export async function createOrder(ctx: Ctx, input: NewOrder): Promise<{ id: string; number: string | null }> {
  const { tx, tenantId, actor } = ctx;
  const party = await readParty(ctx, input.partyId, 'customer');
  await readWarehouse(ctx, input.warehouseId);
  // A changed order still comes from the quotation the old one came from.
  const replaced = input.replacesId ? await replaceOrder(ctx, input.replacesId, input) : null;
  const quotationId = input.quotationId ?? replaced;
  let quoted: string | null = null;
  if (quotationId) {
    await lockDocument(ctx, 'sales_order', quotationId);
    const quotation = await tx.salesOrder.findFirst({
      where: { tenantId, id: quotationId, partyId: input.partyId, kind: { in: ['quotation', 'request'] } },
      include: { salesOrder_quotation: { where: { isCancelled: false } } },
    });
    if (!quotation) throw invalid('quotationId', 'Choose a quotation of this customer');
    if (quotation.salesOrder_quotation.length > 0) throw new AppError('nothing_to_post', 'This quotation already became an order');
    quoted = quotation.salespersonId;
  }
  const lines = await readItemLines(ctx, input.lines);
  if (input.agreementId) {
    await drawOnAgreement(ctx, 'sales', drawnBySales, {
      agreementId: input.agreementId,
      partyId: input.partyId,
      date: input.date,
      lines: input.lines.map((given, index) => ({ ...given, quantity: lines[index]?.quantity ?? '' })),
    });
  }
  const id = input.id ?? uuidv7();
  const amounts = input.lines.map((line) => lineAmount(line.quantity, line.price, line.discount));
  await tx.salesOrder.create({
    data: {
      id,
      tenantId,
      kind: input.kind,
      quotationId,
      agreementId: input.agreementId ?? null,
      partyId: input.partyId,
      warehouseId: input.warehouseId,
      salespersonId: await salespersonFor(ctx, input.salespersonId, quoted ?? party.salespersonId),
      orderDate: toDate(input.date),
      dueDate: input.dueDate ? toDate(input.dueDate) : null,
      reference: input.reference,
      notes: input.notes,
      total: Money.sum(amounts).toString(),
      createdBy: actor.userId,
    },
  });
  await tx.salesOrderLine.createMany({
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
      amount: (amounts[index] ?? Money.ZERO).toString(),
      isFree: given.free,
    })),
  });
  if (input.kind === 'request') return { id, number: null };
  const type = input.kind === 'quotation' ? 'quotation' : 'sales_order';
  const { formatted } = await issueNumber(tx, tenantId, { type, id, date: input.date });
  return { id, number: formatted };
}

/** What orders took of an agreement, by item. A closed order counts only what really went. */
export const drawnBySales: Drawn = async ({ tx, tenantId }, agreementId) => {
  const rows = await tx.$queryRaw<{ id: string; quantity: string }[]>`
    SELECT l.item_id AS id, sum(CASE WHEN o.is_closed THEN ${TAKEN} ELSE l.quantity END)::text AS quantity
    FROM sales_order_line l JOIN sales_order o ON o.tenant_id = l.tenant_id AND o.id = l.order_id AND NOT o.is_cancelled
    WHERE l.tenant_id = ${tenantId}::uuid AND o.agreement_id = ${agreementId}::uuid AND NOT l.is_free
    GROUP BY l.item_id`;
  return new Map(rows.map((row) => [row.id, decimal(row.quantity)]));
};

const NOTHING_LEFT = sql`NOT EXISTS (SELECT 1 FROM sales_order_line l WHERE l.tenant_id = o.tenant_id AND l.order_id = o.id
  AND l.quantity > ${TAKEN})`;
const STARTED = sql`EXISTS (SELECT 1 FROM sales_order_line l WHERE l.tenant_id = o.tenant_id AND l.order_id = o.id AND ${TAKEN} > 0)`;

/** Where an order stands. A quotation or a request is done once it became an order, and closed when its time is over. */
const stateOf = () => sql`CASE WHEN o.is_cancelled THEN 'cancelled'
  WHEN o.kind <> 'order' THEN CASE
    WHEN EXISTS (SELECT 1 FROM sales_order q WHERE q.tenant_id = o.tenant_id AND q.quotation_id = o.id AND NOT q.is_cancelled) THEN 'done'
    WHEN o.is_closed OR o.due_date < ${todayInIndia()}::date THEN 'closed' ELSE 'open' END
  WHEN ${NOTHING_LEFT} THEN 'done' WHEN o.is_closed THEN 'closed' WHEN ${STARTED} THEN 'part' ELSE 'open' END`;

export const listOrders = (ctx: Ctx, kind: Kind, query: DocumentQuery, own: { salespersonId: string | null; createdBy: string } | null = null) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT o.id, o.party_id, o.order_date AS date, p.name, o.reference, o.total, ${stateOf()} AS state
      FROM sales_order o JOIN party p ON p.tenant_id = o.tenant_id AND p.id = o.party_id
      WHERE o.tenant_id = ${ctx.tenantId}::uuid AND o.kind = ${kind}
        AND (${own === null} OR o.salesperson_id = ${own?.salespersonId ?? null}::uuid OR o.created_by = ${own?.createdBy ?? null}::uuid)`,
  );

async function takenOfOrder({ tx, tenantId }: Ctx, orderId: string): Promise<Map<string, Decimal>> {
  const rows = await tx.$queryRaw<{ id: string; taken: string }[]>`
    SELECT l.id, ${TAKEN}::text AS taken FROM sales_order_line l
    WHERE l.tenant_id = ${tenantId}::uuid AND l.order_id = ${orderId}::uuid`;
  return new Map(rows.map((row) => [row.id, decimal(row.taken)]));
}

export async function getOrder(ctx: Ctx, id: string): Promise<SalesOrder> {
  const { tx, tenantId } = ctx;
  const row = await tx.salesOrder.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { party: true, warehouse: true, salesperson: true, salesOrderLine_order: { include: { item: true, unit: true }, orderBy: { lineNo: 'asc' } } },
  });
  if (!row) throw notFound();
  const [status] = await tx.$queryRaw<{ state: DocumentState }[]>`
    SELECT ${stateOf()} AS state FROM sales_order o WHERE o.tenant_id = ${tenantId}::uuid AND o.id = ${id}::uuid`;
  const taken = await takenOfOrder(ctx, id);
  const quotation = row.quotationId
    ? await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.quotationId } })
    : null;
  const agreement = row.agreementId ? await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.agreementId } }) : null;
  return {
    ...(await headOf(ctx, row)),
    agreementId: row.agreementId,
    agreement: agreement?.formatted ?? null,
    kind: row.kind as Kind,
    date: fromDate(row.orderDate),
    notes: row.notes,
    state: status?.state ?? 'open',
    quotation: quotation?.formatted ?? null,
    partyId: row.partyId,
    party: row.party.name,
    warehouseId: row.warehouseId,
    warehouse: row.warehouse.name,
    dueDate: row.dueDate ? fromDate(row.dueDate) : null,
    reference: row.reference,
    salesperson: row.salesperson?.name ?? null,
    salespersonId: row.salespersonId,
    total: row.total.toFixed(2),
    lines: row.salesOrderLine_order.map((line) => {
      const left = decimal(plain(line.quantity)).minus(taken.get(line.id) ?? '0');
      return {
        id: line.id,
        itemId: line.itemId,
        item: line.item.name,
        unitId: line.unitId,
        unit: line.unit.code,
        quantity: plain(line.unitQuantity),
        batch: null,
        price: plain(line.price),
        discount: plain(line.discount),
        amount: line.amount.toFixed(2),
        free: line.isFree,
        pending: left.isNegative() ? '0' : inLineUnit(left, line),
        trackBatch: line.item.trackBatch,
        service: line.item.kind !== 'stocked',
      };
    }),
    picking: await pickingOf(ctx, id),
  };
}

/** Nothing more will be sent. This frees the goods that were kept for the order. */
/**
 * Takes the old quotation or order away, in the same step that saves the new one. Returns the quotation
 * the new one carries on from, if the old one was taken back whole.
 */
async function replaceOrder(ctx: Ctx, id: string, next: { kind: Kind; partyId: string }): Promise<string | null> {
  await lockDocument(ctx, 'sales_order', id);
  const old = await ctx.tx.salesOrder.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  if (old.kind !== next.kind || next.kind === 'request') throw invalid('replacesId', 'Choose one of the same kind');
  if (old.partyId !== next.partyId) throw invalid('partyId', 'It is for another customer');
  if (old.isClosed) throw new AppError('nothing_to_post', 'This order is closed');
  if ([...(await takenOfOrder(ctx, id)).values()].some((quantity) => !quantity.isZero())) {
    await closeOrder(ctx, id);
    return null;
  }
  await cancelOrder(ctx, id);
  return old.quotationId;
}

export async function closeOrder(ctx: Ctx, id: string): Promise<void> {
  await lockDocument(ctx, 'sales_order', id);
  await releaseOrder(ctx, id);
  await ctx.tx.salesOrder.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data: { isClosed: true } });
}

export async function cancelOrder(ctx: Ctx, id: string): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'sales_order', id);
  const used = [...(await takenOfOrder(ctx, id)).values()].some((quantity) => !quantity.isZero());
  if (used || (await tx.salesOrder.count({ where: { tenantId, quotationId: id, isCancelled: false } })) > 0) {
    throw new AppError('has_later_documents', 'Something was already made from this');
  }
  await releaseOrder(ctx, id);
  await tx.salesOrder.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

/** Checks lines against the order they are for, and keeps it still until commit. */
export async function checkOrdered(
  ctx: Ctx,
  order: { orderId: string | null; partyId: string },
  lines: readonly { orderLineId: string | null; free: boolean; line: ItemLine }[],
): Promise<void> {
  if (!order.orderId) {
    const index = lines.findIndex((line) => line.orderLineId);
    if (index >= 0) throw invalid(`lines.${index}.orderLineId`, 'Not on an order');
    return;
  }
  await lockDocument(ctx, 'sales_order', order.orderId);
  const row = await ctx.tx.salesOrder.findFirst({
    where: { tenantId: ctx.tenantId, id: order.orderId, partyId: order.partyId, kind: 'order' },
    include: { salesOrderLine_order: true },
  });
  if (!row) throw invalid('orderId', 'Choose an order of this customer');
  if (row.isClosed) throw new AppError('nothing_to_post', 'This order is closed');
  const taken = await takenOfOrder(ctx, row.id);
  for (const [index, { orderLineId, free, line }] of lines.entries()) {
    if (!orderLineId) continue;
    const ordered = row.salesOrderLine_order.find((l) => l.id === orderLineId);
    if (ordered?.itemId !== line.item.id || ordered.isFree !== free) throw invalid(`lines.${index}.orderLineId`, 'Not on this order');
    const before = taken.get(orderLineId) ?? decimal('0');
    const total = before.plus(line.quantity);
    if (total.greaterThan(plain(ordered.quantity))) {
      const left = decimal(plain(ordered.quantity)).minus(before);
      throw new AppError('quantity_left', 'More than ordered', [{ path: line.item.name, message: inLineUnit(left, ordered) }]);
    }
    taken.set(orderLineId, total);
  }
}

// Deliveries without an invoice --------------------------------------------------------------

/** Goods delivered and not invoiced must equal their account to the paisa. */
onRecordCheck(async ({ tx, tenantId }) => {
  const [row] = await tx.$queryRaw<{ differs: boolean }[]>`
    SELECT (SELECT coalesce(sum(l.debit - l.credit), 0) FROM journal_line l JOIN account_role r
        ON r.tenant_id = l.tenant_id AND r.account_id = l.account_id AND r.role = 'goods_delivered'
        WHERE l.tenant_id = ${tenantId}::uuid)
      <> (SELECT coalesce(sum(l.cost), 0) FROM delivery_line l JOIN delivery d ON d.tenant_id = l.tenant_id AND d.id = l.delivery_id
          AND NOT d.is_cancelled WHERE l.tenant_id = ${tenantId}::uuid)
      - (SELECT coalesce(sum(l.cost), 0) FROM sales_invoice_line l JOIN sales_invoice i ON i.tenant_id = l.tenant_id
          AND i.id = l.invoice_id AND NOT i.is_cancelled
          WHERE l.tenant_id = ${tenantId}::uuid AND l.delivery_line_id IS NOT NULL) AS differs`;
  return row?.differs ? 1 : 0;
});

const deliveryTotal = (input: DeliveryInput) => Money.sum(input.lines.map((l) => lineAmount(l.quantity, l.price, l.discount)));

export const deliveryCommand = defineCommand<DeliveryInput>({
  type: 'delivery',
  postPermission: () => 'deliveries.post',
  approvePermission: () => 'invoices.approve',
  triggers: async (input, ctx) => {
    const { overCredit, overdueDays } = await creditProblems(ctx, await readParty(ctx, input.partyId, 'customer'), deliveryTotal(input));
    return overCredit || overdueDays !== null ? [{ trigger: 'credit_limit', amount: null }] : [];
  },
  summary: async (input, ctx) => ({
    amount: deliveryTotal(input).toString(),
    date: input.date,
    name: (await readParty(ctx, input.partyId, 'customer')).name,
    text: input.reason,
  }),
  post: async (input, ctx) => {
    const { tx, tenantId, actor } = ctx;
    await readParty(ctx, input.partyId, 'customer');
    await readWarehouse(ctx, input.warehouseId);
    const lines = await readItemLines(ctx, input.lines, { stocked: true });
    await checkOrdered(ctx, input, lines.map((line, i) => ({ line, free: input.lines[i]?.free ?? false, orderLineId: input.lines[i]?.orderLineId ?? null })));
    await releasePicks(ctx, input.lines.flatMap((line) => line.orderLineId ?? []), lines.map((line) => line.item.id));
    const id = uuidv7();
    const ids = lines.map(() => uuidv7());
    const moves = await chooseBatches(
      ctx,
      lines.map((line, i) => ({
        itemId: line.item.id,
        warehouseId: input.warehouseId,
        trackBatch: line.item.trackBatch,
        batchId: input.lines[i]?.batchId ?? null,
        quantity: line.quantity,
        lineId: ids[i] ?? null,
      })),
      input.date,
    );
    const plan = await planStock(ctx, moves);
    const costOf = (lineId: string | undefined) =>
      Money.sum(plan.values.filter((_, i) => moves[i]?.lineId === lineId)).negate();
    await tx.delivery.create({
      data: {
        id,
        tenantId,
        partyId: input.partyId,
        warehouseId: input.warehouseId,
        orderId: input.orderId,
        deliveryDate: toDate(input.date),
        reason: input.reason,
        reference: input.reference,
        total: deliveryTotal(input).toString(),
        createdBy: actor.userId,
      },
    });
    await tx.deliveryLine.createMany({
      data: input.lines.map((given, i) => ({
        id: ids[i] ?? uuidv7(),
        tenantId,
        deliveryId: id,
        lineNo: i + 1,
        orderLineId: given.orderLineId,
        itemId: given.itemId,
        unitId: given.unitId,
        unitQuantity: given.quantity,
        quantity: lines[i]?.quantity ?? '',
        price: given.price,
        discount: given.discount,
        amount: lineAmount(given.quantity, given.price, given.discount).toString(),
        isFree: given.free,
        cost: costOf(ids[i]).toString(),
      })),
    });
    const journalId = await postJournalIfAny(ctx, {
      date: input.date,
      source: { type: 'delivery', id },
      narration: input.reason,
      lines: [...plan.lines, { account: 'goods_delivered', debit: Money.sum(plan.values).negate() }],
    });
    await plan.save({ type: 'delivery', id }, input.date, journalId);
    const { formatted } = await issueNumber(tx, tenantId, { type: 'delivery', id, date: input.date });
    return { id, number: formatted };
  },
});

/** What invoices took of each delivered line. */
export async function invoicedOfDeliveries({ tx, tenantId }: Ctx, lineIds: string[]) {
  const rows = await tx.$queryRaw<{ id: string; quantity: string; cost: string }[]>`
    SELECT l.id, coalesce(sum(i.quantity), 0)::text AS quantity, coalesce(sum(i.cost), 0)::text AS cost FROM delivery_line l
    LEFT JOIN (sales_invoice_line i JOIN sales_invoice h ON h.tenant_id = i.tenant_id AND h.id = i.invoice_id AND NOT h.is_cancelled)
      ON i.tenant_id = l.tenant_id AND i.delivery_line_id = l.id
    WHERE l.tenant_id = ${tenantId}::uuid AND l.id = ANY (${lineIds}::uuid[]) GROUP BY l.id`;
  return new Map(rows.map((row) => [row.id, { quantity: decimal(row.quantity), value: money(decimal(row.cost)) }]));
}

export async function cancelDelivery(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'delivery', id);
  const lines = await tx.deliveryLine.findMany({ where: { tenantId, deliveryId: id } });
  const used = await invoicedOfDeliveries(ctx, lines.map((line) => line.id));
  if ([...used.values()].some(({ quantity }) => !quantity.isZero())) {
    throw new AppError('has_later_documents', 'These goods are on an invoice');
  }
  await undoPosted(ctx, 'delivery', id, input);
  await tx.delivery.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

export const listDeliveries = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT d.id, d.party_id, d.delivery_date AS date, p.name, d.reference, d.total,
        CASE WHEN d.is_cancelled THEN 'cancelled' WHEN used.used = 0 THEN 'open' WHEN used.used < used.quantity THEN 'part' ELSE 'done' END AS state
      FROM delivery d JOIN party p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
      LEFT JOIN LATERAL (SELECT sum(l.quantity) AS quantity, sum((SELECT coalesce(sum(i.quantity), 0) FROM sales_invoice_line i
          JOIN sales_invoice h ON h.tenant_id = i.tenant_id AND h.id = i.invoice_id AND NOT h.is_cancelled
          WHERE i.tenant_id = l.tenant_id AND i.delivery_line_id = l.id)) AS used
        FROM delivery_line l WHERE l.tenant_id = d.tenant_id AND l.delivery_id = d.id) used ON true
      WHERE d.tenant_id = ${ctx.tenantId}::uuid`,
  );

/** The batches that a line went out with. */
export async function batchesOf({ tx, tenantId }: Ctx, sourceId: string): Promise<(lineId: string) => string | null> {
  const moves = await tx.stockMovement.findMany({
    where: { tenantId, sourceId, reversesId: null, batchId: { not: null } },
    include: { batch: true },
  });
  return (lineId) =>
    [...new Set(moves.filter((m) => m.sourceLineId === lineId).map((m) => m.batch?.batchNumber))].join(', ') || null;
}

export async function getDelivery(ctx: Ctx, id: string): Promise<Delivery> {
  const { tx, tenantId } = ctx;
  const row = await tx.delivery.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { party: true, warehouse: true, deliveryLine_delivery: { include: { item: true, unit: true }, orderBy: { lineNo: 'asc' } } },
  });
  if (!row) throw notFound();
  const used = await invoicedOfDeliveries(ctx, row.deliveryLine_delivery.map((line) => line.id));
  const left = row.deliveryLine_delivery.map((line) => decimal(plain(line.quantity)).minus(used.get(line.id)?.quantity ?? '0'));
  const order = row.orderId ? await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.orderId } }) : null;
  const batch = await batchesOf(ctx, id);
  const untouched = [...used.values()].every(({ quantity }) => quantity.isZero());
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.deliveryDate),
    notes: row.reason,
    state: row.isCancelled ? 'cancelled' : left.every((q) => q.isZero()) ? 'done' : untouched ? 'open' : 'part',
    partyId: row.partyId,
    party: row.party.name,
    warehouseId: row.warehouseId,
    warehouse: row.warehouse.name,
    order: order?.formatted ?? null,
    reference: row.reference,
    total: row.total.toFixed(2),
    lines: row.deliveryLine_delivery.map((line, i) => ({
      id: line.id,
      itemId: line.itemId,
      item: line.item.name,
      unitId: line.unitId,
      unit: line.unit.code,
      quantity: plain(line.unitQuantity),
      batch: batch(line.id),
      price: plain(line.price),
      discount: plain(line.discount),
      amount: line.amount.toFixed(2),
      free: line.isFree,
      left: inLineUnit(left[i] ?? decimal('0'), line),
    })),
  };
}

export async function listUninvoiced(ctx: Ctx, partyId: string): Promise<Uninvoiced> {
  const { tx, tenantId } = ctx;
  if (!(await tx.party.findFirst({ where: { tenantId, id: partyId } }))) throw notFound();
  const lines = await tx.deliveryLine.findMany({
    where: { tenantId, delivery: { partyId, isCancelled: false } },
    include: { item: true, unit: true, delivery: true },
    orderBy: [{ delivery: { deliveryDate: 'asc' } }, { deliveryId: 'asc' }, { lineNo: 'asc' }],
  });
  const used = await invoicedOfDeliveries(ctx, lines.map((line) => line.id));
  const open = lines
    .map((line) => ({ line, left: decimal(plain(line.quantity)).minus(used.get(line.id)?.quantity ?? '0') }))
    .filter(({ left }) => !left.isZero());
  const numbers = await tx.documentNumber.findMany({ where: { tenantId, documentId: { in: open.map(({ line }) => line.deliveryId) } } });
  return open.map(({ line, left }) => ({
    id: line.id,
    delivery: numbers.find((n) => n.documentId === line.deliveryId)?.formatted ?? null,
    date: fromDate(line.delivery.deliveryDate),
    itemId: line.itemId,
    item: line.item.name,
    unitId: line.unitId,
    unit: line.unit.code,
    left: inLineUnit(left, line),
    price: plain(line.price),
    discount: plain(line.discount),
    free: line.isFree,
  }));
}
