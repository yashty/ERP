import { z } from 'zod';

/** Files kept with a document. */

export const FILE_RECORDS = ['purchase_order', 'goods_receipt', 'supplier_bill', 'supplier_credit', 'sales_order', 'delivery', 'sales_invoice', 'claim', 'dispatch'] as const;
export type FileRecord = (typeof FILE_RECORDS)[number];
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILES_PER_RECORD = 10;

export const documentFileListSchema = z.array(
  z.object({ id: z.uuid(), name: z.string(), size: z.number().int(), createdBy: z.string(), createdAt: z.string() }),
);
export type DocumentFileList = z.infer<typeof documentFileListSchema>;
export const addFileQuerySchema = z.strictObject({ name: z.string().trim().min(1).max(100) });
