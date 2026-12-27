import { type DocumentFileList, type FileRecord, MAX_FILES_PER_RECORD, type Permission } from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Ctx } from '../../kernel/context.ts';
import { AppError, notFound } from '../../kernel/errors.ts';

/**
 * Papers kept with a document: the supplier's own bill, a signed challan. A file is added or removed; the
 * document itself never changes. See docs/adr/0037-beside-the-main-path.md.
 */

/** Who may see the files of a record, and who may add and remove them: the same people as for the record. */
export const FILE_PERMISSIONS: Record<FileRecord, { view: Permission; change: Permission }> = {
  purchase_order: { view: 'purchase_orders.view', change: 'purchase_orders.post' },
  goods_receipt: { view: 'goods_receipts.view', change: 'goods_receipts.post' },
  supplier_bill: { view: 'bills.view', change: 'bills.post' },
  supplier_credit: { view: 'bills.view', change: 'bills.post' },
  sales_order: { view: 'sales_orders.view', change: 'sales_orders.post' },
  delivery: { view: 'deliveries.view', change: 'deliveries.post' },
  sales_invoice: { view: 'invoices.view', change: 'invoices.create' },
  claim: { view: 'bills.view', change: 'bills.post' },
  dispatch: { view: 'deliveries.view', change: 'deliveries.post' },
};

function allow(ctx: Ctx, type: FileRecord, how: 'view' | 'change'): void {
  if (!ctx.permissions.has(FILE_PERMISSIONS[type][how])) throw new AppError('forbidden', 'Your role does not allow this');
}

async function exists({ tx, tenantId }: Ctx, type: FileRecord, id: string): Promise<void> {
  // The type is one of the list above, so it is a table name of ours.
  const rows = await tx.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM ${type} WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantId, id);
  if (rows.length === 0) throw notFound();
}

export async function listFiles(ctx: Ctx, type: FileRecord, recordId: string): Promise<DocumentFileList> {
  allow(ctx, type, 'view');
  await exists(ctx, type, recordId);
  const { tx, tenantId } = ctx;
  return tx.$queryRaw<DocumentFileList>`
    SELECT f.id, f.name, f.size, u.name AS "createdBy", to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "createdAt"
    FROM document_file f JOIN app_user u ON u.id = f.created_by
    WHERE f.tenant_id = ${tenantId}::uuid AND f.record_type = ${type} AND f.record_id = ${recordId}::uuid AND f.removed_at IS NULL
    ORDER BY f.created_at, f.id`;
}

/** What the file is, told from how it starts. Anything else is refused. */
function typeOf(data: Buffer): string | null {
  if (data.length < 8) return null;
  if (data.readUIntBE(0, 3) === 0xffd8ff) return 'image/jpeg';
  if (data.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (data.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

export async function addFile(ctx: Ctx, type: FileRecord, recordId: string, name: string, data: Buffer): Promise<{ id: string }> {
  allow(ctx, type, 'change');
  await exists(ctx, type, recordId);
  const { tx, tenantId, actor } = ctx;
  const contentType = typeOf(data);
  if (!contentType) throw new AppError('file_not_document', 'Send a PDF, JPEG or PNG');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`document_file:${recordId}`}, 0))`;
  const held = await tx.documentFile.count({ where: { tenantId, recordType: type, recordId, removedAt: null } });
  if (held >= MAX_FILES_PER_RECORD) throw new AppError('too_many_files', 'No room for more files here');
  const id = uuidv7();
  // A name is only a name: no folders, nothing that cannot be printed.
  const safe = name.replaceAll(/[\\/:*?"<>|\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 100) || 'file';
  await tx.documentFile.create({ data: { id, tenantId, recordType: type, recordId, name: safe, contentType, size: data.length, createdBy: actor.userId } });
  await tx.documentFileContent.create({ data: { fileId: id, tenantId, data: Uint8Array.from(data) } });
  return { id };
}

async function liveFile(ctx: Ctx, id: string, how: 'view' | 'change') {
  const row = await ctx.tx.documentFile.findFirst({ where: { tenantId: ctx.tenantId, id, removedAt: null } });
  if (!row) throw notFound();
  allow(ctx, row.recordType as FileRecord, how);
  return row;
}

export async function fileContent(ctx: Ctx, id: string): Promise<{ fileName: string; data: Buffer }> {
  const file = await liveFile(ctx, id, 'view');
  const content = await ctx.tx.documentFileContent.findUniqueOrThrow({ where: { fileId: id } });
  return { fileName: file.name, data: Buffer.from(content.data) };
}

export async function removeFile(ctx: Ctx, id: string): Promise<void> {
  await liveFile(ctx, id, 'change');
  const { tx, tenantId, actor } = ctx;
  await tx.documentFile.update({ where: { tenantId_id: { tenantId, id } }, data: { removedAt: new Date(), removedBy: actor.userId } });
  await tx.documentFileContent.deleteMany({ where: { tenantId, fileId: id } });
}
