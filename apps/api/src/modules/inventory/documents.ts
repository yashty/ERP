import {
  type Adjustment,
  type AdjustmentInput,
  decimal,
  type DocumentQuery,
  GST_PARTS,
  INCOMING_REASONS,
  lineAmount,
  Money,
  type PrintAddress,
  type Transfer,
  type TransferInput,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import type { Prisma } from '../../kernel/db.ts';
import { headOf, listDocuments, lockDocument, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { type AccountRole, lockOpenPeriod, openingStatus, type PostLine, postJournalIfAny, reverseJournal } from '../accounting/index.ts';
import { type ItemLine, readItemLines, readWarehouse, registrationOf } from '../masters/index.ts';
import { batchFor, type BatchInput, chooseBatches, type Move, movesToUndo, planStock } from './ledger.ts';

// Transfers ---------------------------------------------------------------------------

async function transitPlace({ tx, tenantId }: Ctx): Promise<string> {
  return (await tx.warehouse.findFirstOrThrow({ where: { tenantId, isTransit: true, jobWorkerId: null } })).id;
}

type Carrier = { type: 'stock_transfer' | 'job_work_challan' | 'job_work_return'; id: string };

/** Takes goods from one place to another at the same value, so no ledger entry is needed. */
export async function carry(ctx: Ctx, moves: readonly Move[], toWarehouseId: string, source: Carrier, date: string): Promise<void> {
  const out = await planStock(ctx, moves);
  await out.save(source, date, null);
  const arrive = await planStock(
    ctx,
    moves.map((move, index) => ({
      itemId: move.itemId,
      batchId: move.batchId,
      lineId: move.lineId ?? null,
      quantity: move.quantity,
      warehouseId: toWarehouseId,
      kind: 'in' as const,
      value: (out.values[index] ?? Money.ZERO).negate(),
    })),
  );
  if (!out.total.plus(arrive.total).isZero()) throw new AppError('not_enough_stock', 'Not enough stock');
  await arrive.save(source, date, null);
}

/** Takes the goods back to where they were. */
export async function undoCarry(ctx: Ctx, source: Carrier, date: string): Promise<void> {
  const plan = await planStock(ctx, await movesToUndo(ctx, source));
  if (!plan.total.isZero()) throw new AppError('not_enough_stock', 'Not enough stock');
  await plan.save(source, date, null);
}

type LineColumns = Prisma.StockTransferLineCreateManyInput;
/** Goods that go to another GSTIN of the company are a supply. What it needs is worked out before anything is written. */
export interface BranchSupply {
  document: Pick<
    Prisma.StockTransferUncheckedCreateInput,
    'ruleSet' | 'seller' | 'billTo' | 'placeOfSupply' | 'goodsTotal' | 'cgst' | 'sgst' | 'igst' | 'cess' | 'total'
  >;
  lines: Pick<LineColumns, 'hsnCode' | 'price' | 'amount' | 'treatment' | 'gstRate' | 'cessRate' | 'cgst' | 'sgst' | 'igst' | 'cess'>[];
  /** Posts the tax and gives the invoice its number. */
  post: (id: string) => Promise<string>;
}
interface BranchSupplies {
  read: (ctx: Ctx, input: TransferInput, lines: readonly ItemLine[], places: { from: string | null; to: string | null }) => Promise<BranchSupply>;
  cancel: (ctx: Ctx, transfer: { id: string; date: string }, cancel: { date: string; reason: string }) => Promise<void>;
}
let branchSupplies: BranchSupplies | undefined;
/** Tax invoices belong to sales, and this module may not depend on it. */
export const onBranchSupply = (supplies: BranchSupplies): void => {
  branchSupplies = supplies;
};
function supplies(): BranchSupplies {
  if (!branchSupplies) throw new Error('Nothing handles transfers between GSTINs');
  return branchSupplies;
}

export async function createTransfer(ctx: Ctx, input: TransferInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const from = await readWarehouse(ctx, input.fromWarehouseId, 'fromWarehouseId');
  const to = await readWarehouse(ctx, input.toWarehouseId, 'toWarehouseId');
  await lockOpenPeriod(ctx, input.date);
  const lines = await readItemLines(ctx, input.lines, { stocked: true });
  const places = { from: await registrationOf(ctx, [from.id]), to: await registrationOf(ctx, [to.id]) };
  const supply = places.from === places.to ? null : await supplies().read(ctx, input, lines, places);
  const id = uuidv7();
  await tx.stockTransfer.create({
    data: {
      id,
      tenantId,
      fromWarehouseId: from.id,
      toWarehouseId: to.id,
      transferDate: toDate(input.date),
      receivedDate: input.received ? toDate(input.date) : null,
      notes: input.notes,
      ...supply?.document,
      createdBy: actor.userId,
    },
  });
  const rows = lines.map((line, index) => ({
    id: uuidv7(),
    tenantId,
    transferId: id,
    lineNo: index + 1,
    itemId: line.item.id,
    batchId: line.item.trackBatch ? (input.lines[index]?.batchId ?? null) : null,
    unitId: line.unitId,
    unitQuantity: line.unitQuantity,
    quantity: line.quantity,
    ...supply?.lines[index],
  }));
  await tx.stockTransferLine.createMany({ data: rows });
  const moves = await chooseBatches(
    ctx,
    rows.map((row, index) => ({
      itemId: row.itemId,
      warehouseId: from.id,
      trackBatch: lines[index]?.item.trackBatch ?? false,
      batchId: row.batchId,
      quantity: row.quantity,
      lineId: row.id,
    })),
    input.date,
  );
  await carry(ctx, moves, input.received ? to.id : await transitPlace(ctx), { type: 'stock_transfer', id }, input.date);
  // The tax invoice has a number of its own kind, and the transfer goes by that number.
  if (supply) return { id, number: await supply.post(id) };
  const { formatted } = await issueNumber(tx, tenantId, { type: 'stock_transfer', id, date: input.date });
  return { id, number: formatted };
}

export async function receiveTransfer(ctx: Ctx, id: string, date: string): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'stock_transfer', id);
  const transfer = await tx.stockTransfer.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id } } });
  if (transfer.receivedDate) throw new AppError('nothing_to_post', 'These goods have arrived');
  if (date < fromDate(transfer.transferDate)) throw invalid('date', 'Before the goods were sent');
  await lockOpenPeriod(ctx, date);
  const transit = await transitPlace(ctx);
  const inTransit = await tx.stockMovement.findMany({
    where: { tenantId, sourceType: 'stock_transfer', sourceId: id, warehouseId: transit },
    orderBy: { seq: 'asc' },
  });
  await carry(
    ctx,
    inTransit.map((row) => ({
      kind: 'out',
      itemId: row.itemId,
      warehouseId: transit,
      batchId: row.batchId,
      lineId: row.sourceLineId,
      quantity: plain(row.quantity),
    })),
    transfer.toWarehouseId,
    { type: 'stock_transfer', id },
    date,
  );
  await tx.stockTransfer.update({ where: { tenantId_id: { tenantId, id } }, data: { receivedDate: toDate(date) } });
}

