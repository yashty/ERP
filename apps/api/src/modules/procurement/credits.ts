import {
  decimal,
  type DocumentQuery,
  GST_PARTS,
  Money,
  type SupplierCredit,
  type SupplierCreditInput,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, listDocuments, lockDocument, money, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { ensureSeries, issueNumber } from '../../kernel/numbering.ts';
import { type PostLine, postJournalIfAny } from '../accounting/index.ts';
import { type Move, planStock, undoPosted } from '../inventory/index.ts';
import { chosenRegistration, readParty } from '../masters/index.ts';
import { cancelInput, recordInput } from '../tax/index.ts';
import { creditedOfBill, gstUsedOfBill, openItemOf, returnedOfBill, spread } from './bills.ts';

/**
 * A supplier takes money off and no goods go back: a wrong price, a discount after the sale, scheme money.
 * See docs/adr/0034-credits-returns-and-self-invoices.md.
 *
 * A price difference belongs to the goods of one bill, so it changes what they cost. A discount or scheme
 * is income, because by then most of the goods are sold.
 */

/** The lines of a bill that a price credit is for, with what may still be taken off. */
async function readBillLines(ctx: Ctx, billId: string, input: SupplierCreditInput) {
  const { tx, tenantId } = ctx;
  const bill = await tx.supplierBill.findUniqueOrThrow({
    where: { tenantId_id: { tenantId, id: billId } },
    include: {
      supplierBillLine_bill: { include: { item: true, account: true, productionEntry: true, receiptLine: { include: { receipt: true } } } },
    },
  });
  if (bill.partyId !== input.partyId) throw invalid('billId', 'Choose a bill of this supplier');
  if (input.date < fromDate(bill.postingDate)) throw invalid('date', 'Before the bill');
  const returned = await returnedOfBill(ctx, billId);
  const credited = await creditedOfBill(ctx, billId);
  const lines = input.lines.map((given, index) => {
    const line = bill.supplierBillLine_bill.find((row) => row.id === given.lineId);
    if (!line) throw invalid(`lines.${index}.lineId`, 'Not on this bill');
    const back = returned.get(line.id);
    const left = money(line.amount).minus(back?.value ?? Money.ZERO).minus(credited.get(line.id) ?? Money.ZERO);
    const amount = Money.of(given.amount);
    const name = line.item?.name ?? line.description ?? line.account?.name ?? '';
    if (amount.compare(left) > 0) throw new AppError('quantity_left', 'More than was billed', [{ path: name, message: left.toString() }]);
    return {
      line,
      amount,
      /** Goods that did not go back carry the change. */
      kept: line.quantity ? decimal(plain(line.quantity)).minus(back?.quantity ?? '0') : null,
      warehouseId: line.receiptLine?.receipt.warehouseId ?? line.productionEntry?.warehouseId ?? bill.warehouseId,
    };
  });
  return { bill, lines };
}

export async function createCredit(ctx: Ctx, input: SupplierCreditInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const { partyId, billId } = input;
  await readParty(ctx, partyId, 'supplier');
  if (billId) await lockDocument(ctx, 'supplier_bill', billId);
  if (input.supplierNumber && input.supplierDate) {
    const same = await tx.supplierCredit.findFirst({
      where: {
        tenantId,
        partyId,
        isCancelled: false,
        supplierDate: toDate(input.supplierDate),
        supplierNumber: { equals: input.supplierNumber.replaceAll(/[\\%_]/g, String.raw`\$&`), mode: 'insensitive' },
      },
    });
    if (same) throw new AppError('duplicate_credit', 'This credit note is already entered');
  }
  const found = billId ? await readBillLines(ctx, billId, input) : null;
  const goodsTotal = input.amount ? Money.of(input.amount) : Money.sum((found?.lines ?? []).map((line) => line.amount));
  const gst = Money.sum(GST_PARTS.map((part) => Money.of(input[part])));
  if (billId && found) {
    const { bill } = found;
    if (bill.reverseCharge && !gst.isZero()) throw invalid('cgst', 'The supplier charged no GST on this bill');
    const used = await gstUsedOfBill(ctx, billId);
    for (const part of GST_PARTS) {
      if (used.tax[part].plus(Money.of(input[part])).compare(money(bill[part])) > 0) throw invalid(part, 'More than the GST on the bill');
    }
    const left = money(bill.goodsTotal).plus(money(bill.charges)).minus(used.value);
    if (goodsTotal.compare(left) > 0) throw new AppError('quantity_left', 'More than was billed', [{ path: 'amount', message: left.toString() }]);
  }
  const creditAllowed = found ? found.bill.creditAllowed : input.creditTaken;
  const gstRegistrationId = found ? found.bill.gstRegistrationId : await chosenRegistration(ctx, input.gstRegistrationId);
  const total = goodsTotal.plus(gst);
  const id = uuidv7();
  await tx.supplierCredit.create({
    data: {
      id,
      tenantId,
      partyId,
      billId,
      gstRegistrationId,
      reason: input.reason,
      creditDate: toDate(input.date),
      supplierNumber: input.supplierNumber,
      supplierDate: input.supplierDate ? toDate(input.supplierDate) : null,
      notes: input.notes,
      goodsTotal: goodsTotal.toString(),
      cgst: input.cgst,
      sgst: input.sgst,
      igst: input.igst,
      cess: input.cess,
      creditAllowed,
      total: total.toString(),
      createdBy: actor.userId,
    },
  });
  const rows = (found?.lines ?? []).map((line) => ({ ...line, id: uuidv7() }));
  await tx.supplierCreditLine.createMany({
    data: rows.map((row, i) => ({ id: row.id, tenantId, creditId: id, lineNo: i + 1, billLineId: row.line.id, amount: row.amount.toString() })),
  });

  // GST that was never taken as credit was part of the cost, and lowers it again.
  const lostGst = spread(creditAllowed ? Money.ZERO : gst, rows.map((row) => row.amount));
  const moves: Move[] = [];
  const income: PostLine[] = [];
  for (const [index, { line, amount, kept, warehouseId, id: lineId }] of rows.entries()) {
    const value = amount.plus(lostGst[index] ?? Money.ZERO);
    if (line.itemId && kept && warehouseId) {
      moves.push({ kind: 'revalue', itemId: line.itemId, warehouseId, batchId: line.batchId, lineId, quantity: kept.toFixed(), value: value.negate() });
    } else if (line.accountId) income.push({ account: { id: line.accountId }, credit: value });
  }
  if (rows.length === 0) income.push({ account: 'discount_received', credit: creditAllowed ? goodsTotal : total });
  const plan = await planStock(ctx, moves);
  // It lowers what is still to pay on the bill. The rest is money that the supplier owes us.
  const due = billId ? await openItemOf(ctx, billId) : undefined;
  const settled = due ? (due.outstanding.compare(total) < 0 ? due.outstanding : total) : Money.ZERO;
  const excess = total.minus(settled);
  const journalId = await postJournalIfAny(ctx, {
    date: input.date,
    source: { type: 'supplier_credit', id },
    narration: input.notes,
    gstRegistrationId,
    lines: [
      { account: 'payables', partyId, debit: settled },
      { account: 'supplier_advances', partyId, debit: excess },
      ...plan.lines,
      ...income,
      ...(creditAllowed ? GST_PARTS.map((part): PostLine => ({ account: `input_pending_${part}`, credit: Money.of(input[part]) })) : []),
    ],
    openItems: [
      { partyId, side: 'supplier_advance', reference: input.supplierNumber, date: input.date, dueDate: input.date, amount: excess },
    ],
    settlements: due && !settled.isZero() ? [{ openItemId: due.id, amount: settled }] : [],
  });
  await plan.save({ type: 'supplier_credit', id }, input.date, journalId);
  if (creditAllowed) {
    await recordInput(ctx, {
      type: 'supplier_credit',
      id,
      gstRegistrationId,
      from: { partyId },
      number: input.supplierNumber,
      date: input.supplierDate ?? input.date,
      taxable: goodsTotal,
      gst: input,
      reverseCharge: false,
    });
  }
  await ensureSeries(tx, { tenantId, userId: actor.userId }, 'supplier_credit');
  const { formatted } = await issueNumber(tx, tenantId, { type: 'supplier_credit', id, date: input.date });
  return { id, number: formatted };
}

export async function cancelCredit(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  const row = await tx.supplierCredit.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { supplierCreditLine_credit: { include: { billLine: true } } },
  });
  if (!row) throw notFound();
  if (row.billId) await lockDocument(ctx, 'supplier_bill', row.billId);
  await lockDocument(ctx, 'supplier_credit', id);
  await cancelInput(ctx, id);
  const quantities = new Map(row.supplierCreditLine_credit.map((line) => [line.id, line.billLine.quantity?.toFixed() ?? '1']));
  await undoPosted(ctx, 'supplier_credit', id, input, quantities);
  await tx.supplierCredit.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

