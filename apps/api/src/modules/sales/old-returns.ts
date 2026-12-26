import {
  financialYearOf,
  isOtherState,
  lineAmount,
  Money,
  NO_TAX,
  type OldReturnInput,
  placeOfSupply,
  sumOfTax,
  type TaxRate,
  type TaxRules,
  type TaxTreatment,
  taxOn,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, invalid, toDate } from '../../kernel/context.ts';
import { AppError } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { openingStatus, type PostLine, postJournalIfAny } from '../accounting/index.ts';
import { batchFor, type Move, planStock } from '../inventory/index.ts';
import { ownAddress, partyAddress, readItemLines, readParty, readWarehouse, registrationOf } from '../masters/index.ts';
import { rulesOn, sellerOn } from '../tax/index.ts';
import { partsText, sumParts } from './invoices.ts';
import { reportNote } from './notes.ts';
import { getSalesSetting } from './terms.ts';

/**
 * Goods that come back although no invoice for them is in the app: sold before the company moved in, or
 * nobody knows when. Always a credit note, for money that the customer may use or get back.
 * See docs/adr/0036-credits-returns-and-self-invoices.md.
 */

const NONE: TaxRate = { treatment: 'exempt', gstRate: '0', cessRate: '0' };

/** What was printed on the old invoice, as far as this item can have been taxed at all. */
async function oldRates({ tx, tenantId }: Ctx, input: OldReturnInput): Promise<TaxRate[]> {
  const known = await tx.itemTaxRate.findMany({
    where: { tenantId, itemId: { in: input.lines.map((line) => line.itemId) } },
    orderBy: { effectiveFrom: 'asc' },
  });
  return input.lines.map(({ itemId, gstRate, cessRate }, index) => {
    if (Number(gstRate) > 0) return { treatment: 'taxable', gstRate, cessRate };
    const treatment = known.findLast((row) => row.itemId === itemId)?.treatment as TaxTreatment | undefined;
    if (treatment === undefined || treatment === 'taxable') throw invalid(`lines.${index}.gstRate`, 'The rate on the old invoice');
    return { ...NONE, treatment };
  });
}

async function readOldReturn(ctx: Ctx, input: OldReturnInput) {
  const { tx, tenantId } = ctx;
  const party = await readParty(ctx, input.partyId, 'customer');
  await readWarehouse(ctx, input.warehouseId);
  const gstRegistrationId = await registrationOf(ctx, [input.warehouseId]);
  const { company, rules: rulesNow } = await sellerOn(ctx, input.date, gstRegistrationId);
  const { oldInvoiceNumber, oldInvoiceDate } = input;
  if (oldInvoiceNumber) {
    const here = await tx.documentNumber.findFirst({
      where: { tenantId, documentType: 'sales_invoice', formatted: { equals: oldInvoiceNumber, mode: 'insensitive' } },
    });
    if (here) throw new AppError('invoice_is_here', 'This invoice is in the app. Make the return from it.', [{ path: 'oldInvoiceNumber', message: here.formatted }]);
  }
  let tax: { rules: TaxRules; rates: TaxRate[]; place: string; interState: boolean } | null = null;
  const seller = await ownAddress(ctx, gstRegistrationId);
  const billTo = await partyAddress(ctx, party.id);
  if (input.withGst && oldInvoiceDate) {
    if (!rulesNow) throw invalid('withGst', 'This company sells without GST');
    // Every invoice since then is in the app, so the number is wrong or it was never sold with GST.
    const { booksFrom } = await openingStatus(ctx);
    if (oldInvoiceDate >= booksFrom) throw new AppError('invoice_not_found', 'Invoices since then are in the app. Look for it there.', [{ path: 'oldInvoiceDate', message: booksFrom }]);
    // The rules of that day, or for a day before any that we have, how GST is split today.
    const rules = (await rulesOn(ctx, oldInvoiceDate)) ?? rulesNow;
    if (rulesNow.creditNoteUntil) {
      const last = `${financialYearOf(oldInvoiceDate) + 1}-${rulesNow.creditNoteUntil}`;
      if (input.date > last) throw new AppError('too_late_for_gst', 'Too late to change the GST of this invoice', [{ path: 'date', message: last }]);
    }
    const treatment = party.gstTreatment as TaxRules['alwaysOtherState'][number];
    const own = company.stateCode ?? '';
    const place = input.placeOfSupply ?? placeOfSupply(rules, { treatment, seller: own, billTo: billTo.stateCode, shipTo: null, sentToAnother: false });
    if (!place) throw invalid('placeOfSupply', 'Choose the state on the old invoice');
    tax = { rules, rates: await oldRates(ctx, input), place, interState: isOtherState(rules, { treatment, seller: own, place }) };
  }
  const read = await readItemLines(ctx, input.lines);
  const lines = read.map((line, i) => {
    const given = input.lines[i];
    if (!given) throw new Error('Lines do not match');
    const amount = lineAmount(given.quantity, given.price);
    const rate = tax?.rates[i] ?? null;
    return {
      ...line,
      given,
      amount,
      rate,
      restock: given.restock && line.item.kind === 'stocked',
      tax: tax && rate ? taxOn(tax.rules, amount, rate, tax.interState) : (NO_TAX),
    };
  });
  const goodsTotal = Money.sum(lines.map((line) => line.amount));
  if (goodsTotal.isZero()) throw new AppError('nothing_to_post', 'There is nothing to credit');
  const parts = sumParts(lines.map((line) => line.tax));
  const exact = goodsTotal.plus(sumOfTax(parts));
  const total = (await getSalesSetting(ctx)).roundTotal ? exact.toNearestRupee() : exact;
  return { party, gstRegistrationId, seller, billTo, tax, lines, goodsTotal, parts, roundOff: total.minus(exact), total };
}

