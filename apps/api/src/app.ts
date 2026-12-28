import express, { type Express } from 'express';
import helmet from 'helmet';
import { config } from './kernel/config.ts';
import { pingDatabase } from './kernel/db.ts';
import { notFound } from './kernel/errors.ts';
import { handleError, keepRawBody, mountRoutes, requestContext, type RouteInfo } from './kernel/http.ts';
import { buildOpenApi } from './kernel/openapi.ts';
import { redis } from './kernel/redis.ts';
import { accountingRoutes } from './modules/accounting/index.ts';
import { billingRoutes } from './modules/billing/index.ts';
import { directRoutes } from './modules/direct/index.ts';
import { identityRoutes } from './modules/identity/index.ts';
import { inventoryRoutes } from './modules/inventory/index.ts';
import { mastersRoutes } from './modules/masters/index.ts';
import { procurementRoutes } from './modules/procurement/index.ts';
import { payrollRoutes } from './modules/payroll/index.ts';
import { productionRoutes } from './modules/production/index.ts';
import { reportingRoutes } from './modules/reporting/index.ts';
import { salesRoutes } from './modules/sales/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import { fileRoutes } from './modules/files/index.ts';
import { taxRoutes } from './modules/tax/index.ts';

export const routes: RouteInfo[] = [
  ...identityRoutes,
  ...mastersRoutes,
  ...accountingRoutes,
  ...inventoryRoutes,
  ...procurementRoutes,
  ...salesRoutes,
  ...directRoutes,
  ...productionRoutes,
  ...payrollRoutes,
  ...taxRoutes,
  ...fileRoutes,
  ...reportingRoutes,
  ...billingRoutes,
  ...settingsRoutes,
];

export function createApp(): Express {
  const app = express();
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');
  app.use(requestContext);
  app.use(helmet());
  app.get('/health/live', (_req, res) => void res.json({ ok: true }));
  app.get('/health/ready', async (_req, res) => {
    await Promise.all([pingDatabase(), redis.ping()]);
    res.json({ ok: true });
  });
  app.use(express.json({ limit: '1mb', verify: keepRawBody }));
  const openApi = buildOpenApi(routes);
  app.get('/api/v1/openapi.json', (_req, res) => void res.json(openApi));
  mountRoutes(app, routes);
  app.use(() => {
    throw notFound();
  });
  app.use(handleError);
  return app;
}
