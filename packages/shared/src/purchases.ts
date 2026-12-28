import { z } from 'zod';
import { dateSchema, moneySchema, positiveMoneySchema } from './accounting.ts';
import {
  batchInputSchema,
  documentHead,
  documentTextSchema,
  gstAmounts,
  lineHead,
  percentSchema,
  priceSchema,
  quantitySchema,
} from './documents.ts';
import { rateSchema } from './tax.ts';

const id = z.uuid();
const discount = percentSchema.default('0');
const cost = z.string().nullable();

export const createPurchaseOrderSchema = z
  .strictObject({
    date: dateSchema,
    partyId: id,
    warehouseId: id,
    expectedDate: dateSchema.nullable(),
    notes: documentTextSchema(1000),
    /** The quote the order is made from. Its prices must be kept. */
    supplierQuoteId: id.nullable().default(null),
    /** The order this one takes the place of: it is cancelled, or closed if goods came for it. */
    replacesId: id.nullable().default(null),
    /** The long agreement the order draws from. Its prices must be kept and its quantities not passed. */
    agreementId: id.nullable().default(null),
    /** The customer's order whose goods the supplier sends straight to the customer. */
    salesOrderId: id.nullable().default(null),
    /** Why the quote is not the cheapest one. */
    choiceReason: documentTextSchema(300).default(null),
    lines: z
      .array(z.strictObject({ itemId: id, unitId: id, quantity: quantitySchema, price: priceSchema, discount, salesOrderLineId: id.nullable().default(null) }))
      .min(1)
      .max(200),
  })
  .refine((o) => !o.expectedDate || o.expectedDate >= o.date, { path: ['expectedDate'], message: 'Before the order' });
export type PurchaseOrderInput = z.infer<typeof createPurchaseOrderSchema>;
export const purchaseOrderSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  phone: z.string().nullable(),
  warehouseId: id,
  warehouse: z.string(),
  expectedDate: dateSchema.nullable(),
  agreementId: id.nullable(),
  agreement: z.string().nullable(),
  /** Set when the supplier sends the goods straight to this customer. */
  salesOrder: z.object({ id, number: z.string().nullable(), customer: z.string() }).nullable(),
  total: cost,
  lines: z.array(
    z.object({
      ...lineHead,
      price: cost,
      discount: z.string(),
      amount: cost,
      /** Still to come, in the unit of the line. */
      pending: z.string(),
      trackBatch: z.boolean(),
      trackExpiry: z.boolean(),
      salesOrderLineId: id.nullable(),
    }),
  ),
});
export type PurchaseOrder = z.infer<typeof purchaseOrderSchema>;

export const createGoodsReceiptSchema = z.strictObject({
  date: dateSchema,
  partyId: id,
  warehouseId: id,
  orderId: id.nullable(),
  /** The supplier's delivery note. */
  reference: documentTextSchema(50),
  notes: documentTextSchema(500),
  lines: z
    .array(
      z
        .strictObject({
          orderLineId: id.nullable(),
          itemId: id,
          unitId: id,
          quantity: quantitySchema,
          /** Taken from the order when there is one. */
          price: z.preprocess((v) => (v === '' ? null : v), priceSchema.nullable()),
          batch: batchInputSchema.nullable(),
        })
        .refine((l) => l.orderLineId !== null || l.price !== null, { path: ['price'], message: 'Enter the price' }),
    )
    .min(1)
    .max(200),
});
export type GoodsReceiptInput = z.infer<typeof createGoodsReceiptSchema>;
export const goodsReceiptSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  warehouse: z.string(),
  order: z.object({ id, number: z.string().nullable() }).nullable(),
  reference: z.string().nullable(),
  total: cost,
  lines: z.array(
    z.object({
      ...lineHead,
      price: cost,
      amount: cost,
      /** Not billed and not returned, in the unit of the line. */
      left: z.string(),
    }),
  ),
});
export type GoodsReceipt = z.infer<typeof goodsReceiptSchema>;

