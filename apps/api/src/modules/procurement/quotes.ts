import { decimal, lineAmount, Money, type PurchaseOrderInput, type RfqQuote, todayInIndia } from '@erp/shared';
import { type Ctx, fromDate, invalid } from '../../kernel/context.ts';
import { lockDocument, plain } from '../../kernel/documents.ts';
import { AppError } from '../../kernel/errors.ts';
import { getCompanyDetails } from '../masters/index.ts';

/**
 * Suppliers' quotes, priced so that they can be compared. A company that claims GST back compares
 * without it; anyone else pays it, so it counts.
 */

const percentOf = (amount: Money, rate: string) => Money.round(decimal(amount.toString()).times(rate).dividedBy(100));

export async function quotesOf({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, rfqId: string): Promise<Map<string, RfqQuote>> {
  const asked = await tx.rfqLine.findMany({ where: { tenantId, rfqId }, orderBy: { lineNo: 'asc' } });
  const rows = await tx.supplierQuote.findMany({
    where: { tenantId, rfqId, isCancelled: false },
    include: { supplierQuoteLine_quote: true },
  });
  const claimsGst = (await getCompanyDetails(tx, tenantId)).gstScheme === 'regular';
  const today = todayInIndia();
  /** What one unit of a line costs, for comparing. */
  const unitCost = (line: { price: { toFixed: () => string }; discount: { toFixed: () => string }; gstRate: { toFixed: () => string } }) => {
    const net = decimal(plain(line.price)).times(decimal('100').minus(plain(line.discount))).dividedBy(100);
    return claimsGst ? net : net.times(decimal('100').plus(plain(line.gstRate))).dividedBy(100);
  };
  const cheapest = new Map<string, ReturnType<typeof decimal>>();
  for (const line of rows.flatMap((row) => row.supplierQuoteLine_quote)) {
    const best = cheapest.get(line.rfqLineId);
    if (!best || unitCost(line).lessThan(best)) cheapest.set(line.rfqLineId, unitCost(line));
  }
  const quotes = rows.map((row) => {
    const byAsked = new Map(row.supplierQuoteLine_quote.map((line) => [line.rfqLineId, line]));
    const lines = asked.flatMap((line) => {
      const quoted = byAsked.get(line.id);
      if (!quoted) return [];
      const amount = lineAmount(plain(line.unitQuantity), plain(quoted.price), plain(quoted.discount));
      return [{ quoted, amount, gst: percentOf(amount, plain(quoted.gstRate)) }];
    });
    const goods = Money.sum(lines.map((line) => line.amount));
    const gst = Money.sum(lines.map((line) => line.gst));
    const freight = Money.of(row.freight.toFixed(2));
    const quote: RfqQuote = {
      id: row.id,
      date: fromDate(row.quoteDate),
      reference: row.reference,
      validUntil: row.validUntil ? fromDate(row.validUntil) : null,
      expired: row.validUntil !== null && fromDate(row.validUntil) < today,
      bySupplier: row.bySupplier,
      deliveryDays: row.deliveryDays,
      paymentTerms: row.paymentTerms,
      notes: row.notes,
      freight: freight.toString(),
      goods: goods.toString(),
      gst: gst.toString(),
      total: Money.sum([goods, gst, freight]).toString(),
      cost: Money.sum(claimsGst ? [goods, freight] : [goods, freight, gst]).toString(),
      complete: lines.length === asked.length,
      lowest: false,
      lines: lines.map(({ quoted, amount }) => ({
        rfqLineId: quoted.rfqLineId,
        price: plain(quoted.price),
        discount: plain(quoted.discount),
        gstRate: plain(quoted.gstRate),
        amount: amount.toString(),
        lowest: unitCost(quoted).equals(cheapest.get(quoted.rfqLineId) ?? '0'),
      })),
    };
    return [row.partyId, quote] as const;
  });
  // Only quotes for everything that was asked, and still open, can be the cheapest.
  const open = quotes.map(([, quote]) => quote).filter((quote) => quote.complete && !quote.expired);
  for (const quote of open) quote.lowest = open.every((other) => !decimal(other.cost).lessThan(quote.cost));
  return new Map(quotes);
}

/** The order made from a quote of this request, if there is one that still counts. */
export async function orderOfRfq({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, rfqId: string) {
  return tx.purchaseOrder.findFirst({ where: { tenantId, isCancelled: false, supplierQuote: { rfqId } } });
}

/**
 * An order that names a quote must be that quote: same supplier, goods and prices. Checked when the
 * order is posted, which may be after an approval.
 */
export async function assertQuoteKept(ctx: Ctx, input: PurchaseOrderInput & { supplierQuoteId: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  const found = await tx.supplierQuote.findFirst({ where: { tenantId, id: input.supplierQuoteId } });
  if (!found) throw invalid('supplierQuoteId', 'Choose a quote');
  await lockDocument(ctx, 'rfq', found.rfqId);
  if (await orderOfRfq(ctx, found.rfqId)) throw new AppError('nothing_to_post', 'This request is already ordered');
  const quotes = await quotesOf(ctx, found.rfqId);
  const quote = quotes.get(found.partyId);
  // A newer answer of the supplier replaces the one that was chosen.
  if (quote?.id !== input.supplierQuoteId || found.partyId !== input.partyId) throw invalid('supplierQuoteId', 'Choose a quote');
  if (quote.validUntil && quote.validUntil < input.date) throw new AppError('quote_expired', 'This quote is no longer valid');
  const asked = new Map((await tx.rfqLine.findMany({ where: { tenantId, rfqId: found.rfqId } })).map((line) => [line.id, line]));
  const left = quote.lines.map((line) => ({ line, asked: asked.get(line.rfqLineId) }));
  for (const given of input.lines) {
    const at = left.findIndex(
      ({ line, asked: was }) =>
        was?.itemId === given.itemId && was.unitId === given.unitId && decimal(plain(was.unitQuantity)).equals(given.quantity) &&
        decimal(line.price).equals(given.price) && decimal(line.discount).equals(given.discount),
    );
    if (at < 0) throw invalid('lines', 'Not as quoted');
    left.splice(at, 1);
  }
  if (left.length > 0) throw invalid('lines', 'Not as quoted');
  const dearer = [...quotes.values()].some(
    (other) => other.id !== quote.id && other.complete && !other.expired && (!quote.complete || decimal(other.cost).lessThan(quote.cost)),
  );
  if (dearer && !input.choiceReason) throw invalid('reason', 'Say why this is not the cheapest');
}
