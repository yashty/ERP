import { GSTIN_STATUSES } from './masters.ts';
import { z } from 'zod';
import { dateSchema, moneySchema } from './accounting.ts';
import {
  batchInputSchema,
  documentHead,
  documentTextSchema,
  lineHead,
  percentSchema,
  priceSchema,
  quantitySchema,
} from './documents.ts';
import { STATE_CODES } from './gst.ts';
import { SHORT_REASONS } from './picking.ts';
import { rateSchema, TAX_TREATMENTS } from './tax.ts';

const id = z.uuid();
const money = z.string();
const taxed = { cgst: money, sgst: money, igst: money, cess: money };

/** An address such as `shop@okbank`. */
export const upiIdSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().trim().regex(/^[\w.-]{2,200}@[a-z][a-z\d.-]{1,60}$/i).nullable(),
);

/** What a UPI app opens: the payee, the exact amount and a note. The customer still confirms with a PIN. */
export function upiLink(to: { upiId: string; name: string; amount: string; note: string }): string {
  const text = (value: string, max: number) => encodeURIComponent([...value.trim()].slice(0, max).join(''));
  return `upi://pay?pa=${to.upiId}&pn=${text(to.name, 50)}&am=${to.amount}&cu=INR&tn=${text(to.note, 50)}`;
}

export const salesSettingSchema = z.object({
  roundTotal: z.boolean(),
  /** Selling to someone with dues older than this needs approval. `null`: off. */
  overdueDays: z.number().int().nullable(),
  terms: z.string().nullable(),
  bankDetails: z.string().nullable(),
  /** Where customers pay by UPI. Printed as a QR code. */
  upiId: z.string().nullable(),
  eInvoice: z.boolean(),
  /** Fewest HSN digits an item needs to be invoiced. `null`: not checked. */
  hsnDigits: z.union([z.literal(4), z.literal(6)]).nullable(),
  rowVersion: z.number().int(),
});
export type SalesSetting = z.infer<typeof salesSettingSchema>;
export const updateSalesSettingSchema = z.strictObject({
  roundTotal: z.boolean(),
  overdueDays: z.number().int().min(0).max(365).nullable(),
  terms: documentTextSchema(1000),
  bankDetails: documentTextSchema(500),
  /** Left out: stays as it is. */
  upiId: upiIdSchema.optional(),
  eInvoice: z.boolean(),
  /** Left out: stays as it is. */
  hsnDigits: z.union([z.literal(4), z.literal(6)]).nullable().optional(),
  rowVersion: z.number().int(),
});

/** What to know about a customer before selling. */
export const customerTermsSchema = z.object({
  due: money,
  overdue: money,
  /** Oldest unpaid bill, in days past its due date. */
  overdueDays: z.number().int(),
  advance: money,
  /** `null`: no limit, or not for this reader. */
  creditLeft: money.nullable(),
  /** Post-dated cheques in hand. They are not counted in the credit. */
  cheques: money,
  creditDays: z.number().int(),
  /** As last seen on the GST portal. `null`: never checked. */
  gstinStatus: z.enum(GSTIN_STATUSES).nullable(),
  addresses: z.array(z.object({ position: z.number().int(), label: z.string(), text: z.string() })),
});
export type CustomerTerms = z.infer<typeof customerTermsSchema>;
export const salePriceQuerySchema = z.object({ itemId: id, partyId: id.optional(), warehouseId: id.optional() });
export const salePriceSchema = z.object({
  /** For one of the item's own unit. `null` when no price is set. */
  price: z.string().nullable(),
  /** In stock less what is promised. `null` for services. */
  available: z.string().nullable(),
});
export type SalePrice = z.infer<typeof salePriceSchema>;

// Quotations and orders -------------------------------------------------------------------