/** Goods still on the way go back. After they arrive, send them back with another transfer. */
export async function cancelTransfer(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  const { date } = input;
  await lockDocument(ctx, 'stock_transfer', id);
  const transfer = await tx.stockTransfer.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id } } });
  if (transfer.receivedDate) throw new AppError('has_later_documents', 'These goods have arrived');
  if (date < fromDate(transfer.transferDate)) throw invalid('date', 'Before the original date');
  await lockOpenPeriod(ctx, date);
  if (transfer.ruleSet) await supplies().cancel(ctx, { id, date: fromDate(transfer.transferDate) }, input);
  await undoCarry(ctx, { type: 'stock_transfer', id }, date);
  await tx.stockTransfer.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

const transferState = (row: { isCancelled: boolean; receivedDate: Date | null }) =>
  row.isCancelled ? ('cancelled' as const) : row.receivedDate ? ('received' as const) : ('sent' as const);

export const listTransfers = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT t.id, NULL::uuid AS party_id, t.transfer_date AS date, f.name || ' → ' || o.name AS name, t.notes AS reference,
        t.total,
        CASE WHEN t.is_cancelled THEN 'cancelled' WHEN t.received_date IS NULL THEN 'sent' ELSE 'received' END AS state
      FROM stock_transfer t
      JOIN warehouse f ON f.tenant_id = t.tenant_id AND f.id = t.from_warehouse_id
      JOIN warehouse o ON o.tenant_id = t.tenant_id AND o.id = t.to_warehouse_id
      WHERE t.tenant_id = ${ctx.tenantId}::uuid`,
  );

const lineInclude = { include: { item: true, unit: true, batch: true }, orderBy: { lineNo: 'asc' } } as const;

export async function getTransfer(ctx: Ctx, id: string): Promise<Transfer> {
  const { tx, tenantId } = ctx;
  const row = await tx.stockTransfer.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { fromWarehouse: true, toWarehouse: true, stockTransferLine_transfer: lineInclude },
  });
  if (!row) throw notFound();
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.transferDate),
    notes: row.notes,
    state: transferState(row),
    from: row.fromWarehouse.name,
    to: row.toWarehouse.name,
    receivedDate: row.receivedDate ? fromDate(row.receivedDate) : null,
    supply:
      row.goodsTotal && row.total
        ? {
            fromGstin: (row.seller as unknown as PrintAddress).gstin,
            toGstin: (row.billTo as unknown as PrintAddress).gstin,
            goodsTotal: row.goodsTotal.toFixed(2),
            cgst: row.cgst.toFixed(2),
            sgst: row.sgst.toFixed(2),
            igst: row.igst.toFixed(2),
            cess: row.cess.toFixed(2),
            total: row.total.toFixed(2),
          }
        : null,
    lines: row.stockTransferLine_transfer.map((line) => ({
      id: line.id,
      itemId: line.itemId,
      item: line.item.name,
      unitId: line.unitId,
      unit: line.unit.code,
      quantity: plain(line.unitQuantity),
      batch: line.batch?.batchNumber ?? null,
      price: line.price ? plain(line.price) : null,
      amount: line.amount?.toFixed(2) ?? null,
      gstRate: line.amount ? plain(line.gstRate) : null,
    })),
  };
}

// Adjustments -------------------------------------------------------------------------

export type Reason = AdjustmentInput['reason'] | 'count';
export interface AdjustmentLine {
  item: { id: string; trackBatch: boolean; trackExpiry: boolean };
  /** Positive comes in, negative goes out; in the item's own unit. */
  quantity: string;
  batchId: string | null;
  batch?: BatchInput | null;
  /** Cost of one own unit. Empty: the present average. */
  unitCost?: string | null;
}

const ACCOUNT: Record<Exclude<Reason, 'count'>, AccountRole> = {
  found: 'stock_gain',
  lost: 'stock_written_off',
  damaged: 'stock_written_off',
  expired: 'stock_written_off',
  sample: 'sales_promotion',
  opening: 'opening_difference',
};
type GstBack = Pick<AdjustmentInput, (typeof GST_PARTS)[number]>;
const NO_GST: GstBack = { cgst: '0.00', sgst: '0.00', igst: '0.00', cess: '0.00' };

/** Writes an adjustment, its stock and its journal. Used by the form, stock counts and opening stock. */
export async function writeAdjustment(
  ctx: Ctx,
  input: { date: string; warehouseId: string; reason: Reason; notes: string | null; countId?: string; gst?: GstBack; lines: AdjustmentLine[] },
): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const { reason, date } = input;
  const lines = input.lines.filter((line) => !decimal(line.quantity).isZero());
  if (lines.length === 0) throw new AppError('nothing_to_post', 'Nothing changes');
  const id = uuidv7();
  await tx.stockAdjustment.create({
    data: {
      id,
      tenantId,
      warehouseId: input.warehouseId,
      adjustmentDate: toDate(date),
      reason,
      notes: input.notes,
      countId: input.countId ?? null,
      ...(input.gst ?? NO_GST),
      createdBy: actor.userId,
    },
  });
  const rows = [];
  for (const [index, line] of lines.entries()) {
    const incoming = !decimal(line.quantity).isNegative();
    const batchId = incoming && !line.batchId ? await batchFor(ctx, line.item, line.batch ?? null, `lines.${index}`) : line.batchId;
    rows.push({ line, incoming, row: { id: uuidv7(), tenantId, adjustmentId: id, lineNo: index + 1, itemId: line.item.id, batchId, quantity: line.quantity, unitCost: line.unitCost ?? null } });
  }
  for (let i = 0; i < rows.length; i += 1000) {
    await tx.stockAdjustmentLine.createMany({ data: rows.slice(i, i + 1000).map(({ row }) => row) });
  }

  const moves: Move[] = rows
    .filter(({ incoming }) => incoming)
    .map(({ line, row }) => {
      const place = { itemId: row.itemId, warehouseId: input.warehouseId, batchId: row.batchId, lineId: row.id, quantity: line.quantity };
      return line.unitCost ? { ...place, kind: 'in', value: lineAmount(line.quantity, line.unitCost) } : { ...place, kind: 'in_average' };
    });
  moves.push(
    ...(await chooseBatches(
      ctx,
      rows
        .filter(({ incoming }) => !incoming)
        .map(({ line, row }) => ({
          itemId: row.itemId,
          warehouseId: input.warehouseId,
          trackBatch: line.item.trackBatch,
          batchId: row.batchId,
          quantity: decimal(line.quantity).negated().toFixed(),
          lineId: row.id,
        })),
      date,
    )),
  );
  const plan = await planStock(ctx, moves);
  const found = Money.sum(plan.values.filter((value) => value.compare(Money.ZERO) > 0));
  const lost = Money.sum(plan.values.filter((value) => value.compare(Money.ZERO) < 0)).negate();
  const gst = input.gst ?? NO_GST;
  const gstLines: PostLine[] = GST_PARTS.map((part) => ({ account: `input_${part}`, credit: Money.of(gst[part]) }));
  const gstTotal = Money.sum(GST_PARTS.map((part) => Money.of(gst[part])));
  const against = (incoming: boolean): AccountRole =>
    reason === 'count' ? (incoming ? 'stock_gain' : 'stock_written_off') : ACCOUNT[reason];
  const journalId = await postJournalIfAny(ctx, {
    date,
    kind: reason === 'opening' ? 'opening' : 'normal',
    source: { type: 'stock_adjustment', id },
    narration: input.notes,
    gstRegistrationId: await registrationOf(ctx, [input.warehouseId]),
    lines: [
      ...plan.lines,
      { account: against(true), credit: found },
      { account: against(false), debit: lost.plus(gstTotal) },
      ...gstLines,
    ],
  });
  await plan.save({ type: 'stock_adjustment', id }, date, journalId);
  const { formatted } = await issueNumber(tx, tenantId, { type: 'stock_adjustment', id, date });
  return { id, number: formatted };
}

/** What goods are worth now, to compare with the approval limit before anything is posted. */
export async function estimateValue({ tx, tenantId }: Ctx, lines: readonly { itemId: string; quantity: string; unitCost: string | null }[]): Promise<string> {
  const costs = await tx.itemCost.findMany({ where: { tenantId, itemId: { in: lines.map((line) => line.itemId) } } });
  const rate = new Map(costs.map((cost) => [cost.itemId, cost.lastRate.toFixed()]));
  return Money.sum(
    lines.map((line) => Money.round(decimal(line.quantity).abs().times(decimal(line.unitCost ?? rate.get(line.itemId) ?? '0')))),
  ).toString();
}

async function readLines(ctx: Ctx, input: AdjustmentInput) {
  const read = await readItemLines(ctx, input.lines, { stocked: true });
  const sign = INCOMING_REASONS.includes(input.reason) ? '1' : '-1';
  return read.map((line, index) => {
    const given = input.lines[index];
    return {
      item: line.item,
      quantity: decimal(line.quantity).times(sign).toFixed(),
      batchId: line.item.trackBatch ? (given?.batchId ?? null) : null,
      batch: given?.batch ?? null,
      unitCost: given?.unitCost ? decimal(given.unitCost).dividedBy(line.factor).toDecimalPlaces(4).toFixed() : null,
    };
  });
}

export const adjustmentCommand = defineCommand<AdjustmentInput>({
  type: 'stock_adjustment',
  postPermission: () => 'stock.adjust',
  approvePermission: () => 'stock.approve',
  triggers: async (input, ctx) => {
    if (input.reason === 'opening') return [];
    const lines = await readLines(ctx, input);
    const amount = await estimateValue(ctx, lines.map((line) => ({ itemId: line.item.id, ...line })));
    return [{ trigger: 'stock_adjustment', amount }];
  },
  summary: async (input, ctx) => {
    const lines = await readLines(ctx, input);
    return {
      amount: await estimateValue(ctx, lines.map((line) => ({ itemId: line.item.id, ...line }))),
      date: input.date,
      name: (await readWarehouse(ctx, input.warehouseId)).name,
      text: input.notes,
    };
  },
  post: async (input, ctx) => {
    await readWarehouse(ctx, input.warehouseId);
    let { date } = input;
    if (input.reason === 'opening') {
      if (!ctx.permissions.has('accounts.manage') && !ctx.permissions.has('stock.approve')) {
        throw new AppError('forbidden', 'Your role does not allow this');
      }
      date = (await openingStatus(ctx)).booksFrom;
    }
    const { cgst, sgst, igst, cess } = input;
    return writeAdjustment(ctx, { ...input, date, gst: { cgst, sgst, igst, cess }, lines: await readLines(ctx, input) });
  },
});

export async function cancelAdjustment(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'stock_adjustment', id);
  await undoPosted(ctx, 'stock_adjustment', id, input);
  await tx.stockAdjustment.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

/** Puts stock and ledger back as they were before a document. */
export async function undoPosted(
  ctx: Ctx,
  type: 'stock_adjustment' | 'goods_receipt' | 'supplier_bill' | 'purchase_return' | 'supplier_credit' | 'freight_charge' | 'delivery' | 'sales_invoice' | 'credit_note' | 'production',
  id: string,
  { date, reason }: { date: string; reason: string },
  quantities?: ReadonlyMap<string, string>,
): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockOpenPeriod(ctx, date);
  const plan = await planStock(ctx, await movesToUndo(ctx, { type, id }, quantities));
  const journal = await tx.journal.findFirst({ where: { tenantId, sourceType: type, sourceId: id, reversesId: null } });
  const journalId = journal
    ? await reverseJournal(ctx, journal.id, { date, narration: reason, extra: plan.corrections })
    : await postJournalIfAny(ctx, { date, source: { type, id }, narration: reason, lines: plan.corrections });
  await plan.save({ type, id }, date, journalId);
}

export const listAdjustments = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT a.id, NULL::uuid AS party_id, a.adjustment_date AS date, w.name, a.reason AS reference,
        (SELECT coalesce(sum(m.value), 0) FROM stock_movement m WHERE m.tenant_id = a.tenant_id AND m.source_id = a.id
          AND m.reverses_id IS NULL AND m.quantity <> 0) AS total,
        CASE WHEN a.is_cancelled THEN 'cancelled' ELSE 'posted' END AS state
      FROM stock_adjustment a JOIN warehouse w ON w.tenant_id = a.tenant_id AND w.id = a.warehouse_id
      WHERE a.tenant_id = ${ctx.tenantId}::uuid`,
    { showTotal: ctx.permissions.has('costs.view') },
  );

