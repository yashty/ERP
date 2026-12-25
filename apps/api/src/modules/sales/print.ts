import { createHmac, timingSafeEqual } from 'node:crypto';
import { type PrintAddress, STATE_NAMES, type StateCode, upiLink } from '@erp/shared';
import qrcode from 'qrcode-generator';
import { validate as isUuid, v7 as uuidv7 } from 'uuid';
import { config } from '../../kernel/config.ts';
import { type Ctx, fromDate, toDate } from '../../kernel/context.ts';
import { withTenant } from '../../kernel/db.ts';
import { plain } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { pdfOf } from '../../kernel/pdf.ts';
import { getCompanyDetails, registrationOf } from '../masters/index.ts';
import { acceptedEDocuments, rulesByCode } from '../tax/index.ts';
import { getInvoice } from './invoices.ts';
import { getNote } from './notes.ts';
import { getOrder } from './orders.ts';
import { escape, printDay as day, showAmount as show } from './print-html.ts';
import { type PrintLanguage, type PrintWords, rupeesInWords, WORDS } from './print-words.ts';
import { printedStatement } from './statement.ts';
import { getSalesSetting } from './terms.ts';

/**
 * Printed documents. A posted document never changes, so its file is made when asked for and not
 * stored.
 */

export const PRINT_COPIES = ['original', 'all'] as const;
export type PrintCopies = (typeof PRINT_COPIES)[number];
export type PrintedType = 'sales_invoice' | 'sales_note' | 'sales_order' | 'stock_transfer';
type Reader = Pick<Ctx, 'tx' | 'tenantId' | 'actor' | 'permissions'>;

const isZero = (amount: string) => Number(amount) === 0;

interface Sheet {
  /** Copies that carry a name. Without any, the document is printed once. */
  copies?: (keyof PrintWords)[];
  title: keyof PrintWords;
  marks: (keyof PrintWords)[];
  seller: PrintAddress;
  billTo: PrintAddress;
  shipTo?: PrintAddress | null;
  facts: [keyof PrintWords, string | null][];
  columns: (keyof PrintWords)[];
  rows: string[][];
  totals: [keyof PrintWords, string][];
  total: string;
  blocks: [keyof PrintWords, string | null][];
  qr: string | null;
  /** Paying what is still owed by UPI. */
  pay?: { upiId: string; amount: string; link: string } | null;
}

function addressHtml(w: PrintWords, address: PrintAddress): string {
  const state = address.stateCode ? `${STATE_NAMES[address.stateCode]} (${address.stateCode})` : null;
  return [
    `<b>${escape(address.name)}</b>`,
    ...address.lines.map(escape),
    state && escape(state),
    address.gstin && `${w.gstin}: ${escape(address.gstin)}`,
    address.phone && `${w.phone}: ${escape(address.phone)}`,
  ]
    .filter(Boolean)
    .join('<br>');
}

function qrSvg(text: string): string {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  return code.createSvgTag({ cellSize: 2, margin: 0, scalable: true });
}

function htmlOf(sheet: Sheet, language: PrintLanguage): string {
  const w = WORDS[language];
  return `<!doctype html><html lang="${language}"><meta charset="utf-8"><title>${w[sheet.title]}</title><style>
  body{font:10pt "Noto Sans","Noto Sans Devanagari",Arial,sans-serif;color:#111;margin:0}
  header,.two{display:flex;justify-content:space-between;gap:8mm} h1{font-size:15pt;margin:0 0 2mm;text-align:right}
  section+section{break-before:page} .copy{text-align:right;font-size:8.5pt;font-weight:bold}
  .mark{border:2px solid #b00020;color:#b00020;font-weight:bold;padding:2mm;text-align:center;margin-bottom:4mm}
  .facts td{padding:0 0 0 4mm} .facts td:last-child{font-weight:bold} .two{margin:5mm 0} .two>div{flex:1}
  h2{font-size:8.5pt;text-transform:uppercase;color:#555;margin:0 0 1mm}
  table.lines{width:100%;border-collapse:collapse} .lines th{background:#eee;text-align:left;font-size:9pt}
  .lines th,.lines td{border:1px solid #bbb;padding:1.2mm 1.6mm;vertical-align:top} .lines tr{break-inside:avoid}
  .n,.lines th.n{text-align:right;white-space:nowrap} .foot{display:flex;gap:8mm;margin-top:4mm;break-inside:avoid} .foot>div{flex:1}
  .totals{margin-left:auto} .totals td{padding:.6mm 0 .6mm 6mm;text-align:right} .totals tr:last-child td{font-size:12pt;font-weight:bold;border-top:1.5px solid #111}
  .block{margin-bottom:3mm;white-space:pre-line;overflow-wrap:anywhere} .sign{text-align:right;margin-top:16mm} svg{width:32mm;height:32mm}
  /* Phones need white around the code. */
  .pay svg { margin: 12px; }
  </style><body>${(sheet.copies?.length ? sheet.copies : [null]).map((copy) => `<section>${pageOf(sheet, w, language, copy)}</section>`).join('')}</body></html>`;
}