/** Leave out for the one of the order or the customer. `null`: nobody. */
const salespersonId = id.nullable().optional();
const orderLine = z.strictObject({
  itemId: id,
  unitId: id,
  quantity: quantitySchema,
  price: priceSchema,
  discount: percentSchema.default('0'),
  /** Given free with goods that are paid for. */
  free: z.boolean().default(false),
});
/** Free goods have no price, and go with something that has one. */
const checkFree = (document: { lines: { free: boolean; price: string }[] }, ctx: z.RefinementCtx) => {
  document.lines.forEach((line, index) => {
    if (line.free && Number(line.price) !== 0) ctx.addIssue({ code: 'custom', path: ['lines', index, 'price'], message: 'Free goods have no price' });
  });
  if (document.lines.length > 0 && document.lines.every((line) => line.free)) {
    ctx.addIssue({ code: 'custom', path: ['lines'], message: 'Free goods go with goods that are paid for' });
  }
};
export const createSalesOrderSchema = z
  .strictObject({
    kind: z.enum(['quotation', 'order']),
    /** The quotation the customer agreed to. */
    quotationId: id.nullable().default(null),
    /** The quotation or order this one takes the place of: it is cancelled, or closed if goods went out. */
    replacesId: id.nullable().default(null),
    /** The long agreement an order draws from. */
    agreementId: id.nullable().default(null),
    date: dateSchema,
    partyId: id,
    warehouseId: id,
    /** Quotation: valid until. Order: wanted by. */
    dueDate: dateSchema.nullable(),
    reference: documentTextSchema(50),
    notes: documentTextSchema(500),
    salespersonId,
    lines: z.array(orderLine).min(1).max(200),
  })
  .refine((o) => o.dueDate === null || o.dueDate >= o.date, { path: ['dueDate'], message: 'Before the date' })
  .refine((o) => o.kind === 'order' || o.quotationId === null, { path: ['quotationId'], message: 'Only for orders' })
  .refine((o) => o.kind === 'order' || o.agreementId === null, { path: ['agreementId'], message: 'Only for orders' })
  .superRefine(checkFree);
export type SalesOrderInput = z.infer<typeof createSalesOrderSchema>;
export const salesOrderSchema = z.object({
  ...documentHead,
  kind: z.enum(['quotation', 'order', 'request']),
  quotation: z.string().nullable(),
  partyId: id,
  party: z.string(),
  warehouseId: id,
  warehouse: z.string(),
  dueDate: dateSchema.nullable(),
  reference: z.string().nullable(),
  salesperson: z.string().nullable(),
  salespersonId: id.nullable(),
  agreementId: id.nullable(),
  agreement: z.string().nullable(),
  total: money,
  lines: z.array(z.object({ ...lineHead, price: money, discount: money, amount: money, free: z.boolean(), pending: z.string(), trackBatch: z.boolean(), /** Nobody picks a service. */ service: z.boolean() })),
  picking: z.object({
    /** Lists that keep goods for this order. */
    lists: z.array(z.object({ id, number: z.string().nullable(), open: z.boolean() })),
    /** Picked and not sent. This is what the next invoice should hold. */
    ready: z.array(z.object({ orderLineId: id, unitId: id, quantity: z.string(), price: z.string(), batchId: id.nullable(), batch: z.string().nullable() })),
    missing: z.array(z.object({ list: z.string().nullable(), item: z.string(), quantity: z.string(), reason: z.enum(SHORT_REASONS) })),
  }),
});
export type SalesOrder = z.infer<typeof salesOrderSchema>;

// Deliveries --------------------------------------------------------------------------------

export const createDeliverySchema = z.strictObject({
  date: dateSchema,
  partyId: id,
  warehouseId: id,
  orderId: id.nullable(),
  /** Goods normally leave with an invoice, so this says why these do not. */
  reason: z.string().trim().min(3).max(200),
  reference: documentTextSchema(100),
  lines: z
    .array(
      orderLine
        .extend({ orderLineId: id.nullable().default(null), batchId: id.nullable().default(null) })
        .refine((line) => !line.free || Number(line.price) === 0, { path: ['price'], message: 'Free goods have no price' }),
    )
    .min(1)
    .max(200),
});
export type DeliveryInput = z.infer<typeof createDeliverySchema>;
export const deliverySchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  warehouseId: id,
  warehouse: z.string(),
  order: z.string().nullable(),
  reference: z.string().nullable(),
  total: money,
  lines: z.array(z.object({ ...lineHead, price: money, discount: money, amount: money, free: z.boolean(), left: z.string() })),
});
export type Delivery = z.infer<typeof deliverySchema>;
export const uninvoicedQuerySchema = z.object({ partyId: id });
export const uninvoicedSchema = z.array(
  z.object({
    id,
    delivery: z.string().nullable(),
    date: dateSchema,
    itemId: id,
    item: z.string(),
    unitId: id,
    unit: z.string(),
    left: z.string(),
    price: money,
    discount: money,
    free: z.boolean(),
  }),
);
export type Uninvoiced = z.infer<typeof uninvoicedSchema>;

