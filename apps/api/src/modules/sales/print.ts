import { type PrintAddress, STATE_NAMES, type StateCode, upiLink } from '@erp/shared';
import { fromDate } from '../../kernel/context.ts';
import { plain } from '../../kernel/documents.ts';
import { notFound } from '../../kernel/errors.ts';
import { isZero, type Paper, paperFile, type Sheet, sheetHtml } from '../../kernel/print-sheet.ts';
import { type PrintLanguage, WORDS } from '../../kernel/print-words.ts';
import { onShared, type PaperReader as Reader } from '../../kernel/share-links.ts';
import { printDay as day, showAmount as show } from '../../kernel/show.ts';
import { ownAddress, partyAddress, registrationOf } from '../masters/index.ts';
import { acceptedEDocuments, rulesByCode } from '../tax/index.ts';
import { getInvoice } from './invoices.ts';
import { getNote } from './notes.ts';
import { getOrder } from './orders.ts';
import { printedStatement } from './statement.ts';
import { getSalesSetting } from './terms.ts';

/**
 * Printed documents. A posted document never changes, so its file is made when asked for and not
 * stored.
 */

export const PRINT_COPIES = ['original', 'all'] as const;
export type PrintCopies = (typeof PRINT_COPIES)[number];
export type PrintedType = 'sales_invoice' | 'sales_note' | 'sales_order' | 'stock_transfer';

const stateName = (code: StateCode | null) => (code ? `${STATE_NAMES[code]} (${code})` : null);
const only = <T>(condition: boolean, ...items: T[]) => (condition ? items : []);

async function invoiceSheet(ctx: Reader, id: string, language: PrintLanguage, copies: PrintCopies): Promise<{ sheet: Sheet; number: string | null }> {
  const invoice = await getInvoice(ctx, id);
  const setting = await getSalesSetting(ctx);
  const portal = await acceptedEDocuments(ctx, id);
  const rules = await rulesByCode(ctx, invoice.ruleSet);
  const taxed = invoice.lines.some((line) => line.treatment === 'taxable');
  const batches = invoice.lines.some((line) => line.batch);
  const discounts = invoice.lines.some((line) => !isZero(line.discount));
  const eInvoice = portal.find((row) => row.kind === 'e_invoice');
  const isTaxInvoice = rules !== null && taxed;
  return {
    number: invoice.number,
    sheet: {
      // An e-invoice has no named copies.
      copies: !isTaxInvoice || eInvoice ? [] : copies === 'all' ? ['original', 'duplicate', 'triplicate'] : ['original'],
      title: !rules ? 'invoice' : taxed ? 'tax_invoice' : 'bill_of_supply',
      marks: [...only(rules?.fictional === true || portal.some((row) => row.isTest), 'test' as const), ...only(invoice.state === 'cancelled', 'cancelled' as const)],
      seller: invoice.seller,
      billTo: invoice.billTo,
      shipTo: invoice.shipTo,
      facts: [
        ['number', invoice.number],
        ['date', day(invoice.date)],
        ['dueDate', day(invoice.dueDate)],
        ['reference', invoice.reference],
        ['place', stateName(invoice.placeOfSupply)],
        // Every tax invoice made here charges the tax itself.
        ['reverseCharge', isTaxInvoice ? WORDS[language].no : null],
        ['eWayBill', portal.find((row) => row.kind === 'e_way_bill')?.referenceNumber ?? null],
      ],
      columns: ['item', 'hsn', ...only(batches, 'batch' as const), 'quantity', 'price', ...only(discounts, 'discount' as const), 'amount', ...only(taxed, 'gst' as const)],
      rows: invoice.lines.map((line) => [
        line.item,
        line.hsnCode ?? '',
        ...only(batches, line.batch ?? ''),
        `${line.quantity} ${line.unit}`,
        line.free ? WORDS[language].free : show(line.price),
        ...only(discounts, line.discount),
        show(line.amount),
        ...only(taxed, isZero(line.cessRate) ? line.gstRate : `${line.gstRate} + ${line.cessRate}`),
      ]),
      totals: [
        ['goods', invoice.goodsTotal],
        ['charges', invoice.charges],
        ['cgst', invoice.cgst],
        ['sgst', invoice.sgst],
        ['igst', invoice.igst],
        ['cess', invoice.cess],
        ['roundOff', invoice.roundOff],
      ],
      total: invoice.total,
      blocks: [
        ['notes', invoice.notes],
        ['bank', setting.bankDetails],
        ['terms', setting.terms],
        ['eInvoice', eInvoice?.referenceNumber ?? null],
      ],
      qr: eInvoice?.qrText ?? null,
      pay:
        setting.upiId && invoice.state !== 'cancelled' && !isZero(invoice.outstanding)
          ? {
              upiId: setting.upiId,
              amount: invoice.outstanding,
              link: upiLink({ upiId: setting.upiId, name: invoice.seller.name, amount: invoice.outstanding, note: invoice.number ?? '' }),
            }
          : null,
    },
  };
}

