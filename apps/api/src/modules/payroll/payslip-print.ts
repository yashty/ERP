import { Money, STATE_NAMES } from '@erp/shared';
import { type Ctx, fromDate } from '../../kernel/context.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { pdfOf } from '../../kernel/pdf.ts';
import { escapeHtml as escape, printDay, showAmount } from '../../kernel/show.ts';
import { getCompanyDetails } from '../masters/index.ts';
import type { PersonThen } from './files.ts';
import { rulesByCode } from './settings.ts';

const en = {
  title: 'Payslip', code: 'Code', designation: 'Work', place: 'Place', joined: 'Joined on', left: 'Last day', uan: 'UAN', esi: 'ESI number', pfCode: 'PF code', esiCode: 'ESI code',
  days: 'Days paid', of: 'of', unpaid: 'Days without pay', earnings: 'Earnings', deductions: 'Deductions', amount: 'Amount', gross: 'Total earned', taken: 'Total taken off',
  net: 'To be paid', employer: 'Paid by the company on top', wages: 'Wages under the labour codes', paid: 'Paid on', account: 'Into account', cash: 'In cash',
  note: 'Made by computer. Valid without a signature.', test: 'TEST ONLY. Made with made-up rates. Not a valid payslip.', cancelled: 'CANCELLED',
  kinds: {
    basic: 'Basic', dearness: 'Dearness allowance', allowance: 'Allowance', back_pay: 'Pay of earlier months', commission: 'Commission', overtime: 'Overtime', bonus: 'Bonus',
    other_pay: 'Other pay', gratuity: 'Gratuity', leave_pay: 'Pay for unused leave', expenses: 'Expenses paid back', pf: 'Provident fund', pension: 'Pension fund', esi: 'ESI',
    professional_tax: 'Professional tax', income_tax: 'Income tax (TDS)', salary_deduction: 'Deduction', other_deduction: 'Deduction', advance: 'Advance taken back',
  } as Record<string, string>,
};
const hi: typeof en = {
  title: 'वेतन पर्ची', code: 'कोड', designation: 'काम', place: 'जगह', joined: 'काम शुरू', left: 'आखिरी दिन', uan: 'UAN', esi: 'ESI नंबर', pfCode: 'PF कोड', esiCode: 'ESI कोड',
  days: 'वेतन वाले दिन', of: 'में से', unpaid: 'बिना वेतन के दिन', earnings: 'कमाई', deductions: 'कटौती', amount: 'रकम', gross: 'कुल कमाई', taken: 'कुल कटौती',
  net: 'देने की रकम', employer: 'कंपनी ने ऊपर से दिया', wages: 'श्रम संहिता के हिसाब से मजदूरी', paid: 'भुगतान की तारीख', account: 'खाते में', cash: 'नकद',
  note: 'कंप्यूटर से बनी। हस्ताक्षर की ज़रूरत नहीं।', test: 'केवल जाँच के लिए। बनावटी दरों से बनी। मान्य वेतन पर्ची नहीं।', cancelled: 'रद्द',
  kinds: {
    basic: 'मूल वेतन', dearness: 'महंगाई भत्ता', allowance: 'भत्ता', back_pay: 'पिछले महीनों का वेतन', commission: 'कमीशन', overtime: 'ओवरटाइम', bonus: 'बोनस',
    other_pay: 'अन्य भुगतान', gratuity: 'ग्रेच्युटी', leave_pay: 'बची छुट्टियों का पैसा', expenses: 'खर्च की वापसी', pf: 'भविष्य निधि (PF)', pension: 'पेंशन निधि', esi: 'ESI',
    professional_tax: 'प्रोफेशनल टैक्स', income_tax: 'आयकर (TDS)', salary_deduction: 'कटौती', other_deduction: 'कटौती', advance: 'एडवांस की वापसी',
  },
};
const WORDS = { en, hi };

const STYLE = `body{font:10pt "Noto Sans","Noto Sans Devanagari",Arial,sans-serif;color:#111;margin:0 .3mm 0 0} section{break-after:page} section:last-child{break-after:auto}
  h1{font-size:15pt;margin:0} h2{font-size:12pt;margin:3mm 0} .mark{border:1px solid #b00;color:#b00;padding:1mm 2mm;margin:2mm 0;font-weight:bold} small{color:#555}
  .facts{display:grid;grid-template-columns:repeat(3,1fr);gap:1.5mm 6mm;border:1px solid #bbb;padding:2mm;margin:3mm 0} .two{display:grid;grid-template-columns:1fr 1fr;gap:4mm;align-items:start}
  table{width:100%;border-collapse:collapse} th{background:#eee;text-align:left;font-size:9pt} th,td{border:1px solid #bbb;padding:1.4mm 1.6mm;vertical-align:top}
  .n{text-align:right;white-space:nowrap} .net{font-size:13pt;border:1px solid #111;padding:2mm;margin:4mm 0;display:flex;justify-content:space-between}`;