// Invoices ----------------------------------------------------------------------------------

const invoiceFields = {
  date: dateSchema,
  dueDate: dateSchema,
  partyId: id,
  warehouseId: id,
  orderId: id.nullable(),
  /** The customer's order number. */
  reference: documentTextSchema(50),
  notes: documentTextSchema(500),
  /** Position of the customer's address the goods go to. `null`: the billing address. */
  shipTo: z.number().int().min(0).max(19).nullable(),
  /** That address belongs to someone else, who gets the goods on the customer's word. */
  sentToAnother: z.boolean(),
  charges: moneySchema.default('0.00'),
  salespersonId,
  lines: z
    .array(
      orderLine.extend({
        orderLineId: id.nullable().default(null),
        deliveryLineId: id.nullable().default(null),
        batchId: id.nullable().default(null),
      }),
    )
    .min(1)
    .max(200),
};
export const createInvoiceSchema = z
  .strictObject(invoiceFields)
  .refine((i) => i.dueDate >= i.date, { path: ['dueDate'], message: 'Due before the invoice date' })
  .refine((i) => !i.sentToAnother || i.shipTo !== null, { path: ['shipTo'], message: 'Choose where the goods go' })
  .superRefine(checkFree);
export type InvoiceInput = z.infer<typeof createInvoiceSchema>;

export const invoicePreviewSchema = z.object({
  placeOfSupply: z.enum(STATE_CODES).nullable(),
  goodsTotal: money,
  charges: money,
  ...taxed,
  roundOff: money,
  total: money,
  /** Why this sale would wait for a second person. */
  overCredit: money.nullable(),
  overdueDays: z.number().int().nullable(),
  /** Items sold for less than they cost. Empty for people who may not see costs. */
  belowCost: z.array(z.string()),
  /** GST rules in use are made up for testing. */
  fictional: z.boolean(),
});
export type InvoicePreview = z.infer<typeof invoicePreviewSchema>;

const address = z.object({
  name: z.string(),
  gstin: z.string().nullable(),
  lines: z.array(z.string()),
  stateCode: z.enum(STATE_CODES).nullable(),
  phone: z.string().nullable(),
});
export type PrintAddress = z.infer<typeof address>;
export const salesInvoiceSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  warehouse: z.string(),
  warehouseId: id,
  order: z.string().nullable(),
  dueDate: dateSchema,
  reference: z.string().nullable(),
  seller: address,
  billTo: address,
  shipTo: address.nullable(),
  salesperson: z.string().nullable(),
  ruleSet: z.string().nullable(),
  placeOfSupply: z.enum(STATE_CODES).nullable(),
  goodsTotal: money,
  charges: money,
  ...taxed,
  roundOff: money,
  total: money,
  outstanding: money,
  phone: z.string().nullable(),
  /** `null` when the reader may not see costs. */
  profit: money.nullable(),
  lines: z.array(
    z.object({
      ...lineHead,
      hsnCode: z.string().nullable(),
      stocked: z.boolean(),
      price: money,
      discount: money,
      amount: money,
      free: z.boolean(),
      charge: money,
      treatment: z.enum(TAX_TREATMENTS).nullable(),
      gstRate: z.string(),
      cessRate: z.string(),
      ...taxed,
      /** Not returned yet, in the unit of the line. */
      returnable: z.string(),
      /** Value before GST that no credit note has lowered yet. */
      creditable: money,
    }),
  ),
  sentBy: z.enum(['none', 'delivery']),
});
export type SalesInvoice = z.infer<typeof salesInvoiceSchema>;

// Credit and debit notes -----------------------------------------------------------------------

