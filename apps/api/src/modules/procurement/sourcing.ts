import {
  type DocumentQuery,
  type Requisition,
  type RequisitionInput,
  type Rfq,
  type RfqInput,
  type RfqOrderInput,
  type SupplierQuoteInput,
  type PostResult,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand, submit } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, listDocuments, lockDocument, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { ensureSeries, issueNumber } from '../../kernel/numbering.ts';
import { readItemLines, readParty, readWarehouse } from '../masters/index.ts';
import { orderCommand } from './orders.ts';
import { orderOfRfq, quotesOf } from './quotes.ts';

/** Asking before buying. Nothing here moves stock or money. */

type Lines = RequisitionInput['lines'];

async function numberOf({ tx, tenantId }: Ctx, id: string): Promise<string | null> {
  return (await tx.documentNumber.findFirst({ where: { tenantId, documentId: id } }))?.formatted ?? null;
}

const lineRows = async (ctx: Ctx, given: Lines) => {
  const lines = await readItemLines(ctx, given);
  return given.map((line, index) => ({
    id: uuidv7(),
    tenantId: ctx.tenantId,
    lineNo: index + 1,
    itemId: line.itemId,
    unitId: line.unitId,
    unitQuantity: line.quantity,
    quantity: lines[index]?.quantity ?? '',
  }));
};

const shownLine = (line: {
  id: string;
  itemId: string;
  unitId: string;
  unitQuantity: { toFixed: () => string };
  item: { name: string };
  unit: { code: string };
}) => ({
  id: line.id,
  itemId: line.itemId,
  item: line.item.name,
  unitId: line.unitId,
  unit: line.unit.code,
  quantity: plain(line.unitQuantity),
  batch: null,
});

// Requisitions ------------------------------------------------------------------------

/**
 * Someone who may not approve asks, and it waits under Approvals. Once approved it is a requisition
 * that the buyer can act on.
 */
export const requisitionCommand = defineCommand<RequisitionInput>({
  type: 'purchase_requisition',
  postPermission: () => 'requisitions.approve',
  approvePermission: () => 'requisitions.approve',
  triggers: () => Promise.resolve([]),
  summary: async (input, ctx) => {
    const lines = await readItemLines(ctx, input.lines);
    const units = await ctx.tx.unit.findMany({ where: { tenantId: ctx.tenantId } });
    // The approver sees what is asked for.
    const goods = lines
      .map((line) => `${line.item.name} ${line.unitQuantity} ${units.find((unit) => unit.id === line.unitId)?.code ?? ''}`)
      .join(', ');
    return {
      date: input.date,
      name: (await readWarehouse(ctx, input.warehouseId)).name,
      text: [goods, input.notes].filter(Boolean).join('. ').slice(0, 1000),
    };
  },
  post: async (input, ctx) => {
    const { tx, tenantId, actor } = ctx;
    await readWarehouse(ctx, input.warehouseId);
    const lines = await lineRows(ctx, input.lines);
    const id = uuidv7();
    await tx.purchaseRequisition.create({
      data: {
        id,
        tenantId,
        warehouseId: input.warehouseId,
        requisitionDate: toDate(input.date),
        neededBy: input.neededBy ? toDate(input.neededBy) : null,
        notes: input.notes,
        createdBy: actor.userId,
      },
    });
    await tx.purchaseRequisitionLine.createMany({ data: lines.map((line) => ({ ...line, requisitionId: id })) });
    await ensureSeries(tx, { tenantId, userId: actor.userId }, 'purchase_requisition');
    const { formatted } = await issueNumber(tx, tenantId, { type: 'purchase_requisition', id, date: input.date });
    return { id, number: formatted };
  },
});