export const oldReturnCommand = defineCommand<OldReturnInput>({
  type: 'old_return',
  postPermission: () => 'credit_notes.post',
  approvePermission: () => 'credit_notes.approve',
  triggers: async (input, ctx) => [{ trigger: 'return_without_invoice', amount: (await readOldReturn(ctx, input)).total.toString() }],
  summary: async (input, ctx) => {
    const { total, party } = await readOldReturn(ctx, input);
    return { amount: total.toString(), date: input.date, name: party.name, text: input.oldInvoiceNumber ?? input.notes };
  },
  post: async (input, ctx) => {
    const { tx, tenantId, actor } = ctx;
    const note = await readOldReturn(ctx, input);
    const { party, total, tax, gstRegistrationId } = note;
    const id = uuidv7();
    const rows = note.lines.map((line) => ({ ...line, id: uuidv7() }));
    const back = rows.filter((line) => line.restock);
    const moves: Move[] = [];
    for (const line of back) {
      const place = { itemId: line.item.id, warehouseId: input.warehouseId, lineId: line.id, quantity: line.quantity };
      const batchId = await batchFor(ctx, line.item, line.given.batch, `lines.${rows.indexOf(line)}`);
      moves.push(
        line.given.cost === null
          ? { ...place, batchId, kind: 'in_average' }
          : { ...place, batchId, kind: 'in', value: lineAmount(line.given.quantity, line.given.cost) },
      );
    }
    const plan = await planStock(ctx, moves);
    const costOf = new Map(back.map((line, i) => [line.id, plan.values[i] ?? Money.ZERO]));
    for (const line of back) {
      // An item that never came in has no cost yet, and stock worth nothing would show a false profit later.
      if (line.given.cost === null && costOf.get(line.id)?.isZero()) throw invalid(`lines.${rows.indexOf(line)}.cost`, 'What is one worth?');
    }
    await tx.salesNote.create({
      data: {
        id,
        tenantId,
        kind: 'credit',
        reason: 'return',
        withGst: tax !== null,
        partyId: party.id,
        warehouseId: input.warehouseId,
        noteDate: toDate(input.date),
        notes: input.notes,
        goodsTotal: note.goodsTotal.toString(),
        ...partsText(note.parts),
        roundOff: note.roundOff.toString(),
        total: total.toString(),
        gstRegistrationId,
        oldInvoiceNumber: input.oldInvoiceNumber,
        oldInvoiceDate: input.oldInvoiceDate ? toDate(input.oldInvoiceDate) : null,
        ruleSet: tax?.rules.code ?? null,
        seller: { ...note.seller },
        billTo: { ...note.billTo },
        placeOfSupply: tax?.place ?? null,
        interState: tax?.interState ?? null,
        createdBy: actor.userId,
      },
    });
    await tx.salesNoteLine.createMany({
      data: rows.map((line, i) => ({
        id: line.id,
        tenantId,
        noteId: id,
        lineNo: i + 1,
        itemId: line.item.id,
        unitId: line.unitId,
        unitQuantity: line.unitQuantity,
        quantity: line.quantity,
        restock: line.restock,
        amount: line.amount.toString(),
        ...partsText(line.tax),
        // What damaged goods once cost is not known, and was booked when they were sold.
        cost: (costOf.get(line.id) ?? Money.ZERO).toString(),
        description: line.item.name,
        hsnCode: line.item.hsnCode,
        price: line.given.price,
        treatment: line.rate?.treatment ?? null,
        gstRate: line.rate?.gstRate ?? '0',
        cessRate: line.rate?.cessRate ?? '0',
      })),
    });
    const lines: PostLine[] = [
      { account: 'sales_returns', debit: note.goodsTotal },
      ...(['cgst', 'sgst', 'igst', 'cess'] as const).map((part): PostLine => ({ account: `output_${part}`, debit: note.parts[part] })),
      { account: 'round_off', debit: note.roundOff },
      ...plan.lines,
      { account: 'cost_of_goods_sold', credit: Money.sum([...costOf.values()]) },
      { account: 'customer_advances', partyId: party.id, credit: total },
    ];
    const journalId = await postJournalIfAny(ctx, {
      date: input.date,
      source: { type: 'credit_note', id },
      narration: input.notes,
      gstRegistrationId,
      lines,
      openItems: [{ partyId: party.id, side: 'customer_advance', reference: input.oldInvoiceNumber, date: input.date, dueDate: input.date, amount: total }],
      settlements: [],
    });
    await plan.save({ type: 'credit_note', id }, input.date, journalId);
    const { formatted } = await issueNumber(tx, tenantId, { type: 'credit_note', id, date: input.date, gstRegistrationId });
    if (tax) {
      await reportNote(ctx, {
        id,
        number: formatted,
        type: 'credit_note',
        date: input.date,
        gstRegistrationId,
        partyId: party.id,
        treatment: party.gstTreatment,
        rules: tax.rules,
        seller: note.seller,
        billTo: note.billTo,
        placeOfSupply: tax.place,
        interState: tax.interState,
        total,
        lines: rows.map((line) => ({
          itemId: line.item.id,
          description: line.item.name,
          hsnCode: line.item.hsnCode,
          unitId: line.unitId,
          unitQuantity: line.unitQuantity,
          quantity: line.quantity,
          rate: line.rate ?? NONE,
          amount: line.amount,
          tax: line.tax,
        })),
      });
    }
    return { id, number: formatted };
  },
});
