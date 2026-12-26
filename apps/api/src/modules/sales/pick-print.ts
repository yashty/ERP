import { decimal, type LabelSize, type PickList, STATE_NAMES, type StateCode } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { barcodeSvg, labelFile } from '../../kernel/labels.ts';
import { pdfOf } from '../../kernel/pdf.ts';
import { getPickList } from './picking.ts';
import { escapeHtml as escape, printDay } from '../../kernel/show.ts';
import { type PrintLanguage, WORDS } from '../../kernel/print-words.ts';

/** Paper for the warehouse: the pick list itself, a slip for each customer, and a label for each box. No prices. */

const STYLE = `body{font:10pt "Noto Sans","Noto Sans Devanagari",Arial,sans-serif;color:#111;margin:0}
  header{display:flex;justify-content:space-between;gap:8mm;margin-bottom:5mm} h1{font-size:15pt;margin:0 0 1mm} h2{font-size:11pt;margin:5mm 0 1mm}
  table{width:100%;border-collapse:collapse} th{background:#eee;text-align:left;font-size:9pt} th,td{border:1px solid #bbb;padding:1.4mm 1.6mm;vertical-align:top}
  tr{break-inside:avoid} .n{text-align:right;white-space:nowrap} .code svg{height:12mm;width:50mm} .sign{margin-top:14mm}`;
const table = (head: [string, boolean][], rows: string[][]) =>
  `<table><thead><tr>${head.map(([text, right]) => `<th${right ? ' class="n"' : ''}>${text}</th>`).join('')}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell, i) => `<td${head[i]?.[1] ? ' class="n"' : ''}>${escape(cell)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
const page = (language: PrintLanguage, title: string, body: string) =>
  `<!doctype html><html lang="${language}"><meta charset="utf-8"><title>${title}</title><style>${STYLE}</style><body>${body}</body></html>`;
const fileName = (text: string) => `${text.replaceAll(/[^A-Za-z0-9]+/g, '-')}.pdf`;

const batchText = (line: PickList['lines'][number]) => [line.batch, line.expiryDate && printDay(line.expiryDate)].filter(Boolean).join(', ');

export async function printedPickList(ctx: Ctx, id: string, language: PrintLanguage) {
  const list = await getPickList(ctx, id);
  const w = WORDS[language];
  const orderOf = (orderId: string) => list.orders.find((order) => order.id === orderId);
  const rows = list.lines.map((line) => [
    line.shelf ?? '–', line.item, batchText(line), `${line.quantity} ${line.unit}`, list.state === 'open' && Number(line.picked) === 0 ? '' : line.picked,
    [orderOf(line.orderId)?.number, orderOf(line.orderId)?.party].filter(Boolean).join(' '),
  ]);
  const code = list.number ? (await barcodeSvg(list.number, 'sheet')).svg : '';
  const html = page(
    language,
    w.pickList,
    `<header><div><h1>${w.pickList} ${escape(list.number ?? '')}</h1>${escape(list.warehouse)}<br>${printDay(list.at.slice(0, 10))}, ${escape(list.who)}</div><div class="code">${code}</div></header>
    ${table([[w.shelf, false], [w.item, false], [w.batch, false], [w.quantity, true], [w.picked, true], [w.order, false]], rows)}`,
  );
  return { fileName: fileName(list.number ?? 'pick-list'), data: () => pdfOf(html) };
}

/** Where the goods of an order go, and its boxes with what is in them. */
async function boxesOf(ctx: Ctx, id: string, orderId: string) {
  const { tx, tenantId } = ctx;
  const list = await getPickList(ctx, id);
  const order = list.orders.find((row) => row.id === orderId);
  if (!order) throw notFound();
  if (order.boxes.length === 0) throw new AppError('nothing_to_post', 'Nothing is packed yet');
  const row = await tx.salesOrder.findUniqueOrThrow({
    where: { tenantId_id: { tenantId, id: orderId } },
    include: { party: { include: { addresses: { orderBy: { position: 'asc' }, take: 1 } } } },
  });
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const [address] = row.party.addresses;
  const place = address
    ? [address.line1, address.line2, [address.city, address.pincode].filter(Boolean).join(' '), address.stateCode ? STATE_NAMES[address.stateCode as StateCode] : null].filter((l) => l !== null && l !== '')
    : [];
  return { list, order, from: tenant.name, place: place as string[], phone: row.party.phone, reference: row.reference };
}

export async function printedPackingSlip(ctx: Ctx, id: string, orderId: string, language: PrintLanguage) {
  const { list, order, from, place, phone, reference } = await boxesOf(ctx, id, orderId);
  const w = WORDS[language];
  const boxes = order.boxes.map((box, index) => {
    const rows = box.map(({ lineId, quantity }) => {
      const line = list.lines.find((l) => l.id === lineId);
      return line ? [line.item, batchText(line), `${decimal(quantity).toFixed()} ${line.unit}`] : [];
    });
    return `<h2>${w.box} ${index + 1} / ${order.boxes.length}</h2>${table([[w.item, false], [w.batch, false], [w.quantity, true]], rows)}`;
  });
  const html = page(
    language,
    w.packingSlip,
    `<header><div><b>${escape(from)}</b><br><br><b>${escape(order.party)}</b>${place.map((line) => `<br>${escape(line)}`).join('')}${phone ? `<br>${w.phone}: ${escape(phone)}` : ''}</div>
    <div><h1>${w.packingSlip}</h1>${w.order}: <b>${escape(order.number ?? '')}</b><br>${w.pickList}: ${escape(list.number ?? '')}${reference ? `<br>${w.reference}: ${escape(reference)}` : ''}</div></header>${boxes.join('')}
    <p class="sign">${w.receivedBy}</p>`,
  );
  return { fileName: fileName(`packing-${order.number ?? 'slip'}`), data: () => pdfOf(html) };
}

export async function boxLabels(ctx: Ctx, id: string, orderId: string, size: LabelSize, language: PrintLanguage) {
  const { list, order, place } = await boxesOf(ctx, id, orderId);
  const w = WORDS[language];
  const count = order.boxes.length;
  return labelFile(
    fileName(`boxes-${order.number ?? 'order'}`).replace(/\.pdf$/, ''),
    order.boxes.map((_, index) => ({
      title: order.party,
      lines: [place.slice(-2).join(', '), `${w.box} ${index + 1} / ${count}`],
      code: `${list.number ?? ''}/${order.number ?? ''}/${index + 1}`,
    })),
    size,
  );
}
