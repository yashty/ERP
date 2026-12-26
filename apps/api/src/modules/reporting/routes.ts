import {
  batchFoundSchema,
  batchSearchSchema,
  createExportSchema,
  exportJobSchema,
  hideSetupSchema,
  homeSchema,
  reportListSchema,
  reportQuerySchema,
  reportResultSchema,
  REPORTS,
  setupSchema,
  traceSchema,
} from '@erp/shared';
import { z } from 'zod';
import { companyRoute, downloadSchema, type RouteInfo } from '../../kernel/http.ts';
import { loadPermissions } from '../identity/index.ts';
import { XLSX } from '../masters/index.ts';
import { downloadExport, listExports, requestExport } from './exports.ts';
import { hideSetup, home, setup } from './home.ts';
import { exportReport, listReports, runReport } from './library.ts';
import { exportTrace, searchBatches, trace } from './trace.ts';

const C = '/companies/{companyId}';
const reportParams = z.object({ report: z.enum(REPORTS) });
const batchParams = z.object({ batchId: z.uuid() });
const exportParams = z.object({ exportId: z.uuid() });

export const reportingRoutes: RouteInfo[] = [
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/trace/batches`,
    summary: 'Find a batch by its number or item, also one that is sold out',
    permission: 'production.view',
    query: batchSearchSchema,
    response: batchFoundSchema,
    handler: ({ query, ...ctx }) => searchBatches(ctx, query.q),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/trace/batches/{batchId}`,
    summary: 'Where a batch came from, what it went into, and who got it',
    permission: 'production.view',
    params: batchParams,
    response: traceSchema,
    handler: ({ params, ...ctx }) => trace(ctx, params.batchId),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/trace/batches/{batchId}/export`,
    summary: 'The trace of a batch as an Excel file',
    permission: 'data.export',
    params: batchParams,
    response: downloadSchema,
    download: { contentType: XLSX },
    handler: ({ params, ...ctx }) => exportTrace(ctx, params.batchId),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/home`,
    summary: 'What needs attention today. Parts the person may not see are null',
    permission: null,
    response: homeSchema,
    handler: (ctx) => home(ctx),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/setup`,
    summary: 'First steps of a new company, and which are done',
    permission: 'company.manage',
    response: setupSchema,
    handler: (ctx) => setup(ctx),
  }),
  companyRoute(loadPermissions, {
    method: 'put',
    path: `${C}/setup`,
    summary: 'Show or hide the first steps',
    whenUnpaid: true,
    permission: 'company.manage',
    body: hideSetupSchema,
    response: setupSchema,
    handler: ({ body, ...ctx }) => hideSetup(ctx, body.hidden),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/reports`,
    summary: 'Reports this person may run',
    permission: null,
    response: reportListSchema,
    handler: (ctx) => Promise.resolve(listReports(ctx)),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/reports/{report}`,
    summary: 'Run a report',
    // Each report needs its own right, which the service checks.
    permission: null,
    params: reportParams,
    query: reportQuerySchema,
    response: reportResultSchema,
    handler: ({ params, query, ...ctx }) => runReport(ctx, params.report, query),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/reports/{report}/export`,
    summary: 'A report as an Excel file',
    permission: 'data.export',
    params: reportParams,
    query: reportQuerySchema,
    response: downloadSchema,
    download: { contentType: XLSX },
    handler: ({ params, query, ...ctx }) => exportReport(ctx, params.report, query),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/exports`,
    summary: 'Large files made in the background',
    permission: 'data.export',
    response: z.array(exportJobSchema),
    handler: (ctx) => listExports(ctx),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: `${C}/exports`,
    summary: 'Make a file for Tally, or a full copy of the data',
    whenUnpaid: true,
    permission: 'data.export',
    body: createExportSchema,
    response: z.object({ id: z.uuid() }),
    status: 201,
    handler: ({ body, ...ctx }) => requestExport(ctx, body),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/exports/{exportId}/file`,
    summary: 'Download a finished file',
    permission: 'data.export',
    params: exportParams,
    response: downloadSchema,
    download: { contentType: 'application/zip' },
    handler: ({ params, ...ctx }) => downloadExport(ctx, params.exportId),
  }),
];
