import {
  decimal,
  type DocumentQuery,
  type FreightChoices,
  type FreightCharge,
  type FreightChargeInput,
  Money,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, listDocuments, lockDocument, money, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { ensureSeries, issueNumber } from '../../kernel/numbering.ts';
import { postJournalIfAny } from '../accounting/index.ts';
import { type Move, planStock, undoPosted } from '../inventory/index.ts';
import { creditedOfBill, spread } from './bills.ts';

/**
 * Freight that somebody else bills, after or apart from the goods. Their bill is entered as an expense, and
 * this moves it into the cost of the goods. What is sold already goes to Purchase price difference.
 * See docs/adr/0037-beside-the-main-path.md.
 */

/** What has been moved out of one expense line. */
async function movedFrom({ tx, tenantId }: Ctx, sourceLineId: string): Promise<Money> {
  const rows = await tx.freightCharge.findMany({ where: { tenantId, sourceLineId, isCancelled: false } });
  return Money.sum(rows.map((row) => money(row.amount)));
}

async function goodsOf(ctx: Ctx, input: FreightChargeInput) {
  const { tx, tenantId } = ctx;
  if (input.receiptId) {
    await lockDocument(ctx, 'goods_receipt', input.receiptId);
    const receipt = await tx.goodsReceipt.findUniqueOrThrow({
      where: { tenantId_id: { tenantId, id: input.receiptId } },
      include: { goodsReceiptLine_receipt: { orderBy: { lineNo: 'asc' } } },
    });
    if (input.date < fromDate(receipt.receiptDate)) throw invalid('date', 'Before the goods came');
    return receipt.goodsReceiptLine_receipt.map((line) => ({ ...line, warehouseId: receipt.warehouseId }));
  }
  const id = input.billId ?? '';
  await lockDocument(ctx, 'supplier_bill', id);
  const bill = await tx.supplierBill.findUniqueOrThrow({
    where: { tenantId_id: { tenantId, id } },
    include: { supplierBillLine_bill: { where: { kind: 'goods' }, orderBy: { lineNo: 'asc' } } },
  });
  if (input.date < fromDate(bill.postingDate)) throw invalid('date', 'Before the goods came');
  return bill.supplierBillLine_bill.flatMap((line) =>
    line.itemId && line.quantity && bill.warehouseId ? [{ ...line, itemId: line.itemId, quantity: line.quantity, warehouseId: bill.warehouseId }] : [],
  );
}

export async function createFreightCharge(ctx: Ctx, input: FreightChargeInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const source = await tx.supplierBillLine.findUnique({ where: { tenantId_id: { tenantId, id: input.sourceLineId } } });
  if (source?.kind !== 'expense' || !source.accountId) throw invalid('sourceLineId', 'Choose an expense line of a bill');
  // The bill is locked, so two people cannot move the same money twice.
  await lockDocument(ctx, 'supplier_bill', source.billId);
  const sourceBill = await tx.supplierBill.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: source.billId } } });
  if (input.date < fromDate(sourceBill.postingDate)) throw invalid('date', 'Before the freight bill');
  const credited = (await creditedOfBill(ctx, source.billId)).get(source.id) ?? Money.ZERO;
  const left = money(source.amount).minus(credited).minus(await movedFrom(ctx, source.id));
  const amount = Money.of(input.amount);
  if (amount.compare(left) > 0) throw new AppError('quantity_left', 'More than is left of this expense', [{ path: 'amount', message: left.toString() }]);

  const goods = await goodsOf(ctx, input);
  if (goods.length === 0 || goods.every((line) => line.amount.isZero())) throw invalid(input.receiptId ? 'receiptId' : 'billId', 'No goods with a value');
  const shares = spread(amount, goods.map((line) => money(line.amount)));
  const id = uuidv7();
  await tx.freightCharge.create({
    data: {
      id,
      tenantId,
      chargeDate: toDate(input.date),
      sourceLineId: source.id,
      receiptId: input.receiptId,
      billId: input.billId,
      amount: amount.toString(),
      notes: input.notes,
      createdBy: actor.userId,
    },
  });
  const rows = goods.map((line, i) => ({ line, id: uuidv7(), share: shares[i] ?? Money.ZERO }));
  await tx.freightChargeLine.createMany({
    data: rows.map(({ line, id: lineId, share }, i) => ({
      id: lineId,
      tenantId,
      chargeId: id,
      lineNo: i + 1,
      itemId: line.itemId,
      quantity: line.quantity,
      amount: share.toString(),
    })),
  });
  const plan = await planStock(
    ctx,
    rows.flatMap(({ line, id: lineId, share }): Move[] =>
      share.isZero()
        ? []
        : [{ kind: 'revalue', itemId: line.itemId, warehouseId: line.warehouseId, batchId: line.batchId, lineId, quantity: plain(line.quantity), value: share }],
    ),
  );
  const journalId = await postJournalIfAny(ctx, {
    date: input.date,
    source: { type: 'freight_charge', id },
    narration: input.notes,
    gstRegistrationId: sourceBill.gstRegistrationId,
    lines: [...plan.lines, { account: { id: source.accountId }, credit: amount }],
  });
  await plan.save({ type: 'freight_charge', id }, input.date, journalId);
  await ensureSeries(tx, { tenantId, userId: actor.userId }, 'freight_charge');
  const { formatted } = await issueNumber(tx, tenantId, { type: 'freight_charge', id, date: input.date });
  return { id, number: formatted };
}

