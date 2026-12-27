import { z } from 'zod';
import { dateSchema, moneySchema } from './accounting.ts';
import { documentTextSchema, GST_PARTS, type GstPart } from './documents.ts';
import { STATE_CODES } from './gst.ts';
import { GST_TREATMENTS } from './masters.ts';
import { decimal, Money } from './money.ts';

/**
 * GST rules are data, never code. A rule file says who confirmed it and from which sources, and an
 * operator loads it (`npm run tax:load`). Without one, a GST-registered company cannot invoice.
 * What each entry means is explained in docs/tax-rules.md.
 */

const id = z.uuid();
export const rateSchema = z.string().trim().regex(/^\d{1,3}(\.\d{1,4})?$/);
const parts = z
  .array(z.strictObject({ part: z.enum(['cgst', 'sgst', 'igst']), share: rateSchema }))
  .min(1)
  .refine((p) => p.reduce((sum, { share }) => sum.plus(decimal(share)), decimal('0')).equals('1'), 'Shares must add up to 1');
const place = z.enum(['ship_to', 'bill_to']);
const treatment = z.enum(GST_TREATMENTS);

export const taxRulesSchema = z.strictObject({
  code: z.string().regex(/^[A-Z0-9-]{3,40}$/),
  /** Made up for testing. Refused in production, and printed on every document. */
  fictional: z.boolean(),
  effectiveFrom: dateSchema,
  confirmedBy: z.string().trim().min(3),
  confirmedOn: dateSchema,
  sources: z.array(z.strictObject({ rule: z.string().min(1), reference: z.string().min(3), url: z.url().optional() })).min(1),
  /** Rates that may be given to items from this date. */
  rates: z.array(rateSchema).min(1),
  sameState: parts,
  otherState: parts,
  /** Buyers whose supplies count as going to another state wherever they are. */
  alwaysOtherState: z.array(treatment),
  placeOfSupply: z.strictObject({
    registered: place,
    unregistered: place,
    /** Goods sent to another person on the buyer's word. */
    sentToAnother: z.strictObject({ registered: place, unregistered: place }),
    /** What to do when the address has no state. */
    noAddress: z.enum(['seller', 'refuse']),
  }),
  /**
   * From this taxable value on, an invoice to an unregistered buyer needs their address and state.
   * `null`: never. A file that says nothing asks for it on every invoice.
   */
  buyerAddressFrom: moneySchema.nullable().default('0'),
  /** Freight and packing on an invoice carry the tax of the goods. Otherwise they are refused. */
  chargesTaxedWithGoods: z.boolean(),
  /** Goods given free on an invoice beside goods that are paid for carry no GST of their own. Otherwise they are refused. */
  freeGoodsWithSale: z.boolean().default(false),
  /**
   * Goods sent to a warehouse of another GSTIN of the same company are a taxed supply at the value entered,
   * and the receiving GSTIN may take the credit. Otherwise such transfers are refused.
   */
  transfersBetweenGstins: z.boolean().default(false),
  /**
   * Goods may go to a job worker without tax when they are back within so many months. `null`: nobody has
   * confirmed how this works, so it is refused.
   */
  jobWork: z.strictObject({ inputMonths: z.number().int().min(1).max(60) }).nullable().default(null),
  /**
   * The buyer's own invoice for a purchase under reverse charge from someone without a GSTIN: how many days after
   * the goods or services came, and from when it also needs an e-invoice at businesses that make them. `null`:
   * nobody has confirmed how this works, so it is refused.
   */
  selfInvoice: z
    .strictObject({ withinDays: z.number().int().min(0).max(365), eInvoiceFrom: dateSchema.nullable() })
    .nullable()
    .default(null),
  /**
   * Credit on a bill that is not paid within so many days of its date goes back until it is paid. `null`:
   * nobody has confirmed how this works, so it is not offered.
   */
  creditBack: z.strictObject({ afterDays: z.number().int().min(1).max(730) }).nullable().default(null),
  /** Last day for a credit note with GST, in the year after the sale's financial year. `null`: no limit. */
  creditNoteUntil: z.string().regex(/^\d\d-\d\d$/).nullable(),
  /** Buyers whose invoices go to the e-invoice portal. */
  eInvoiceFor: z.array(treatment),
  /** The order in which credit pays tax, one step after another. */
  setOff: z.array(z.strictObject({ credit: z.enum(GST_PARTS), against: z.enum(GST_PARTS) })),
});
export type TaxRules = z.infer<typeof taxRulesSchema>;

