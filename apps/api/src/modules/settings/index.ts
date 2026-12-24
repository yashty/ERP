import {
  approvalDecisionSchema,
  approvalLimitSchema,
  approvalQuerySchema,
  approvalSchema,
  auditPageSchema,
  auditQuerySchema,
  createNumberSeriesSchema,
  notificationListSchema,
  numberSeriesSchema,
  roleSchema,
  updateApprovalLimitSchema,
  updateNumberSeriesSchema,
} from '@erp/shared';
import { z } from 'zod';
import { decide, listApprovals, listLimits, updateLimit } from '../../kernel/approvals.ts';
import { companyRoute, type RouteInfo } from '../../kernel/http.ts';
import { listNotifications, markNotificationsRead } from '../../kernel/notifications.ts';
import { listRoles, loadPermissions, updateRole } from '../identity/index.ts';
import { listAuditEvents } from './audit.ts';
import { createSeries, listSeries, updateSeries } from './series.ts';

const C = '/companies/{companyId}';

/** Screens over kernel data: number series, approvals, notifications, roles and the audit log. */
export const settingsRoutes: RouteInfo[] = [
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/approvals`,
    summary: 'Documents that wait for a second person, or were decided',
    permission: null,
    query: approvalQuerySchema,
    response: z.array(approvalSchema),
    handler: ({ query, ...ctx }) => listApprovals(ctx, query),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: `${C}/approvals/{approvalId}/decision`,
    summary: 'Approve, reject or withdraw a waiting document',
    permission: null,
    params: z.object({ approvalId: z.uuid() }),
    body: approvalDecisionSchema,
    response: z.object({ documentId: z.uuid().nullable() }),
    handler: ({ params, body, ...ctx }) => decide(ctx, params.approvalId, body),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/approval-limits`,
    summary: 'Rules that send a document to a second person',
    permission: 'company.view',
    response: z.array(approvalLimitSchema),
    handler: ({ tx, tenantId }) => listLimits(tx, tenantId),
  }),
  companyRoute(loadPermissions, {
    method: 'put',
    path: `${C}/approval-limits`,
    summary: 'Change one of these rules',
    feature: 'approvals',
    permission: 'approvals.manage',
    body: updateApprovalLimitSchema,
    response: approvalLimitSchema,
    handler: ({ tx, tenantId, actor, body }) => updateLimit(tx, tenantId, actor, body),
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/notifications`,
    summary: 'Your latest notifications',
    permission: null,
    response: notificationListSchema,
    handler: ({ tx, tenantId, actor, permissions }) => listNotifications(tx, tenantId, actor.userId, permissions),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: `${C}/notifications/read`,
    summary: 'Mark your notifications as read',
    whenUnpaid: true,
    permission: null,
    response: z.object({ ok: z.literal(true) }),
    handler: async ({ tx, tenantId, actor }) => { await markNotificationsRead(tx, tenantId, actor.userId); return { ok: true as const }; },
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/roles`,
    summary: 'What each role may do',
    permission: 'users.view',
    response: z.array(roleSchema),
    handler: ({ tx, tenantId }) => listRoles(tx, tenantId),
  }),
  companyRoute(loadPermissions, {
    method: 'put',
    path: `${C}/roles`,
    summary: 'Change what a role may do',
    permission: 'users.manage',
    body: roleSchema,
    response: z.array(roleSchema),
    handler: ({ tx, tenantId, body }) => updateRole(tx, tenantId, body),
  }),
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