export const listRequisitions = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT r.id, NULL::uuid AS party_id, r.requisition_date AS date, w.name, r.notes AS reference, NULL::numeric AS total,
        CASE WHEN r.is_cancelled THEN 'cancelled'
          WHEN EXISTS (SELECT 1 FROM rfq q WHERE q.tenant_id = r.tenant_id AND q.requisition_id = r.id AND NOT q.is_cancelled) THEN 'done'
          ELSE 'open' END AS state
      FROM purchase_requisition r JOIN warehouse w ON w.tenant_id = r.tenant_id AND w.id = r.warehouse_id
      WHERE r.tenant_id = ${ctx.tenantId}::uuid`,
  );

export async function getRequisition(ctx: Ctx, id: string): Promise<Requisition> {
  const { tx, tenantId } = ctx;
  const row = await tx.purchaseRequisition.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      warehouse: true,
      purchaseRequisitionLine_requisition: { include: { item: true, unit: true }, orderBy: { lineNo: 'asc' } },
      rfq_requisition: { where: { isCancelled: false } },
    },
  });
  if (!row) throw notFound();
  const [rfq] = row.rfq_requisition;
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.requisitionDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : rfq ? 'done' : 'open',
    warehouseId: row.warehouseId,
    warehouse: row.warehouse.name,
    neededBy: row.neededBy ? fromDate(row.neededBy) : null,
    rfq: rfq ? { id: rfq.id, number: await numberOf(ctx, rfq.id) } : null,
    lines: row.purchaseRequisitionLine_requisition.map(shownLine),
  };
}

export async function cancelRequisition(ctx: Ctx, id: string): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'purchase_requisition', id);
  if (await tx.rfq.findFirst({ where: { tenantId, requisitionId: id, isCancelled: false } })) {
    throw new AppError('has_later_documents', 'Suppliers were asked for this');
  }
  await tx.purchaseRequisition.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

// Requests for quotation --------------------------------------------------------------

export async function createRfq(ctx: Ctx, input: RfqInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  await readWarehouse(ctx, input.warehouseId);
  for (const supplierId of input.supplierIds) await readParty(ctx, supplierId, 'supplier');
  if (input.requisitionId) {
    await lockDocument(ctx, 'purchase_requisition', input.requisitionId);
    if (await tx.rfq.findFirst({ where: { tenantId, requisitionId: input.requisitionId, isCancelled: false } })) {
      throw new AppError('nothing_to_post', 'Suppliers were already asked for this');
    }
  }
  const lines = await lineRows(ctx, input.lines);
  const id = uuidv7();
  await tx.rfq.create({
    data: {
      id,
      tenantId,
      requisitionId: input.requisitionId,
      warehouseId: input.warehouseId,
      rfqDate: toDate(input.date),
      replyBy: input.replyBy ? toDate(input.replyBy) : null,
      notes: input.notes,
      createdBy: actor.userId,
    },
  });
  await tx.rfqLine.createMany({ data: lines.map((line) => ({ ...line, rfqId: id })) });
  await tx.rfqSupplier.createMany({
    data: input.supplierIds.map((partyId) => ({ tenantId, rfqId: id, partyId, createdBy: actor.userId })),
  });
  await ensureSeries(tx, { tenantId, userId: actor.userId }, 'rfq');
  const { formatted } = await issueNumber(tx, tenantId, { type: 'rfq', id, date: input.date });
  return { id, number: formatted };
}

export const listRfqs = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT q.id, NULL::uuid AS party_id, q.rfq_date AS date,
        (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM rfq_supplier s JOIN party p ON p.tenant_id = s.tenant_id AND p.id = s.party_id
          WHERE s.tenant_id = q.tenant_id AND s.rfq_id = q.id) AS name,
        n.formatted AS reference, NULL::numeric AS total,
        CASE WHEN q.is_cancelled THEN 'cancelled'
          WHEN EXISTS (SELECT 1 FROM supplier_quote s JOIN purchase_order o ON o.tenant_id = s.tenant_id AND o.supplier_quote_id = s.id
            AND NOT o.is_cancelled WHERE s.tenant_id = q.tenant_id AND s.rfq_id = q.id) THEN 'done'
          ELSE 'open' END AS state
      FROM rfq q LEFT JOIN document_number n ON n.tenant_id = q.tenant_id AND n.document_id = q.requisition_id
      WHERE q.tenant_id = ${ctx.tenantId}::uuid`,
  );

export async function getRfq(ctx: Ctx, id: string): Promise<Rfq> {
  const { tx, tenantId, permissions } = ctx;
  const row = await tx.rfq.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      warehouse: true,
      rfqLine_rfq: { include: { item: true, unit: true }, orderBy: { lineNo: 'asc' } },
      rfqSupplier_rfq: { include: { party: true }, orderBy: [{ party: { name: 'asc' } }, { partyId: 'asc' }] },
    },
  });
  if (!row) throw notFound();
  const order = await orderOfRfq(ctx, id);
  // What suppliers charge is a cost.
  const quotes = permissions.has('costs.view') ? await quotesOf(ctx, id) : new Map<string, never>();
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.rfqDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : order ? 'done' : 'open',
    requisition: row.requisitionId ? { id: row.requisitionId, number: await numberOf(ctx, row.requisitionId) } : null,
    warehouseId: row.warehouseId,
    warehouse: row.warehouse.name,
    replyBy: row.replyBy ? fromDate(row.replyBy) : null,
    order: order?.supplierQuoteId
      ? { id: order.id, number: await numberOf(ctx, order.id), quoteId: order.supplierQuoteId, reason: order.choiceReason }
      : null,
    lines: row.rfqLine_rfq.map(shownLine),
    suppliers: row.rfqSupplier_rfq.map((supplier) => ({
      partyId: supplier.partyId,
      name: supplier.party.name,
      email: supplier.party.email,
      emailState: supplier.emailState as Rfq['suppliers'][number]['emailState'],
      emailedAt: supplier.emailedAt?.toISOString() ?? null,
      quote: quotes.get(supplier.partyId) ?? null,
    })),
  };
}