export const listCredits = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT c.id, c.party_id, c.credit_date AS date, p.name, coalesce(c.supplier_number, b.supplier_number) AS reference, c.total,
        CASE WHEN c.is_cancelled THEN 'cancelled' ELSE 'posted' END AS state
      FROM supplier_credit c JOIN party p ON p.tenant_id = c.tenant_id AND p.id = c.party_id
      LEFT JOIN supplier_bill b ON b.tenant_id = c.tenant_id AND b.id = c.bill_id
      WHERE c.tenant_id = ${ctx.tenantId}::uuid`,
  );

export async function getCredit(ctx: Ctx, id: string): Promise<SupplierCredit> {
  const { tx, tenantId } = ctx;
  const row = await tx.supplierCredit.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      party: true,
      bill: true,
      supplierCreditLine_credit: { include: { billLine: { include: { item: true, account: true } } }, orderBy: { lineNo: 'asc' } },
    },
  });
  if (!row) throw notFound();
  const number = row.billId ? await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.billId } }) : null;
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.creditDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : 'posted',
    partyId: row.partyId,
    party: row.party.name,
    phone: row.party.phone,
    reason: row.reason as SupplierCredit['reason'],
    bill: row.bill && {
      id: row.bill.id,
      number: number?.formatted ?? null,
      supplierNumber: row.bill.supplierNumber,
      date: fromDate(row.bill.billDate),
    },
    supplierNumber: row.supplierNumber,
    supplierDate: row.supplierDate && fromDate(row.supplierDate),
    goodsTotal: row.goodsTotal.toFixed(2),
    cgst: row.cgst.toFixed(2),
    sgst: row.sgst.toFixed(2),
    igst: row.igst.toFixed(2),
    cess: row.cess.toFixed(2),
    creditAllowed: row.creditAllowed,
    total: row.total.toFixed(2),
    lines: row.supplierCreditLine_credit.map((line) => ({
      id: line.id,
      name: line.billLine.item?.name ?? line.billLine.description ?? line.billLine.account?.name ?? '',
      amount: line.amount.toFixed(2),
    })),
  };
}
