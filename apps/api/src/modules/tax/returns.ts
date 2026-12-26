import {
  type CalendarDate,
  GST_PARTS,
  type GstAmounts,
  type GstMonth,
  Money,
  setOff,
  sumOfTax,
  type TaxParts,
  type TaxPaymentInput,
  todayInIndia,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import type { Prisma } from '../../kernel/db.ts';
import { lockDocument, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { accountIds, type AccountRole, type PostLine, postJournal, reverseJournal } from '../accounting/index.ts';
import { chosenRegistration, getCompanyDetails, writeSheets } from '../masters/index.ts';
import { rulesOn } from './rules.ts';

/** Figures for the monthly GST returns. The app does not file them. */

function monthEnds(month: string): { from: CalendarDate; to: CalendarDate } {
  const [year = 0, number = 0] = month.split('-').map(Number);
  return { from: `${month}-01`, to: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10) };
}

const textOf = (tax: TaxParts) => Object.fromEntries(GST_PARTS.map((part) => [part, tax[part].toString()])) as GstAmounts;

/** Rows of one GSTIN. In every table an empty registration means the main one. */
const ofGstin = (registration: string | null) => sql`gst_registration_id IS NOT DISTINCT FROM ${registration}::uuid`;

/** What each account stood at, as money we owe (credit) or hold (debit). */
async function balances({ tx, tenantId }: Ctx, roles: AccountRole[], to: CalendarDate, of: Prisma.Sql = sql`TRUE`): Promise<Map<string, Money>> {
  const ids = await accountIds({ tx, tenantId }, roles);
  const rows = await tx.$queryRaw<{ id: string; balance: string }[]>`
    SELECT l.account_id AS id, sum(l.debit - l.credit)::text AS balance FROM journal_line l
    JOIN journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
    WHERE l.tenant_id = ${tenantId}::uuid AND l.account_id = ANY (${[...ids.values()]}::uuid[]) AND j.posting_date <= ${to}::date AND ${of}
    GROUP BY l.account_id`;
  const byId = new Map(rows.map((row) => [row.id, Money.of(row.balance)]));
  return new Map(roles.map((role) => [role, byId.get(ids.get(role) ?? '') ?? Money.ZERO]));
}

/** Tax owed, credit held, and what is left to pay after using the credit in the order of the rules. */
async function planSetoff(ctx: Ctx, to: CalendarDate, registration: string | null) {
  const held = await balances(ctx, GST_PARTS.flatMap((part): AccountRole[] => [`output_${part}`, `input_${part}`]), to, ofGstin(registration));
  const read = (kind: 'output' | 'input') =>
    Object.fromEntries(
      GST_PARTS.map((part) => {
        const value = held.get(`${kind}_${part}`) ?? Money.ZERO;
        return [part, kind === 'output' ? value.negate() : value];
      }),
    ) as TaxParts;
  const owed = read('output');
  const credit = read('input');
  const rules = await rulesOn(ctx, to);
  return { owed, credit, ...(rules ? setOff(rules, owed, credit) : { toPay: owed, creditUsed: null }) };
}

interface MonthQuery {
  month: string;
  gstRegistrationId?: string | null | undefined;
}

export async function gstMonth(ctx: Ctx, query: MonthQuery): Promise<GstMonth> {
  const { tx, tenantId } = ctx;
  const { month } = query;
  const registration = await chosenRegistration(ctx, query.gstRegistrationId);
  const mine = ofGstin(registration);
  const { from, to } = monthEnds(month);
  // A cancelled document and its mirror image add up to nothing, so it drops out by itself.
  const registered = await tx.$queryRaw<GstMonth['registered']>`
    SELECT e.source_id AS "sourceId", e.source_type AS kind, n.formatted AS number, min(e.entry_date)::text AS date,
      min(e.party_name) AS name, min(e.gstin) AS gstin, min(e.place_of_supply) AS place, trim_scale(e.gst_rate)::text AS rate,
      sum(e.taxable)::text AS taxable, sum(e.cgst)::text AS cgst, sum(e.sgst)::text AS sgst, sum(e.igst)::text AS igst,
      sum(e.cess)::text AS cess, min(e.document_total)::text AS total
    FROM tax_entry e LEFT JOIN document_number n ON n.tenant_id = e.tenant_id AND n.document_id = e.source_id
    WHERE e.tenant_id = ${tenantId}::uuid AND e.entry_date BETWEEN ${from}::date AND ${to}::date AND e.gstin IS NOT NULL AND e.${mine}
      AND NOT EXISTS (SELECT 1 FROM tax_entry c WHERE c.tenant_id = e.tenant_id AND c.source_id = e.source_id AND c.is_cancellation)
    GROUP BY e.source_id, e.source_type, n.formatted, e.gst_rate ORDER BY e.source_type = 'sales_invoice' DESC, min(e.entry_date), n.formatted, e.gst_rate`;
  const unregistered = await tx.$queryRaw<GstMonth['unregistered']>`
    SELECT place_of_supply AS place, trim_scale(gst_rate)::text AS rate, sum(taxable)::text AS taxable, sum(cgst)::text AS cgst,
      sum(sgst)::text AS sgst, sum(igst)::text AS igst, sum(cess)::text AS cess
    FROM tax_entry WHERE tenant_id = ${tenantId}::uuid AND entry_date BETWEEN ${from}::date AND ${to}::date AND gstin IS NULL AND ${mine}
    GROUP BY place_of_supply, gst_rate HAVING sum(taxable) <> 0 OR sum(cgst + sgst + igst + cess) <> 0
    ORDER BY place_of_supply, gst_rate`;
  const hsn = await tx.$queryRaw<GstMonth['hsn']>`
    SELECT gstin IS NOT NULL AS registered, hsn_code AS hsn, unit_code AS unit, trim_scale(gst_rate)::text AS rate,
      trim_scale(sum(quantity))::text AS quantity, sum(taxable)::text AS taxable, sum(cgst)::text AS cgst, sum(sgst)::text AS sgst,
      sum(igst)::text AS igst, sum(cess)::text AS cess
    FROM tax_entry WHERE tenant_id = ${tenantId}::uuid AND entry_date BETWEEN ${from}::date AND ${to}::date AND ${mine}
    GROUP BY 1, 2, 3, gst_rate HAVING sum(taxable) <> 0 OR sum(quantity) <> 0 ORDER BY 1 DESC, 2, 3, gst_rate`;
  const untaxed = await tx.$queryRaw<GstMonth['untaxed']>`
    SELECT treatment, sum(taxable)::text AS taxable FROM tax_entry
    WHERE tenant_id = ${tenantId}::uuid AND entry_date BETWEEN ${from}::date AND ${to}::date AND treatment <> 'taxable' AND ${mine}
    GROUP BY treatment HAVING sum(taxable) <> 0 ORDER BY 1`;
  const numbers = await tx.$queryRaw<GstMonth['numbers']>`
    WITH e AS (SELECT source_id, source_type, bool_or(is_cancellation) AS cancelled FROM tax_entry
      WHERE tenant_id = ${tenantId}::uuid AND entry_date BETWEEN ${from}::date AND ${to}::date AND ${mine} GROUP BY 1, 2
      -- Our own invoices for purchases under reverse charge are counted with the documents issued.
      UNION ALL SELECT id, 'self_invoice', is_cancelled FROM self_invoice
      WHERE tenant_id = ${tenantId}::uuid AND invoice_date BETWEEN ${from}::date AND ${to}::date AND ${mine})
    SELECT e.source_type AS kind, (array_agg(n.formatted ORDER BY n.number))[1] AS "from",
      (array_agg(n.formatted ORDER BY n.number DESC))[1] AS "to", count(*)::int AS count,
      (count(*) FILTER (WHERE e.cancelled))::int AS cancelled
    FROM e JOIN document_number n ON n.tenant_id = ${tenantId}::uuid AND n.document_id = e.source_id
    GROUP BY e.source_type, n.series_id, n.financial_year ORDER BY 1, 2`;
  type Sums = GstMonth['outward'];
  const [outward] = await tx.$queryRaw<Sums[]>`
    SELECT coalesce(sum(taxable), 0)::numeric(18,2)::text AS taxable, coalesce(sum(cgst), 0)::numeric(18,2)::text AS cgst,
      coalesce(sum(sgst), 0)::numeric(18,2)::text AS sgst, coalesce(sum(igst), 0)::numeric(18,2)::text AS igst,
      coalesce(sum(cess), 0)::numeric(18,2)::text AS cess
    FROM tax_entry WHERE tenant_id = ${tenantId}::uuid AND entry_date BETWEEN ${from}::date AND ${to}::date AND ${mine}`;
  const inputs = async (accepted: boolean) => {
    const [row] = await tx.$queryRaw<Sums[]>`
      SELECT coalesce(sum(s * taxable), 0)::numeric(18,2)::text AS taxable, coalesce(sum(s * cgst), 0)::numeric(18,2)::text AS cgst,
        coalesce(sum(s * sgst), 0)::numeric(18,2)::text AS sgst, coalesce(sum(s * igst), 0)::numeric(18,2)::text AS igst,
        coalesce(sum(s * cess), 0)::numeric(18,2)::text AS cess
      FROM (SELECT *, CASE WHEN source_type IN ('purchase_return', 'supplier_credit') THEN -1 ELSE 1 END AS s FROM input_document
        WHERE tenant_id = ${tenantId}::uuid AND NOT is_cancelled AND ${mine}
          AND CASE WHEN ${accepted} THEN accepted_on BETWEEN ${from}::date AND ${to}::date
            ELSE document_date <= ${to}::date AND (accepted_on IS NULL OR accepted_on > ${to}::date) END) d`;
    return row;
  };
  const accepted = await inputs(true);
  const waiting = await inputs(false);
  if (!outward || !accepted || !waiting) throw new Error('No totals');
  const [givenBack] = await tx.$queryRaw<Sums[]>`
    SELECT '0.00' AS taxable, coalesce(sum(cgst), 0)::numeric(18,2)::text AS cgst, coalesce(sum(sgst), 0)::numeric(18,2)::text AS sgst,
      coalesce(sum(igst), 0)::numeric(18,2)::text AS igst, coalesce(sum(cess), 0)::numeric(18,2)::text AS cess
    FROM itc_reversal WHERE tenant_id = ${tenantId}::uuid AND entry_date BETWEEN ${from}::date AND ${to}::date AND ${mine}`;
  if (!givenBack) throw new Error('No totals');
  const plan = await planSetoff(ctx, to, registration);
  const done = await tx.gstSetoff.findFirst({ where: { tenantId, gstRegistrationId: registration, month: toDate(from), isCancelled: false } });
  const reverse = (await balances(ctx, ['reverse_charge_payable'], to, mine)).get('reverse_charge_payable') ?? Money.ZERO;
  return {
    month,
    registered,
    unregistered,
    hsn,
    untaxed,
    numbers,
    outward,
    accepted,
    waiting,
    reverseCharge: reverse.negate().toString(),
    givenBack,
    setoff: {
      done: done && { id: done.id, journalId: done.journalId },
      owed: textOf(plan.owed),
      credit: textOf(plan.credit),
      toPay: textOf(plan.toPay),
    },
  };
}

export async function exportGstMonth(ctx: Ctx, query: MonthQuery) {
  const data = await gstMonth(ctx, query);
  const { gstin } = await getCompanyDetails(ctx.tx, ctx.tenantId, query.gstRegistrationId ?? null);
  const amounts = (row: GstMonth['outward']) => [row.taxable, row.cgst, row.sgst, row.igst, row.cess].map(Number);
  const titles = ['Taxable value', 'CGST', 'SGST', 'IGST', 'Cess'];
  return {
    fileName: `gst-${[gstin, query.month].filter(Boolean).join('-')}.xlsx`,
    data: await writeSheets([
      {
        name: 'Registered buyers',
        headers: ['Type', 'Number', 'Date', 'Buyer', 'GSTIN', 'Place of supply', 'Rate %', ...titles, 'Document total'],
        rows: data.registered.map((r) => [r.kind, r.number, r.date, r.name, r.gstin, r.place, Number(r.rate), ...amounts(r), Number(r.total)]),
      },
      {
        name: 'Unregistered buyers',
        headers: ['Place of supply', 'Rate %', ...titles],
        rows: data.unregistered.map((r) => [r.place, Number(r.rate), ...amounts(r)]),
      },
      {
        name: 'HSN',
        headers: ['Buyers', 'HSN', 'Unit', 'Rate %', 'Quantity', ...titles],
        rows: data.hsn.map((r) => [r.registered ? 'Registered' : 'Unregistered', r.hsn, r.unit, Number(r.rate), Number(r.quantity), ...amounts(r)]),
      },
      {
        name: 'Numbers used',
        headers: ['Type', 'From', 'To', 'Count', 'Cancelled'],
        rows: data.numbers.map((r) => [r.kind, r.from, r.to, r.count, r.cancelled]),
      },
      {
        name: 'Totals',
        headers: ['', ...titles],
        rows: [
          ['Sales', ...amounts(data.outward)],
          ['Credit accepted this month', ...amounts(data.accepted)],
          ['Purchases waiting for supplier data', ...amounts(data.waiting)],
          ['Credit given back, suppliers not paid', ...amounts(data.givenBack)],
        ],
      },
    ]),
  };
}

/** Uses the credit held against the tax owed at the end of a month. The rest becomes GST to pay. */
export async function postSetoff(ctx: Ctx, input: MonthQuery): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const { month } = input;
  const gstRegistrationId = await chosenRegistration(ctx, input.gstRegistrationId);
  const { from, to } = monthEnds(month);
  if (to >= todayInIndia()) throw invalid('month', 'This month is not over');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`gst-setoff:${tenantId}`}, 0))`;
  const later = await tx.gstSetoff.findFirst({ where: { tenantId, gstRegistrationId, isCancelled: false, month: { gte: toDate(from) } } });
  if (later) throw new AppError('conflict', 'This or a later month is already done');
  const { owed, creditUsed, toPay } = await planSetoff(ctx, to, gstRegistrationId);
  if (!creditUsed) throw new AppError('gst_rules_missing', 'No confirmed GST rules are loaded');
  if (sumOfTax(owed).compare(Money.ZERO) <= 0) throw new AppError('nothing_to_post', 'No GST is owed');
  const id = uuidv7();
  const lines = GST_PARTS.flatMap((part): PostLine[] => {
    // More was given back than sold: that stays for the next month.
    const due = owed[part].compare(Money.ZERO) > 0 ? owed[part] : Money.ZERO;
    return [
      { account: `output_${part}`, debit: due },
      { account: `input_${part}`, credit: creditUsed[part] },
      { account: 'gst_payable', credit: due.isZero() ? Money.ZERO : toPay[part] },
    ];
  });
  const journalId = await postJournal(ctx, { date: to, source: { type: 'gst_setoff', id }, narration: null, gstRegistrationId, lines });
  await tx.gstSetoff.create({ data: { id, tenantId, month: toDate(from), gstRegistrationId, journalId, createdBy: actor.userId } });
  const { formatted } = await issueNumber(tx, tenantId, { type: 'journal', id: journalId, date: to });
  return { id, number: formatted };
}

export async function cancelSetoff(ctx: Ctx, id: string, { date, reason }: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'gst_setoff', id);
  const row = await tx.gstSetoff.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id } } });
  await reverseJournal(ctx, row.journalId, { date, narration: reason });
  await tx.gstSetoff.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}

// Paying the government ------------------------------------------------------------------

const DUE_ROLES = { gst: 'gst_payable', reverseCharge: 'reverse_charge_payable', tds: 'tds_payable' } as const;

/** GST is owed by each GSTIN, income tax by the company. */
export async function taxDues(ctx: Ctx, gstRegistrationId?: string | null, to: CalendarDate = todayInIndia()) {
  const mine = ofGstin(await chosenRegistration(ctx, gstRegistrationId));
  const held = new Map([
    ...(await balances(ctx, [DUE_ROLES.gst, DUE_ROLES.reverseCharge], to, mine)),
    ...(await balances(ctx, [DUE_ROLES.tds], to)),
  ]);
  const due = (role: AccountRole) => (held.get(role) ?? Money.ZERO).negate().toString();
  return { gst: due('gst_payable'), reverseCharge: due('reverse_charge_payable'), tds: due('tds_payable') };
}

export async function createTaxPayment(ctx: Ctx, input: TaxPaymentInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const money = await tx.account.findFirst({ where: { tenantId, id: input.moneyAccountId, isActive: true } });
  if (!money?.moneyKind) throw invalid('moneyAccountId', 'Choose a cash or bank account');
  // Two payments at once must not pay the same due twice.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`tax-payment:${tenantId}`}, 0))`;
  const gstRegistrationId = await chosenRegistration(ctx, input.gstRegistrationId);
  const dues = await taxDues(ctx, gstRegistrationId, input.date);
  for (const kind of ['gst', 'reverseCharge', 'tds'] as const) {
    if (Money.of(input[kind]).compare(Money.of(dues[kind])) > 0 && input[kind] !== '0.00') throw invalid(kind, 'More than is due');
  }
  const id = uuidv7();
  await tx.taxPayment.create({
    data: {
      id,
      tenantId,
      paymentDate: toDate(input.date),
      moneyAccountId: money.id,
      gstRegistrationId,
      reference: input.reference,
      gst: input.gst,
      reverseCharge: input.reverseCharge,
      tds: input.tds,
      interest: input.interest,
      createdBy: actor.userId,
    },
  });
  const total = Money.sum([input.gst, input.reverseCharge, input.tds, input.interest].map((v) => Money.of(v)));
  await postJournal(ctx, {
    date: input.date,
    source: { type: 'tax_payment', id },
    narration: input.reference,
    gstRegistrationId,
    lines: [
      { account: 'gst_payable', debit: Money.of(input.gst) },
      { account: 'reverse_charge_payable', debit: Money.of(input.reverseCharge) },
      { account: 'tds_payable', debit: Money.of(input.tds) },
      { account: 'interest_late_fee', debit: Money.of(input.interest) },
      { account: { id: money.id }, credit: total, memo: input.reference },
    ],
  });
  const { formatted } = await issueNumber(tx, tenantId, { type: 'payment', id, date: input.date });
  return { id, number: formatted };
}