/** Payslips of a posted run, one page for each person. */
export async function printedPayslips(ctx: Ctx, runId: string, { language, employeeId }: { language: 'en' | 'hi'; employeeId?: string | undefined }) {
  const { tx, tenantId } = ctx;
  const run = await tx.payRun.findUnique({ where: { tenantId_id: { tenantId, id: runId } } });
  if (!run) throw notFound();
  if (!run.ruleSet || (run.status !== 'posted' && run.status !== 'cancelled')) throw new AppError('pay_run_stage', 'This pay run is not approved');
  const slips = await tx.payslip.findMany({
    where: { tenantId, payRunId: runId, ...(employeeId ? { employeeId } : {}) },
    include: { payslipLine_payslip: { orderBy: { lineNo: 'asc' } }, payment: true },
  });
  if (slips.length === 0) throw notFound();
  const w = WORDS[language];
  const company = await getCompanyDetails(tx, tenantId);
  const { name } = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const setting = await tx.payrollSetting.findUniqueOrThrow({ where: { tenantId } });
  const { fictional } = await rulesByCode(ctx, run.ruleSet);
  const month = new Intl.DateTimeFormat(language === 'hi' ? 'hi-IN' : 'en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(run.month);
  const address = [company.line1, company.line2, company.city, company.pincode, company.stateCode && STATE_NAMES[company.stateCode]].filter(Boolean).join(', ');

  const page = (slip: (typeof slips)[number]) => {
    const person = slip.person as unknown as PersonThen;
    const table = (side: string, title: string, total: string | null) => {
      const lines = slip.payslipLine_payslip.filter((line) => line.side === side);
      if (lines.length === 0 && total === null) return '';
      const sum = Money.sum(lines.map((line) => Money.of(line.amount.toFixed(2)))).toString();
      return `<table><thead><tr><th>${title}</th><th class="n">${w.amount}</th></tr></thead><tbody>${lines
        .map((line) => {
          const kind = w.kinds[line.kind] ?? line.kind;
          return `<tr><td>${line.name ? (line.kind === 'allowance' || line.kind.endsWith('deduction') ? escape(line.name) : `${kind}: ${escape(line.name)}`) : kind}</td><td class="n">${showAmount(line.amount.toFixed(2))}</td></tr>`;
        })
        .join('')}${total ? `<tr><td><b>${total}</b></td><td class="n"><b>${showAmount(sum)}</b></td></tr>` : ''}</tbody></table>`;
    };
    const facts: [string, string | null][] = [
      [w.code, person.code], [w.designation, person.designation], [w.place, person.warehouse], [w.joined, printDay(person.joinedOn)], [w.left, person.leftOn && printDay(person.leftOn)],
      [w.uan, person.pf ? person.uan : null], [w.pfCode, person.pf ? setting.pfCode : null], [w.esi, person.esi ? person.esiNumber : null], [w.esiCode, person.esi ? setting.esiCode : null],
      [w.days, `${slip.paidDays.toFixed()} ${w.of} ${slip.daysInMonth}`], [w.unpaid, slip.unpaidDays.isZero() ? null : slip.unpaidDays.toFixed()], [w.wages, showAmount(slip.wages.toFixed(2))],
      [w.account, slip.payBy === 'bank' ? `•••• ${slip.bankLast4 ?? ''}` : w.cash], [w.paid, slip.payment && printDay(fromDate(slip.payment.paymentDate))],
    ];
    return `<section><h1>${escape(company.legalName ?? name)}</h1><small>${escape(address)}</small>${slip.isCancelled ? `<div class="mark">${w.cancelled}</div>` : ''}${
      fictional ? `<div class="mark">${w.test}</div>` : ''}<h2>${w.title}: ${escape(month)}</h2><b>${escape(person.name)}</b>
      <div class="facts">${facts.flatMap(([label, value]) => (value ? [`<div><small>${label}</small><br>${escape(value)}</div>`] : [])).join('')}</div>
      <div class="two">${table('earning', w.earnings, w.gross)}${table('deduction', w.deductions, w.taken)}</div>
      <div class="net"><span>${w.net}</span><b>₹ ${showAmount(slip.net.toFixed(2))}</b></div>${table('employer', w.employer, null)}<p><small>${w.note}</small></p></section>`;
  };
  const pages = slips
    .toSorted((a, b) => (a.person as unknown as PersonThen).name.localeCompare((b.person as unknown as PersonThen).name))
    .map(page);
  const html = `<!doctype html><html lang="${language}"><meta charset="utf-8"><title>${w.title}</title><style>${STYLE}</style><body>${pages.join('')}</body></html>`;
  return { fileName: `payslips-${fromDate(run.month).slice(0, 7)}.pdf`, data: () => pdfOf(html) };
}
