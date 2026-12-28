import { type PrintAddress, STATE_NAMES, type StateCode } from '@erp/shared';
import { plain } from '../../kernel/documents.ts';
import { notFound } from '../../kernel/errors.ts';
import { type Paper, paperFile, type Sheet, sheetHtml } from '../../kernel/print-sheet.ts';
import { type PrintLanguage, WORDS } from '../../kernel/print-words.ts';
import { onShared, type PaperReader } from '../../kernel/share-links.ts';
import { printDay as day, showAmount as show } from '../../kernel/show.ts';
import { fromDate } from '../../kernel/context.ts';
import { addressLines, ownAddress, partyAddress, registrationOf } from '../masters/index.ts';
import { rulesByCode } from '../tax/index.ts';
import { getReturn } from './bills.ts';
import { getCredit } from './credits.ts';
import { getOrder } from './orders.ts';

/** Papers for suppliers. Prices stay off them for people who may not see costs. */

export type PurchasePaper = 'purchase_order' | 'purchase_return' | 'supplier_credit' | 'self_invoice';
const cancelled = (is: boolean): Sheet['marks'] => (is ? ['cancelled'] : []);
const REASON = { price: 'priceDifference', discount: 'laterDiscount', scheme: 'schemeMoney' } as const;

type Drawn = { sheet: Sheet; number: string | null };

async function orderSheet(ctx: PaperReader, id: string, language: PrintLanguage): Promise<Drawn> {
  const w = WORDS[language];
  const order = await getOrder(ctx, id);
  const warehouse = await ctx.tx.warehouse.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id: order.warehouseId } } });
  const seller = await ownAddress(ctx, await registrationOf(ctx, [order.warehouseId]));
  const priced = order.total !== null;
  return {
    number: order.number,
    sheet: {
      title: 'purchase_order',
      marks: cancelled(order.state === 'cancelled'),
      seller,
      billToLabel: 'supplier',
      billTo: await partyAddress(ctx, order.partyId),
      shipToLabel: 'deliverTo',
      // Goods for a customer go to the customer, not to us.
      shipTo: order.salesOrder
        ? await partyAddress(ctx, (await ctx.tx.salesOrder.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id: order.salesOrder.id } } })).partyId)
        : { name: warehouse.name, gstin: null, lines: addressLines({ ...warehouse, line2: null }), stateCode: warehouse.stateCode as StateCode | null, phone: seller.phone },
      facts: [
        ['number', order.number],
        ['date', day(order.date)],
        ['expected', order.expectedDate && day(order.expectedDate)],
      ],
      columns: ['item', 'quantity', ...(priced ? (['price', 'discount', 'amount'] as const) : [])],
      rows: order.lines.map((line) => [
        line.item,
        `${line.quantity} ${line.unit}`,
        ...(priced ? [show(line.price ?? '0'), line.discount, show(line.amount ?? '0')] : []),
      ]),
      totals: [],
      total: order.total,
      blocks: [
        ['notes', order.notes],
        ['please_note', priced ? `${w.withoutGst}\n${w.orderNote}` : w.orderNote],
      ],
      qr: null,
    },
  };
}

async function returnSheet(ctx: PaperReader, id: string, language: PrintLanguage): Promise<Drawn> {
  const w = WORDS[language];
  const back = await getReturn(ctx, id);
  const row = await ctx.tx.purchaseReturn.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, include: { bill: true } });
  const priced = back.total !== null;
  return {
    number: back.number,
    sheet: {
      title: row.bill ? 'purchase_debit_note' : 'goods_returned',
      marks: cancelled(back.state === 'cancelled'),
      seller: await ownAddress(ctx, await registrationOf(ctx, [row.warehouseId])),
      billToLabel: 'supplier',
      billTo: await partyAddress(ctx, row.partyId),
      facts: [
        ['number', back.number],
        ['date', day(back.date)],
        ['yourBill', row.bill && `${row.bill.supplierNumber} (${day(fromDate(row.bill.billDate))})`],
        ['ourReceipt', row.bill ? null : back.against],
      ],
      columns: ['item', 'batch', 'quantity', ...(priced ? (['amount'] as const) : [])],
      rows: back.lines.map((line) => [line.item, line.batch ?? '', `${line.quantity} ${line.unit}`, ...(priced ? [show(line.amount ?? '0')] : [])]),
      totals: priced
        ? [
            ['goods', row.goodsTotal.toFixed(2)],
            // Under reverse charge the supplier never got this GST, and gives none back.
            ...(row.bill?.reverseCharge
              ? []
              : ([
                  ['cgst', back.cgst],
                  ['sgst', back.sgst],
                  ['igst', back.igst],
                  ['cess', back.cess],
                ] as Sheet['totals'])),
          ]
        : [],
      total: back.total,
      blocks: [
        ['reason', back.notes],
        ['please_note', row.bill && back.state !== 'cancelled' ? w.askCreditNote : null],
      ],
      qr: null,
    },
  };
}

