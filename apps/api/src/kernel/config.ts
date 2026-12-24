import { z } from 'zod';

/** Defaults suit local development only. Production refuses to start with them. */
const DEV = {
  DATABASE_URL: 'postgresql://erp_app:dev-only-app@localhost:5432/erp',
  DISPATCHER_DATABASE_URL: 'postgresql://erp_dispatcher:dev-only-dispatcher@localhost:5432/erp',
  REDIS_URL: 'redis://localhost:6379',
  WEB_ORIGIN: 'http://localhost:3000',
  APP_SECRET: 'dev-only-app-secret-please-change-me',
  DATA_KEY: 'ZGV2LW9ubHktZGF0YS1rZXktcGxlYXNlLWNoYW5nZSE=',
  SMTP_URL: 'smtp://localhost:1025',
  MAIL_FROM: 'ERP <no-reply@localhost>',
  E_DOCUMENT_PROVIDER: 'test',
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
  APP_SECRET: z.string().min(32),
  /** 32 random bytes in base64. Encrypts bank account numbers; losing it loses them. */
  DATA_KEY: z.string().refine((key) => Buffer.from(key, 'base64').length === 32, 'Must be 32 bytes in base64'),
  /** The browser that makes PDF files. Without it, the one that Playwright installed is used. */
  CHROMIUM_PATH: z.string().optional(),
  SMTP_URL: z.string(),
  MAIL_FROM: z.string(),
  /** Who files e-invoices. `test` makes up answers; no real provider is connected yet. */
  E_DOCUMENT_PROVIDER: z.enum(['none', 'test']).default('none'),
});
export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  if (env.NODE_ENV !== 'production') return schema.parse({ ...DEV, ...env });
  const config = schema.parse(env);
  const bad = Object.entries(config)
    .filter(([, value]) => String(value).includes('dev-only'))
    .map(([key]) => key);
  if (config.DATA_KEY === DEV.DATA_KEY) bad.push('DATA_KEY');
  if (bad.length > 0) throw new Error(`Development secrets used in production: ${bad.join(', ')}`);
  if (config.E_DOCUMENT_PROVIDER === 'test') throw new Error('The test e-invoice provider cannot be used in production');
  if (!config.WEB_ORIGIN.startsWith('https://')) {
    throw new Error('WEB_ORIGIN must use https in production');
  }
  return config;
}

export const config = loadConfig(process.env);