export const createSalesNoteSchema = z
  .strictObject({
    kind: z.enum(['credit', 'debit']),
    reason: z.enum(['return', 'price', 'discount', 'undercharged']),
    invoiceId: id,
    date: dateSchema,
    /** Without GST it is a commercial discount: the tax stays as it was. */
    withGst: z.boolean(),
    /** Returned goods go here. */
    warehouseId: id.nullable(),
    notes: documentTextSchema(500),
    lines: z
      .array(
        z.strictObject({
          lineId: id,
          /** For goods coming back. */
          quantity: quantitySchema.nullable().default(null),
          /** False: damaged, not put back into stock. */
          restock: z.boolean().default(true),
          /** For a change of price: value before GST. */
          amount: moneySchema.nullable().default(null),
        }),
      )
      .min(1)
      .max(200),
  })
  .refine((n) => (n.kind === 'debit') === (n.reason === 'undercharged'), { path: ['reason'], message: 'Does not fit' })
  .refine((n) => n.reason !== 'discount' || !n.withGst, { path: ['withGst'], message: 'A discount without GST' })
  .superRefine((n, ctx) => {
    n.lines.forEach((line, index) => {
      const goods = n.reason === 'return';
      if (goods && !line.quantity) ctx.addIssue({ code: 'custom', path: ['lines', index, 'quantity'], message: 'How many?' });
      if (!goods && (!line.amount || line.amount === '0.00')) ctx.addIssue({ code: 'custom', path: ['lines', index, 'amount'], message: 'How much?' });
    });
    if (n.reason === 'return' && n.lines.some((l) => l.restock) && !n.warehouseId) {
      ctx.addIssue({ code: 'custom', path: ['warehouseId'], message: 'Choose a warehouse' });
    }
  });
export type SalesNoteInput = z.infer<typeof createSalesNoteSchema>;
/** Goods that a customer brings back and that no invoice in the app is found for. */
export const createOldReturnSchema = z
  .strictObject({
    date: dateSchema,
    partyId: id,
    /** Where the goods came. Its GSTIN gives the credit. */
    warehouseId: id,
    /** The invoice from before the app, when it is known. GST can change only with it. */
    oldInvoiceNumber: documentTextSchema(30),
    oldInvoiceDate: dateSchema.nullable(),
    withGst: z.boolean(),
    /** Place of supply on that invoice. Empty: the state of the customer. */
    placeOfSupply: z.enum(STATE_CODES).nullable().default(null),
    notes: documentTextSchema(500),
    lines: z
      .array(
        z.strictObject({
          itemId: id,
          unitId: id,
          quantity: quantitySchema,
          /** What the customer gets back for one unit, before GST when GST changes too. */
          price: priceSchema,
          /** As printed on the old invoice, which may be an old rate. */
          gstRate: rateSchema.default('0'),
          cessRate: rateSchema.default('0'),
          /** False: damaged, not put back into stock. */
          restock: z.boolean().default(true),
          batch: batchInputSchema.nullable().default(null),
          /** What one unit is worth in stock. Empty: the average cost now. */
          cost: z.preprocess((v) => (v === '' ? null : v), priceSchema.nullable()).default(null),
        }),
      )
      .min(1)
      .max(200),
  })
  .refine((r) => (r.oldInvoiceNumber === null) === (r.oldInvoiceDate === null), { path: ['oldInvoiceDate'], message: 'Number and date' })
  .refine((r) => !r.withGst || r.oldInvoiceNumber !== null, { path: ['oldInvoiceNumber'], message: 'GST needs the old invoice' })
  .refine((r) => r.oldInvoiceDate === null || r.oldInvoiceDate <= r.date, { path: ['oldInvoiceDate'], message: 'After the return' });
export type OldReturnInput = z.infer<typeof createOldReturnSchema>;

export const salesNoteSchema = z.object({
  ...documentHead,
  kind: z.enum(['credit', 'debit']),
  reason: z.enum(['return', 'price', 'discount', 'undercharged']),
  withGst: z.boolean(),
  partyId: id,
  party: z.string(),
  /** Empty when the goods came back without one of our invoices. */
  invoiceId: id.nullable(),
  /** Then the number is the one that the customer showed, if any. */
  invoice: z.string().nullable(),
  invoiceDate: dateSchema.nullable(),
  goodsTotal: money,
  ...taxed,
  roundOff: money,
  total: money,
  phone: z.string().nullable(),
  lines: z.array(
    z.object({
      id,
      item: z.string(),
      hsnCode: z.string().nullable(),
      unit: z.string().nullable(),
      quantity: z.string().nullable(),
      restock: z.boolean(),
      amount: money,
      gstRate: z.string(),
      cessRate: z.string(),
      ...taxed,
    }),
  ),
});
export type SalesNote = z.infer<typeof salesNoteSchema>;

export const shareLinkSchema = z.object({ url: z.url(), expiresAt: z.iso.datetime() });
