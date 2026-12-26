import {
  type Bill,
  type BillInput,
  decimal,
  type DocumentQuery,
  financialYearOf,
  GST_PARTS,
  lineAmount,
  Money,
  type PurchaseReturn,
  type PurchaseReturnInput,
  type TaxParts,
  type UnbilledWork,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import type { Prisma } from '../../kernel/db.ts';
import { headOf, inLineUnit, listDocuments, lockDocument, money, plain, shareOf, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { onRecordCheck, outstanding, type PostLine, postJournalIfAny } from '../accounting/index.ts';
import { batchFor, chooseBatches, type Move, planStock, undoPosted } from '../inventory/index.ts';
import { chosenRegistration, getCompanyDetails, readItemLines, readParty, readWarehouse, registrationOf } from '../masters/index.ts';
import { type DoneWork, doneWork, workReceived } from '../production/index.ts';
import { cancelInput, recordInput } from '../tax/index.ts';
import { usedOfReceipts } from './orders.ts';

type Decimal = ReturnType<typeof decimal>;

/** Divides an amount over lines by their value. The last line takes the rounding. */
export function spread(amount: Money, weights: readonly Money[]): Money[] {
  const total = Money.sum(weights);
  let left = amount;
  return weights.map((weight, index) => {
    const part =
      index === weights.length - 1
        ? left
        : total.isZero()
          ? Money.ZERO
          : Money.round(decimal(amount.toString()).times(weight.toString()).dividedBy(total.toString()));
    left = left.minus(part);
    return part;
  });
}

/** What earlier bills and returns took of each received line. */
async function takenOfReceipts(ctx: Ctx, lineIds: string[]) {
  const quantities = await usedOfReceipts(ctx, lineIds);
  const values = await ctx.tx.$queryRaw<{ id: string; value: string }[]>`
    SELECT l.id, (
      (SELECT coalesce(sum(b.amount - b.difference), 0) FROM supplier_bill_line b
        JOIN supplier_bill h ON h.tenant_id = b.tenant_id AND h.id = b.bill_id AND NOT h.is_cancelled
        WHERE b.tenant_id = l.tenant_id AND b.receipt_line_id = l.id)
      + (SELECT coalesce(sum(b.amount), 0) FROM purchase_return_line b
        JOIN purchase_return h ON h.tenant_id = b.tenant_id AND h.id = b.return_id AND NOT h.is_cancelled
        WHERE b.tenant_id = l.tenant_id AND b.receipt_line_id = l.id))::text AS value
    FROM goods_receipt_line l WHERE l.tenant_id = ${ctx.tenantId}::uuid AND l.id = ANY (${lineIds}::uuid[])`;
  return new Map(
    values.map((row) => [row.id, { quantity: quantities.get(row.id) ?? decimal('0'), value: Money.of(row.value) }]),
  );
}

/** What earlier bills took of each job worker's delivery. */
async function takenOfWork({ tx, tenantId }: Ctx, entryIds: string[]) {
  const rows = await tx.$queryRaw<{ id: string; quantity: string; value: string }[]>`
    SELECT l.production_entry_id AS id, sum(l.quantity)::text AS quantity, sum(l.amount - l.difference)::text AS value FROM supplier_bill_line l
    JOIN supplier_bill b ON b.tenant_id = l.tenant_id AND b.id = l.bill_id AND NOT b.is_cancelled
    WHERE l.tenant_id = ${tenantId}::uuid AND l.production_entry_id = ANY (${entryIds}::uuid[]) GROUP BY 1`;
  const taken = new Map(rows.map((row) => [row.id, { quantity: decimal(row.quantity), value: Money.of(row.value) }]));
  return (id: string) => taken.get(id) ?? { quantity: decimal('0'), value: Money.ZERO };
}

/** Finished goods that came from a job worker and that no bill has come for. */
export async function listUnbilledWork(ctx: Ctx, partyId: string): Promise<UnbilledWork> {
  const work = await doneWork(ctx, { partyId });
  const takenOf = await takenOfWork(ctx, work.map((row) => row.entryId));
  return work.flatMap((row) => {
    const left = decimal(row.quantity).minus(takenOf(row.entryId).quantity);
    const price = decimal(row.value).dividedBy(row.quantity).toDecimalPlaces(4).toFixed();
    return left.isZero() ? [] : [{ entryId: row.entryId, number: row.number, date: row.date, item: row.item, unit: row.unit, left: left.toFixed(), price }];
  });
}

/** Goods and work received and not billed must equal their account to the paisa. */
onRecordCheck(async ({ tx, tenantId }) => {
  const [row] = await tx.$queryRaw<{ account: string; open: string }[]>`
    SELECT (SELECT coalesce(sum(l.credit - l.debit), 0) FROM journal_line l JOIN account_role r
        ON r.tenant_id = l.tenant_id AND r.account_id = l.account_id AND r.role = 'goods_received'
        WHERE l.tenant_id = ${tenantId}::uuid)::numeric(18,2)::text AS account,
      ((SELECT coalesce(sum(r.total), 0) FROM goods_receipt r WHERE r.tenant_id = ${tenantId}::uuid AND NOT r.is_cancelled)
      - (SELECT coalesce(sum(l.amount - l.difference), 0) FROM supplier_bill_line l JOIN supplier_bill b
          ON b.tenant_id = l.tenant_id AND b.id = l.bill_id AND NOT b.is_cancelled
          WHERE l.tenant_id = ${tenantId}::uuid AND l.kind IN ('receipt', 'work'))
      - (SELECT coalesce(sum(l.amount), 0) FROM purchase_return_line l JOIN purchase_return t
          ON t.tenant_id = l.tenant_id AND t.id = l.return_id AND NOT t.is_cancelled
          WHERE l.tenant_id = ${tenantId}::uuid AND l.receipt_line_id IS NOT NULL))::numeric(18,2)::text AS open`;
  if (!row) return 0;
  return Money.of(row.account).equals(Money.of(row.open).plus(await workReceived({ tx, tenantId }))) ? 0 : 1;
});

// Supplier bills ----------------------------------------------------------------------

interface ReadLine {
  kind: 'receipt' | 'goods' | 'expense' | 'work';
  amount: Money;
  /** Value the goods were received at. */
  received: Money;
  quantity: string | null;
  itemId: string | null;
  warehouseId: string | null;
  batchId: string | null;
  item?: { id: string; trackBatch: boolean; trackExpiry: boolean };
  accountId?: string;
  data: Partial<Prisma.SupplierBillLineCreateManyInput>;
}

/** Checks the bill against receipts and works out every amount. Writes nothing. */
async function readBill(ctx: Ctx, input: BillInput) {
  const { tx, tenantId } = ctx;
  const party = await readParty(ctx, input.partyId, 'supplier');
  if (input.warehouseId) await readWarehouse(ctx, input.warehouseId);
  const same = await tx.supplierBill.findFirst({
    where: {
      tenantId,
      partyId: input.partyId,
      financialYear: financialYearOf(input.billDate),
      supplierNumber: { equals: input.supplierNumber.replaceAll(/[\\%_]/g, String.raw`\$&`), mode: 'insensitive' },
      isCancelled: false,
    },
  });
  if (same) throw new AppError('duplicate_bill', 'This bill is already entered');

  const receiptLineIds = input.lines.flatMap((line) => (line.kind === 'receipt' ? [line.receiptLineId] : []));
  if (new Set(receiptLineIds).size !== receiptLineIds.length) throw invalid('lines', 'A receipt line is there twice');
  const found = await tx.goodsReceiptLine.findMany({ where: { tenantId, id: { in: receiptLineIds } }, select: { receiptId: true } });
  // In a fixed order, so two people billing the same receipts cannot block each other for ever.
  for (const id of [...new Set(found.map((line) => line.receiptId))].sort()) await lockDocument(ctx, 'goods_receipt', id);
  const receiptLines = new Map(
    (
      await tx.goodsReceiptLine.findMany({
        where: { tenantId, id: { in: receiptLineIds }, receipt: { partyId: input.partyId } },
        include: { receipt: true, item: true },
      })
    ).map((line) => [line.id, line]),
  );
  const taken = await takenOfReceipts(ctx, receiptLineIds);
  const entryIds = input.lines.flatMap((line) => (line.kind === 'work' ? [line.entryId] : []));
  if (new Set(entryIds).size !== entryIds.length) throw invalid('lines', 'A delivery is there twice');
  const work = new Map<string, DoneWork>();
  if (entryIds.length > 0) {
    // Only what this job worker made. Held still, so that nobody cancels it now.
    for (const row of await doneWork(ctx, { partyId: input.partyId, entryIds })) work.set(row.entryId, row);
    for (const id of [...work.keys()].sort()) await lockDocument(ctx, 'production_entry', id);
  }
  const takenWork = await takenOfWork(ctx, entryIds);
  const accounts = new Map(
    (
      await tx.account.findMany({
        where: { tenantId, id: { in: input.lines.flatMap((line) => (line.kind === 'expense' ? [line.accountId] : [])) } },
      })
    ).map((account) => [account.id, account]),
  );
  const given = input.lines.flatMap((line, index) => (line.kind === 'goods' ? [{ line, index }] : []));
  const items = new Map(
    (await readItemLines(ctx, given.map(({ line }) => line), { stocked: true })).map((line, i) => [given[i]?.index, line]),
  );

  const lines = input.lines.map((line, index): ReadLine => {
    if (line.kind === 'expense') {
      const account = accounts.get(line.accountId);
      if (!account?.isActive) throw invalid(`lines.${index}.accountId`, 'Choose an account');
      if (account.isControl) throw new AppError('control_account', `${account.name} is kept by the system`);
      const amount = Money.of(line.amount);
      return {
        kind: 'expense',
        amount,
        received: amount,
        quantity: null,
        itemId: null,
        warehouseId: null,
        batchId: null,
        accountId: account.id,
        data: { accountId: account.id, description: line.description },
      };
    }
    if (line.kind === 'work') {
      const done = work.get(line.entryId);
      if (!done) throw invalid(`lines.${index}.entryId`, 'Choose goods that this job worker made');
      const used = takenWork(line.entryId);
      const whole = { quantity: decimal(done.quantity), value: Money.of(done.value) };
      const left = whole.quantity.minus(used.quantity);
      if (left.lessThan(line.quantity)) throw new AppError('quantity_left', 'More than received', [{ path: done.item, message: left.toFixed() }]);
      return {
        kind: 'work',
        amount: lineAmount(line.quantity, line.price),
        received: shareOf(whole, used, decimal(line.quantity)),
        quantity: line.quantity,
        itemId: done.itemId,
        warehouseId: done.warehouseId,
        batchId: done.batchId,
        data: { productionEntryId: done.entryId, unitId: done.unitId, unitQuantity: line.quantity, price: line.price },
      };
    }
    const amount = lineAmount(line.quantity, line.price, line.discount);
    if (line.kind === 'goods') {
      const read = items.get(index);
      if (!read) throw new Error('Line lost');
      return {
        kind: 'goods',
        amount,
        received: amount,
        quantity: read.quantity,
        itemId: read.item.id,
        warehouseId: input.warehouseId,
        batchId: null,
        item: read.item,
        data: { unitId: read.unitId, unitQuantity: read.unitQuantity, price: line.price, discount: line.discount },
      };
    }
    const receipt = receiptLines.get(line.receiptLineId);
    const used = taken.get(line.receiptLineId);
    if (!receipt || !used) throw invalid(`lines.${index}.receiptLineId`, 'Choose received goods of this supplier');
    const whole = { quantity: decimal(plain(receipt.quantity)), value: money(receipt.amount) };
    const left = whole.quantity.minus(used.quantity);
    const quantity = decimal(line.quantity).times(whole.quantity).dividedBy(plain(receipt.unitQuantity));
    if (quantity.decimalPlaces() > 3) throw invalid(`lines.${index}.quantity`, 'Too many decimals for this unit');
    if (quantity.greaterThan(left)) {
      throw new AppError('quantity_left', 'More than received', [{ path: receipt.item.name, message: inLineUnit(left, receipt) }]);
    }
    return {
      kind: 'receipt',
      amount,
      received: shareOf(whole, used, quantity),
      quantity: quantity.toFixed(),
      itemId: receipt.itemId,
      warehouseId: receipt.receipt.warehouseId,
      batchId: receipt.batchId,
      data: {
        receiptLineId: receipt.id,
        unitId: receipt.unitId,
        unitQuantity: line.quantity,
        price: line.price,
        discount: line.discount,
      },
    };
  });

  const warehouseIds = [...new Set(lines.flatMap((line) => line.warehouseId ?? []))];
  const chosen = await chosenRegistration(ctx, input.gstRegistrationId);
  // Goods tell which of our GSTINs the bill is for. Without goods somebody says so.
  const gstRegistrationId = warehouseIds.length > 0 ? await registrationOf(ctx, warehouseIds) : chosen;
  if (input.gstRegistrationId && chosen !== gstRegistrationId) throw new AppError('different_gstins', 'The goods came to another GSTIN');

  const goodsTotal = Money.sum(lines.map((line) => line.amount));
  const charges = Money.of(input.charges);
  const gst = Money.sum(GST_PARTS.map((part) => Money.of(input[part])));
  // With reverse charge the buyer pays this GST to the government, not to the supplier.
  const expected = goodsTotal.plus(charges).plus(input.reverseCharge ? Money.ZERO : gst);
  const total = Money.of(input.total);
  const roundOff = total.minus(expected);
  if (roundOff.abs().compare(Money.of('1.00')) > 0) {
    throw new AppError('total_differs', 'The total does not match the lines', [{ path: 'total', message: expected.toString() }]);
  }
  const tds = Money.of(input.tds);
  if (tds.compare(total) >= 0) throw invalid('tds', 'More than the bill');
  const goods = lines.filter((line) => line.kind !== 'expense');
  if (!charges.isZero() && input.chargesTo === 'stock' && goods.length === 0) {
    throw invalid('chargesTo', 'There are no goods to add this to');
  }

  // Charges and lost GST become part of the cost, by value.
  const chargesInStock = input.chargesTo === 'stock';
  const chargeShares = spread(chargesInStock ? charges : Money.ZERO, goods.map((line) => line.amount));
  const lostGst = input.creditAllowed ? Money.ZERO : gst;
  const bases = lines.map((line) => line.amount.plus(chargeShares[goods.indexOf(line)] ?? Money.ZERO));
  const gstShares = spread(lostGst, [...bases, chargesInStock ? Money.ZERO : charges]);
  // The last share carries the rounding, and a bill without other charges has no place for it.
  if (chargesInStock || charges.isZero()) {
    const rest = gstShares.pop() ?? Money.ZERO;
    gstShares[lines.length - 1] = (gstShares[lines.length - 1] ?? Money.ZERO).plus(rest);
    gstShares.push(Money.ZERO);
  }
  const costs = lines.map((_, index) => (bases[index] ?? Money.ZERO).plus(gstShares[index] ?? Money.ZERO));
  const freight = (chargesInStock ? Money.ZERO : charges).plus(gstShares[lines.length] ?? Money.ZERO);
  return { party, gstRegistrationId, lines, costs, freight, goodsTotal, gst, roundOff, total, tds };
}

/** How far the bill is from what the goods were received at. */
function varianceOf(lines: readonly ReadLine[]) {
  const receipts = lines.filter((line) => line.kind === 'receipt' || line.kind === 'work');
  const variance = Money.sum(receipts.map((line) => line.amount.minus(line.received).abs()));
  const received = Money.sum(receipts.map((line) => line.received));
  const overOnePercent =
    variance.compare(Money.of('1.00')) > 0 && decimal(variance.toString()).times(100).greaterThan(received.toString());
  return { variance, overOnePercent };
}

export const billCommand = defineCommand<BillInput>({
  type: 'supplier_bill',
  postPermission: () => 'bills.post',
  approvePermission: () => 'bills.approve',
  triggers: async (input, ctx) => {
    const { variance, overOnePercent } = varianceOf((await readBill(ctx, input)).lines);
    return [{ trigger: 'bill_variance', amount: overOnePercent ? null : variance.toString() }];
  },
  summary: async (input, ctx) => ({
    amount: input.total,
    date: input.date,
    name: (await readParty(ctx, input.partyId, 'supplier')).name,
    text: input.supplierNumber,
  }),
  post: async (input, ctx) => {
    const { tx, tenantId, actor } = ctx;
    const bill = await readBill(ctx, input);
    const id = uuidv7();
    await tx.supplierBill.create({
      data: {
        id,
        tenantId,
        partyId: input.partyId,
        warehouseId: input.warehouseId,
        gstRegistrationId: bill.gstRegistrationId,
        supplierNumber: input.supplierNumber,
        billDate: toDate(input.billDate),
        financialYear: financialYearOf(input.billDate),
        postingDate: toDate(input.date),
        dueDate: toDate(input.dueDate),
        notes: input.notes,
        goodsTotal: bill.goodsTotal.toString(),
        charges: input.charges,
        chargesTo: input.chargesTo,
        cgst: input.cgst,
        sgst: input.sgst,
        igst: input.igst,
        cess: input.cess,
        creditAllowed: input.creditAllowed,
        reverseCharge: input.reverseCharge,
        roundOff: bill.roundOff.toString(),
        total: input.total,
        tds: input.tds,
        createdBy: actor.userId,
      },
    });
    const moves: Move[] = [];
    const rows: Prisma.SupplierBillLineCreateManyInput[] = [];
    for (const [index, line] of bill.lines.entries()) {
      const lineId = uuidv7();
      const typed = input.lines[index];
      const batchId =
        line.item && typed?.kind === 'goods' ? await batchFor(ctx, line.item, typed.batch, `lines.${index}`) : line.batchId;
      rows.push({
        ...line.data,
        id: lineId,
        tenantId,
        billId: id,
        lineNo: index + 1,
        kind: line.kind,
        itemId: line.itemId,
        batchId,
        quantity: line.quantity,
        amount: line.amount.toString(),
        difference: line.amount.minus(line.received).toString(),
      });
      if (!line.itemId || !line.warehouseId || !line.quantity) continue;
      const cost = bill.costs[index] ?? Money.ZERO;
      const place = { itemId: line.itemId, warehouseId: line.warehouseId, batchId, lineId, quantity: line.quantity };
      if (line.kind === 'goods') moves.push({ ...place, kind: 'in', value: cost });
      else if (!cost.equals(line.received)) moves.push({ ...place, kind: 'revalue', value: cost.minus(line.received) });
    }
    await tx.supplierBillLine.createMany({ data: rows });

    const plan = await planStock(ctx, moves);
    const partyId = input.partyId;
    const cleared = Money.sum(bill.lines.filter((line) => line.kind === 'receipt' || line.kind === 'work').map((line) => line.received));
    const lines: PostLine[] = [
      ...plan.lines,
      { account: 'goods_received', debit: cleared },
      ...bill.lines.flatMap((line, index): PostLine[] =>
        line.accountId ? [{ account: { id: line.accountId }, debit: bill.costs[index] ?? Money.ZERO, memo: line.data.description ?? null }] : [],
      ),
      { account: 'freight_expense', debit: bill.freight },
      { account: 'round_off', debit: bill.roundOff },
      ...(input.creditAllowed
        ? GST_PARTS.map((part): PostLine => ({ account: `input_pending_${part}`, debit: Money.of(input[part]) }))
        : []),
      { account: 'reverse_charge_payable', credit: input.reverseCharge ? bill.gst : Money.ZERO },
      { account: 'payables', partyId, credit: bill.total },
      { account: 'payables', partyId, debit: bill.tds },
      { account: 'tds_payable', credit: bill.tds },
    ];
    const journalId = await postJournalIfAny(ctx, {
      date: input.date,
      source: { type: 'supplier_bill', id },
      narration: input.notes,
      gstRegistrationId: bill.gstRegistrationId,
      lines,
      openItems: [
        {
          partyId,
          side: 'payable',
          reference: input.supplierNumber,
          date: input.billDate,
          dueDate: input.dueDate,
          amount: bill.total.minus(bill.tds),
        },
      ],
    });
    await plan.save({ type: 'supplier_bill', id }, input.date, journalId);
    if (input.creditAllowed) {
      await recordInput(ctx, {
        type: 'supplier_bill',
        id,
        gstRegistrationId: bill.gstRegistrationId,
        from: { partyId },
        number: input.supplierNumber,
        date: input.billDate,
        taxable: bill.goodsTotal.plus(Money.of(input.charges)),
        gst: input,
        reverseCharge: input.reverseCharge,
      });
    }
    const { formatted } = await issueNumber(tx, tenantId, { type: 'supplier_bill', id, date: input.date });
    return { id, number: formatted };
  },
});

export async function cancelBill(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'supplier_bill', id);
  if ((await tx.purchaseReturn.count({ where: { tenantId, billId: id, isCancelled: false } })) > 0) {
    throw new AppError('has_later_documents', 'Goods were returned against this bill');
  }
  await cancelInput(ctx, id);
  const lines = await tx.supplierBillLine.findMany({ where: { tenantId, billId: id, quantity: { not: null } } });
  await undoPosted(ctx, 'supplier_bill', id, input, new Map(lines.map((line) => [line.id, line.quantity?.toFixed() ?? '1'])));
  await tx.supplierBill.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

/** What is still to pay on a bill. */
export async function openItemOf(ctx: Ctx, billId: string) {
  const { tx, tenantId } = ctx;
  const row = await tx.openItem.findFirst({
    where: { tenantId, side: 'payable', journal: { sourceType: 'supplier_bill', sourceId: billId, reversesId: null } },
  });
  return row ? (await outstanding(ctx, { ids: [row.id] }))[0] : undefined;
}

export const listBills = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT b.id, b.party_id, b.posting_date AS date, p.name, b.supplier_number AS reference, b.total,
        CASE WHEN b.is_cancelled THEN 'cancelled' WHEN due.settled >= due.amount THEN 'done'
          WHEN due.settled > 0 THEN 'part' ELSE 'open' END AS state
      FROM supplier_bill b JOIN party p ON p.tenant_id = b.tenant_id AND p.id = b.party_id
      LEFT JOIN LATERAL (SELECT i.amount, coalesce((SELECT sum(s.amount) FROM settlement s
            WHERE s.tenant_id = i.tenant_id AND s.open_item_id = i.id), 0) AS settled
        FROM journal j JOIN open_item i ON i.tenant_id = j.tenant_id AND i.journal_id = j.id
        WHERE j.tenant_id = b.tenant_id AND j.source_type = 'supplier_bill' AND j.source_id = b.id
          AND j.reverses_id IS NULL LIMIT 1) due ON true
      WHERE b.tenant_id = ${ctx.tenantId}::uuid`,
  );

/** What earlier returns took of each billed line. */
export async function returnedOfBill({ tx, tenantId }: Ctx, billId: string) {
  const rows = await tx.purchaseReturnLine.findMany({
    where: { tenantId, return: { billId, isCancelled: false } },
  });
  const map = new Map<string, { quantity: Decimal; value: Money }>();
  for (const row of rows) {
    const seen = map.get(row.billLineId ?? '') ?? { quantity: decimal('0'), value: Money.ZERO };
    map.set(row.billLineId ?? '', {
      quantity: seen.quantity.plus(plain(row.quantity)),
      value: seen.value.plus(money(row.amount)),
    });
  }
  return map;
}

/** What the supplier took off each billed line for its price. */
export async function creditedOfBill({ tx, tenantId }: Ctx, billId: string): Promise<Map<string, Money>> {
  const rows = await tx.supplierCreditLine.findMany({ where: { tenantId, credit: { billId, isCancelled: false } } });
  const map = new Map<string, Money>();
  for (const row of rows) map.set(row.billLineId, (map.get(row.billLineId) ?? Money.ZERO).plus(money(row.amount)));
  return map;
}

/** GST and value that returns and credits already took from a bill. */
export async function gstUsedOfBill({ tx, tenantId }: Ctx, billId: string) {
  const where = { tenantId, billId, isCancelled: false };
  const credits = await tx.supplierCredit.findMany({ where });
  const rows = [...(await tx.purchaseReturn.findMany({ where })), ...credits];
  return {
    /** Taken off the bill as a whole, and off the price of its lines. */
    discounts: Money.sum(credits.filter((row) => row.reason !== 'price').map((row) => money(row.goodsTotal))),
    prices: Money.sum(credits.filter((row) => row.reason === 'price').map((row) => money(row.goodsTotal))),
    value: Money.sum(rows.map((row) => money(row.goodsTotal))),
    tax: Object.fromEntries(GST_PARTS.map((part) => [part, Money.sum(rows.map((row) => money(row[part])))])) as TaxParts,
  };
}

export async function getBill(ctx: Ctx, id: string): Promise<Bill> {
  const { tx, tenantId } = ctx;
  const row = await tx.supplierBill.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      party: true,
      supplierBillLine_bill: { include: { item: true, unit: true, batch: true, account: true }, orderBy: { lineNo: 'asc' } },
    },
  });
  if (!row) throw notFound();
  const due = await openItemOf(ctx, id);
  const returned = await returnedOfBill(ctx, id);
  const credited = await creditedOfBill(ctx, id);
  const toPay = row.isCancelled ? Money.ZERO : (due?.outstanding ?? Money.ZERO);
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.postingDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : toPay.isZero() ? 'done' : due && toPay.equals(due.amount) ? 'open' : 'part',
    partyId: row.partyId,
    party: row.party.name,
    supplierNumber: row.supplierNumber,
    ownGstin: (await getCompanyDetails(tx, tenantId, row.gstRegistrationId)).gstin,
    billDate: fromDate(row.billDate),
    dueDate: fromDate(row.dueDate),
    goodsTotal: row.goodsTotal.toFixed(2),
    charges: row.charges.toFixed(2),
    cgst: row.cgst.toFixed(2),
    sgst: row.sgst.toFixed(2),
    igst: row.igst.toFixed(2),
    cess: row.cess.toFixed(2),
    creditAllowed: row.creditAllowed,
    reverseCharge: row.reverseCharge,
    roundOff: row.roundOff.toFixed(2),
    total: row.total.toFixed(2),
    tds: row.tds.toFixed(2),
    outstanding: toPay.toString(),
    lines: row.supplierBillLine_bill.map((line) => ({
      id: line.id,
      kind: line.kind as BillInput['lines'][number]['kind'],
      itemId: line.itemId,
      name: line.item?.name ?? line.description ?? line.account?.name ?? '',
      unit: line.unit?.code ?? null,
      unitId: line.unitId,
      quantity: line.unitQuantity ? plain(line.unitQuantity) : null,
      returnable:
        line.kind !== 'work' && line.quantity && line.unitQuantity
          ? inLineUnit(decimal(plain(line.quantity)).minus(returned.get(line.id)?.quantity ?? '0'), {
              quantity: line.quantity,
              unitQuantity: line.unitQuantity,
            })
          : null,
      creditable: money(line.amount).minus(returned.get(line.id)?.value ?? Money.ZERO).minus(credited.get(line.id) ?? Money.ZERO).toString(),
      batch: line.batch?.batchNumber ?? null,
      price: line.price ? plain(line.price) : null,
      discount: plain(line.discount),
      amount: line.amount.toFixed(2),
      difference: line.difference.toFixed(2),
    })),
  };
}

// Purchase returns --------------------------------------------------------------------

interface Returnable {
  itemId: string;
  name: string;
  unitId: string;
  trackBatch: boolean;
  batchId: string | null;
  warehouseId: string;
  unitQuantity: { toFixed: () => string };
  quantity: Decimal;
  value: Money;
  used: { quantity: Decimal; value: Money };
}
/** The price of a part. A credit after an earlier return can leave less than the usual share. */
function backValue(source: Returnable, quantity: Decimal): Money {
  const left = source.value.minus(source.used.value);
  const share = shareOf(source, source.used, quantity);
  return share.compare(left) > 0 ? left : share;
}
const NOTHING = { quantity: decimal('0'), value: Money.ZERO };

export async function createReturn(ctx: Ctx, input: PurchaseReturnInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const { billId, receiptId } = input;
  const sources = new Map<string, Returnable>();
  let partyId = '';
  let earliest = '';
  if (receiptId) {
    await lockDocument(ctx, 'goods_receipt', receiptId);
    const receipt = await tx.goodsReceipt.findUniqueOrThrow({
      where: { tenantId_id: { tenantId, id: receiptId } },
      include: { goodsReceiptLine_receipt: { include: { item: true } } },
    });
    partyId = receipt.partyId;
    earliest = fromDate(receipt.receiptDate);
    const taken = await takenOfReceipts(ctx, receipt.goodsReceiptLine_receipt.map((line) => line.id));
    for (const line of receipt.goodsReceiptLine_receipt) {
      sources.set(line.id, {
        itemId: line.itemId,
        name: line.item.name,
        unitId: line.unitId,
        trackBatch: line.item.trackBatch,
        batchId: line.batchId,
        warehouseId: receipt.warehouseId,
        unitQuantity: line.unitQuantity,
        quantity: decimal(plain(line.quantity)),
        value: money(line.amount),
        used: taken.get(line.id) ?? NOTHING,
      });
    }
  }
  let creditAllowed = false;
  let reverseCharge = false;
  /** What returns may still take from the bill, before GST. */
  let most: Money | null = null;
  const gst = Money.sum(GST_PARTS.map((part) => Money.of(input[part])));
  if (billId) {
    await lockDocument(ctx, 'supplier_bill', billId);
    const bill = await tx.supplierBill.findUniqueOrThrow({
      where: { tenantId_id: { tenantId, id: billId } },
      include: {
        supplierBillLine_bill: { include: { item: true, receiptLine: { include: { receipt: true } } } },
      },
    });
    ({ partyId, creditAllowed, reverseCharge } = bill);
    earliest = fromDate(bill.postingDate);
    const taken = await returnedOfBill(ctx, billId);
    const credited = await creditedOfBill(ctx, billId);
    const used = await gstUsedOfBill(ctx, billId);
    const billed = money(bill.goodsTotal).plus(money(bill.charges));
    most = billed.minus(used.value);
    // A discount on the whole bill was given for the goods that come back too.
    const charged = decimal(billed.minus(used.prices).toString());
    const share = charged.isZero() ? decimal('0') : charged.minus(used.discounts.toString()).dividedBy(charged);
    for (const line of bill.supplierBillLine_bill) {
      const warehouseId = line.receiptLine?.receipt.warehouseId ?? bill.warehouseId;
      // Work cannot be sent back.
      if (line.kind === 'work' || !line.item || !line.unitId || !line.unitQuantity || !line.quantity || !warehouseId) continue;
      sources.set(line.id, {
        itemId: line.item.id,
        name: line.item.name,
        unitId: line.unitId,
        trackBatch: line.item.trackBatch,
        batchId: line.batchId,
        warehouseId,
        unitQuantity: line.unitQuantity,
        quantity: decimal(plain(line.quantity)),
        // The supplier gives back what is still charged for the goods.
        value: Money.round(decimal(money(line.amount).minus(credited.get(line.id) ?? Money.ZERO).toString()).times(share)),
        used: taken.get(line.id) ?? NOTHING,
      });
    }
    for (const part of GST_PARTS) {
      const sofar = used.tax[part].plus(Money.of(input[part]));
      if (sofar.compare(money(bill[part])) > 0) throw invalid(part, 'More than the GST on the bill');
    }
  } else if (!gst.isZero()) throw invalid('cgst', 'GST comes with a bill');
  if (input.date < earliest) throw invalid('date', 'Before the goods came');

  const id = uuidv7();
  const lines = input.lines.map((given, index) => {
    const source = sources.get(given.lineId);
    if (!source) throw invalid(`lines.${index}.lineId`, 'Not on this document');
    const quantity = decimal(given.quantity).times(source.quantity).dividedBy(plain(source.unitQuantity));
    if (quantity.decimalPlaces() > 3) throw invalid(`lines.${index}.quantity`, 'Too many decimals for this unit');
    const left = source.quantity.minus(source.used.quantity);
    if (quantity.greaterThan(left)) {
      const line = { quantity: source.quantity, unitQuantity: source.unitQuantity };
      throw new AppError('quantity_left', 'More than can go back', [{ path: source.name, message: inLineUnit(left, line) }]);
    }
    let amount = backValue(source, quantity);
    if (most) {
      if (amount.compare(most) > 0) amount = most;
      most = most.minus(amount);
    }
    return {
      source,
      amount,
      row: {
        id: uuidv7(),
        tenantId,
        returnId: id,
        lineNo: index + 1,
        receiptLineId: receiptId ? given.lineId : null,
        billLineId: billId ? given.lineId : null,
        itemId: source.itemId,
        batchId: source.batchId,
        unitId: source.unitId,
        unitQuantity: given.quantity,
        quantity: quantity.toFixed(),
      },
    };
  });
  const [warehouseId, ...others] = [...new Set(lines.map((line) => line.source.warehouseId))];
  if (!warehouseId || others.length > 0) throw invalid('lines', 'Return goods of one warehouse at a time');
  const gstRegistrationId = await registrationOf(ctx, [warehouseId]);
  const goodsTotal = Money.sum(lines.map((line) => line.amount));
  const total = goodsTotal.plus(reverseCharge ? Money.ZERO : gst);
  await tx.purchaseReturn.create({
    data: {
      id,
      tenantId,
      partyId,
      warehouseId,
      returnDate: toDate(input.date),
      receiptId,
      billId,
      reason: input.reason,
      goodsTotal: goodsTotal.toString(),
      cgst: input.cgst,
      sgst: input.sgst,
      igst: input.igst,
      cess: input.cess,
      total: total.toString(),
      createdBy: actor.userId,
    },
  });
  await tx.purchaseReturnLine.createMany({ data: lines.map(({ row, amount }) => ({ ...row, amount: amount.toString() })) });

  const moves = await chooseBatches(
    ctx,
    lines.map(({ row, source }) => ({
      itemId: row.itemId,
      warehouseId,
      trackBatch: source.trackBatch,
      batchId: row.batchId,
      quantity: row.quantity,
      lineId: row.id,
    })),
    input.date,
  );
  const plan = await planStock(ctx, moves);
  const against: PostLine[] = [];
  const posting: Pick<Parameters<typeof postJournalIfAny>[1], 'openItems' | 'settlements'> = {};
  if (billId) {
    // The return lowers this bill first. Whatever was already paid becomes money the supplier owes us.
    const due = await openItemOf(ctx, billId);
    const settled = due ? (due.outstanding.compare(total) < 0 ? due.outstanding : total) : Money.ZERO;
    const excess = total.minus(settled);
    against.push(
      { account: 'payables', partyId, debit: settled },
      { account: 'supplier_advances', partyId, debit: excess },
      { account: 'reverse_charge_payable', debit: reverseCharge ? gst : Money.ZERO },
    );
    if (creditAllowed) {
      against.push(...GST_PARTS.map((part): PostLine => ({ account: `input_pending_${part}`, credit: Money.of(input[part]) })));
    }
    if (due && !settled.isZero()) posting.settlements = [{ openItemId: due.id, amount: settled }];
    posting.openItems = [
      { partyId, side: 'supplier_advance', reference: null, date: input.date, dueDate: input.date, amount: excess },
    ];
  } else against.push({ account: 'goods_received', debit: total });
  const costOfGoods = plan.total.negate();
  // Goods leave at the average cost. The supplier gives back the price of the bill.
  const debits = Money.sum(against.map((line) => (line.debit ?? Money.ZERO).minus(line.credit ?? Money.ZERO)));
  const journalId = await postJournalIfAny(ctx, {
    date: input.date,
    source: { type: 'purchase_return', id },
    narration: input.reason,
    gstRegistrationId,
    lines: [
      ...plan.lines,
      ...against,
      { account: 'purchase_difference', debit: costOfGoods.minus(plan.lines[1]?.debit ?? Money.ZERO).minus(debits) },
    ],
    ...posting,
  });
  await plan.save({ type: 'purchase_return', id }, input.date, journalId);
  if (creditAllowed) {
    await recordInput(ctx, {
      type: 'purchase_return',
      id,
      gstRegistrationId,
      from: { partyId },
      number: null,
      date: input.date,
      taxable: goodsTotal,
      gst: input,
      reverseCharge,
    });
  }
  const { formatted } = await issueNumber(tx, tenantId, { type: 'purchase_return', id, date: input.date });
  return { id, number: formatted };
}

export async function cancelReturn(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  const row = await tx.purchaseReturn.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!row) throw notFound();
  await lockDocument(ctx, row.billId ? 'supplier_bill' : 'goods_receipt', row.billId ?? row.receiptId ?? '');
  await lockDocument(ctx, 'purchase_return', id);
  await cancelInput(ctx, id);
  await undoPosted(ctx, 'purchase_return', id, input);
  await tx.purchaseReturn.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

export const listReturns = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT r.id, r.party_id, r.return_date AS date, p.name, r.reason AS reference, r.total,
        CASE WHEN r.is_cancelled THEN 'cancelled' ELSE 'posted' END AS state
      FROM purchase_return r JOIN party p ON p.tenant_id = r.tenant_id AND p.id = r.party_id
      WHERE r.tenant_id = ${ctx.tenantId}::uuid`,
    { showTotal: ctx.permissions.has('costs.view') },
  );

export async function getReturn(ctx: Ctx, id: string): Promise<PurchaseReturn> {
  const { tx, tenantId, permissions } = ctx;
  const row = await tx.purchaseReturn.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      party: true,
      purchaseReturnLine_return: { include: { item: true, unit: true, batch: true }, orderBy: { lineNo: 'asc' } },
    },
  });
  if (!row) throw notFound();
  const source = await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.billId ?? row.receiptId ?? '' } });
  const seesCost = permissions.has('costs.view');
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.returnDate),
    notes: row.reason,
    state: row.isCancelled ? 'cancelled' : 'posted',
    partyId: row.partyId,
    party: row.party.name,
    phone: row.party.phone,
    against: source?.formatted ?? null,
    cgst: row.cgst.toFixed(2),
    sgst: row.sgst.toFixed(2),
    igst: row.igst.toFixed(2),
    cess: row.cess.toFixed(2),
    total: seesCost ? row.total.toFixed(2) : null,
    lines: row.purchaseReturnLine_return.map((line) => ({
      id: line.id,
      itemId: line.itemId,
      item: line.item.name,
      unitId: line.unitId,
      unit: line.unit.code,
      quantity: plain(line.unitQuantity),
      batch: line.batch?.batchNumber ?? null,
      amount: seesCost ? line.amount.toFixed(2) : null,
    })),
  };
}
