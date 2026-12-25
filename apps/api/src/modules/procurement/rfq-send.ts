import { STATE_NAMES, type StateCode, todayInIndia } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { fromDate } from '../../kernel/context.ts';
import { lockDocument, plain } from '../../kernel/documents.ts';
import type { Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { sendMail } from '../../kernel/mail.ts';
import { emit } from '../../kernel/outbox.ts';
import { pdfOf } from '../../kernel/pdf.ts';
import { escapeHtml as escape, printDay } from '../../kernel/show.ts';
import { getCompanyDetails } from '../masters/index.ts';

/** A request for quotation as the supplier sees it: what is wanted, and never a price of ours. */

type Language = 'en' | 'hi';
type Inside = Pick<Ctx, 'tx' | 'tenantId'>;

/** Stops a company's mail from being used to flood addresses. */
const EMAILS_A_DAY = 100;

const WORDS = {
  en: {
    title: 'Request for quotation', to: 'To', item: 'Item', quantity: 'Quantity', price: 'Your rate', gst: 'GST %',
    deliver: 'Deliver to', replyBy: 'Please reply by', hello: 'Dear',
    ask: 'Please send us your rate, GST, freight, delivery time and payment terms for:', thanks: 'Thank you,',
  },
  hi: {
    title: 'कोटेशन का अनुरोध', to: 'प्रति', item: 'सामान', quantity: 'मात्रा', price: 'आपका भाव', gst: 'GST %',
    deliver: 'यहाँ भेजें', replyBy: 'कृपया इस तारीख तक उत्तर दें', hello: 'प्रिय',
    ask: 'कृपया इन सामानों के लिए भाव, GST, भाड़ा, डिलीवरी का समय और भुगतान की शर्तें भेजें:', thanks: 'धन्यवाद,',
  },
} as const;

async function contentOf({ tx, tenantId }: Inside, rfqId: string, partyId: string) {
  const rfq = await tx.rfq.findUnique({
    where: { tenantId_id: { tenantId, id: rfqId } },
    include: { warehouse: true, rfqLine_rfq: { include: { item: true, unit: true }, orderBy: { lineNo: 'asc' } } },
  });
  const supplier = await tx.rfqSupplier.findFirst({ where: { tenantId, rfqId, partyId }, include: { party: true } });
  if (!rfq || !supplier) throw notFound();
  const number = (await tx.documentNumber.findFirst({ where: { tenantId, documentId: rfqId } }))?.formatted ?? '';
  const company = await getCompanyDetails(tx, tenantId);
  const from = company.legalName ?? (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } })).name;
  const place = rfq.warehouse;
  const address = [place.name, place.line1, [place.city, place.pincode].filter(Boolean).join(' '), place.stateCode ? STATE_NAMES[place.stateCode as StateCode] : null]
    .filter(Boolean)
    .join(', ');
  return {
    rfq,
    supplier,
    number,
    from,
    address,
    contact: [company.phone, company.email].filter(Boolean).join(', '),
    email: company.email,
    lines: rfq.rfqLine_rfq.map((line) => ({ item: line.item.name, quantity: `${plain(line.unitQuantity)} ${line.unit.code}` })),
  };
}