export async function cancelRfq(ctx: Ctx, id: string): Promise<void> {
  await lockDocument(ctx, 'rfq', id);
  if (await orderOfRfq(ctx, id)) throw new AppError('has_later_documents', 'An order was made from this');
  await ctx.tx.rfq.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data: { isCancelled: true } });
}

export async function saveQuote(ctx: Ctx, rfqId: string, input: SupplierQuoteInput): Promise<Rfq> {
  const { tx, tenantId, actor } = ctx;
  await lockDocument(ctx, 'rfq', rfqId);
  if (await orderOfRfq(ctx, rfqId)) throw new AppError('has_later_documents', 'An order was made from this');
  if (!(await tx.rfqSupplier.findFirst({ where: { tenantId, rfqId, partyId: input.partyId } }))) {
    throw invalid('partyId', 'Choose a supplier that was asked');
  }
  const asked = new Set((await tx.rfqLine.findMany({ where: { tenantId, rfqId } })).map((line) => line.id));
  input.lines.forEach((line, index) => {
    if (!asked.has(line.rfqLineId)) throw invalid(`lines.${index}.rfqLineId`, 'Not asked for');
  });
  await tx.supplierQuote.updateMany({ where: { tenantId, rfqId, partyId: input.partyId, isCancelled: false }, data: { isCancelled: true } });
  const id = uuidv7();
  await tx.supplierQuote.create({
    data: {
      id,
      tenantId,
      rfqId,
      partyId: input.partyId,
      quoteDate: toDate(input.date),
      reference: input.reference,
      validUntil: input.validUntil ? toDate(input.validUntil) : null,
      deliveryDays: input.deliveryDays,
      paymentTerms: input.paymentTerms,
      freight: input.freight,
      notes: input.notes,
      createdBy: actor.userId,
    },
  });
  await tx.supplierQuoteLine.createMany({ data: input.lines.map((line) => ({ ...line, tenantId, quoteId: id })) });
  return getRfq(ctx, rfqId);
}

/** The chosen quote becomes a purchase order, with the usual approval. */
export async function orderFromQuote(ctx: Ctx, rfqId: string, input: RfqOrderInput): Promise<PostResult> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'rfq', rfqId);
  const quote = await tx.supplierQuote.findFirst({
    where: { tenantId, id: input.quoteId, rfqId, isCancelled: false },
    include: { supplierQuoteLine_quote: { include: { rfqLine: true } } },
  });
  if (!quote) throw invalid('quoteId', 'Choose a quote');
  const rfq = await tx.rfq.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: rfqId } } });
  const freight = quote.freight.isZero() ? null : `Freight quoted: ₹${quote.freight.toFixed(2)}`;
  // The notes are what an approver reads.
  const notes = [`${(await numberOf(ctx, rfqId)) ?? ''}${quote.reference ? `, quote ${quote.reference}` : ''}`, freight, quote.paymentTerms, input.reason]
    .filter(Boolean)
    .join('. ');
  const days = quote.deliveryDays;
  const expected = days === null ? null : new Date(toDate(input.date).getTime() + days * 86_400_000);
  return submit(
    orderCommand,
    {
      date: input.date,
      partyId: quote.partyId,
      warehouseId: rfq.warehouseId,
      expectedDate: expected ? fromDate(expected) : null,
      notes,
      supplierQuoteId: quote.id,
      choiceReason: input.reason,
      lines: quote.supplierQuoteLine_quote
        .toSorted((a, b) => a.rfqLine.lineNo - b.rfqLine.lineNo)
        .map((line) => ({
          itemId: line.rfqLine.itemId,
          unitId: line.rfqLine.unitId,
          quantity: plain(line.rfqLine.unitQuantity),
          price: plain(line.price),
          discount: plain(line.discount),
        })),
    },
    ctx,
  );
}
