import { type PrintAddress, STATE_NAMES } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { fromDate } from '../../kernel/context.ts';
import { plain } from '../../kernel/documents.ts';
import { pdfOf } from '../../kernel/pdf.ts';
import { escapeHtml as escape, printDay, showAmount } from '../../kernel/show.ts';
import { rulesByCode } from '../tax/index.ts';
import { readChallan } from './job-work.ts';

/** The delivery challan for job work, with the particulars and the three copies of rule T48 in docs/tax-rules.md. */

const en = {
  title: 'Delivery challan', job: 'Goods sent for job work. Not a sale.', from: 'From', to: 'To (job worker)', number: 'Number', date: 'Date',
  gstin: 'GSTIN', phone: 'Phone', state: 'State', place: 'Place of supply', item: 'Goods', hsn: 'HSN', batch: 'Batch', quantity: 'Quantity', price: 'Value of one',
  amount: 'Taxable value', total: 'Total', back: 'To be returned by', notes: 'Notes', signature: 'Signature', received: 'Received by (job worker)',
  cancelled: 'CANCELLED', test: 'TEST ONLY. Made with made-up GST rules. Not a valid tax document.', unregistered: 'Not registered',
  copies: ['ORIGINAL FOR CONSIGNEE', 'DUPLICATE FOR TRANSPORTER', 'TRIPLICATE FOR CONSIGNER'],
};
const hi: typeof en = {
  title: 'डिलीवरी चालान', job: 'जॉब वर्क के लिए भेजा गया माल। यह बिक्री नहीं है।', from: 'भेजने वाला', to: 'पाने वाला (जॉब वर्कर)', number: 'नंबर', date: 'तारीख',
  gstin: 'GSTIN', phone: 'फ़ोन', state: 'राज्य', place: 'आपूर्ति का स्थान', item: 'माल', hsn: 'HSN', batch: 'बैच', quantity: 'मात्रा', price: 'एक का मूल्य',
  amount: 'कर योग्य मूल्य', total: 'कुल', back: 'इस तारीख तक लौटाना है', notes: 'टिप्पणी', signature: 'हस्ताक्षर', received: 'पाने वाले के हस्ताक्षर (जॉब वर्कर)',
  cancelled: 'रद्द', test: 'केवल जाँच के लिए। बनावटी GST नियमों से बना। मान्य कर दस्तावेज़ नहीं।', unregistered: 'पंजीकृत नहीं',
  copies: ['मूल प्रति: पाने वाले के लिए (ORIGINAL FOR CONSIGNEE)', 'दूसरी प्रति: ट्रांसपोर्टर के लिए (DUPLICATE FOR TRANSPORTER)', 'तीसरी प्रति: भेजने वाले के लिए (TRIPLICATE FOR CONSIGNER)'],
};
const WORDS = { en, hi };

const STYLE = `body{font:10pt "Noto Sans","Noto Sans Devanagari",Arial,sans-serif;color:#111;margin:0 .3mm 0 0} section{break-after:page} section:last-child{break-after:auto}
  .copy{text-align:right;font-size:8pt} h1{font-size:15pt;margin:0 0 1mm} .mark{border:1px solid #b00;color:#b00;padding:1mm 2mm;margin:2mm 0;font-weight:bold}
  .two{display:grid;grid-template-columns:1fr 1fr;gap:6mm;margin:4mm 0} .two>div{border:1px solid #bbb;padding:2mm} small{color:#555}
  table{width:100%;border-collapse:collapse} th{background:#eee;text-align:left;font-size:9pt} th,td{border:1px solid #bbb;padding:1.4mm 1.6mm;vertical-align:top}
  tr{break-inside:avoid} .n{text-align:right;white-space:nowrap} .sign{display:grid;grid-template-columns:1fr 1fr;gap:6mm;margin-top:18mm}`;

export async function printedChallan(ctx: Ctx, id: string, language: 'en' | 'hi') {
  const row = await readChallan(ctx, id);
  const w = WORDS[language];
  const number = (await ctx.tx.documentNumber.findFirst({ where: { tenantId: ctx.tenantId, documentId: id } }))?.formatted ?? '';
  const rules = await rulesByCode(ctx, row.ruleSet);
  const [sender, worker] = [row.sender, row.worker] as unknown as [PrintAddress, PrintAddress];
  const lines = row.jobWorkChallanLine_challan;
  const batches = lines.some((line) => line.batch);
  const box = (label: string, who: PrintAddress) => `<div><small>${label}</small><br><b>${escape(who.name)}</b>${who.lines.map((line) => `<br>${escape(line)}`).join('')}${
    who.stateCode ? `<br>${w.state}: ${STATE_NAMES[who.stateCode]} (${who.stateCode})` : ''}<br>${w.gstin}: ${who.gstin ?? w.unregistered}${who.phone ? `<br>${w.phone}: ${escape(who.phone)}` : ''}</div>`;
  const head = [[w.item, ''], [w.hsn, ''], ...(batches ? [[w.batch, '']] : []), [w.quantity, 'n'], [w.price, 'n'], [w.amount, 'n']];
  const body = lines.map((line) => [
    escape(line.item.name), line.hsnCode ?? '', ...(batches ? [escape(line.batch?.batchNumber ?? '')] : []), `${plain(line.quantity)} ${escape(line.item.unit.code)}`,
    showAmount(plain(line.price)), showAmount(line.amount.toFixed(2)),
  ]);
  const cells = (row_: string[]) => `<tr>${row_.map((cell, index) => `<td class="${head[index]?.[1] ?? ''}">${cell}</td>`).join('')}</tr>`;
  const sheet = (copy: string) => `<section><div class="copy">${copy}</div><h1>${w.title}</h1>${w.job}
    ${row.isCancelled ? `<div class="mark">${w.cancelled}</div>` : ''}${rules?.fictional ? `<div class="mark">${w.test}</div>` : ''}
    <p>${w.number}: <b>${escape(number)}</b> &nbsp; ${w.date}: <b>${printDay(fromDate(row.challanDate))}</b>${
      row.interState && worker.stateCode ? ` &nbsp; ${w.place}: <b>${STATE_NAMES[worker.stateCode]}</b>` : ''}${
      row.lastDay ? ` &nbsp; ${w.back}: <b>${printDay(fromDate(row.lastDay))}</b>` : ''}</p>
    <div class="two">${box(w.from, sender)}${box(w.to, worker)}</div>
    <table><thead><tr>${head.map(([label, cls]) => `<th class="${cls}">${label}</th>`).join('')}</tr></thead><tbody>${body.map(cells).join('')}
    <tr><td colspan="${head.length - 1}"><b>${w.total}</b></td><td class="n"><b>${showAmount(row.total.toFixed(2))}</b></td></tr></tbody></table>
    ${row.notes ? `<p>${w.notes}: ${escape(row.notes)}</p>` : ''}<div class="sign"><div>${w.received}</div><div class="n">${w.signature}<br>${escape(sender.name)}</div></div></section>`;
  const html = `<!doctype html><html lang="${language}"><meta charset="utf-8"><title>${w.title}</title><style>${STYLE}</style><body>${w.copies.map(sheet).join('')}</body></html>`;
  return { fileName: `${(number || 'challan').replaceAll(/[^A-Za-z0-9]+/g, '-')}.pdf`, data: () => pdfOf(html) };
}
