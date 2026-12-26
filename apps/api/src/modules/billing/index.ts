import { billingSchema, changePlanSchema, choosePlanSchema } from '@erp/shared';
import { onCompanyCreated } from '../../kernel/company-hooks.ts';
import { companyRoute, type RouteInfo, webhookRoute } from '../../kernel/http.ts';
import { loadPermissions } from '../identity/index.ts';
import { cancel, changePlan, getBilling, receiveWebhook, refresh, startTrial, subscribe } from './subscriptions.ts';

export { remindToPay, sendReminder } from './reminders.ts';
export { syncSubscription } from './subscriptions.ts';
onCompanyCreated(startTrial);

const C = '/companies/{companyId}';
const change = { permission: 'billing.manage', whenUnpaid: true, response: billingSchema } as const;

export const billingRoutes: RouteInfo[] = [
  companyRoute(loadPermissions, {
    method: 'get',
    path: `${C}/billing`,
    summary: 'The plan, what is paid, and the plans to choose from',
    permission: 'billing.view',
    response: billingSchema,
    handler: (ctx) => getBilling(ctx),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: `${C}/billing/subscribe`,
    summary: 'Choose a plan. The answer has the address of the page where it is paid',
    ...change,
    body: choosePlanSchema,
    handler: ({ body, ...ctx }) => subscribe(ctx, body),
  }),
  companyRoute(loadPermissions, {
    method: 'put',
    path: `${C}/billing/plan`,
    summary: 'Change the plan or the number of users',
    ...change,
    body: changePlanSchema,
    handler: ({ body, ...ctx }) => changePlan(ctx, body),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: `${C}/billing/cancel`,
    summary: 'Stop paying at the end of the month',
    ...change,
    handler: (ctx) => cancel(ctx),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: `${C}/billing/refresh`,
    summary: 'Ask the payment provider how the subscription stands',
    ...change,
    handler: (ctx) => refresh(ctx),
  }),
  webhookRoute({
    path: '/webhooks/razorpay',
    summary: 'Messages from Razorpay, signed by it',
    handler: receiveWebhook,
  }),
];
