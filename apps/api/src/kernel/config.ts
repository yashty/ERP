import { z } from 'zod';

/** Defaults suit local development only. Production refuses to start with them. */
const DEV = {
  DATABASE_URL: 'postgresql://erp_app:dev-only-app@localhost:5432/erp',
  DISPATCHER_DATABASE_URL: 'postgresql://erp_dispatcher:dev-only-dispatcher@localhost:5432/erp',
  REDIS_URL: 'redis://localhost:6379',
  WEB_ORIGIN: 'http://localhost:3000',
  OIDC_ISSUER: 'http://localhost:8080/realms/erp',
  OIDC_CLIENT_ID: 'erp-server',
  OIDC_CLIENT_SECRET: 'dev-only-client-secret',
  APP_SECRET: 'dev-only-app-secret-please-change-me',
  SMTP_URL: 'smtp://localhost:1025',
  MAIL_FROM: 'ERP <no-reply@localhost>',
};

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  LOG_LEVEL: z.string().default('info'),
  /** How many reverse proxies sit in front of the API; needed for real client addresses. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),
  DATABASE_URL: z.string(),
  DISPATCHER_DATABASE_URL: z.string(),
  REDIS_URL: z.string(),
  WEB_ORIGIN: z.url(),
  OIDC_ISSUER: z.url(),
  OIDC_CLIENT_ID: z.string(),
  OIDC_CLIENT_SECRET: z.string(),
  APP_SECRET: z.string().min(32),
  SMTP_URL: z.string(),
  MAIL_FROM: z.string(),
});
export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  if (env.NODE_ENV !== 'production') return schema.parse({ ...DEV, ...env });
  const config = schema.parse(env);
  const bad = Object.entries(config)
    .filter(([, value]) => String(value).includes('dev-only'))
    .map(([key]) => key);
  if (bad.length > 0) throw new Error(`Development secrets used in production: ${bad.join(', ')}`);
  for (const key of ['WEB_ORIGIN', 'OIDC_ISSUER'] as const) {
    if (!config[key].startsWith('https://')) throw new Error(`${key} must use https in production`);
  }
  return config;
}

export const config = loadConfig(process.env);
