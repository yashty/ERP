import { z } from 'zod';
import { dateSchema, moneySchema } from './accounting.ts';
import { documentHead, documentTextSchema, lineHead, percentSchema, priceSchema, quantitySchema } from './documents.ts';

/** Asking before buying: requisitions, requests for quotation and what suppliers answer. */

const id = z.uuid();
const askedLines = z
  .array(z.strictObject({ itemId: id, unitId: id, quantity: quantitySchema }))
  .min(1)
  .max(100);

export const createRequisitionSchema = z
  .strictObject({
    date: dateSchema,
    warehouseId: id,
    neededBy: dateSchema.nullable(),
    notes: documentTextSchema(500),
    lines: askedLines,
  })
  .refine((r) => !r.neededBy || r.neededBy >= r.date, { path: ['neededBy'], message: 'Before the request' });
export type RequisitionInput = z.infer<typeof createRequisitionSchema>;

export const requisitionSchema = z.object({
  ...documentHead,
  warehouseId: id,
  warehouse: z.string(),
  neededBy: dateSchema.nullable(),
  /** The live request for quotation made from it. */
  rfq: z.object({ id, number: z.string().nullable() }).nullable(),
  lines: z.array(z.object(lineHead)),
});
export type Requisition = z.infer<typeof requisitionSchema>;

export const createRfqSchema = z
  .strictObject({
    date: dateSchema,
    requisitionId: id.nullable(),
    warehouseId: id,
    replyBy: dateSchema.nullable(),
    notes: documentTextSchema(1000),
    supplierIds: z.array(id).min(1).max(10),
    lines: askedLines,
  })
  .refine((r) => !r.replyBy || r.replyBy >= r.date, { path: ['replyBy'], message: 'Before the request' })
  .refine((r) => new Set(r.supplierIds).size === r.supplierIds.length, { path: ['supplierIds'], message: 'Twice' });
export type RfqInput = z.infer<typeof createRfqSchema>;

const quoteFields = z
  .strictObject({
    partyId: id,
    date: dateSchema,
    /** The number on the supplier's quote. */
    reference: documentTextSchema(50),
    validUntil: dateSchema.nullable(),
    deliveryDays: z.number().int().min(0).max(365).nullable(),
    paymentTerms: documentTextSchema(200),
    freight: moneySchema.default('0.00'),
    notes: documentTextSchema(500),
    /** Lines the supplier did not quote are left out. */
    lines: z
      .array(z.strictObject({ rfqLineId: id, price: priceSchema, discount: percentSchema.default('0'), gstRate: percentSchema.default('0') }))
      .min(1)
      .max(100),
  });
const eachLineOnce = (q: { lines: { rfqLineId: string }[] }) => new Set(q.lines.map((l) => l.rfqLineId)).size === q.lines.length;
export const supplierQuoteSchema = quoteFields
  .refine((q) => !q.validUntil || q.validUntil >= q.date, { path: ['validUntil'], message: 'Before the quote' })
  .refine(eachLineOnce, { path: ['lines'], message: 'Twice' });
export type SupplierQuoteInput = z.infer<typeof supplierQuoteSchema>;

export const rfqOrderSchema = z.strictObject({
  quoteId: id,
  date: dateSchema,
  reason: documentTextSchema(300),
});
export type RfqOrderInput = z.infer<typeof rfqOrderSchema>;

export const RFQ_LANGUAGES = ['en', 'hi'] as const;
export const rfqSendSchema = z.strictObject({ partyId: id, language: z.enum(RFQ_LANGUAGES).default('en') });

export const RFQ_EMAIL_STATES = ['none', 'waiting', 'sent', 'failed'] as const;

export const rfqQuoteSchema = z.object({
  id,
  date: dateSchema,
  reference: z.string().nullable(),
  validUntil: dateSchema.nullable(),
  expired: z.boolean(),
  /** Sent by the supplier through their link. */
  bySupplier: z.boolean(),
  deliveryDays: z.number().nullable(),
  paymentTerms: z.string().nullable(),
  notes: z.string().nullable(),
  freight: z.string(),
  /** Goods before GST. */
  goods: z.string(),
  gst: z.string(),
  /** What the supplier is paid. */
  total: z.string(),
  /** What it costs the company: without GST that it can claim back. */
  cost: z.string(),
  /** Every line is quoted. */
  complete: z.boolean(),
  lowest: z.boolean(),
  lines: z.array(
    z.object({
      rfqLineId: id,
      price: z.string(),
      discount: z.string(),
      gstRate: z.string(),
      amount: z.string(),
      lowest: z.boolean(),
    }),
  ),
});
export type RfqQuote = z.infer<typeof rfqQuoteSchema>;

export const rfqSchema = z.object({
  ...documentHead,
  requisition: z.object({ id, number: z.string().nullable() }).nullable(),
  warehouseId: id,
  warehouse: z.string(),
  replyBy: dateSchema.nullable(),
  /** The order made from one of the quotes. */
  order: z.object({ id, number: z.string().nullable(), quoteId: id, reason: z.string().nullable() }).nullable(),
  lines: z.array(z.object(lineHead)),
  suppliers: z.array(
    z.object({
      partyId: id,
      name: z.string(),
      email: z.string().nullable(),
      phone: z.string().nullable(),
      emailState: z.enum(RFQ_EMAIL_STATES),
      emailedAt: z.string().nullable(),
      quote: rfqQuoteSchema.nullable(),
      /** The supplier's own page, while it takes answers. */
      link: z.string().nullable(),
    }),
  ),
});
export type Rfq = z.infer<typeof rfqSchema>;

// The supplier's own page, opened by a link ------------------------------------------------

const token = z.string().max(300);
export const supplierPartySchema = z.strictObject({ partyId: id });
export const supplierLinkSchema = z.object({ url: z.string().nullable() });
export const quoteOpenSchema = z.strictObject({ token });
/** What a supplier types: a quote without saying who or when, which the link and the server know. */
export const quoteSendSchema = quoteFields
  .omit({ partyId: true, date: true })
  .extend({ token })
  .refine(eachLineOnce, { path: ['lines'], message: 'Twice' });
/** The same, as the page checks it before sending. */
export const quoteReplySchema = quoteFields.omit({ partyId: true, date: true }).refine(eachLineOnce, { path: ['lines'], message: 'Twice' });
export const quotePageSchema = z.object({
  buyer: z.object({ name: z.string(), contact: z.string().nullable() }),
  supplier: z.string(),
  number: z.string(),
  deliverTo: z.string(),
  notes: z.string().nullable(),
  closesOn: z.string(),
  lines: z.array(z.object({ id: z.string(), item: z.string(), quantity: z.string(), unit: z.string() })),
  quote: z
    .object({
      sentAt: z.string(),
      reference: z.string().nullable(),
      validUntil: z.string().nullable(),
      deliveryDays: z.number().nullable(),
      paymentTerms: z.string().nullable(),
      freight: z.string(),
      notes: z.string().nullable(),
      lines: z.array(z.object({ rfqLineId: z.string(), price: z.string(), discount: z.string(), gstRate: z.string() })),
    })
    .nullable(),
});

export type SupplierLink = z.infer<typeof supplierLinkSchema>;
export type QuotePage = z.infer<typeof quotePageSchema>;
export type SupplierReply = Omit<z.output<typeof quoteSendSchema>, 'token'>;