async function noteSheet(ctx: Reader, id: string): Promise<{ sheet: Sheet; number: string | null }> {
  const note = await getNote(ctx, id);
  // A note for goods without one of our invoices carries the names itself.
  const own = await ctx.tx.salesNote.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  const from = note.invoiceId
    ? await getInvoice(ctx, note.invoiceId)
    : {
        seller: own.seller as unknown as PrintAddress,
        billTo: own.billTo as unknown as PrintAddress,
        ruleSet: own.ruleSet,
        placeOfSupply: own.placeOfSupply as StateCode | null,
      };
  const portal = await acceptedEDocuments(ctx, id);
  const rules = await rulesByCode(ctx, from.ruleSet);
  return {
    number: note.number,
    sheet: {
      title: note.kind === 'credit' ? 'credit_note' : 'debit_note',
      marks: only(note.withGst && (rules?.fictional === true || portal.some((row) => row.isTest)), 'test' as const),
      seller: from.seller,
      billTo: from.billTo,
      facts: [
        ['number', note.number],
        ['date', day(note.date)],
        [note.invoiceId ? 'againstInvoice' : 'oldInvoice', note.invoiceDate && `${note.invoice ?? ''} (${day(note.invoiceDate)})`],
        ['place', stateName(from.placeOfSupply)],
      ],
      columns: ['item', 'hsn', 'quantity', 'amount', ...only(note.withGst, 'gst' as const)],
      rows: note.lines.map((line) => [
        line.item,
        line.hsnCode ?? '',
        line.quantity ? `${line.quantity} ${line.unit ?? ''}` : '',
        show(line.amount),
        ...only(note.withGst, line.gstRate),
      ]),
      totals: [
        ['goods', note.goodsTotal],
        ['cgst', note.cgst],
        ['sgst', note.sgst],
        ['igst', note.igst],
        ['cess', note.cess],
        ['roundOff', note.roundOff],
      ],
      total: note.total,
      blocks: [
        ['notes', note.notes],
        ['eInvoice', portal[0]?.referenceNumber ?? null],
      ],
      qr: portal[0]?.qrText ?? null,
    },
  };
}

async function orderSheet(ctx: Reader, id: string, language: PrintLanguage): Promise<{ sheet: Sheet; number: string | null }> {
  const order = await getOrder(ctx, id);
  const setting = await getSalesSetting(ctx);
  return {
    number: order.number,
    sheet: {
      title: order.kind,
      marks: only(order.state === 'cancelled', 'cancelled' as const),
      seller: await ownAddress(ctx, await registrationOf(ctx, [order.warehouseId])),
      billTo: await partyAddress(ctx, order.partyId),
      facts: [
        ['number', order.number],
        ['date', day(order.date)],
        [order.kind === 'order' ? 'wantedBy' : 'validUntil', order.dueDate && day(order.dueDate)],
        ['reference', order.reference],
      ],
      columns: ['item', 'quantity', 'price', 'discount', 'amount'],
      rows: order.lines.map((line) => [line.item, `${line.quantity} ${line.unit}`, line.free ? WORDS[language].free : show(line.price), line.discount, show(line.amount)]),
      totals: [['goods', order.total]],
      total: order.total,
      blocks: [
        ['notes', order.notes],
        ['terms', setting.terms],
      ],
      qr: null,
    },
  };
}

