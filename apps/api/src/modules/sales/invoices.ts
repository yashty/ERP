import {
  decimal,
  type DocumentQuery,
  GST_PARTS,
  type GstAmounts,
  type InvoiceInput,
  type InvoicePreview,
  isOtherState,
  lineAmount,
  Money,
  needsBuyerAddress,
  NO_TAX,
  placeOfSupply,
  type PrintAddress,
  type SalesInvoice,
  type StateCode,
  type TaxParts,
  type TaxRate,
  type TaxRules,
  type TaxTreatment,
  taxOn,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import type { Prisma } from '../../kernel/db.ts';
import { headOf, inLineUnit, listDocuments, lockDocument, money, plain, shareOf, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { outstanding, type PostLine, postJournalIfAny } from '../accounting/index.ts';
import { chooseBatches, planStock, undoPosted } from '../inventory/index.ts';
import { addressLines, buyerAddress, type ItemLine, readItemLines, readParty, readWarehouse, registrationOf, salePrices, salespersonFor, schemesFor, sellerAddress } from '../masters/index.ts';
import { assertNoEDocument, cancelOutput, type EDocumentPayload, queueEDocument, ratesOn, recordOutput, sellerOn } from '../tax/index.ts';
import { batchesOf, checkOrdered, invoicedOfDeliveries } from './orders.ts';
import { releasePicks } from './picking.ts';
import { creditedOf } from './credited.ts';
import { assertHsn, creditProblems, getSalesSetting } from './terms.ts';

type Decimal = ReturnType<typeof decimal>;
type Party = Awaited<ReturnType<typeof readParty>>;

export const partsText = (tax: TaxParts) =>
  Object.fromEntries(GST_PARTS.map((part) => [part, tax[part].toString()])) as GstAmounts;
export const sumParts = (all: readonly TaxParts[]) =>
  Object.fromEntries(GST_PARTS.map((part) => [part, Money.sum(all.map((tax) => tax[part]))])) as TaxParts;

interface ReadLine {
  line: ItemLine;
  amount: Money;
  charge: Money;
  rate: TaxRate | null;
  tax: TaxParts;
  /** For goods that left earlier: their part of the cost. */
  deliveredCost: Money | null;
}
export interface ReadInvoice {
  party: Party;
  /** The GSTIN that sells. Empty: the main one. */
  gstRegistrationId: string | null;
  seller: PrintAddress;
  billTo: PrintAddress;
  shipTo: PrintAddress | null;
  rules: TaxRules | null;
  place: string | null;
  otherState: boolean;
  lines: ReadLine[];
  goodsTotal: Money;
  charges: Money;
  tax: TaxParts;
  roundOff: Money;
  total: Money;
  /** Value of lines that were delivered before, already counted in what the customer owes. */
  delivered: Money;
}

/** Checks the invoice and works out every amount. Writes nothing. */
async function readInvoice(ctx: Ctx, input: InvoiceInput): Promise<ReadInvoice> {
  const { tx, tenantId } = ctx;
  const party = await readParty(ctx, input.partyId, 'customer');
  await readWarehouse(ctx, input.warehouseId);
  const deliveries = await tx.delivery.findMany({
    where: { tenantId, deliveryLine_delivery: { some: { id: { in: input.lines.flatMap((line) => line.deliveryLineId ?? []) } } } },
    select: { warehouseId: true },
  });
  // The GSTIN of the warehouse sells. One invoice cannot be from two.
  const gstRegistrationId = await registrationOf(ctx, [input.warehouseId, ...deliveries.map((row) => row.warehouseId)]);
  const { company, rules } = await sellerOn(ctx, input.date, gstRegistrationId);
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const addresses = await tx.partyAddress.findMany({ where: { tenantId, partyId: party.id }, orderBy: { position: 'asc' } });
  const billTo = buyerAddress(party, addresses[0]);
  const target = input.shipTo === null ? null : addresses.find((a) => a.position === input.shipTo);
  if (target === undefined) throw invalid('shipTo', 'Choose an address of this customer');
  const shipTo: PrintAddress | null = target && {
    name: input.sentToAnother ? target.label : party.name,
    gstin: null,
    lines: addressLines(target),
    stateCode: target.stateCode as StateCode | null,
    phone: null,
  };

  const lines = await readItemLines(ctx, input.lines);
  await checkOrdered(ctx, input, lines.map((line, i) => ({ line, free: input.lines[i]?.free ?? false, orderLineId: input.lines[i]?.orderLineId ?? null })));
  const costs = await readDelivered(ctx, input, lines);
  if (rules) await assertHsn(ctx, lines.map((line) => line.item));

  if (rules && !rules.freeGoodsWithSale && input.lines.some((line) => line.free)) {
    throw new AppError('free_goods_unconfirmed', 'The GST rules in use do not say how free goods are taxed');
  }
  const amounts = input.lines.map((line) => lineAmount(line.quantity, line.price, line.discount));
  const goodsTotal = Money.sum(amounts);
  const charges = Money.of(input.charges);
  if (!charges.isZero()) {
    if (goodsTotal.isZero()) throw invalid('charges', 'There is nothing to add this to');
    if (rules && !rules.chargesTaxedWithGoods) throw invalid('charges', 'Add freight as an item with its own GST rate');
  }
  const shares = charges.isZero() ? amounts.map(() => Money.ZERO) : charges.allocate(amounts.map(String));

  let place: string | null = null;
  let otherState = false;
  let rates = new Map<string, TaxRate>();
  if (rules) {
    const seller = company.stateCode ?? '';
    const treatment = party.gstTreatment as TaxRules['alwaysOtherState'][number];
    place = placeOfSupply(rules, {
      treatment,
      seller,
      billTo: billTo.stateCode,
      shipTo: shipTo?.stateCode ?? null,
      sentToAnother: input.sentToAnother,
    });
    if (!place) throw new AppError('validation_failed', 'The state of the customer is missing', [{ path: 'partyId', message: 'Add the state to the address of this customer' }]);
    otherState = isOtherState(rules, { treatment, seller, place });
    rates = await ratesOn(ctx, rules, lines.map((line) => line.item), input.date);
  }
  const read = lines.map((line, i): ReadLine => {
    const amount = amounts[i] ?? Money.ZERO;
    const charge = shares[i] ?? Money.ZERO;
    const rate = rates.get(line.item.id) ?? null;
    return {
      line,
      amount,
      charge,
      rate,
      tax: rules && rate ? taxOn(rules, amount.plus(charge), rate, otherState) : NO_TAX,
      deliveredCost: costs[i] ?? null,
    };
  });
  const taxable = Money.sum(read.filter((line) => line.rate?.treatment === 'taxable').map((line) => line.amount.plus(line.charge)));
  const known = (address: PrintAddress) => address.lines.length > 0 && address.stateCode !== null;
  if (rules && needsBuyerAddress(rules, { treatment: party.gstTreatment, taxable }) && !(known(billTo) && (!shipTo || known(shipTo)))) {
    throw new AppError('buyer_address_missing', 'An invoice of this size needs the address and state of the customer');
  }
  const tax = sumParts(read.map((line) => line.tax));
  const exact = Money.sum([goodsTotal, charges, ...GST_PARTS.map((part) => tax[part])]);
  const total = (await getSalesSetting(ctx)).roundTotal ? exact.toNearestRupee() : exact;
  return {
    party,
    gstRegistrationId,
    seller: sellerAddress(company, tenant.name),
    billTo,
    shipTo,
    rules,
    place,
    otherState,
    lines: read,
    goodsTotal,
    charges,
    tax,
    roundOff: total.minus(exact),
    total,
    delivered: Money.sum(read.filter((line) => line.deliveredCost).map((line) => line.amount)),
  };
}

/** For lines that bill delivered goods: the cost those goods left with. */
async function readDelivered(ctx: Ctx, input: InvoiceInput, lines: readonly ItemLine[]): Promise<(Money | null)[]> {
  const { tx, tenantId } = ctx;
  const ids = input.lines.flatMap((line) => line.deliveryLineId ?? []);
  if (ids.length === 0) return lines.map(() => null);
  if (new Set(ids).size !== ids.length) throw invalid('lines', 'A delivered line is there twice');
  const found = await tx.deliveryLine.findMany({ where: { tenantId, id: { in: ids } }, select: { deliveryId: true } });
  // In a fixed order, so two people billing the same deliveries cannot block each other for ever.
  for (const id of [...new Set(found.map((line) => line.deliveryId))].sort()) await lockDocument(ctx, 'delivery', id);
  const rows = await tx.deliveryLine.findMany({
    where: { tenantId, id: { in: ids }, delivery: { partyId: input.partyId } },
    include: { item: true, delivery: true },
  });
  const used = await invoicedOfDeliveries(ctx, ids);
  return input.lines.map((given, index) => {
    if (!given.deliveryLineId) return null;
    const row = rows.find((r) => r.id === given.deliveryLineId);
    const line = lines[index];
    const taken = used.get(given.deliveryLineId);
    if (!row || !line || !taken || row.itemId !== line.item.id || row.isFree !== given.free) {
      throw invalid(`lines.${index}.deliveryLineId`, 'Choose delivered goods of this customer');
    }
    if (given.orderLineId) throw invalid(`lines.${index}.orderLineId`, 'The delivery already counts for the order');
    if (fromDate(row.delivery.deliveryDate) > input.date) throw invalid('date', 'Before the goods were delivered');
    const whole: { quantity: Decimal; value: Money } = { quantity: decimal(plain(row.quantity)), value: money(row.cost) };
    const left = whole.quantity.minus(taken.quantity);
    if (left.lessThan(line.quantity)) {
      throw new AppError('quantity_left', 'More than delivered', [{ path: row.item.name, message: inLineUnit(left, row) }]);
    }
    return shareOf(whole, taken, decimal(line.quantity));
  });
}

/**
 * The largest cut from the usual price, in percent. What a running scheme gives is not a cut. Goods given
 * free beyond that are a cut of 100%.
 */
async function discountOf(ctx: Ctx, input: InvoiceInput, lines: readonly ReadLine[]): Promise<string> {
  const usual = await salePrices(ctx, input.partyId, input.lines.map((line) => line.itemId));
  const order = input.orderId ? await ctx.tx.salesOrder.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id: input.orderId } } }) : null;
  const ownUnits = (free: boolean) =>
    lines.flatMap(({ line }, i) => (input.lines[i]?.free === free ? [{ itemId: line.item.id, quantity: line.quantity }] : []));
  // What was offered when the customer ordered still holds.
  const offered = await schemesFor(ctx, input.partyId, order ? fromDate(order.orderDate) : input.date, ownUnits(false));
  const given = new Map<string, Decimal>();
  for (const { itemId, quantity } of ownUnits(true)) given.set(itemId, (given.get(itemId) ?? decimal('0')).plus(quantity));
  for (const [itemId, quantity] of given) {
    if (quantity.greaterThan(offered.free.find((f) => f.itemId === itemId)?.quantity ?? '0')) return '100.00';
  }
  const cuts = input.lines.filter((line) => !line.free).map((given) => {
    const line = lines.find((l) => l.line.item.id === given.itemId && l.line.unitId === given.unitId);
    const scheme = offered.discounts.find((d) => d.itemId === given.itemId)?.discount ?? '0';
    const list = decimal(usual.get(given.itemId) ?? '0').times(line?.line.factor ?? '1').times(decimal('100').minus(scheme)).dividedBy(100);
    if (list.isZero()) return decimal(given.discount);
    const asked = decimal(given.price).times(decimal('100').minus(given.discount)).dividedBy(100);
    return list.minus(asked).dividedBy(list).times(100);
  });
  const most = cuts.reduce((a, b) => (b.greaterThan(a) ? b : a), decimal('0'));
  return Money.round(most).toString();
}

