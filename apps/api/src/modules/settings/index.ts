import {
  auditPageSchema,
  auditQuerySchema,
  createNumberSeriesSchema,
  numberSeriesSchema,
  updateNumberSeriesSchema,
} from '@erp/shared';
import { z } from 'zod';
import { companyRoute, type RouteInfo } from '../../kernel/http.ts';
import { loadPermissions } from '../identity/index.ts';
import { listAuditEvents } from './audit.ts';
import { createSeries, listSeries, updateSeries } from './series.ts';

/** Screens over kernel data: number series and the audit log. */
export const settingsRoutes: RouteInfo[] = [
  companyRoute(loadPermissions, {
    method: 'get',
    path: '/companies/{companyId}/number-series',
    summary: 'Number series and the next number in each',
    permission: 'series.view',
    response: z.array(numberSeriesSchema),
    handler: ({ tx, tenantId }) => listSeries(tx, tenantId),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: '/companies/{companyId}/number-series',
    summary: 'Add a number series',
    permission: 'series.manage',
    body: createNumberSeriesSchema,
    response: numberSeriesSchema,
    status: 201,
    handler: ({ tx, tenantId, actor, body }) => createSeries(tx, tenantId, actor, body),
  }),
  companyRoute(loadPermissions, {
    method: 'put',
    path: '/companies/{companyId}/number-series/{seriesId}',
    summary: 'Change a number series',
    permission: 'series.manage',
    params: z.object({ seriesId: z.uuid() }),
    body: updateNumberSeriesSchema,
    response: numberSeriesSchema,
    handler: ({ tx, tenantId, params, body }) => updateSeries(tx, tenantId, params.seriesId, body),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: '/companies/{companyId}/audit-events',
    summary: 'Who changed what, newest first',
    permission: 'audit.view',
    query: auditQuerySchema,
    response: auditPageSchema,
    handler: ({ tx, tenantId, query }) => listAuditEvents(tx, tenantId, query),
  }),
];
