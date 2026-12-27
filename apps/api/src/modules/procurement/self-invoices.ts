import {
  decimal,
  type DocumentQuery,
  GST_PARTS,
  Money,
  NO_TAX,
  type PrintAddress,
  type SelfInvoice,
  type SelfInvoiceInput,
  type SelfInvoicesDue,
  type SelfInvoicesWaiting,
  sumOfTax,
  type TaxParts,
  taxOn,
  type TaxRules,
  todayInIndia,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { addDays, type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, listDocuments, lockDocument, money, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { ensureSeries, issueNumber } from '../../kernel/numbering.ts';
import { onReverseCharge, type ReversePart } from '../accounting/index.ts';
import { ownAddress, partyAddress } from '../masters/index.ts';
import { ratesOf, rulesOn } from '../tax/index.ts';
import { spread } from './bills.ts';

/**
 * Our own invoice for a purchase under reverse charge from someone without a GSTIN: section 31(3)(f).
 * It says on paper what the bill already posted, so it makes no entry in the books.
 * See docs/adr/0036-credits-returns-and-self-invoices.md.
 */

/** When the goods or services of a bill came: the first receipt, or else the date of the bill. */
const RECEIVED_ON = sql`least(b.bill_date, (SELECT min(r.receipt_date) FROM supplier_bill_line l
  JOIN goods_receipt_line g ON g.tenant_id = l.tenant_id AND g.id = l.receipt_line_id
  JOIN goods_receipt r ON r.tenant_id = g.tenant_id AND r.id = g.receipt_id
  WHERE l.tenant_id = b.tenant_id AND l.bill_id = b.id))`;

async function readBill({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, billId: string) {
  const bill = await tx.supplierBill.findUniqueOrThrow({
    where: { tenantId_id: { tenantId, id: billId } },
    include: { party: true, supplierBillLine_bill: { include: { item: true, unit: true, account: true }, orderBy: { lineNo: 'asc' } } },
  });
  const gst = Object.fromEntries(GST_PARTS.map((part) => [part, money(bill[part])])) as TaxParts;
  // Freight and other charges on the bill are part of the value of what was bought.
  const charges = spread(money(bill.charges), bill.supplierBillLine_bill.map((line) => money(line.amount)));
  const lines = bill.supplierBillLine_bill.map((line, i) => ({
    ...line,
    name: line.item?.name ?? line.description ?? line.account?.name ?? '',
    taxable: money(line.amount).plus(charges[i] ?? Money.ZERO),
  }));
  return { bill, gst, lines, interState: !gst.igst.isZero() };
}

/** Works out the tax of each line, and gives the paise that the bill rounded otherwise to the largest one. */
function taxLines(rules: TaxRules, bill: Awaited<ReturnType<typeof readBill>>, input: SelfInvoiceInput) {
  const rows = bill.lines.map((line) => {
    const index = input.lines.findIndex((given) => given.lineId === line.id);
    const given = input.lines[index];
    if (!given) throw new AppError('validation_failed', 'Every line of the bill needs its HSN code and rate', [{ path: 'lines', message: line.name }]);
    if (!rules.rates.some((rate) => decimal(rate).equals(given.gstRate))) throw invalid(`lines.${index}.gstRate`, 'Not a rate of the loaded rules');
    const { gstRate, cessRate } = given;
    return { line, given, tax: { ...taxOn(rules, line.taxable, { treatment: 'taxable', gstRate, cessRate }, bill.interState) } };
  });
  if (input.lines.length !== rows.length) throw invalid('lines', 'Not on this bill');
  const largest = rows.reduce((a, b) => (sumOfTax(b.tax).compare(sumOfTax(a.tax)) > 0 ? b : a), rows[0] ?? { tax: { ...NO_TAX } });
  for (const part of GST_PARTS) {
    const off = bill.gst[part].minus(Money.sum(rows.map((row) => row.tax[part])));
    if (off.abs().compare(Money.of('1.00')) > 0) {
      throw new AppError('total_differs', 'The GST does not match the bill', [{ path: part, message: bill.gst[part].toString() }]);
    }
    largest.tax[part] = largest.tax[part].plus(off);
  }
  return rows;
}

const invoiceRules = (rules: TaxRules | null) => {
  if (!rules?.selfInvoice) throw new AppError('self_invoice_unconfirmed', 'The GST rules in use do not cover self-invoices yet');
  return { rules, ...rules.selfInvoice };
};

export async function createSelfInvoice(ctx: Ctx, input: SelfInvoiceInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  if (input.date > todayInIndia()) throw new AppError('date_in_future', 'This date is in the future');
  await lockDocument(ctx, 'supplier_bill', input.billId);
  const read = await readBill(ctx, input.billId);
  const { bill } = read;
  if (!bill.reverseCharge || bill.party.gstin) throw new AppError('self_invoice_not_needed', 'Only a bill under reverse charge from someone without a GSTIN needs this');
  if (input.date < fromDate(bill.billDate)) throw invalid('date', 'Before the bill');
  if ((await tx.selfInvoice.count({ where: { tenantId, billId: bill.id, isCancelled: false } })) > 0) {
    throw new AppError('self_invoice_not_needed', 'This bill already has one');
  }
  const { rules } = invoiceRules(await rulesOn(ctx, input.date));
  const rows = taxLines(rules, read, input);
  const recipient = await ownAddress(ctx, bill.gstRegistrationId);
  if (!recipient.gstin) throw new AppError('self_invoice_not_needed', 'Only a company with a GSTIN makes one');
  if (!recipient.stateCode) throw new AppError('company_incomplete', 'Fill in the state of the company first');
  const id = uuidv7();
  const text = (tax: TaxParts) => Object.fromEntries(GST_PARTS.map((part) => [part, tax[part].toString()])) as Record<(typeof GST_PARTS)[number], string>;
  await tx.selfInvoice.create({
    data: {
      id,
      tenantId,
      billId: bill.id,
      partyId: bill.partyId,
      gstRegistrationId: bill.gstRegistrationId,
      invoiceDate: toDate(input.date),
      ruleSet: rules.code,
      supplier: { ...(await partyAddress(ctx, bill.partyId)) },
      recipient: { ...recipient },
      placeOfSupply: recipient.stateCode,
      interState: read.interState,
      taxable: Money.sum(rows.map((row) => row.line.taxable)).toString(),
      ...text(read.gst),
      createdBy: actor.userId,
    },
  });
  await tx.selfInvoiceLine.createMany({
    data: rows.map(({ line, given, tax }, i) => ({
      tenantId,
      selfInvoiceId: id,
      lineNo: i + 1,
      billLineId: line.id,
      description: line.name,
      hsnCode: given.hsnCode,
      unitCode: line.unit?.code ?? null,
      quantity: line.unitQuantity,
      taxable: line.taxable.toString(),
      gstRate: given.gstRate,
      cessRate: given.cessRate,
      ...text(tax),
    })),
  });
  await ensureSeries(tx, { tenantId, userId: actor.userId }, 'self_invoice');
  const { formatted } = await issueNumber(tx, tenantId, { type: 'self_invoice', id, date: input.date, gstRegistrationId: bill.gstRegistrationId });
  return { id, number: formatted };
}

/** Takes it back, for a new one with other details. Its number stays used. */
export async function cancelSelfInvoice(ctx: Ctx, id: string): Promise<void> {
  await lockDocument(ctx, 'self_invoice', id);
  const row = await ctx.tx.selfInvoice.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  // The portal still knows it: cancel it there first, then take the number off.
  if (row.irn) throw new AppError('e_document_active', 'Cancel its e-invoice first');
  await ctx.tx.selfInvoice.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data: { isCancelled: true } });
}

/** Writes down the number from the portal. The number is made there, not here. */
export async function setSelfInvoiceIrn(ctx: Ctx, id: string, input: { irn: string | null; date: string | null }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'self_invoice', id);
  const key = { tenantId_id: { tenantId, id } };
  const row = await tx.selfInvoice.findUniqueOrThrow({ where: key });
  if (row.isCancelled) throw new AppError('already_reversed', 'This is already cancelled');
  if (input.date) {
    if (input.date > todayInIndia()) throw new AppError('date_in_future', 'This date is in the future');
    if (input.date < fromDate(row.invoiceDate)) throw invalid('date', 'Before the invoice');
    if ((await tx.selfInvoice.count({ where: { tenantId, irn: input.irn, id: { not: id } } })) > 0) {
      throw invalid('irn', 'On another self-invoice already');
    }
  }
  await tx.selfInvoice.update({ where: key, data: { irn: input.irn, irnDate: input.date ? toDate(input.date) : null } });
}

