import {
  decimal,
  type DocumentQuery,
  financialYearOf,
  GST_PARTS,
  Money,
  NO_TAX,
  type PrintAddress,
  type SalesNote,
  type SalesNoteInput,
  sumOfTax,
  type TaxParts,
  type TaxRate,
  type TaxRules,
  type TaxTreatment,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, inLineUnit, listDocuments, lockDocument, money, plain, shareOf, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { type PostLine, postJournalIfAny } from '../accounting/index.ts';
import { type Move, planStock } from '../inventory/index.ts';
import { readWarehouse, registrationOf } from '../masters/index.ts';
import { queueEDocument, recordOutput, rulesByCode } from '../tax/index.ts';
import { creditedOf } from './credited.ts';
import { openItemOf, partsText, sumParts, unitCodes } from './invoices.ts';
import { getSalesSetting } from './terms.ts';

/** Credit and debit notes. An invoice is never changed; these correct it. */

const smaller = (a: Money, b: Money) => (a.compare(b) < 0 ? a : b);

async function readNote(ctx: Ctx, input: SalesNoteInput) {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'sales_invoice', input.invoiceId);
  const invoice = await tx.salesInvoice.findUniqueOrThrow({
    where: { tenantId_id: { tenantId, id: input.invoiceId } },
    include: { party: true, salesInvoiceLine_invoice: { include: { item: true, unit: true } } },
  });
  const invoiceDate = fromDate(invoice.invoiceDate);
  if (input.date < invoiceDate) throw invalid('date', 'Before the invoice');
  if (input.warehouseId) await readWarehouse(ctx, input.warehouseId);
  // The note is from the GSTIN of the invoice, so the goods come back to a warehouse of it.
  const gstRegistrationId = await registrationOf(ctx, [invoice.warehouseId, ...(input.warehouseId ? [input.warehouseId] : [])]);
  if (new Set(input.lines.map((line) => line.lineId)).size !== input.lines.length) throw invalid('lines', 'A line is there twice');
  const rules = await rulesByCode(ctx, invoice.ruleSet);
  const taxed = input.withGst && rules !== null;
  if (taxed && input.kind === 'credit' && rules.creditNoteUntil) {
    const last = `${financialYearOf(invoiceDate) + 1}-${rules.creditNoteUntil}`;
    if (input.date > last) throw new AppError('too_late_for_gst', 'Too late to change the GST of this invoice', [{ path: 'date', message: last }]);
  }
  const credited = await creditedOf(ctx, invoice.salesInvoiceLine_invoice);

  const lines = input.lines.map((given, index) => {
    const sold = invoice.salesInvoiceLine_invoice.find((line) => line.id === given.lineId);
    if (!sold) throw invalid(`lines.${index}.lineId`, 'Not on this invoice');
    const before = credited(sold.id);
    let amount = Money.of(given.amount ?? '0');
    let quantity: string | null = null;
    let cost = Money.ZERO;
    if (input.reason === 'return') {
      const whole = decimal(plain(sold.quantity));
      const back = decimal(given.quantity ?? '0').times(whole).dividedBy(plain(sold.unitQuantity));
      if (back.decimalPlaces() > 3) throw invalid(`lines.${index}.quantity`, 'Too many decimals for this unit');
      const left = whole.minus(before.returned.quantity);
      if (back.greaterThan(left)) {
        throw new AppError('quantity_left', 'More than was sold', [{ path: sold.description, message: inLineUnit(left, sold) }]);
      }
      quantity = back.toFixed();
      const share = shareOf({ quantity: whole, value: before.goods }, before.returned, back);
      // A price cut given after an earlier return can leave less than the usual share.
      amount = share.compare(Money.ZERO) < 0 ? Money.ZERO : smaller(share, before.creditable);
      cost = shareOf(
        { quantity: whole, value: money(sold.cost) },
        { quantity: before.returned.quantity, value: before.returned.cost },
        back,
      );
    }
    if (input.kind === 'credit' && amount.compare(before.creditable) > 0) {
      throw new AppError('quantity_left', 'More than was charged', [{ path: sold.description, message: before.creditable.toString() }]);
    }
    return {
      given,
      sold,
      amount,
      quantity,
      cost,
      restock: input.reason === 'return' && given.restock && sold.item.kind === 'stocked',
      tax: taxed ? taxPart(input.kind, amount, before, sold) : NO_TAX,
    };
  });
  const goodsTotal = Money.sum(lines.map((line) => line.amount));
  const tax = sumParts(lines.map((line) => line.tax));
  const exact = goodsTotal.plus(sumOfTax(tax));
  const total = (await getSalesSetting(ctx)).roundTotal ? exact.toNearestRupee() : exact;
  return { invoice, gstRegistrationId, invoiceDate, rules, taxed, lines, goodsTotal, tax, roundOff: total.minus(exact), total };
}