/** Goods received that no bill, or only a part of one, has come for. */
export const unbilledSchema = z.array(
  z.object({
    ...lineHead,
    receiptId: id,
    receipt: z.string().nullable(),
    date: dateSchema,
    price: z.string(),
    discount: z.string(),
    /** Not billed and not returned, in the unit of the line. */
    left: z.string(),
  }),
);
export type Unbilled = z.infer<typeof unbilledSchema>;
export const unbilledQuerySchema = z.object({ partyId: id });
/** Goods made by a job worker that no bill has come for. */
export const unbilledWorkSchema = z.array(
  z.object({
    entryId: id,
    number: z.string().nullable(),
    date: dateSchema,
    item: z.string(),
    unit: z.string(),
    left: z.string(),
    /** As agreed in the order. */
    price: z.string(),
  }),
);
export type UnbilledWork = z.infer<typeof unbilledWorkSchema>;

const billLine = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('receipt'), receiptLineId: id, quantity: quantitySchema, price: priceSchema, discount }),
  z.strictObject({
    kind: z.literal('goods'),
    itemId: id,
    unitId: id,
    quantity: quantitySchema,
    price: priceSchema,
    discount,
    batch: batchInputSchema.nullable(),
  }),
  z.strictObject({
    kind: z.literal('expense'),
    accountId: id,
    description: documentTextSchema(200),
    amount: positiveMoneySchema,
  }),
  /** What a job worker charges for goods that came back finished, in the item's own unit. */
  z.strictObject({ kind: z.literal('work'), entryId: id, quantity: quantitySchema, price: priceSchema }),
]);
export type BillLineInput = z.infer<typeof billLine>;
export const createBillSchema = z
  .strictObject({
    /** The day it is entered in the books. */
    date: dateSchema,
    partyId: id,
    supplierNumber: z.string().trim().min(1).max(50),
    billDate: dateSchema,
    dueDate: dateSchema,
    /** Needed when goods come with the bill. */
    warehouseId: id.nullable(),
    /** Our GSTIN on the bill, when no goods tell it. Empty: the main one. */
    gstRegistrationId: id.nullable().default(null),
    notes: documentTextSchema(500),
    lines: z.array(billLine).min(1).max(200),
    charges: moneySchema.default('0.00'),
    chargesTo: z.enum(['stock', 'expense']).default('stock'),
    ...gstAmounts,
    /** False when the law gives no credit for this GST. It then becomes part of the cost. */
    creditAllowed: z.boolean().default(true),
    reverseCharge: z.boolean().default(false),
    /** The total printed on the bill. */
    total: positiveMoneySchema,
    /** Income tax held back from the supplier. */
    tds: moneySchema.default('0.00'),
  })
  .refine((b) => b.billDate <= b.date, { path: ['billDate'], message: 'After the entry date' })
  .refine((b) => b.dueDate >= b.billDate, { path: ['dueDate'], message: 'Before the bill date' })
  .refine((b) => b.warehouseId !== null || !b.lines.some((l) => l.kind === 'goods'), {
    path: ['warehouseId'],
    message: 'Choose a warehouse',
  });
export type BillInput = z.infer<typeof createBillSchema>;
export const billSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  supplierNumber: z.string(),
  billDate: dateSchema,
  dueDate: dateSchema,
  goodsTotal: z.string(),
  charges: z.string(),
  cgst: z.string(),
  sgst: z.string(),
  igst: z.string(),
  cess: z.string(),
  creditAllowed: z.boolean(),
  reverseCharge: z.boolean(),
  roundOff: z.string(),
  total: z.string(),
  tds: z.string(),
  /** Our GSTIN that the bill was made out to. */
  ownGstin: z.string().nullable(),
  outstanding: z.string(),
  lines: z.array(
    z.object({
      id,
      kind: z.enum(['receipt', 'goods', 'expense', 'work']),
      itemId: id.nullable(),
      name: z.string(),
      unit: z.string().nullable(),
      unitId: id.nullable(),
      quantity: z.string().nullable(),
      /** What can still go back, in the unit of the line. */
      returnable: z.string().nullable(),
      /** What the supplier can still take off the price, in rupees. */
      creditable: z.string(),
      batch: z.string().nullable(),
      price: z.string().nullable(),
      discount: z.string(),
      amount: z.string(),
      /** Billed more or less than the goods were received at. */
      difference: z.string(),
    }),
  ),
});
export type Bill = z.infer<typeof billSchema>;

