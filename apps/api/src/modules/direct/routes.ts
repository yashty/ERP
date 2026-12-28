import { directDeliveryResultSchema, directDeliverySchema } from '@erp/shared';
import { z } from 'zod';
import { companyRoute, type RouteInfo } from '../../kernel/http.ts';
import { loadPermissions } from '../identity/index.ts';
import { directDelivery } from './direct.ts';

const C = '/companies/{companyId}';

export const directRoutes: RouteInfo[] = [
  companyRoute(loadPermissions, {
    method: 'post',
    path: `${C}/purchase-orders/{orderId}/direct-delivery`,
    summary: 'The supplier sent the goods straight to the customer',
    permission: 'goods_receipts.post',
    params: z.object({ orderId: z.uuid() }),
    body: directDeliverySchema,
    response: directDeliveryResultSchema,
    status: 201,
    handler: ({ params, body, ...ctx }) => directDelivery(ctx, params.orderId, body),
  }),
];