/**
 * The items on lines that sell for less than the goods cost: what they left with if they were delivered
 * before, else the average of today. Free goods are a decision of their own.
 */
async function belowCost(ctx: Ctx, input: InvoiceInput, lines: readonly ReadLine[]): Promise<string[]> {
  if (!ctx.permissions.has('costs.view')) return [];
  const rows = await ctx.tx.itemCost.findMany({
    where: { tenantId: ctx.tenantId, itemId: { in: lines.map(({ line }) => line.item.id) } },
  });
  const rates = new Map(
    rows.map((row) => [
      row.itemId,
      row.quantity.isPositive() && !row.quantity.isZero() ? decimal(row.value.toFixed()).dividedBy(row.quantity.toFixed()) : decimal(row.lastRate.toFixed()),
    ]),
  );
  const low = lines.filter((read, i) => {
    if (input.lines[i]?.free || read.line.item.kind !== 'stocked') return false;
    const cost = read.deliveredCost ?? Money.round((rates.get(read.line.item.id) ?? decimal('0')).times(read.line.quantity));
    return read.amount.compare(cost) < 0;
  });
  return [...new Set(low.map(({ line }) => line.item.name))];
}

export async function previewInvoice(ctx: Ctx, input: InvoiceInput): Promise<InvoicePreview> {
  const invoice = await readInvoice(ctx, input);
  const problems = await creditProblems(ctx, invoice.party, invoice.total.minus(invoice.delivered), false);
  return {
    placeOfSupply: invoice.place as StateCode | null,
    goodsTotal: invoice.goodsTotal.toString(),
    charges: invoice.charges.toString(),
    ...partsText(invoice.tax),
    roundOff: invoice.roundOff.toString(),
    total: invoice.total.toString(),
    overCredit: problems.overCredit?.toString() ?? null,
    overdueDays: problems.overdueDays,
    belowCost: await belowCost(ctx, input, invoice.lines),
    fictional: invoice.rules?.fictional ?? false,
  };
}