/** The GST that goes with a part of a line. When nothing is left to credit, the last note takes the odd paise. */
function taxPart(
  kind: 'credit' | 'debit',
  amount: Money,
  before: { value: Money; tax: TaxParts; taxUsed: TaxParts; creditable: Money },
  sold: { treatment: string | null; amount: { toFixed: (d: number) => string }; charge: { toFixed: (d: number) => string } } & Record<
    (typeof GST_PARTS)[number],
    { toFixed: (d: number) => string }
  >,
): TaxParts {
  if (sold.treatment !== 'taxable') return NO_TAX;
  const first = money(sold.amount).plus(money(sold.charge));
  return Object.fromEntries(
    GST_PARTS.map((part) => {
      if (kind === 'debit') {
        if (first.isZero()) throw new AppError('validation_failed', 'A free line cannot be charged later. Make a new invoice.');
        return [part, Money.round(decimal(money(sold[part]).toString()).times(amount.toString()).dividedBy(first.toString()))];
      }
      const left = before.tax[part].minus(before.taxUsed[part]);
      if (amount.equals(before.creditable)) return [part, left];
      const share = Money.round(decimal(before.tax[part].toString()).times(amount.toString()).dividedBy(before.value.toString()));
      return [part, smaller(share, left)];
    }),
  ) as TaxParts;
}

/** Puts returned goods into the batches they were sold from. */
async function returnMoves(
  { tx, tenantId }: Ctx,
  warehouseId: string,
  lines: readonly { id: string; soldLineId: string; itemId: string; quantity: string; cost: Money }[],
): Promise<Move[]> {
  const soldIds = lines.map((line) => line.soldLineId);
  const rows = await tx.$queryRaw<{ line: string; batch: string | null; quantity: string }[]>`
    SELECT i.id AS line, b.batch_id AS batch, sum(b.quantity)::text AS quantity FROM sales_invoice_line i
    JOIN LATERAL (
      SELECT m.batch_id, -m.quantity AS quantity, m.seq FROM stock_movement m WHERE m.tenant_id = i.tenant_id
        AND m.source_line_id = coalesce(i.delivery_line_id, i.id) AND m.reverses_id IS NULL
        AND m.source_type IN ('sales_invoice', 'delivery')
      UNION ALL
      SELECT m.batch_id, -m.quantity, m.seq FROM sales_note_line n JOIN stock_movement m ON m.tenant_id = n.tenant_id
        AND m.source_line_id = n.id AND m.reverses_id IS NULL AND m.quantity > 0
        WHERE n.tenant_id = i.tenant_id AND n.invoice_line_id = i.id) b ON true
    WHERE i.tenant_id = ${tenantId}::uuid AND i.id = ANY (${soldIds}::uuid[])
    GROUP BY i.id, b.batch_id ORDER BY i.id, min(b.seq)`;
  return lines.flatMap((line) => {
    let wanted = decimal(line.quantity);
    const parts: { batchId: string | null; quantity: string }[] = [];
    for (const row of rows.filter((r) => r.line === line.soldLineId)) {
      const free = decimal(row.quantity);
      if (wanted.isZero() || !free.greaterThan(0)) continue;
      const take = free.lessThan(wanted) ? free : wanted;
      parts.push({ batchId: row.batch, quantity: take.toFixed() });
      wanted = wanted.minus(take);
    }
    if (!wanted.isZero()) throw new Error('Returned more than left the warehouse');
    const values = line.cost.allocate(parts.map((part) => part.quantity));
    return parts.map(
      (part, i): Move => ({
        kind: 'in',
        itemId: line.itemId,
        warehouseId,
        batchId: part.batchId,
        lineId: line.id,
        quantity: part.quantity,
        value: values[i] ?? Money.ZERO,
      }),
    );
  });
}

