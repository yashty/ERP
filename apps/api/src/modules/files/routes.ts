import { addFileQuerySchema, createdSchema, documentFileListSchema, FILE_RECORDS, MAX_FILE_BYTES } from '@erp/shared';
import { z } from 'zod';
import { companyRoute, downloadSchema, type RouteInfo } from '../../kernel/http.ts';
import { loadPermissions } from '../identity/index.ts';
import { addFile, FILE_PERMISSIONS, fileContent, listFiles, removeFile } from './files.ts';

const C = '/companies/{companyId}';
const OK = { ok: true } as const;
const record = z.object({ recordType: z.enum(FILE_RECORDS), recordId: z.uuid() });
/** Any of these opens the route; the kind of record then decides. */
const VIEW = [...new Set(Object.values(FILE_PERMISSIONS).map((p) => p.view))];
const CHANGE = [...new Set(Object.values(FILE_PERMISSIONS).map((p) => p.change))];

export const fileRoutes: RouteInfo[] = [
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/files/{recordType}/{recordId}`,
    summary: 'The files kept with a document',
    permission: VIEW,
    params: record,
    response: documentFileListSchema,
    handler: ({ params, ...ctx }) => listFiles(ctx, params.recordType, params.recordId),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: `${C}/files/{recordType}/{recordId}`,
    summary: 'Keep a PDF or photo with a document',
    permission: CHANGE,
    params: record,
    query: addFileQuerySchema,
    upload: { contentType: '*/*', maxBytes: MAX_FILE_BYTES, wrongType: 'file_not_document' },
    response: createdSchema.pick({ id: true }),
    status: 201,
    handler: ({ params, query, file, ...ctx }) => addFile(ctx, params.recordType, params.recordId, query.name, file),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/file-contents/{fileId}`,
    summary: 'One file',
    permission: VIEW,
    params: z.object({ fileId: z.uuid() }),
    download: { contentType: 'application/octet-stream' },
    response: downloadSchema,
    handler: ({ params, ...ctx }) => fileContent(ctx, params.fileId),
  }),
  companyRoute(loadPermissions, {
    method: 'delete',
    path: `${C}/file-contents/{fileId}`,
    summary: 'Remove a file from a document',
    permission: CHANGE,
    params: z.object({ fileId: z.uuid() }),
    response: z.object({ ok: z.literal(true) }),
    handler: async ({ params, ...ctx }) => { await removeFile(ctx, params.fileId); return OK; },
  }),
];