export const invoiceCommand = defineCommand<InvoiceInput>({
  type: 'sales_invoice',
  postPermission: () => 'invoices.post',
  approvePermission: () => 'invoices.approve',
  triggers: async (input, ctx) => {
    const invoice = await readInvoice(ctx, input);
    const { overCredit, overdueDays } = await creditProblems(ctx, invoice.party, invoice.total.minus(invoice.delivered));
    return [
      ...(overCredit || overdueDays !== null ? [{ trigger: 'credit_limit' as const, amount: null }] : []),
      { trigger: 'discount', amount: await discountOf(ctx, input, invoice.lines) },
    ];
  },
  summary: async (input, ctx) => {
    const { total, party } = await readInvoice(ctx, input);
    return { amount: total.toString(), date: input.date, name: party.name, text: input.reference };
  },
  post: async (input, ctx) => {
    const { tx, tenantId, actor } = ctx;
    const invoice = await readInvoice(ctx, input);
    const order = input.orderId ? await tx.salesOrder.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: input.orderId } } }) : null;
    const salespersonId = await salespersonFor(ctx, input.salespersonId, order ? order.salespersonId : invoice.party.salespersonId);
    // Goods that went with a delivery left the packing area then.
    const leaving = invoice.lines.filter(({ line, deliveredCost }) => line.item.kind === 'stocked' && !deliveredCost);
    await releasePicks(ctx, input.lines.flatMap((line) => (line.deliveryLineId ? [] : (line.orderLineId ?? []))), leaving.map(({ line }) => line.item.id));
    const id = uuidv7();
    const ids = invoice.lines.map(() => uuidv7());
    const moves = await chooseBatches(
      ctx,
      invoice.lines.flatMap(({ line, deliveredCost }, i) =>
        line.item.kind !== 'stocked' || deliveredCost
          ? []
          : [
              {
                itemId: line.item.id,
                warehouseId: input.warehouseId,
                trackBatch: line.item.trackBatch,
                batchId: input.lines[i]?.batchId ?? null,
                quantity: line.quantity,
                lineId: ids[i] ?? null,
              },
            ],
      ),
      input.date,
    );
    const plan = await planStock(ctx, moves);
    const costs = invoice.lines.map(
      (line, i) => line.deliveredCost ?? Money.sum(plan.values.filter((_, m) => moves[m]?.lineId === ids[i])).negate(),
    );
    const deliveredCost = Money.sum(invoice.lines.flatMap((line) => line.deliveredCost ?? []));

    await tx.salesInvoice.create({
      data: {
        id,
        tenantId,
        partyId: input.partyId,
        warehouseId: input.warehouseId,
        orderId: input.orderId,
        salespersonId,
        invoiceDate: toDate(input.date),
        dueDate: toDate(input.dueDate),
        reference: input.reference,
        notes: input.notes,
        seller: invoice.seller,
        billTo: invoice.billTo,
        ...(invoice.shipTo ? { shipTo: invoice.shipTo } : {}),
        ruleSet: invoice.rules?.code ?? null,
        placeOfSupply: invoice.place,
        interState: invoice.otherState,
        goodsTotal: invoice.goodsTotal.toString(),
        charges: invoice.charges.toString(),
        ...partsText(invoice.tax),
        roundOff: invoice.roundOff.toString(),
        total: invoice.total.toString(),
        createdBy: actor.userId,
      },
    });
    await tx.salesInvoiceLine.createMany({
      data: invoice.lines.map(({ line, amount, charge, rate, tax }, i): Prisma.SalesInvoiceLineCreateManyInput => {
        const given = input.lines[i];
        if (!given) throw new Error('Line lost');
        return {
          id: ids[i] ?? uuidv7(),
          tenantId,
          invoiceId: id,
          lineNo: i + 1,
          orderLineId: given.orderLineId,
          deliveryLineId: given.deliveryLineId,
          itemId: line.item.id,
          description: line.item.name,
          hsnCode: line.item.hsnCode,
          unitId: line.unitId,
          unitQuantity: line.unitQuantity,
          quantity: line.quantity,
          price: given.price,
          discount: given.discount,
          amount: amount.toString(),
          isFree: given.free,
          charge: charge.toString(),
          treatment: rate?.treatment ?? null,
          gstRate: rate?.gstRate ?? '0',
          cessRate: rate?.cessRate ?? '0',
          ...partsText(tax),
          cost: (costs[i] ?? Money.ZERO).toString(),
        };
      }),
    });
    const partyId = input.partyId;
    const journalId = await postJournalIfAny(ctx, {
      date: input.date,
      source: { type: 'sales_invoice', id },
      narration: input.notes,
      gstRegistrationId: invoice.gstRegistrationId,
      lines: [
        { account: 'receivables', partyId, debit: invoice.total },
        { account: 'sales', credit: invoice.goodsTotal },
        { account: 'freight_recovered', credit: invoice.charges },
        ...GST_PARTS.map((part): PostLine => ({ account: `output_${part}`, credit: invoice.tax[part] })),
        { account: 'round_off', credit: invoice.roundOff },
        ...plan.lines,
        { account: 'goods_delivered', credit: deliveredCost },
        { account: 'cost_of_goods_sold', debit: Money.sum(costs) },
      ],
      openItems: [{ partyId, side: 'receivable', reference: null, date: input.date, dueDate: input.dueDate, amount: invoice.total }],
    });
    await plan.save({ type: 'sales_invoice', id }, input.date, journalId);
    const { formatted } = await issueNumber(tx, tenantId, {
      type: 'sales_invoice',
      id,
      date: input.date,
      gstRegistrationId: invoice.gstRegistrationId,
    });
    if (invoice.rules) await reportInvoice(ctx, { id, number: formatted, input, invoice, rules: invoice.rules });
    return { id, number: formatted };
  },
});