export const noteCommand = defineCommand<SalesNoteInput>({
  type: 'sales_note',
  postPermission: () => 'credit_notes.post',
  approvePermission: () => 'credit_notes.approve',
  triggers: async (input, ctx) =>
    input.kind === 'credit' ? [{ trigger: 'credit_note', amount: (await readNote(ctx, input)).total.toString() }] : [],
  summary: async (input, ctx) => {
    const { total, invoice } = await readNote(ctx, input);
    return { amount: total.toString(), date: input.date, name: invoice.party.name, text: input.notes };
  },
  post: async (input, ctx) => {
    const { tx, tenantId, actor } = ctx;
    const note = await readNote(ctx, input);
    const { invoice, total } = note;
    if (note.goodsTotal.isZero() && note.lines.every((line) => !line.quantity)) throw new AppError('nothing_to_post', 'There is nothing to credit');
    const partyId = invoice.partyId;
    const id = uuidv7();
    const type = input.kind === 'credit' ? 'credit_note' : 'debit_note';
    const rows = note.lines.map((line) => ({ ...line, id: uuidv7() }));
    await tx.salesNote.create({
      data: {
        id,
        tenantId,
        kind: input.kind,
        reason: input.reason,
        withGst: note.taxed,
        partyId,
        invoiceId: invoice.id,
        warehouseId: input.warehouseId,
        noteDate: toDate(input.date),
        notes: input.notes,
        goodsTotal: note.goodsTotal.toString(),
        ...partsText(note.tax),
        roundOff: note.roundOff.toString(),
        total: total.toString(),
        createdBy: actor.userId,
      },
    });
    await tx.salesNoteLine.createMany({
      data: rows.map((line, i) => ({
        id: line.id,
        tenantId,
        noteId: id,
        lineNo: i + 1,
        invoiceLineId: line.sold.id,
        itemId: line.sold.itemId,
        unitId: line.quantity ? line.sold.unitId : null,
        unitQuantity: line.quantity ? line.given.quantity : null,
        quantity: line.quantity,
        restock: line.restock,
        amount: line.amount.toString(),
        ...partsText(line.tax),
        cost: line.cost.toString(),
      })),
    });

    const back = rows.filter((line) => line.restock);
    const plan = await planStock(
      ctx,
      back.length > 0 && input.warehouseId
        ? await returnMoves(
            ctx,
            input.warehouseId,
            back.map((line) => ({ id: line.id, soldLineId: line.sold.id, itemId: line.sold.itemId, quantity: line.quantity ?? '0', cost: line.cost })),
          )
        : [],
    );
    const cost = Money.sum(rows.map((line) => line.cost));
    const lost = Money.sum(rows.filter((line) => !line.restock).map((line) => line.cost));
    const side = (value: Money): Pick<PostLine, 'debit' | 'credit'> => (input.kind === 'credit' ? { debit: value } : { credit: value });
    const income = input.kind === 'debit' ? 'sales' : input.reason === 'discount' ? 'discount_allowed' : 'sales_returns';
    const lines: PostLine[] = [
      { account: income, ...side(note.goodsTotal) },
      ...GST_PARTS.map((part): PostLine => ({ account: `output_${part}`, ...side(note.tax[part]) })),
      { account: 'round_off', ...side(note.roundOff) },
      ...plan.lines,
      { account: 'stock_written_off', debit: lost },
      { account: 'cost_of_goods_sold', credit: cost },
    ];
    // A credit note first lowers what is due on its invoice. The rest is the customer's money with us.
    const due = input.kind === 'credit' ? await openItemOf(ctx, invoice.id) : undefined;
    const settled = due ? smaller(due.outstanding, total) : Money.ZERO;
    const advance = total.minus(settled);
    lines.push(
      ...(input.kind === 'debit'
        ? [{ account: 'receivables' as const, partyId, debit: total }]
        : [
            { account: 'receivables' as const, partyId, credit: settled },
            { account: 'customer_advances' as const, partyId, credit: advance },
          ]),
    );
    const journalId = await postJournalIfAny(ctx, {
      date: input.date,
      source: { type, id },
      narration: input.notes,
      gstRegistrationId: note.gstRegistrationId,
      lines,
      openItems: [
        {
          partyId,
          side: input.kind === 'debit' ? 'receivable' : 'customer_advance',
          reference: null,
          date: input.date,
          dueDate: input.date,
          amount: input.kind === 'debit' ? total : advance,
        },
      ],
      settlements: due && !settled.isZero() ? [{ openItemId: due.id, amount: settled }] : [],
    });
    if (input.kind === 'credit') await plan.save({ type: 'credit_note', id }, input.date, journalId);
    const { formatted } = await issueNumber(tx, tenantId, { type, id, date: input.date, gstRegistrationId: note.gstRegistrationId });
    if (note.taxed && note.rules && invoice.placeOfSupply && invoice.interState !== null) {
      // As the buyer was when the invoice was made, so the note lands in the same table of the return.
      const then = await tx.taxEntry.findFirst({ where: { tenantId, sourceId: invoice.id } });
      await reportNote(ctx, {
        id,
        number: formatted,
        type,
        date: input.date,
        gstRegistrationId: note.gstRegistrationId,
        partyId,
        treatment: then?.partyTreatment ?? invoice.party.gstTreatment,
        rules: note.rules,
        seller: invoice.seller as unknown as PrintAddress,
        billTo: invoice.billTo as unknown as PrintAddress,
        placeOfSupply: invoice.placeOfSupply,
        interState: invoice.interState,
        total,
        lines: rows.map((line) => ({
          itemId: line.sold.itemId,
          description: line.sold.description,
          hsnCode: line.sold.hsnCode,
          unitId: line.sold.unitId,
          unitQuantity: line.given.quantity,
          quantity: line.quantity,
          rate: {
            treatment: (line.sold.treatment ?? 'taxable') as TaxTreatment,
            gstRate: plain(line.sold.gstRate),
            cessRate: plain(line.sold.cessRate),
          },
          amount: line.amount,
          tax: line.tax,
        })),
      });
    }
    return { id, number: formatted };
  },
});