export const createPurchaseReturnSchema = z
  .strictObject({
    date: dateSchema,
    /** Goods not billed yet go back against the receipt, others against the bill. */
    receiptId: id.nullable(),
    billId: id.nullable(),
    reason: z.string().trim().min(3).max(300),
    lines: z.array(z.strictObject({ lineId: id, quantity: quantitySchema })).min(1).max(200),
    ...gstAmounts,
  })
  .refine((r) => (r.receiptId === null) !== (r.billId === null), { path: ['billId'], message: 'Choose one' })
  .refine((r) => new Set(r.lines.map((l) => l.lineId)).size === r.lines.length, { path: ['lines'], message: 'Twice' });
export type PurchaseReturnInput = z.infer<typeof createPurchaseReturnSchema>;
export const purchaseReturnSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  phone: z.string().nullable(),
  against: z.string().nullable(),
  cgst: z.string(),
  sgst: z.string(),
  igst: z.string(),
  cess: z.string(),
  total: cost,
  lines: z.array(z.object({ ...lineHead, amount: cost })),
});
export type PurchaseReturn = z.infer<typeof purchaseReturnSchema>;

export const SUPPLIER_CREDIT_REASONS = ['price', 'discount', 'scheme'] as const;
/** A supplier takes money off and no goods go back. */
export const createSupplierCreditSchema = z
  .strictObject({
    date: dateSchema,
    partyId: id,
    /** Empty: for purchases in general, as with a discount for the year. */
    billId: id.nullable(),
    /** Our GSTIN on the credit note, when no bill tells it. Empty: the main one. */
    gstRegistrationId: id.nullable().default(null),
    reason: z.enum(SUPPLIER_CREDIT_REASONS),
    /** The supplier's credit note. Needed when GST changes. */
    supplierNumber: documentTextSchema(50),
    supplierDate: dateSchema.nullable(),
    notes: documentTextSchema(500),
    /** Before GST. For a price difference the lines say it. */
    amount: positiveMoneySchema.nullable(),
    lines: z.array(z.strictObject({ lineId: id, amount: positiveMoneySchema })).max(200).default([]),
    ...gstAmounts,
    /** Whether credit was taken for this GST. A bill says so itself. */
    creditTaken: z.boolean().default(true),
  })
  .refine((c) => c.reason !== 'price' || c.billId !== null, { path: ['billId'], message: 'Choose the bill' })
  .refine((c) => (c.reason === 'price') === (c.amount === null), { path: ['amount'], message: 'How much?' })
  .refine((c) => (c.reason === 'price') === c.lines.length > 0, { path: ['lines'], message: 'How much, and for what?' })
  .refine((c) => new Set(c.lines.map((l) => l.lineId)).size === c.lines.length, { path: ['lines'], message: 'Twice' })
  .refine((c) => (c.supplierNumber === null) === (c.supplierDate === null), { path: ['supplierDate'], message: 'Number and date' })
  .refine((c) => c.supplierDate === null || c.supplierDate <= c.date, { path: ['supplierDate'], message: 'After the entry date' })
  .refine((c) => c.supplierNumber !== null || [c.cgst, c.sgst, c.igst, c.cess].every((part) => part === '0.00'), {
    path: ['supplierNumber'],
    message: 'GST needs the credit note of the supplier',
  });