/** Writes the sale down for the GST returns, and queues an e-invoice where one is needed. */
async function reportInvoice(
  ctx: Ctx,
  { id, number, input, invoice, rules }: { id: string; number: string; input: InvoiceInput; invoice: ReadInvoice; rules: TaxRules },
): Promise<void> {
  const { party } = invoice;
  const units = await unitCodes(ctx, invoice.lines.map(({ line }) => line.item.id));
  await recordOutput(ctx, {
    type: 'sales_invoice',
    id,
    date: input.date,
    gstRegistrationId: invoice.gstRegistrationId,
    party: { id: party.id, name: party.name, gstin: party.gstin, treatment: party.gstTreatment },
    placeOfSupply: invoice.place,
    interState: invoice.otherState,
    total: invoice.total,
    lines: invoice.lines.flatMap(({ line, amount, charge, rate, tax }) =>
      rate
        ? [{ hsnCode: line.item.hsnCode, unitCode: units.get(line.item.id) ?? '', quantity: line.quantity, rate, taxable: amount.plus(charge), tax }]
        : [],
    ),
  });
  const setting = await getSalesSetting(ctx);
  if (!setting.eInvoice || !rules.eInvoiceFor.some((t) => t === party.gstTreatment)) return;
  await queueEDocument(ctx, { kind: 'e_invoice', sourceType: 'sales_invoice', sourceId: id, payload: await payloadOf(ctx, id, number) });
}