/** The tax invoice for goods sent to another GSTIN of the company. */
async function transferSheet(ctx: Reader, id: string, language: PrintLanguage, copies: PrintCopies): Promise<{ sheet: Sheet; number: string | null }> {
  const row = await ctx.tx.stockTransfer.findUnique({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    include: { stockTransferLine_transfer: { include: { item: true, unit: true, batch: true }, orderBy: { lineNo: 'asc' } } },
  });
  // Goods that stay with one GSTIN need no tax invoice.
  if (!row?.goodsTotal || !row.total) throw notFound();
  const number = await ctx.tx.documentNumber.findFirst({ where: { tenantId: ctx.tenantId, documentId: id } });
  const portal = await acceptedEDocuments(ctx, id);
  const rules = await rulesByCode(ctx, row.ruleSet);
  const lines = row.stockTransferLine_transfer;
  const batches = lines.some((line) => line.batch);
  return {
    number: number?.formatted ?? null,
    sheet: {
      copies: portal.length > 0 ? [] : copies === 'all' ? ['original', 'duplicate', 'triplicate'] : ['original'],
      title: lines.some((line) => line.treatment === 'taxable') ? 'tax_invoice' : 'bill_of_supply',
      marks: [...only(rules?.fictional === true || portal.some((p) => p.isTest), 'test' as const), ...only(row.isCancelled, 'cancelled' as const)],
      seller: row.seller as unknown as PrintAddress,
      billTo: row.billTo as unknown as PrintAddress,
      facts: [
        ['number', number?.formatted ?? null],
        ['date', day(fromDate(row.transferDate))],
        ['place', stateName(row.placeOfSupply as StateCode | null)],
        ['reverseCharge', WORDS[language].no],
      ],
      columns: ['item', 'hsn', ...only(batches, 'batch' as const), 'quantity', 'price', 'amount', 'gst'],
      rows: lines.map((line) => [
        line.item.name,
        line.hsnCode ?? '',
        ...only(batches, line.batch?.batchNumber ?? ''),
        `${plain(line.unitQuantity)} ${line.unit.code}`,
        show(line.price ? plain(line.price) : '0'),
        show(line.amount?.toFixed(2) ?? '0'),
        line.cessRate.isZero() ? plain(line.gstRate) : `${plain(line.gstRate)} + ${plain(line.cessRate)}`,
      ]),
      totals: [
        ['goods', row.goodsTotal.toFixed(2)],
        ['cgst', row.cgst.toFixed(2)],
        ['sgst', row.sgst.toFixed(2)],
        ['igst', row.igst.toFixed(2)],
        ['cess', row.cess.toFixed(2)],
      ],
      total: row.total.toFixed(2),
      blocks: [
        ['notes', row.notes],
        ['eInvoice', portal[0]?.referenceNumber ?? null],
      ],
      qr: portal[0]?.qrText ?? null,
    },
  };
}

const SHEETS = { sales_invoice: invoiceSheet, sales_note: noteSheet, sales_order: orderSheet, stock_transfer: transferSheet };

export async function printedHtml(ctx: Reader, type: PrintedType, id: string, language: PrintLanguage, copies: PrintCopies = 'original'): Promise<Paper> {
  const { sheet, number } = await SHEETS[type](ctx, id, language, copies);
  return { html: sheetHtml(sheet, language), number };
}

/** Reads the document now, and draws it once the transaction is over. */
export const printed = async (...args: Parameters<typeof printedHtml>) => paperFile(await printedHtml(...args));

for (const type of ['sales_invoice', 'sales_note', 'sales_order'] as const) {
  onShared(type, { permissions: [], file: (ctx, { id }) => printed(ctx, type, id, 'en') });
}
onShared('customer_statement', {
  permissions: ['receipts.view'],
  file: (ctx, { id, range }) => printedStatement(ctx, id, range ?? { from: '', to: '' }, 'en'),
});
