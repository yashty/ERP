import { type PrintAddress, STATE_NAMES } from '@erp/shared';
import qrcode from 'qrcode-generator';
import { pdfOf } from './pdf.ts';
import { type PrintLanguage, type PrintWords, rupeesInWords, WORDS } from './print-words.ts';
import { escapeHtml as escape, showAmount as show } from './show.ts';

/** The page that invoices, orders, notes and vouchers share. */

export const isZero = (amount: string) => Number(amount) === 0;

export interface Sheet {
  /** Copies that carry a name. Without any, the document is printed once. */
  copies?: (keyof PrintWords)[];
  title: keyof PrintWords;
  marks: (keyof PrintWords)[];
  seller: PrintAddress;
  billTo: PrintAddress;
  /** What stands above that name. */
  billToLabel?: keyof PrintWords;
  shipTo?: PrintAddress | null;
  shipToLabel?: keyof PrintWords;
  facts: [keyof PrintWords, string | null][];
  columns: (keyof PrintWords)[];
  rows: string[][];
  totals: [keyof PrintWords, string][];
  total: string | null;
  totalLabel?: keyof PrintWords;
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

export function sheetHtml(sheet: Sheet, language: PrintLanguage): string {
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
  const texts = new Set<string>(['item', 'hsn', 'batch', 'againstBill', 'reverseTax']);
  const cls = (column: string) => (texts.has(column) ? '' : ' class="n"');
  return `${copy ? `<div class="copy">${w[copy]}</div>` : ''}${sheet.marks.map((mark) => `<div class="mark">${w[mark]}</div>`).join('')}
  <header><div>${addressHtml(w, sheet.seller)}</div><div><h1>${w[sheet.title]}</h1><table class="facts">${sheet.facts
    .filter((fact): fact is [keyof PrintWords, string] => fact[1] !== null && fact[1] !== '')
    .map(([label, value]) => `<tr><td>${w[label]}</td><td>${escape(value)}</td></tr>`)
    .join('')}</table></div></header>
  <div class="two"><div><h2>${w[sheet.billToLabel ?? 'billTo']}</h2>${addressHtml(w, sheet.billTo)}</div>${
    sheet.shipTo ? `<div><h2>${w[sheet.shipToLabel ?? 'shipTo']}</h2>${addressHtml(w, sheet.shipTo)}</div>` : ''
  }</div>
  ${sheet.columns.length === 0 ? '' : `<table class="lines"><thead><tr><th class="n">#</th>${sheet.columns.map((c) => `<th${cls(c)}>${w[c]}</th>`).join('')}</tr></thead>
  <tbody>${sheet.rows
    .map((row, i) => `<tr><td class="n">${i + 1}</td>${row.map((cell, c) => `<td${cls(sheet.columns[c] ?? '')}>${escape(cell)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`}
  <div class="foot"><div>${language === 'en' && sheet.total !== null ? `<div class="block"><h2>${w.words}</h2>${rupeesInWords(sheet.total)}</div>` : ''}${sheet.blocks
    .filter((block) => block[1])
    .map(([label, text]) => `<div class="block"><h2>${w[label]}</h2>${escape(text ?? '')}</div>`)
    .join('')}${sheet.qr ? qrSvg(sheet.qr) : ''}${
    sheet.pay ? `<div class="block pay"><h2>${w.scanToPay}</h2>${qrSvg(sheet.pay.link)}<br><b>₹ ${show(sheet.pay.amount)}</b><br>${escape(sheet.pay.upiId)}</div>` : ''
  }</div>
  <div><table class="totals">${sheet.totals
    .filter(([label, amount]) => label === 'goods' || label === 'taxable' || !isZero(amount))
    .map(([label, amount]) => `<tr><td>${w[label]}</td><td>${show(amount)}</td></tr>`)
    .join('')}${sheet.total === null ? '' : `<tr><td>${w[sheet.totalLabel ?? 'total']}</td><td>₹ ${show(sheet.total)}</td></tr>`}</table>
  <div class="sign">${escape(sheet.seller.name)}<br><br><br>${w.signature}</div></div></div>`;
}

export interface Paper {
  number: string | null;
  html: string;
}

/** A name for the file, and the file itself, drawn only once the transaction is over. */
export const paperFile = ({ number, html }: Paper) => ({
  fileName: `${(number ?? 'document').replaceAll(/[^A-Za-z0-9]+/g, '-')}.pdf`,
  data: () => pdfOf(html),
});