/** Codes of the items' own units. */
export async function unitCodes({ tx, tenantId }: Ctx, itemIds: string[]): Promise<Map<string, string>> {
  const items = await tx.item.findMany({ where: { tenantId, id: { in: itemIds } }, include: { unit: true } });
  return new Map(items.map((item) => [item.id, item.unit.code]));
}

/** An invoice as the e-invoice and e-way bill portals need it. */
export async function payloadOf({ tx, tenantId }: Ctx, id: string, number: string): Promise<EDocumentPayload> {
  const row = await tx.salesInvoice.findUniqueOrThrow({
    where: { tenantId_id: { tenantId, id } },
    include: { salesInvoiceLine_invoice: { include: { unit: true, item: { select: { kind: true } } }, orderBy: { lineNo: 'asc' } } },
  });
  return {
    documentKind: 'invoice',
    number,
    date: fromDate(row.invoiceDate),
    seller: row.seller,
    buyer: row.billTo,
    shipTo: row.shipTo,
    placeOfSupply: row.placeOfSupply,
    total: row.total.toFixed(2),
    lines: row.salesInvoiceLine_invoice.map((line) => ({
      name: line.description,
      hsn: line.hsnCode,
      quantity: plain(line.unitQuantity),
      unit: line.unit.code,
      free: line.isFree,
      taxable: money(line.amount).plus(money(line.charge)).toString(),
      gstRate: plain(line.gstRate),
      cgst: line.cgst.toFixed(2),
      sgst: line.sgst.toFixed(2),
      igst: line.igst.toFixed(2),
      cess: line.cess.toFixed(2),
    })),
  };
}