export async function getAdjustment(ctx: Ctx, id: string): Promise<Adjustment> {
  const { tx, tenantId, permissions } = ctx;
  const row = await tx.stockAdjustment.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      warehouse: true,
      stockAdjustmentLine_adjustment: { include: { item: { include: { unit: true } }, batch: true }, orderBy: { lineNo: 'asc' } },
    },
  });
  if (!row) throw notFound();
  const moves = await tx.stockMovement.findMany({ where: { tenantId, sourceId: id, reversesId: null, quantity: { not: 0 } } });
  const valueOf = (lineId: string) =>
    Money.sum(moves.filter((m) => m.sourceLineId === lineId).map((m) => Money.of(m.value.toFixed(2)))).toString();
  const seesCost = permissions.has('costs.view');
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.adjustmentDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : 'posted',
    warehouse: row.warehouse.name,
    reason: row.reason as Reason,
    total: seesCost ? Money.sum(moves.map((m) => Money.of(m.value.toFixed(2)))).toString() : null,
    lines: row.stockAdjustmentLine_adjustment.map((line) => ({
      id: line.id,
      itemId: line.itemId,
      item: line.item.name,
      unitId: line.item.unitId,
      unit: line.item.unit.code,
      quantity: plain(line.quantity),
      batch: line.batch?.batchNumber ?? null,
      value: seesCost ? valueOf(line.id) : null,
    })),
  };
}