/** Made from the day e-invoices are needed, and still without a number. The oldest first. */
export async function selfInvoicesWaiting(ctx: Ctx): Promise<SelfInvoicesWaiting> {
  const { tx, tenantId } = ctx;
  const from = (await rulesOn(ctx, todayInIndia()))?.selfInvoice?.eInvoiceFrom;
  if (!from) return [];
  const rows = await tx.selfInvoice.findMany({
    where: { tenantId, isCancelled: false, irn: null, invoiceDate: { gte: toDate(from) } },
    orderBy: [{ invoiceDate: 'asc' }, { id: 'asc' }],
    take: 100,
  });
  const numbers = new Map(
    (await tx.documentNumber.findMany({ where: { tenantId, documentId: { in: rows.map((row) => row.id) } } })).map((n) => [n.documentId, n.formatted]),
  );
  return rows.map((row) => ({
    id: row.id,
    number: numbers.get(row.id) ?? null,
    party: (row.supplier as unknown as PrintAddress).name,
    date: fromDate(row.invoiceDate),
    total: row.taxable.plus(row.cgst).plus(row.sgst).plus(row.igst).plus(row.cess).toFixed(2),
  }));
}

/**
 * How many to remind of on Home. Only companies that make e-invoices are reminded: the app cannot know the
 * turnover, so it goes by the e-invoice setting, or by a number entered before.
 */