export type SupplierCreditInput = z.infer<typeof createSupplierCreditSchema>;
export const supplierCreditSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  phone: z.string().nullable(),
  reason: z.enum(SUPPLIER_CREDIT_REASONS),
  bill: z.object({ id, number: z.string().nullable(), supplierNumber: z.string(), date: dateSchema }).nullable(),
  supplierNumber: z.string().nullable(),
  supplierDate: dateSchema.nullable(),
  goodsTotal: z.string(),
  cgst: z.string(),
  sgst: z.string(),
  igst: z.string(),
  cess: z.string(),
  creditAllowed: z.boolean(),
  total: z.string(),
  lines: z.array(z.object({ id, name: z.string(), amount: z.string() })),
});
export type SupplierCredit = z.infer<typeof supplierCreditSchema>;

const hsnCode = z.string().trim().regex(/^(\d{4}|\d{6}|\d{8})$/);
/** Our own invoice for a purchase under reverse charge from someone without a GSTIN. */
export const createSelfInvoiceSchema = z
  .strictObject({
    date: dateSchema,
    billId: id,
    lines: z
      .array(z.strictObject({ lineId: id, hsnCode, gstRate: rateSchema, cessRate: rateSchema.default('0') }))
      .min(1)
      .max(200),
  })
  .refine((s) => new Set(s.lines.map((l) => l.lineId)).size === s.lines.length, { path: ['lines'], message: 'Twice' });
export type SelfInvoiceInput = z.infer<typeof createSelfInvoiceSchema>;
export const selfInvoiceSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  bill: z.object({ id, number: z.string().nullable(), supplierNumber: z.string() }),
  /** Businesses that make e-invoices must also report this one, on the portal themselves. */
  needsEInvoice: z.boolean(),
  irn: z.string().nullable(),
  irnDate: dateSchema.nullable(),
  taxable: z.string(),
  cgst: z.string(),
  sgst: z.string(),
  igst: z.string(),
  cess: z.string(),
  lines: z.array(
    z.object({ id, name: z.string(), hsnCode: z.string(), taxable: z.string(), gstRate: z.string(), cessRate: z.string() }),
  ),
});
export type SelfInvoice = z.infer<typeof selfInvoiceSchema>;
/** The number the e-invoice portal gave, or `null` to take back one that was cancelled there. */
export const selfInvoiceIrnSchema = z
  .strictObject({
    irn: z.string().trim().toLowerCase().regex(/^[0-9a-f]{64}$/).nullable(),
    date: dateSchema.nullable(),
  })
  .refine((v) => (v.irn === null) === (v.date === null), { path: ['date'], message: 'With the number' });
/** Self-invoices that do not count yet, because the portal has not given them a number. */
export const selfInvoicesWaitingSchema = z.array(
  z.object({ id, number: z.string().nullable(), party: z.string(), date: dateSchema, total: z.string() }),
);
export type SelfInvoicesWaiting = z.infer<typeof selfInvoicesWaitingSchema>;
/** Bills under reverse charge that still need one, the most urgent first. */
export const selfInvoicesDueSchema = z.array(
  z.object({
    billId: id,
    number: z.string().nullable(),
    supplierNumber: z.string(),
    party: z.string(),
    /** When the goods or services came. */
    receivedOn: dateSchema,
    /** `null` while no confirmed rule says how long there is. */
    lastDay: dateSchema.nullable(),
    taxable: z.string(),
    gst: z.string(),
    lines: z.array(
      z.object({
        lineId: id,
        name: z.string(),
        taxable: z.string(),
        /** As kept with the item, to start from. */
        hsnCode: z.string().nullable(),
        gstRate: z.string().nullable(),
        cessRate: z.string().nullable(),
      }),
    ),
  }),
);
export type SelfInvoicesDue = z.infer<typeof selfInvoicesDueSchema>;