function pageOf(sheet: Sheet, w: PrintWords, language: PrintLanguage, copy: keyof PrintWords | null): string {
  const texts = new Set<string>(['item', 'hsn', 'batch']);
  const cls = (column: string) => (texts.has(column) ? '' : ' class="n"');
  return `${copy ? `<div class="copy">${w[copy]}</div>` : ''}${sheet.marks.map((mark) => `<div class="mark">${w[mark]}</div>`).join('')}
  <header><div>${addressHtml(w, sheet.seller)}</div><div><h1>${w[sheet.title]}</h1><table class="facts">${sheet.facts
    .filter((fact): fact is [keyof PrintWords, string] => fact[1] !== null && fact[1] !== '')
    .map(([label, value]) => `<tr><td>${w[label]}</td><td>${escape(value)}</td></tr>`)
    .join('')}</table></div></header>
  <div class="two"><div><h2>${w.billTo}</h2>${addressHtml(w, sheet.billTo)}</div>${
    sheet.shipTo ? `<div><h2>${w.shipTo}</h2>${addressHtml(w, sheet.shipTo)}</div>` : ''
  }</div>
  <table class="lines"><thead><tr><th class="n">#</th>${sheet.columns.map((c) => `<th${cls(c)}>${w[c]}</th>`).join('')}</tr></thead>
  <tbody>${sheet.rows
    .map((row, i) => `<tr><td class="n">${i + 1}</td>${row.map((cell, c) => `<td${cls(sheet.columns[c] ?? '')}>${escape(cell)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>
  <div class="foot"><div>${language === 'en' ? `<div class="block"><h2>${w.words}</h2>${rupeesInWords(sheet.total)}</div>` : ''}${sheet.blocks
    .filter((block) => block[1])
    .map(([label, text]) => `<div class="block"><h2>${w[label]}</h2>${escape(text ?? '')}</div>`)
    .join('')}${sheet.qr ? qrSvg(sheet.qr) : ''}${
    sheet.pay ? `<div class="block pay"><h2>${w.scanToPay}</h2>${qrSvg(sheet.pay.link)}<br><b>₹ ${show(sheet.pay.amount)}</b><br>${escape(sheet.pay.upiId)}</div>` : ''
  }</div>
  <div><table class="totals">${sheet.totals
    .filter(([label, amount]) => label === 'goods' || !isZero(amount))
    .map(([label, amount]) => `<tr><td>${w[label]}</td><td>${show(amount)}</td></tr>`)
    .join('')}<tr><td>${w.total}</td><td>₹ ${show(sheet.total)}</td></tr></table>
  <div class="sign">${escape(sheet.seller.name)}<br><br><br>${w.signature}</div></div></div>`;
}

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
  const invoice = await getInvoice(ctx, note.invoiceId);
  const portal = await acceptedEDocuments(ctx, id);
  const rules = await rulesByCode(ctx, invoice.ruleSet);
  return {
    number: note.number,
    sheet: {
      title: note.kind === 'credit' ? 'credit_note' : 'debit_note',
      marks: only(note.withGst && (rules?.fictional === true || portal.some((row) => row.isTest)), 'test' as const),
      seller: invoice.seller,
      billTo: invoice.billTo,
      facts: [
        ['number', note.number],
        ['date', day(note.date)],
        ['againstInvoice', `${note.invoice ?? ''} (${day(note.invoiceDate)})`],
        ['place', stateName(invoice.placeOfSupply)],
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
  const company = await getCompanyDetails(ctx.tx, ctx.tenantId, await registrationOf(ctx, [order.warehouseId]));
  const tenant = await ctx.tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId } });
  const party = await ctx.tx.party.findUniqueOrThrow({
    where: { tenantId_id: { tenantId: ctx.tenantId, id: order.partyId } },
    include: { addresses: { orderBy: { position: 'asc' }, take: 1 } },
  });
  const setting = await getSalesSetting(ctx);
  const linesOf = (a: { line1: string | null; line2: string | null; city: string | null; pincode: string | null } | undefined) =>
    a ? [a.line1, a.line2, [a.city, a.pincode].filter(Boolean).join(' ')].filter((line): line is string => !!line) : [];
  return {
    number: order.number,
    sheet: {
      title: order.kind,
      marks: only(order.state === 'cancelled', 'cancelled' as const),
      seller: { name: company.legalName ?? tenant.name, gstin: company.gstin, lines: linesOf(company), stateCode: company.stateCode, phone: company.phone },
      billTo: {
        name: party.name,
        gstin: party.gstin,
        lines: linesOf(party.addresses[0]),
        stateCode: (party.addresses[0]?.stateCode as StateCode | null | undefined) ?? null,
        phone: party.phone,
      },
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

export async function printedHtml(ctx: Reader, type: PrintedType, id: string, language: PrintLanguage, copies: PrintCopies = 'original') {
  const { sheet, number } = await SHEETS[type](ctx, id, language, copies);
  return { html: htmlOf(sheet, language), number };
}

/** Reads the document now, and draws it once the transaction is over. */
export async function printed(...args: Parameters<typeof printedHtml>) {
  const { html, number } = await printedHtml(...args);
  return { fileName: `${(number ?? 'document').replaceAll(/[^A-Za-z0-9]+/g, '-')}.pdf`, data: () => pdfOf(html) };
}

// Links for customers ------------------------------------------------------------------------

const LINK_DAYS = 30;

/** Computed from the link's id, so the secret itself is stored nowhere. */
function linkToken(tenantId: string, linkId: string): string {
  const signature = createHmac('sha256', config.APP_SECRET).update(`share:${tenantId}:${linkId}`).digest('base64url');
  return `${tenantId}.${linkId}.${signature}`;
}

interface Shared {
  type: PrintedType | 'customer_statement';
  id: string;
  /** For a statement. */
  range?: { from: string; to: string };
}

export async function createShareLink(ctx: Ctx, { type, id: documentId, range }: Shared): Promise<{ url: string; expiresAt: string }> {
  const { tx, tenantId, actor } = ctx;
  // Fails here, and not when the customer opens it, if there is nothing to show.
  if (type === 'customer_statement') await printedStatement(ctx, documentId, range ?? { from: '', to: '' }, 'en');
  else await SHEETS[type](ctx, documentId, 'en', 'original');
  const id = uuidv7();
  const expiresAt = new Date(Date.now() + LINK_DAYS * 86_400_000);
  await tx.shareLink.create({ data: { id, tenantId, documentType: type, documentId, expiresAt, ...(range ? { fromDate: toDate(range.from), toDate: toDate(range.to) } : {}), createdBy: actor.userId } });
  return { url: `${config.WEB_ORIGIN}/api/v1/shared/${linkToken(tenantId, id)}`, expiresAt: expiresAt.toISOString() };
}

export async function openShareLink(token: string) {
  const [tenantId = '', linkId = ''] = token.split('.');
  const expected = Buffer.from(linkToken(tenantId, linkId));
  const given = Buffer.from(token);
  if (!isUuid(tenantId) || !isUuid(linkId) || expected.length !== given.length || !timingSafeEqual(expected, given)) throw notFound();
  return withTenant(tenantId, { userId: '' }, async (tx) => {
    const link = await tx.shareLink.findUnique({ where: { tenantId_id: { tenantId, id: linkId } } });
    if (!link || link.expiresAt <= new Date()) throw new AppError('link_invalid', 'This link is no longer valid');
    const reader = { tx, tenantId, actor: { userId: link.createdBy } };
    if (link.fromDate && link.toDate) {
      // The link was made by someone who may see this customer's account. It shows nothing else.
      const range = { from: fromDate(link.fromDate), to: fromDate(link.toDate) };
      return printedStatement({ ...reader, permissions: new Set(['receipts.view'] as const) }, link.documentId, range, 'en');
    }
    return printed({ ...reader, permissions: new Set<never>() }, link.documentType as PrintedType, link.documentId, 'en');
  });
}