export async function selfInvoiceNumbersDue(ctx: Ctx): Promise<number> {
  const { tx, tenantId } = ctx;
  const setting = await tx.salesSetting.findUniqueOrThrow({ where: { tenantId } });
  const makes = setting.eInvoice || (await tx.selfInvoice.count({ where: { tenantId, irn: { not: null } } })) > 0;
  return makes ? (await selfInvoicesWaiting(ctx)).length : 0;
}

/** The most urgent first. */
export const billsWithoutSelfInvoice = ({ tx, tenantId }: Ctx) =>
  tx.$queryRaw<{ id: string; receivedOn: string; number: string | null }[]>`
    SELECT b.id, ${RECEIVED_ON}::text AS "receivedOn", n.formatted AS number FROM supplier_bill b
    JOIN party p ON p.tenant_id = b.tenant_id AND p.id = b.party_id AND p.gstin IS NULL
    LEFT JOIN document_number n ON n.tenant_id = b.tenant_id AND n.document_id = b.id
    WHERE b.tenant_id = ${tenantId}::uuid AND b.reverse_charge AND NOT b.is_cancelled AND b.cgst + b.sgst + b.igst + b.cess > 0
      AND NOT EXISTS (SELECT 1 FROM self_invoice s WHERE s.tenant_id = b.tenant_id AND s.bill_id = b.id AND NOT s.is_cancelled)
    ORDER BY 2, b.id LIMIT 100`;

export async function selfInvoicesDue(ctx: Ctx): Promise<SelfInvoicesDue> {
  const rows = await billsWithoutSelfInvoice(ctx);
  const days = (await rulesOn(ctx, todayInIndia()))?.selfInvoice?.withinDays ?? null;
  const due: SelfInvoicesDue = [];
  for (const { id, receivedOn, number } of rows) {
    const { bill, gst, lines } = await readBill(ctx, id);
    const rates = await ratesOf(ctx, lines.flatMap((line) => line.itemId ?? []), fromDate(bill.billDate));
    due.push({
      billId: id,
      number,
      supplierNumber: bill.supplierNumber,
      party: bill.party.name,
      receivedOn,
      lastDay: days === null ? null : addDays(receivedOn, days),
      taxable: Money.sum(lines.map((line) => line.taxable)).toString(),
      gst: sumOfTax(gst).toString(),
      lines: lines.map((line) => {
        const rate = rates.get(line.itemId ?? '');
        return {
          lineId: line.id,
          name: line.name,
          taxable: line.taxable.toString(),
          hsnCode: line.item?.hsnCode ?? null,
          gstRate: rate?.gstRate ?? null,
          cessRate: rate?.cessRate ?? null,
        };
      }),
    });
  }
  return due;
}