export const TAX_TREATMENTS = ['taxable', 'nil', 'exempt', 'non_gst'] as const;
export type TaxTreatment = (typeof TAX_TREATMENTS)[number];
export interface TaxRate {
  treatment: TaxTreatment;
  gstRate: string;
  cessRate: string;
}
export type TaxParts = Record<GstPart, Money>;
export const NO_TAX: TaxParts = { cgst: Money.ZERO, sgst: Money.ZERO, igst: Money.ZERO, cess: Money.ZERO };

/** The state whose tax applies. `null` when it cannot be known and must be asked for. */
export function placeOfSupply(
  rules: TaxRules,
  sale: { treatment: TaxRules['alwaysOtherState'][number]; seller: string; billTo: string | null; shipTo: string | null; sentToAnother: boolean },
): string | null {
  const buyer = sale.treatment === 'unregistered' ? 'unregistered' : 'registered';
  const choice = sale.sentToAnother ? rules.placeOfSupply.sentToAnother[buyer] : rules.placeOfSupply[buyer];
  const state = choice === 'ship_to' ? (sale.shipTo ?? sale.billTo) : sale.billTo;
  return state ?? (rules.placeOfSupply.noAddress === 'seller' ? sale.seller : null);
}

/** Whether the invoice must show where the buyer is. Registered buyers are known by their GSTIN. */
export const needsBuyerAddress = (rules: TaxRules, sale: { treatment: string; taxable: Money }): boolean =>
  sale.treatment === 'unregistered' &&
  rules.buyerAddressFrom !== null &&
  !sale.taxable.isZero() &&
  sale.taxable.compare(Money.of(rules.buyerAddressFrom)) >= 0;

export const isOtherState = (rules: TaxRules, sale: { treatment: string; seller: string; place: string }): boolean =>
  sale.seller !== sale.place || rules.alwaysOtherState.some((t) => t === sale.treatment);

/** Tax on one line, each part rounded once. */
export function taxOn(rules: TaxRules, taxable: Money, rate: TaxRate, otherState: boolean): TaxParts {
  if (rate.treatment !== 'taxable') return NO_TAX;
  const tax = { ...NO_TAX, cess: taxable.percent(rate.cessRate) };
  for (const { part, share } of otherState ? rules.otherState : rules.sameState) {
    tax[part] = taxable.percent(decimal(rate.gstRate).times(decimal(share)));
  }
  return tax;
}

export const sumOfTax = (tax: TaxParts): Money => Money.sum(GST_PARTS.map((part) => tax[part]));

/** Uses credit against tax in the order of the rules. */
export function setOff(rules: TaxRules, owed: TaxParts, credit: TaxParts) {
  const left = { ...owed };
  const unused = { ...credit };
  for (const step of rules.setOff) {
    if (unused[step.credit].compare(Money.ZERO) <= 0 || left[step.against].compare(Money.ZERO) <= 0) continue;
    const used = unused[step.credit].compare(left[step.against]) < 0 ? unused[step.credit] : left[step.against];
    unused[step.credit] = unused[step.credit].minus(used);
    left[step.against] = left[step.against].minus(used);
  }
  return { toPay: left, creditUsed: Object.fromEntries(GST_PARTS.map((p) => [p, credit[p].minus(unused[p])])) as TaxParts };
}

// Item rates ----------------------------------------------------------------------------

const rateFields = { treatment: z.enum(TAX_TREATMENTS), gstRate: rateSchema, cessRate: rateSchema };
export const taxStatusSchema = z.object({
  /** `null`: no confirmed rules are loaded for today. */
  ruleSet: z.object({ code: z.string(), fictional: z.boolean(), confirmedBy: z.string(), confirmedOn: dateSchema }).nullable(),
  rates: z.array(z.string()),
  scheme: z.string().nullable(),
  /** Items for sale without a rate. */
  itemsWithoutRate: z.number().int(),
  eDocuments: z.enum(['none', 'test', 'live']),
});
export type TaxStatus = z.infer<typeof taxStatusSchema>;
export const itemRateQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  show: z.enum(['missing', 'all']).default('all'),
  after: z.string().regex(/^\d{1,9}$/).optional(),
});
export const itemRatePageSchema = z.object({
  items: z.array(
    z.object({
      itemId: id,
      name: z.string(),
      hsnCode: z.string().nullable(),
      rate: z.object({ ...rateFields, from: dateSchema }).nullable(),
      /** A change that is already entered for later. */
      next: z.object({ ...rateFields, from: dateSchema }).nullable(),
    }),
  ),
  nextAfter: z.string().nullable(),
});
export type ItemRateRow = z.infer<typeof itemRatePageSchema>['items'][number];
export const setItemRatesSchema = z
  .strictObject({ itemIds: z.array(id).min(1).max(500), from: dateSchema, ...rateFields })
  .refine((r) => r.treatment === 'taxable' || (Number(r.gstRate) === 0 && Number(r.cessRate) === 0), { path: ['gstRate'] });

