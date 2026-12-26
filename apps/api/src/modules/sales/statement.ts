import { type JournalSource, Money, STATE_NAMES, type StateCode } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { pdfOf } from '../../kernel/pdf.ts';
import { ledger } from '../accounting/index.ts';
import { getCompanyDetails } from '../masters/index.ts';
import { escapeHtml as escape, printDay, showAmount } from '../../kernel/show.ts';
import { type PrintLanguage, type PrintWords, WORDS } from '../../kernel/print-words.ts';

const MAX_ENTRIES = 2000;
const NAMES: Partial<Record<JournalSource, keyof PrintWords>> = {
  sales_invoice: 'invoice',
  credit_note: 'credit_note',
  debit_note: 'debit_note',
  receipt: 'receipt',
  payment: 'payment',
  supplier_bill: 'bill',
  opening: 'opening',
};

/** A customer's account as a letter: what was billed, what was received, and what is left. */
export async function printedStatement(
  ctx: Pick<Ctx, 'tx' | 'tenantId' | 'actor' | 'permissions'>,
  partyId: string,
  { from, to }: { from: string; to: string },
  language: PrintLanguage,
) {
  const { tx, tenantId } = ctx;
  const w = WORDS[language];
  const party = await tx.party.findFirst({
    where: { tenantId, id: partyId, isCustomer: true },
    include: { addresses: { orderBy: { position: 'asc' }, take: 1 } },
  });
  if (!party) throw notFound();
  const company = await getCompanyDetails(tx, tenantId);
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const page = await ledger(ctx, { from, to, partyId }, MAX_ENTRIES);
  if (page.nextAfter) throw new AppError('statement_too_long', 'Choose shorter dates');

  // One entry can touch the customer twice, as when a payment is partly an advance.
  const entries = new Map<string, { date: string; name: string; amount: Money }>();
  for (const row of page.items) {
    const entry = entries.get(row.journalId) ?? {
      date: row.date,
      name: [w[NAMES[row.source] ?? 'other'], row.number].filter(Boolean).join(' '),
      amount: Money.ZERO,
    };
    entry.amount = entry.amount.plus(Money.of(row.debit)).minus(Money.of(row.credit));
    entries.set(row.journalId, entry);
  }
  let balance = Money.of(page.opening);
  const rows = [...entries.values()]
    .filter((entry) => !entry.amount.isZero())
    .map(({ date, name, amount }) => {
      balance = balance.plus(amount);
      const billed = amount.compare(Money.ZERO) > 0;
      return [printDay(date), name, billed ? showAmount(amount.toString()) : '', billed ? '' : showAmount(amount.negate().toString()), showAmount(balance.toString())];
    });
  const closing = Money.of(page.closing);
  const inFavour = closing.compare(Money.ZERO) < 0;
  const place = (a: { line1: string | null; line2: string | null; city: string | null; pincode: string | null; stateCode: string | null } | undefined) =>
    a ? [a.line1, a.line2, [a.city, a.pincode].filter(Boolean).join(' '), a.stateCode ? STATE_NAMES[a.stateCode as StateCode] : null] : [];
  const address = (name: string, lines: (string | null)[], gstin: string | null) =>
    [`<b>${escape(name)}</b>`, ...lines.filter((line): line is string => !!line).map(escape), gstin ? `${w.gstin}: ${escape(gstin)}` : ''].filter(Boolean).join('<br>');
  const html = `<!doctype html><html lang="${language}"><meta charset="utf-8"><title>${w.statement}</title><style>
  body{font:10pt "Noto Sans","Noto Sans Devanagari",Arial,sans-serif;color:#111;margin:0}
  header{display:flex;justify-content:space-between;gap:8mm} h1{font-size:15pt;margin:0 0 2mm;text-align:right} .to{margin:6mm 0}
  h2{font-size:8.5pt;text-transform:uppercase;color:#555;margin:0 0 1mm} table{width:100%;border-collapse:collapse}
  th{background:#eee;text-align:left;font-size:9pt} th,td{border:1px solid #bbb;padding:1.2mm 1.6mm} tr{break-inside:avoid}
  .n{text-align:right;white-space:nowrap} .end td{font-weight:bold}
  </style><body><header><div>${address(company.legalName ?? tenant.name, place(company), company.gstin)}</div>
  <div><h1>${w.statement}</h1><div class="n">${printDay(from)} – ${printDay(to)}</div></div></header>
  <div class="to"><h2>${w.billTo}</h2>${address(party.name, place(party.addresses[0]), party.gstin)}</div>
  <table><thead><tr><th>${w.date}</th><th>${w.entry}</th><th class="n">${w.charged}</th><th class="n">${w.received}</th><th class="n">${w.balance}</th></tr></thead><tbody>
  <tr><td>${printDay(from)}</td><td>${w.opening}</td><td></td><td></td><td class="n">${showAmount(page.opening)}</td></tr>
  ${rows.map(([date = '', name = '', ...amounts]) => `<tr><td>${date}</td><td>${escape(name)}</td>${amounts.map((cell) => `<td class="n">${cell}</td>`).join('')}</tr>`).join('')}
  <tr class="end"><td>${printDay(to)}</td><td colspan="3">${inFavour ? w.credit : w.closing}</td><td class="n">₹ ${showAmount((inFavour ? closing.negate() : closing).toString())}</td></tr>
  </tbody></table></body></html>`;
  return { fileName: `statement-${from}-${to}.pdf`, data: () => pdfOf(html) };
}