/** Items under their reorder level, with what is already on order. */
export const reorderListSchema = z.array(
  z.object({
    itemId: id,
    name: z.string(),
    unitId: id,
    unit: z.string(),
    inStock: z.string(),
    onOrder: z.string(),
    level: z.string(),
    orderQuantity: z.string(),
    lastSupplier: z.object({ id, name: z.string(), price: z.string() }).nullable(),
  }),
);
export type ReorderList = z.infer<typeof reorderListSchema>;

/** Freight from somebody else's bill, moved into the cost of goods. */
export const createFreightChargeSchema = z
  .strictObject({
    date: dateSchema,
    sourceLineId: id,
    receiptId: id.nullable(),
    billId: id.nullable(),
    amount: positiveMoneySchema,
    notes: z.string().trim().max(500).nullable(),
  })
  .refine((f) => (f.receiptId === null) !== (f.billId === null), { path: ['receiptId'], message: 'Choose the goods' });
export type FreightChargeInput = z.infer<typeof createFreightChargeSchema>;
export const freightChoicesSchema = z.object({
  sources: z.array(
    z.object({ lineId: id, supplierNumber: z.string(), party: z.string(), date: dateSchema, description: z.string(), left: z.string() }),
  ),
  targets: z.array(
    z.object({ type: z.enum(['receipt', 'bill']), id, number: z.string().nullable(), party: z.string(), date: dateSchema, value: z.string() }),
  ),
});
export type FreightChoices = z.infer<typeof freightChoicesSchema>;
export const freightChargeSchema = z.object({
  ...documentHead,
  party: z.string(),
  supplierNumber: z.string(),
  /** The number of the receipt or bill that brought the goods. */
  goods: z.string().nullable(),
  amount: z.string(),
  lines: z.array(z.object({ id, name: z.string(), quantity: z.string(), unit: z.string(), amount: z.string() })),
});
export type FreightCharge = z.infer<typeof freightChargeSchema>;

/** Days to pay a micro or small supplier: section 15 of the MSMED Act. */
export const MSME_DAYS = { withoutAgreement: 15, most: 45 } as const;
export const smallSupplierSchema = z
  .strictObject({
    size: z.enum(['micro', 'small']).nullable(),
    udyamNumber: z.string().trim().toUpperCase().regex(/^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/).nullable(),
    agreedDays: z.number().int().min(1).max(MSME_DAYS.most).nullable(),
  })
  .refine((s) => s.size !== null || (s.udyamNumber === null && s.agreedDays === null), { path: ['size'], message: 'Choose the size' });
export type SmallSupplierInput = z.infer<typeof smallSupplierSchema>;
export const smallSuppliersSchema = z.object({
  suppliers: z.array(
    z.object({ partyId: id, name: z.string(), size: z.enum(['micro', 'small']), udyamNumber: z.string().nullable(), agreedDays: z.number().int().nullable() }),
  ),
  dues: z.array(
    z.object({
      billId: id,
      party: z.string(),
      supplierNumber: z.string(),
      number: z.string().nullable(),
      receivedOn: dateSchema,
      lastDay: dateSchema,
      late: z.boolean(),
      outstanding: z.string(),
    }),
  ),
});
export type SmallSuppliers = z.infer<typeof smallSuppliersSchema>;

/** The supplier has sent the goods of an order straight to our customer. */
export const directDeliverySchema = z.strictObject({
  date: dateSchema,
  /** The transporter or the supplier's delivery note. */
  reference: documentTextSchema(50),
  lines: z
    .array(z.strictObject({ orderLineId: id, quantity: quantitySchema, batch: batchInputSchema.nullable() }))
    .min(1)
    .max(200)
    .refine((lines) => new Set(lines.map((line) => line.orderLineId)).size === lines.length, { message: 'Twice' }),
});
export type DirectDeliveryInput = z.infer<typeof directDeliverySchema>;
export const directDeliveryResultSchema = z.object({ receipt: z.string(), delivery: z.string() });