// GST summaries -------------------------------------------------------------------------

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
/** Whose figures. Empty: the main GSTIN. */
const ofGstin = { gstRegistrationId: id.optional() };
export const ofGstinQuerySchema = z.object(ofGstin);
export const gstMonthQuerySchema = z.object({ month: monthSchema, ...ofGstin });
const amounts = { taxable: z.string(), cgst: z.string(), sgst: z.string(), igst: z.string(), cess: z.string() };
export const gstMonthSchema = z.object({
  month: monthSchema,
  /** Registered buyers: every document. */
  registered: z.array(
    z.object({
      sourceId: id,
      kind: z.enum(['sales_invoice', 'credit_note', 'debit_note', 'stock_transfer']),
      number: z.string().nullable(),
      date: dateSchema,
      name: z.string(),
      gstin: z.string().nullable(),
      place: z.enum(STATE_CODES).nullable(),
      rate: z.string(),
      ...amounts,
      total: z.string(),
    }),
  ),
  /** Unregistered buyers: totals by place and rate. */
  unregistered: z.array(z.object({ place: z.enum(STATE_CODES).nullable(), rate: z.string(), ...amounts })),
  hsn: z.array(
    z.object({ registered: z.boolean(), hsn: z.string().nullable(), unit: z.string(), rate: z.string(), quantity: z.string(), ...amounts }),
  ),
  untaxed: z.array(z.object({ treatment: z.enum(TAX_TREATMENTS), taxable: z.string() })),
  numbers: z.array(
    z.object({ kind: z.string(), from: z.string(), to: z.string(), count: z.number().int(), cancelled: z.number().int() }),
  ),
  outward: z.object(amounts),
  /** Credit accepted this month, and purchases still waiting for the supplier's data. */
  accepted: z.object(amounts),
  waiting: z.object(amounts),
  reverseCharge: z.string(),
  /** Credit given back this month because suppliers are not paid, less what was claimed again. */
  givenBack: z.object(amounts),
  setoff: z.object({
    done: z.object({ id, journalId: id }).nullable(),
    owed: z.object({ cgst: z.string(), sgst: z.string(), igst: z.string(), cess: z.string() }),
    credit: z.object({ cgst: z.string(), sgst: z.string(), igst: z.string(), cess: z.string() }),
    toPay: z.object({ cgst: z.string(), sgst: z.string(), igst: z.string(), cess: z.string() }),
  }),
});
export type GstMonth = z.infer<typeof gstMonthSchema>;
export const setoffSchema = z.strictObject({ month: monthSchema, gstRegistrationId: id.nullable().default(null) });

export const TAX_DUES = ['gst', 'reverseCharge', 'tds'] as const;
export const taxDuesSchema = z.object({ gst: z.string(), reverseCharge: z.string(), tds: z.string() });
export const createTaxPaymentSchema = z
  .strictObject({
    date: dateSchema,
    moneyAccountId: id,
    reference: documentTextSchema(50),
    /** Whose GST. Income tax is paid by the company as a whole. */
    gstRegistrationId: id.nullable().default(null),
    gst: moneySchema,
    reverseCharge: moneySchema,
    tds: moneySchema,
    interest: moneySchema,
  })
  .refine((p) => [p.gst, p.reverseCharge, p.tds, p.interest].some((v) => v !== '0.00'), { path: ['gst'], message: 'Enter an amount' });
export type TaxPaymentInput = z.infer<typeof createTaxPaymentSchema>;
export const taxPaymentListSchema = z.array(
  z.object({
    id,
    number: z.string().nullable(),
    date: dateSchema,
    gstin: z.string().nullable(),
    reference: z.string().nullable(),
    gst: z.string(),
    reverseCharge: z.string(),
    tds: z.string(),
    interest: z.string(),
    cancelled: z.boolean(),
  }),
);