export async function cancelFreightCharge(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'freight_charge', id);
  const lines = await tx.freightChargeLine.findMany({ where: { tenantId, chargeId: id } });
  await undoPosted(ctx, 'freight_charge', id, input, new Map(lines.map((line) => [line.id, decimal(plain(line.quantity)).toFixed()])));
  await tx.freightCharge.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

/** The expense lines with money left to move, and the latest arrivals of goods to move it to. */
export async function freightChoices({ tx, tenantId }: Ctx): Promise<FreightChoices> {
  const sources = await tx.$queryRaw<FreightChoices['sources']>`
    SELECT l.id AS "lineId", b.supplier_number AS "supplierNumber", p.name AS party, b.bill_date::text AS date,
      coalesce(l.description, a.name) AS description,
      (l.amount
        - coalesce((SELECT sum(f.amount) FROM freight_charge f WHERE f.tenant_id = l.tenant_id AND f.source_line_id = l.id AND NOT f.is_cancelled), 0)
        - coalesce((SELECT sum(c.amount) FROM supplier_credit_line c JOIN supplier_credit h ON h.tenant_id = c.tenant_id AND h.id = c.credit_id
            AND NOT h.is_cancelled WHERE c.tenant_id = l.tenant_id AND c.bill_line_id = l.id), 0))::numeric(18,2)::text AS "left"
    FROM supplier_bill_line l
    JOIN supplier_bill b ON b.tenant_id = l.tenant_id AND b.id = l.bill_id AND NOT b.is_cancelled
    JOIN party p ON p.tenant_id = b.tenant_id AND p.id = b.party_id
    JOIN account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
    WHERE l.tenant_id = ${tenantId}::uuid AND l.kind = 'expense'
    ORDER BY b.bill_date DESC, l.id DESC LIMIT 200`;
  const targets = await tx.$queryRaw<FreightChoices['targets']>`
    SELECT t.type, t.id, n.formatted AS number, p.name AS party, t.date::text AS date, t.value::numeric(18,2)::text AS value
    FROM (
      SELECT 'receipt' AS type, r.tenant_id, r.id, r.party_id, r.receipt_date AS date, r.total AS value
      FROM goods_receipt r WHERE r.tenant_id = ${tenantId}::uuid AND NOT r.is_cancelled AND r.total > 0
      UNION ALL
      SELECT 'bill', b.tenant_id, b.id, b.party_id, b.posting_date, sum(l.amount)
      FROM supplier_bill b JOIN supplier_bill_line l ON l.tenant_id = b.tenant_id AND l.bill_id = b.id AND l.kind = 'goods'
      WHERE b.tenant_id = ${tenantId}::uuid AND NOT b.is_cancelled
      GROUP BY b.tenant_id, b.id HAVING sum(l.amount) > 0
    ) t
    JOIN party p ON p.tenant_id = t.tenant_id AND p.id = t.party_id
    LEFT JOIN document_number n ON n.tenant_id = t.tenant_id AND n.document_id = t.id
    ORDER BY t.date DESC, t.id DESC LIMIT 200`;
  return { sources: sources.filter((row) => Money.of(row.left).compare(Money.ZERO) > 0), targets };
}

export const listFreightCharges = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT f.id, b.party_id, f.charge_date AS date, p.name, b.supplier_number AS reference, f.amount AS total,
        CASE WHEN f.is_cancelled THEN 'cancelled' ELSE 'posted' END AS state
      FROM freight_charge f
      JOIN supplier_bill_line l ON l.tenant_id = f.tenant_id AND l.id = f.source_line_id
      JOIN supplier_bill b ON b.tenant_id = l.tenant_id AND b.id = l.bill_id
      JOIN party p ON p.tenant_id = b.tenant_id AND p.id = b.party_id
      WHERE f.tenant_id = ${ctx.tenantId}::uuid`,
  );

export async function getFreightCharge(ctx: Ctx, id: string): Promise<FreightCharge> {
  const { tx, tenantId } = ctx;
  const row = await tx.freightCharge.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      sourceLine: { include: { bill: { include: { party: true } } } },
      freightChargeLine_charge: { include: { item: { include: { unit: true } } }, orderBy: { lineNo: 'asc' } },
    },
  });
  if (!row) throw notFound();
  const target = await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.receiptId ?? row.billId ?? '' } });
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.chargeDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : 'posted',
    party: row.sourceLine.bill.party.name,
    supplierNumber: row.sourceLine.bill.supplierNumber,
    goods: target?.formatted ?? null,
    amount: row.amount.toFixed(2),
    lines: row.freightChargeLine_charge.map((line) => ({
      id: line.id,
      name: line.item.name,
      quantity: plain(line.quantity),
      unit: line.item.unit.code,
      amount: line.amount.toFixed(2),
    })),
  };
}
