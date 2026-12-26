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
    /** Why the quote is not the cheapest one. */
    choiceReason: documentTextSchema(300).default(null),
    lines: z
      .array(z.strictObject({ itemId: id, unitId: id, quantity: quantitySchema, price: priceSchema, discount }))
      .min(1)
      .max(200),
  })
  .refine((o) => !o.expectedDate || o.expectedDate >= o.date, { path: ['expectedDate'], message: 'Before the order' });
export type PurchaseOrderInput = z.infer<typeof createPurchaseOrderSchema>;
export const purchaseOrderSchema = z.object({
  ...documentHead,
  partyId: id,
  party: z.string(),
  warehouseId: id,
  warehouse: z.string(),
  expectedDate: dateSchema.nullable(),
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
  against: z.string().nullable(),
  cgst: z.string(),
  sgst: z.string(),
  igst: z.string(),
  cess: z.string(),
  total: cost,
  lines: z.array(z.object({ ...lineHead, amount: cost })),
});
export type PurchaseReturn = z.infer<typeof purchaseReturnSchema>;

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