// GSTR-2B --------------------------------------------------------------------------------

export const INPUT_MATCHES = ['same', 'differs', 'only_books', 'only_portal', 'accepted'] as const;
export const inputMatchSchema = z.object({
  match: z.enum(INPUT_MATCHES),
  /** Ours. */
  documentId: id.nullable(),
  sourceType: z.enum(['supplier_bill', 'purchase_return', 'stock_transfer', 'supplier_credit']).nullable(),
  sourceId: id.nullable(),
  /** The portal's. */
  lineId: id.nullable(),
  supplier: z.string(),
  gstin: z.string().nullable(),
  number: z.string().nullable(),
  date: dateSchema,
  ours: z.object(amounts).nullable(),
  portal: z.object(amounts).nullable(),
  reverseCharge: z.boolean(),
  acceptedOn: dateSchema.nullable(),
  note: z.string().nullable(),
});
export type InputMatch = z.infer<typeof inputMatchSchema>;
export const inputMatchListSchema = z.object({ items: z.array(inputMatchSchema), nextAfter: z.string().nullable() });
export const inputMatchQuerySchema = z.object({
  show: z.enum(['open', ...INPUT_MATCHES]).default('open'),
  ...ofGstin,
  after: z.string().regex(/^\d{1,9}$/).optional(),
});
export const acceptInputSchema = z.strictObject({
  date: dateSchema,
  documents: z
    .array(
      z.strictObject({
        documentId: id,
        lineId: id.nullable(),
        /** Needed when the portal has no such line, or other amounts. */
        note: documentTextSchema(300).default(null),
      }),
    )
    .min(1)
    .max(200),
});
export const undoAcceptSchema = z.strictObject({ date: dateSchema, reason: z.string().trim().min(3).max(300) });

// E-invoices and e-way bills ---------------------------------------------------------------

export const E_DOCUMENT_STATES = ['waiting', 'accepted', 'refused', 'cancelling', 'cancelled'] as const;
export const eDocumentSchema = z.object({
  id,
  kind: z.enum(['e_invoice', 'e_way_bill']),
  sourceType: z.enum(['sales_invoice', 'sales_note', 'stock_transfer']),
  sourceId: id,
  documentNumber: z.string(),
  buyer: z.string(),
  status: z.enum(E_DOCUMENT_STATES),
  referenceNumber: z.string().nullable(),
  acknowledgedAt: z.iso.datetime().nullable(),
  validUntil: z.iso.datetime().nullable(),
  /** What the portal said, or why it could not be reached. */
  problem: z.string().nullable(),
  /** All automatic tries are used up. */
  stuck: z.boolean(),
  isTest: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type EDocument = z.infer<typeof eDocumentSchema>;
export const eDocumentQuerySchema = z.object({ show: z.enum(['problems', 'all']).default('all'), sourceId: id.optional() });
export const eDocumentListSchema = z.array(eDocumentSchema);
export const cancelEDocumentSchema = z.strictObject({ reason: z.string().trim().min(3).max(100) });
export const eWayBillSchema = z
  .strictObject({
    distanceKm: z.number().int().min(1).max(4000),
    vehicleNumber: z.preprocess(
      (v) => (typeof v === 'string' ? v.replaceAll(/[\s-]/g, '').toUpperCase() || null : v),
      z.string().regex(/^[A-Z0-9]{4,15}$/).nullable(),
    ),
    transporterId: documentTextSchema(15),
  })
  .refine((e) => e.vehicleNumber !== null || e.transporterId !== null, { path: ['vehicleNumber'], message: 'Give a vehicle or a transporter' });
export type EWayBillInput = z.infer<typeof eWayBillSchema>;

// Credit given back ----------------------------------------------------------------------

export const creditBackSchema = z.object({
  /** `false`: no confirmed rule says when credit goes back. */
  confirmed: z.boolean(),
  rows: z.array(
    z.object({
      documentId: z.uuid(),
      party: z.string(),
      supplierNumber: z.string(),
      billDate: dateSchema,
      unpaid: z.string(),
      /** Above zero: to give back. Below zero: to claim again. */
      cgst: z.string(),
      sgst: z.string(),
      igst: z.string(),
      cess: z.string(),
    }),
  ),
});
export type CreditBack = z.infer<typeof creditBackSchema>;
export const postCreditBackSchema = z.strictObject({ documentId: z.uuid(), date: dateSchema });