export async function cancelInvoice(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'sales_invoice', id);
  const row = await tx.salesInvoice.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id } } });
  const date = fromDate(row.invoiceDate);
  if (input.date < date) throw invalid('date', 'Before the invoice');
  // After the month its GST may be reported already, so only a credit note can correct it.
  if (input.date.slice(0, 7) !== date.slice(0, 7)) throw new AppError('use_credit_note', 'Make a credit note instead');
  if ((await tx.salesNote.count({ where: { tenantId, invoiceId: id, isCancelled: false } })) > 0) {
    throw new AppError('has_later_documents', 'There is a credit or debit note for this invoice');
  }
  await assertNoEDocument(ctx, id);
  await undoPosted(ctx, 'sales_invoice', id, input);
  await cancelOutput(ctx, id);
  await tx.salesInvoice.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

/** What is still to receive for an invoice. */
export async function openItemOf(ctx: Ctx, invoiceId: string) {
  const { tx, tenantId } = ctx;
  const row = await tx.openItem.findFirst({
    where: { tenantId, side: 'receivable', journal: { sourceType: 'sales_invoice', sourceId: invoiceId, reversesId: null } },
  });
  return row ? (await outstanding(ctx, { ids: [row.id] }))[0] : undefined;
}

export const listInvoices = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT i.id, i.party_id, i.invoice_date AS date, p.name, i.reference, i.total,
        CASE WHEN i.is_cancelled THEN 'cancelled' WHEN due.amount IS NULL OR due.settled >= due.amount THEN 'done'
          WHEN due.settled > 0 THEN 'part' ELSE 'open' END AS state
      FROM sales_invoice i JOIN party p ON p.tenant_id = i.tenant_id AND p.id = i.party_id
      LEFT JOIN LATERAL (SELECT o.amount, (SELECT coalesce(sum(s.amount), 0) FROM settlement s
            WHERE s.tenant_id = o.tenant_id AND s.open_item_id = o.id) AS settled
        FROM journal j JOIN open_item o ON o.tenant_id = j.tenant_id AND o.journal_id = j.id AND o.side = 'receivable'
        WHERE j.tenant_id = i.tenant_id AND j.source_type = 'sales_invoice' AND j.source_id = i.id AND j.reverses_id IS NULL
        LIMIT 1) due ON true
      WHERE i.tenant_id = ${ctx.tenantId}::uuid`,
  );

export async function getInvoice(ctx: Ctx, id: string): Promise<SalesInvoice> {
  const { tx, tenantId } = ctx;
  const row = await tx.salesInvoice.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: {
      party: true,
      warehouse: true,
      salesperson: true,
      salesInvoiceLine_invoice: { include: { unit: true, item: { select: { kind: true } } }, orderBy: { lineNo: 'asc' } },
    },
  });
  if (!row) throw notFound();
  const item = row.isCancelled ? undefined : await openItemOf(ctx, id);
  const credited = await creditedOf(ctx, row.salesInvoiceLine_invoice);
  const order = row.orderId ? await tx.documentNumber.findFirst({ where: { tenantId, documentId: row.orderId } }) : null;
  const batch = await batchesOf(ctx, id);
  const cost = Money.sum(row.salesInvoiceLine_invoice.map((line) => money(line.cost)));
  const left = item?.outstanding ?? Money.ZERO;
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.invoiceDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : left.isZero() ? 'done' : item && left.equals(item.amount) ? 'open' : 'part',
    partyId: row.partyId,
    party: row.party.name,
    warehouse: row.warehouse.name,
    warehouseId: row.warehouseId,
    order: order?.formatted ?? null,
    dueDate: fromDate(row.dueDate),
    reference: row.reference,
    seller: row.seller as unknown as PrintAddress,
    billTo: row.billTo as unknown as PrintAddress,
    shipTo: row.shipTo as unknown as PrintAddress | null,
    salesperson: row.salesperson?.name ?? null,
    ruleSet: row.ruleSet,
    placeOfSupply: row.placeOfSupply as StateCode | null,
    goodsTotal: row.goodsTotal.toFixed(2),
    charges: row.charges.toFixed(2),
    cgst: row.cgst.toFixed(2),
    sgst: row.sgst.toFixed(2),
    igst: row.igst.toFixed(2),
    cess: row.cess.toFixed(2),
    roundOff: row.roundOff.toFixed(2),
    total: row.total.toFixed(2),
    outstanding: left.toString(),
    phone: row.party.phone,
    profit: ctx.permissions.has('costs.view') ? money(row.goodsTotal).plus(money(row.charges)).minus(cost).toString() : null,
    lines: row.salesInvoiceLine_invoice.map((line) => {
      const c = credited(line.id);
      return {
        id: line.id,
        itemId: line.itemId,
        item: line.description,
        unitId: line.unitId,
        unit: line.unit.code,
        quantity: plain(line.unitQuantity),
        batch: batch(line.id),
        hsnCode: line.hsnCode,
        stocked: line.item.kind === 'stocked',
        price: plain(line.price),
        discount: plain(line.discount),
        amount: line.amount.toFixed(2),
        free: line.isFree,
        charge: line.charge.toFixed(2),
        treatment: line.treatment as TaxTreatment | null,
        gstRate: plain(line.gstRate),
        cessRate: plain(line.cessRate),
        cgst: line.cgst.toFixed(2),
        sgst: line.sgst.toFixed(2),
        igst: line.igst.toFixed(2),
        cess: line.cess.toFixed(2),
        returnable: inLineUnit(decimal(plain(line.quantity)).minus(c.returned.quantity), line),
        creditable: c.creditable.toString(),
      };
    }),
    sentBy: row.salesInvoiceLine_invoice.some((line) => line.deliveryLineId) ? 'delivery' : 'none',
  };
}