/** The note as the GST return and the invoice portal see it. */
export interface NoteReport {
  id: string;
  number: string;
  type: 'credit_note' | 'debit_note';
  date: string;
  gstRegistrationId: string | null;
  partyId: string;
  /** The GST type of the buyer. */
  treatment: string;
  rules: TaxRules;
  seller: PrintAddress;
  billTo: PrintAddress;
  placeOfSupply: string;
  interState: boolean;
  total: Money;
  lines: {
    itemId: string;
    description: string;
    hsnCode: string | null;
    unitId: string;
    unitQuantity: string | null;
    quantity: string | null;
    rate: TaxRate;
    amount: Money;
    tax: TaxParts;
  }[];
}
export async function reportNote(ctx: Ctx, note: NoteReport): Promise<void> {
  const { id, number, type, date, gstRegistrationId, treatment, billTo, placeOfSupply, interState } = note;
  const own = await unitCodes(ctx, note.lines.map((line) => line.itemId));
  await recordOutput(ctx, {
    type,
    id,
    date,
    gstRegistrationId,
    party: { id: note.partyId, name: billTo.name, gstin: billTo.gstin, treatment },
    placeOfSupply,
    interState,
    total: note.total,
    lines: note.lines.map((line) => ({
      hsnCode: line.hsnCode,
      unitCode: own.get(line.itemId) ?? '',
      quantity: line.quantity ?? '0',
      rate: line.rate,
      taxable: line.amount,
      tax: line.tax,
    })),
  });
  if (!(await getSalesSetting(ctx)).eInvoice || !note.rules.eInvoiceFor.some((t) => t === treatment)) return;
  const units = new Map(
    (await ctx.tx.unit.findMany({ where: { tenantId: ctx.tenantId, id: { in: note.lines.map((line) => line.unitId) } } })).map((unit) => [unit.id, unit.code]),
  );
  await queueEDocument(ctx, {
    kind: 'e_invoice',
    sourceType: 'sales_note',
    sourceId: id,
    payload: {
      documentKind: type,
      number,
      date,
      seller: note.seller,
      buyer: billTo,
      shipTo: null,
      placeOfSupply,
      total: note.total.toString(),
      lines: note.lines.map((line) => ({
        name: line.description,
        hsn: line.hsnCode,
        quantity: line.unitQuantity ?? '0',
        unit: units.get(line.unitId) ?? '',
        taxable: line.amount.toString(),
        gstRate: line.rate.gstRate,
        ...partsText(line.tax),
      })),
    },
  });
}