export const listSelfInvoices = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT s.id, s.party_id, s.invoice_date AS date, p.name, b.supplier_number AS reference,
        s.taxable + s.cgst + s.sgst + s.igst + s.cess AS total, CASE WHEN s.is_cancelled THEN 'cancelled' ELSE 'posted' END AS state
      FROM self_invoice s JOIN party p ON p.tenant_id = s.tenant_id AND p.id = s.party_id
      JOIN supplier_bill b ON b.tenant_id = s.tenant_id AND b.id = s.bill_id
      WHERE s.tenant_id = ${ctx.tenantId}::uuid`,
  );

export async function getSelfInvoice(ctx: Ctx, id: string): Promise<SelfInvoice> {
  const { tx, tenantId } = ctx;
  const row = await tx.selfInvoice.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { bill: true, selfInvoiceLine_selfInvoice: { orderBy: { lineNo: 'asc' } } },
  });
  if (!row) throw notFound();
  const number = await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.billId } });
  const date = fromDate(row.invoiceDate);
  const from = (await rulesOn(ctx, date))?.selfInvoice?.eInvoiceFrom ?? null;
  return {
    ...(await headOf(ctx, row)),
    date,
    notes: null,
    state: row.isCancelled ? 'cancelled' : 'posted',
    partyId: row.partyId,
    party: (row.supplier as unknown as PrintAddress).name,
    bill: { id: row.billId, number: number?.formatted ?? null, supplierNumber: row.bill.supplierNumber },
    needsEInvoice: from !== null && date >= from,
    irn: row.irn,
    irnDate: row.irnDate ? fromDate(row.irnDate) : null,
    taxable: row.taxable.toFixed(2),
    cgst: row.cgst.toFixed(2),
    sgst: row.sgst.toFixed(2),
    igst: row.igst.toFixed(2),
    cess: row.cess.toFixed(2),
    lines: row.selfInvoiceLine_selfInvoice.map((line) => ({
      id: line.id,
      name: line.description,
      hsnCode: line.hsnCode,
      taxable: line.taxable.toFixed(2),
      gstRate: plain(line.gstRate),
      cessRate: plain(line.cessRate),
    })),
  };
}

/** What a payment slip must say about bills under reverse charge: section 31(3)(g) and rule 52. */
onReverseCharge(async (ctx, paid) => {
  const { tx, tenantId } = ctx;
  const bills = await tx.supplierBill.findMany({ where: { tenantId, id: { in: paid.map((row) => row.billId) }, reverseCharge: true } });
  const parts: ReversePart[] = [];
  for (const { id } of bills) {
    const { bill, gst, lines } = await readBill(ctx, id);
    const own = await tx.selfInvoice.findFirst({
      where: { tenantId, billId: id, isCancelled: false },
      include: { selfInvoiceLine_selfInvoice: true },
    });
    const taxable = Money.sum(lines.map((line) => line.taxable));
    const payable = decimal(money(bill.total).minus(money(bill.tds)).toString());
    const amount = Money.sum(paid.filter((row) => row.billId === id).map((row) => row.amount));
    const share = (whole: Money) => (payable.isZero() ? whole : Money.round(decimal(whole.toString()).times(amount.toString()).dividedBy(payable)));
    // Without our own invoice the bill says only how much GST it is, and that gives the rate.
    const worked = decimal(sumOfTax(gst).toString()).times(100).dividedBy(taxable.toString()).toDecimalPlaces(2).toFixed();
    const rates = own ? [...new Set(own.selfInvoiceLine_selfInvoice.map((line) => plain(line.gstRate)))] : [worked];
    parts.push({
      billId: id,
      description: `${bill.supplierNumber}: ${lines.map((line) => line.name).join(', ')}`.slice(0, 300),
      taxable: share(taxable),
      rate: rates.join(', '),
      tax: share(sumOfTax(gst)),
      placeOfSupply: own?.placeOfSupply ?? (await ownAddress(ctx, bill.gstRegistrationId)).stateCode,
    });
  }
  return parts;
});