export async function listTaxPayments({ tx, tenantId }: Ctx) {
  const rows = await tx.taxPayment.findMany({ where: { tenantId }, include: { gstRegistration: true }, orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }], take: 100 });
  const main = await getCompanyDetails(tx, tenantId);
  const numbers = new Map(
    (await tx.documentNumber.findMany({ where: { tenantId, documentId: { in: rows.map((r) => r.id) } } })).map((n) => [n.documentId, n.formatted]),
  );
  return rows.map((row) => ({
    id: row.id,
    number: numbers.get(row.id) ?? null,
    date: fromDate(row.paymentDate),
    gstin: row.gstRegistration?.gstin ?? main.gstin,
    reference: row.reference,
    gst: row.gst.toFixed(2),
    reverseCharge: row.reverseCharge.toFixed(2),
    tds: row.tds.toFixed(2),
    interest: row.interest.toFixed(2),
    cancelled: row.isCancelled,
  }));
}

export async function cancelTaxPayment(ctx: Ctx, id: string, { date, reason }: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'tax_payment', id);
  const journal = await tx.journal.findFirst({ where: { tenantId, sourceType: 'tax_payment', sourceId: id, reversesId: null } });
  if (!journal) throw notFound();
  await reverseJournal(ctx, journal.id, { date, narration: reason });
  await tx.taxPayment.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}