async function creditSheet(ctx: PaperReader, id: string, language: PrintLanguage): Promise<Drawn> {
  const w = WORDS[language];
  const credit = await getCredit(ctx, id);
  const row = await ctx.tx.supplierCredit.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  const what = w[REASON[credit.reason]];
  return {
    number: credit.number,
    sheet: {
      title: 'purchase_debit_note',
      marks: cancelled(credit.state === 'cancelled'),
      seller: await ownAddress(ctx, row.gstRegistrationId),
      billToLabel: 'supplier',
      billTo: await partyAddress(ctx, credit.partyId),
      facts: [
        ['number', credit.number],
        ['date', day(credit.date)],
        ['yourBill', credit.bill && `${credit.bill.supplierNumber} (${day(credit.bill.date)})`],
        ['yourCreditNote', credit.supplierNumber && credit.supplierDate && `${credit.supplierNumber} (${day(credit.supplierDate)})`],
      ],
      columns: ['item', 'amount'],
      rows: credit.lines.length > 0 ? credit.lines.map((line) => [`${line.name} (${what})`, show(line.amount)]) : [[what, show(credit.goodsTotal)]],
      totals: [
        ['goods', credit.goodsTotal],
        ['cgst', credit.cgst],
        ['sgst', credit.sgst],
        ['igst', credit.igst],
        ['cess', credit.cess],
      ],
      total: credit.total,
      blocks: [
        ['notes', credit.notes],
        ['please_note', credit.supplierNumber === null && credit.state !== 'cancelled' ? w.askCreditNote : null],
      ],
      qr: null,
    },
  };
}

/** The particulars of rule 46, with the recipient as the one who makes the invoice. */
async function selfInvoiceSheet(ctx: PaperReader, id: string, language: PrintLanguage): Promise<Drawn> {
  const w = WORDS[language];
  const { tx, tenantId } = ctx;
  const row = await tx.selfInvoice.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { bill: true, selfInvoiceLine_selfInvoice: { orderBy: { lineNo: 'asc' } } },
  });
  if (!row) throw notFound();
  const number = await tx.documentNumber.findFirst({ where: { tenantId, documentId: id } });
  const rules = await rulesByCode(ctx, row.ruleSet);
  const place = row.placeOfSupply as StateCode;
  const total = row.taxable.plus(row.cgst).plus(row.sgst).plus(row.igst).plus(row.cess);
  return {
    number: number?.formatted ?? null,
    sheet: {
      title: 'selfInvoice',
      marks: [...(rules?.fictional ? (['test'] as const) : []), ...cancelled(row.isCancelled)],
      seller: row.recipient as unknown as PrintAddress,
      billToLabel: 'supplier',
      billTo: row.supplier as unknown as PrintAddress,
      facts: [
        ['number', number?.formatted ?? null],
        ['date', day(fromDate(row.invoiceDate))],
        ['yourBill', `${row.bill.supplierNumber} (${day(fromDate(row.bill.billDate))})`],
        ['place', `${STATE_NAMES[place]} (${place})`],
        ['reverseCharge', w.yes],
        ['eInvoice', row.irn],
      ],
      columns: ['item', 'hsn', 'quantity', 'taxable', 'gst'],
      rows: row.selfInvoiceLine_selfInvoice.map((line) => [
        line.description,
        line.hsnCode,
        line.quantity ? `${plain(line.quantity)} ${line.unitCode ?? ''}` : '',
        show(line.taxable.toFixed(2)),
        line.cessRate.isZero() ? plain(line.gstRate) : `${plain(line.gstRate)} + ${plain(line.cessRate)}`,
      ]),
      totals: [
        ['taxable', row.taxable.toFixed(2)],
        ['cgst', row.cgst.toFixed(2)],
        ['sgst', row.sgst.toFixed(2)],
        ['igst', row.igst.toFixed(2)],
        ['cess', row.cess.toFixed(2)],
      ],
      total: total.toFixed(2),
      totalLabel: 'valueWithTax',
      blocks: [['please_note', `${w.selfInvoiceNote}\n${w.payableToGovernment}`]],
      qr: null,
    },
  };
}

const SHEETS = { purchase_order: orderSheet, purchase_return: returnSheet, supplier_credit: creditSheet, self_invoice: selfInvoiceSheet };

export async function purchaseHtml(ctx: PaperReader, type: PurchasePaper, id: string, language: PrintLanguage): Promise<Paper> {
  const { sheet, number } = await SHEETS[type](ctx, id, language);
  return { number, html: sheetHtml(sheet, language) };
}
export const printedPurchase = async (...args: Parameters<typeof purchaseHtml>) => paperFile(await purchaseHtml(...args));

// A supplier always gets the prices, so only people who see them may send these.
for (const type of ['purchase_order', 'purchase_return'] as const) {
  onShared(type, { permissions: ['costs.view'], file: (ctx, { id }) => printedPurchase(ctx, type, id, 'en') });
}
onShared('supplier_credit', { permissions: [], file: (ctx, { id }) => printedPurchase(ctx, 'supplier_credit', id, 'en') });