export async function printedRfq(ctx: Ctx, rfqId: string, partyId: string, language: Language) {
  const c = await contentOf(ctx, rfqId, partyId);
  const w = WORDS[language];
  const rows = c.lines
    .map((line, i) => `<tr><td>${i + 1}</td><td>${escape(line.item)}</td><td class="n">${escape(line.quantity)}</td><td></td><td></td></tr>`)
    .join('');
  const html = `<!doctype html><html lang="${language}"><meta charset="utf-8"><title>${w.title}</title><style>
    body{font:10pt "Noto Sans","Noto Sans Devanagari",Arial,sans-serif;color:#111;margin:0} h1{font-size:15pt;margin:0 0 1mm}
    table{width:100%;border-collapse:collapse;margin-top:5mm} th{background:#eee;text-align:left;font-size:9pt} th,td{border:1px solid #bbb;padding:1.6mm}
    .n{text-align:right;white-space:nowrap}</style><body>
    <h1>${w.title} ${escape(c.number)}</h1>
    <p><strong>${escape(c.from)}</strong><br>${escape(c.contact)}<br>${printDay(fromDate(c.rfq.rfqDate))}</p>
    <p>${w.to}: <strong>${escape(c.supplier.party.name)}</strong></p>
    <p>${w.deliver}: ${escape(c.address)}${c.rfq.replyBy ? `<br>${w.replyBy}: ${printDay(fromDate(c.rfq.replyBy))}` : ''}</p>
    <p>${w.ask}</p>
    <table><thead><tr><th>#</th><th>${w.item}</th><th class="n">${w.quantity}</th><th>${w.price}</th><th>${w.gst}</th></tr></thead><tbody>${rows}</tbody></table>
    ${c.rfq.notes ? `<p>${escape(c.rfq.notes)}</p>` : ''}</body></html>`;
  return { fileName: `${c.number.replaceAll(/[^A-Za-z0-9]+/g, '-')}.pdf`, data: () => pdfOf(html) };
}

/** Puts the email in the queue. */
export async function sendRfq(ctx: Ctx, rfqId: string, partyId: string, language: Language): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  await lockDocument(ctx, 'rfq', rfqId);
  const supplier = await tx.rfqSupplier.findFirst({ where: { tenantId, rfqId, partyId }, include: { party: true } });
  if (!supplier) throw notFound();
  if (!supplier.party.email) throw new AppError('no_supplier_email', 'This supplier has no email address');
  const today = todayInIndia();
  if (supplier.emailState === 'waiting' || (supplier.emailState === 'sent' && supplier.emailedAt && todayInIndia(supplier.emailedAt) === today)) {
    throw new AppError('sent_today', 'It was sent today');
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`rfq:${tenantId}`}, 0))`;
  const sent = await tx.rfqSupplier.count({
    where: { tenantId, OR: [{ emailState: 'waiting' }, { emailedAt: { gte: new Date(`${today}T00:00:00+05:30`) } }] },
  });
  if (sent >= EMAILS_A_DAY) throw new AppError('rate_limited', 'No more messages can be sent today');
  await tx.rfqSupplier.update({ where: { tenantId_id: { tenantId, id: supplier.id } }, data: { emailState: 'waiting', sentTo: supplier.party.email } });
  await emit(tx, { tenantId, actorId: actor.userId }, 'rfq.send', { rfqSupplierId: supplier.id, language });
}

/** Job handler for `rfq.send`. */
export async function sendRfqMessage(tx: Tx, tenantId: string, { rfqSupplierId, language }: { rfqSupplierId: string; language: Language }): Promise<void> {
  const row = await tx.rfqSupplier.findFirst({ where: { tenantId, id: rfqSupplierId, emailState: 'waiting' }, include: { rfq: true } });
  if (!row?.sentTo) return;
  const set = (emailState: string, emailedAt: Date | null) =>
    tx.rfqSupplier.update({ where: { tenantId_id: { tenantId, id: row.id } }, data: { emailState, emailedAt } });
  if (row.rfq.isCancelled) {
    await set('none', row.emailedAt);
    return;
  }
  const c = await contentOf({ tx, tenantId }, row.rfqId, row.partyId);
  const w = WORDS[language];
  const text = [
    `${w.hello} ${c.supplier.party.name},`,
    w.ask,
    c.lines.map((line, i) => `${i + 1}. ${line.item}: ${line.quantity}`).join('\n'),
    `${w.deliver}: ${c.address}`,
    c.rfq.replyBy ? `${w.replyBy}: ${printDay(fromDate(c.rfq.replyBy))}` : null,
    c.rfq.notes,
    `${w.thanks}\n${c.from}\n${c.contact}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  try {
    await sendMail({ to: row.sentTo, ...(c.email ? { replyTo: c.email } : {}), subject: `${w.title} ${c.number}: ${c.from}`, text });
  } catch (error) {
    // 5xx: the mail server will not take it, today or later. Anything else is tried again.
    if (((error as { responseCode?: number }).responseCode ?? 0) < 500) throw error;
    await set('failed', row.emailedAt);
    return;
  }
  await set('sent', new Date());
}