export const listNotes = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT n.id, n.party_id, n.note_date AS date, p.name, coalesce(i.formatted, n.old_invoice_number) AS reference,
        CASE n.kind WHEN 'credit' THEN -n.total ELSE n.total END AS total, CASE WHEN n.is_cancelled THEN 'cancelled' ELSE 'posted' END AS state
      FROM sales_note n JOIN party p ON p.tenant_id = n.tenant_id AND p.id = n.party_id
      LEFT JOIN document_number i ON i.tenant_id = n.tenant_id AND i.document_id = n.invoice_id
      WHERE n.tenant_id = ${ctx.tenantId}::uuid`,
  );

export async function getNote(ctx: Ctx, id: string): Promise<SalesNote> {
  const { tx, tenantId } = ctx;
  const row = await tx.salesNote.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { party: true, invoice: true, salesNoteLine_note: { include: { unit: true, invoiceLine: true }, orderBy: { lineNo: 'asc' } } },
  });
  if (!row) throw notFound();
  const invoice = row.invoiceId ? await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.invoiceId } }) : null;
  const soldOn = row.invoice?.invoiceDate ?? row.oldInvoiceDate;
  return {
    ...(await headOf(ctx, row)),
    kind: row.kind as SalesNote['kind'],
    reason: row.reason as SalesNote['reason'],
    withGst: row.withGst,
    date: fromDate(row.noteDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : 'posted',
    partyId: row.partyId,
    party: row.party.name,
    invoiceId: row.invoiceId,
    invoice: invoice?.formatted ?? row.oldInvoiceNumber,
    invoiceDate: soldOn && fromDate(soldOn),
    goodsTotal: row.goodsTotal.toFixed(2),
    cgst: row.cgst.toFixed(2),
    sgst: row.sgst.toFixed(2),
    igst: row.igst.toFixed(2),
    cess: row.cess.toFixed(2),
    roundOff: row.roundOff.toFixed(2),
    total: row.total.toFixed(2),
    phone: row.party.phone,
    lines: row.salesNoteLine_note.map((line) => ({
      id: line.id,
      item: line.invoiceLine?.description ?? line.description ?? '',
      hsnCode: line.invoiceLine ? line.invoiceLine.hsnCode : line.hsnCode,
      unit: line.unit?.code ?? null,
      quantity: line.unitQuantity ? plain(line.unitQuantity) : null,
      restock: line.restock,
      amount: line.amount.toFixed(2),
      gstRate: plain(line.invoiceLine?.gstRate ?? line.gstRate ?? decimal('0')),
      cessRate: plain(line.invoiceLine?.cessRate ?? line.cessRate ?? decimal('0')),
      cgst: line.cgst.toFixed(2),
      sgst: line.sgst.toFixed(2),
      igst: line.igst.toFixed(2),
      cess: line.cess.toFixed(2),
    })),
  };
}
