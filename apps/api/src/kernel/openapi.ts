import { OpenAPIRegistry, OpenApiGeneratorV31, type RouteConfig } from '@asteasolutions/zod-to-openapi';
import { errorResponseSchema } from '@erp/shared';
import { z } from 'zod';
import type { RouteInfo } from './http.ts';

const binary = { type: 'string', format: 'binary' } as const;

export function buildOpenApi(routes: readonly RouteInfo[]) {
  const registry = new OpenAPIRegistry();
  const cookie = registry.registerComponent('securitySchemes', 'session', {
    type: 'apiKey',
    in: 'cookie',
    name: 'erp_session',
  });
  const companyParam = z.object({ companyId: z.uuid() });
  for (const route of routes) {
    const params = [route.scope === 'company' ? companyParam : null, route.params]
      .filter((s): s is z.ZodObject => s instanceof z.ZodObject)
      .reduce<z.ZodObject | undefined>((a, b) => (a ? a.extend(b.shape) : b), undefined);
    const request: NonNullable<RouteConfig['request']> = {
      ...(params ? { params } : {}),
      ...(route.query instanceof z.ZodObject ? { query: route.query } : {}),
      ...(route.upload
        ? { body: { content: { [route.upload.contentType]: { schema: binary } } } }
        : {}),
      ...(route.body ? { body: { content: { 'application/json': { schema: route.body } } } } : {}),
      ...(route.method === 'get' || route.scope === 'public'
        ? {}
        : { headers: z.object({ 'Idempotency-Key': z.string(), 'X-CSRF-Token': z.string() }) }),
    };
    registry.registerPath({
      method: route.method,
      path: route.path,
      summary: route.summary,
      security: route.scope === 'public' ? [] : [{ [cookie.name]: [] }],
      ...(route.permission
        ? { description: `Needs permission \`${[route.permission].flat().join('` or `')}\`.` }
        : {}),
      request,
      responses: {
        [route.status]: {
          description: 'Success',
          content: route.download
            ? { [route.download.contentType]: { schema: binary } }
            : { 'application/json': { schema: route.response } },
        },
        default: {
          description: 'Error',
          content: { 'application/json': { schema: errorResponseSchema } },
        },
      },
    });
  }
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'ERP API', version: '1' },
    servers: [{ url: '/api/v1' }],
  });
}
