import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { itemSchema } from './masters.ts';

/** Supplier bills read from a photo. What comes out is a proposal: a person checks and saves it. */

/** `not_a_bill`, `unreadable`: about the photo. `service`: the reading service. `switched_off`: meanwhile. */
export const PHOTO_PROBLEMS = ['not_a_bill', 'unreadable', 'service', 'switched_off'] as const;
export type PhotoProblem = (typeof PHOTO_PROBLEMS)[number];

export const billReaderSchema = z.object({
  /** Whether a reading service is connected on this server. */
  isConnected: z.boolean(),
  isEnabled: z.boolean(),
  /** Photos of this month. */
  used: z.number().int(),
  limit: z.number().int(),
  /** 0 until it is saved for the first time. */
  rowVersion: z.number().int(),
});
export type BillReader = z.infer<typeof billReaderSchema>;
export const updateBillReaderSchema = z.strictObject({ isEnabled: z.boolean(), rowVersion: z.number().int().min(0) });

const text = z.string().nullable();
const photoLine = z.object({
  /** As printed. */
  name: z.string(),
  /** `null`: we do not know which item this is. */
  item: itemSchema.pick({ id: true, name: true, unitId: true, packs: true, trackBatch: true, trackExpiry: true }).nullable(),
  /** `null`: the unit on the bill is none of this item's. */
  unitId: z.uuid().nullable(),
  unit: text,
  quantity: text,
  price: text,
  discount: text,
  batch: text,
  expiryDate: dateSchema.nullable(),
  mrp: text,
});
export type PhotoLine = z.infer<typeof photoLine>;
/** Only what was printed and makes sense. Everything else is `null`, for the person to fill in. */
const billDraftSchema = z.object({
  supplier: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  supplierName: text,
  supplierGstin: text,
  supplierNumber: text,
  billDate: dateSchema.nullable(),
  dueDate: dateSchema.nullable(),
  lines: z.array(photoLine),
  charges: text,
  cgst: text,
  sgst: text,
  igst: text,
  cess: text,
  total: text,
});
export type BillDraft = z.infer<typeof billDraftSchema>;

const photoHead = {
  id: z.uuid(),
  state: z.enum(['waiting', 'read', 'failed']),
  problem: z.enum(PHOTO_PROBLEMS).nullable(),
  createdAt: z.iso.datetime(),
};
/** Photos that are not entered yet. */
export const billPhotoListSchema = z.array(z.object({ ...photoHead, supplierName: text, total: text }));
export type BillPhotoList = z.infer<typeof billPhotoListSchema>;
export const billPhotoSchema = z.object({ ...photoHead, draft: billDraftSchema.nullable() });
export type BillPhoto = z.infer<typeof billPhotoSchema>;
/** The supplier, when a person chose another one: each has its own names for our items. */
export const billPhotoQuerySchema = z.object({ partyId: z.uuid().optional() });

/** "What this supplier calls … is our item …" */
export const nameItemSchema = z.strictObject({ partyId: z.uuid(), itemId: z.uuid(), line: z.number().int().min(0).max(199) });
export const photoLineSchema = photoLine;
