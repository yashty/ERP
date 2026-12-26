import { z } from 'zod';

/** Defaults suit local development only. Production refuses to start with them. */
const DEV = {
  DATABASE_URL: 'postgresql://erp_app:dev-only-app@localhost:5432/erp',
  ADMIN_DATABASE_URL: 'postgresql://erp_admin:dev-only-admin@localhost:5432/erp',
  DISPATCHER_DATABASE_URL: 'postgresql://erp_dispatcher:dev-only-dispatcher@localhost:5432/erp',
  REDIS_URL: 'redis://localhost:6379',
  WEB_ORIGIN: 'http://localhost:3000',
  APP_SECRET: 'dev-only-app-secret-please-change-me',
  DATA_KEY: 'ZGV2LW9ubHktZGF0YS1rZXktcGxlYXNlLWNoYW5nZSE=',
  SMTP_URL: 'smtp://localhost:1025',
  MAIL_FROM: 'ERP <no-reply@localhost>',
  E_DOCUMENT_PROVIDER: 'test',
  LEAKED_PASSWORD_CHECK: 'off',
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
  /**
   * For a pilot: only these emails, with commas between them, may open an account and make a company. Others need an
   * invitation from a company. Empty: everyone may.
   */
  SIGN_UP_EMAILS: z
    .string()
    .default('')
    .transform((text) => text.toLowerCase().split(/[\s,]+/).filter(Boolean)),
  /** 32 random bytes in base64. Encrypts bank account numbers; losing it loses them. */
  DATA_KEY: z.string().refine((key) => Buffer.from(key, 'base64').length === 32, 'Must be 32 bytes in base64'),
  /** The browser that makes PDF files. Without it, the one that Playwright installed is used. */
  CHROMIUM_PATH: z.string().optional(),
  SMTP_URL: z.string(),
  MAIL_FROM: z.string(),
  /** Who files e-invoices. `test` makes up answers; no real provider is connected yet. */
  E_DOCUMENT_PROVIDER: z.enum(['none', 'test']).default('none'),
  /** Numbers for Prometheus. 0: none. Give each program a port of its own, closed to the internet. */
  METRICS_PORT: z.coerce.number().int().default(0),
  /** Where unexpected errors go, without customers' data. Empty: only to the log. */
  SENTRY_DSN: z.string().default(''),
  SENTRY_ENVIRONMENT: z.string().default('production'),
  /** Only for the staff console (admin.ts). Connects as erp_admin. */
  ADMIN_DATABASE_URL: z.string().default(''),
  ADMIN_PORT: z.coerce.number().int().default(4100),
  ADMIN_ORIGIN: z.url().default('http://localhost:4100'),
  /** Ask Have I Been Pwned about new passwords. It gets 5 characters of a hash, never the password. */
  LEAKED_PASSWORD_CHECK: z.enum(['on', 'off']).default('on'),
  /** `cloud`: messages go out through Meta's WhatsApp Business service, which costs money for each. */
  WHATSAPP_PROVIDER: z.enum(['none', 'cloud']).default('none'),
  WHATSAPP_API_URL: z.url().default('https://graph.facebook.com/v25.0'),
  WHATSAPP_PHONE_ID: z.string().default(''),
  WHATSAPP_TOKEN: z.string().default(''),
  WHATSAPP_APP_SECRET: z.string().default(''),
  WHATSAPP_VERIFY_TOKEN: z.string().default(''),
  WHATSAPP_TEMPLATE: z.string().default('payment_reminder'),
  /** For each company, because we pay for them. */
  WHATSAPP_MONTHLY_LIMIT: z.coerce.number().int().min(0).default(500),
  /** `anthropic`: photos of supplier bills go to Anthropic's API, which costs money for each. */
  BILL_READER: z.enum(['none', 'anthropic']).default('none'),
  BILL_READER_API_URL: z.url().default('https://api.anthropic.com'),
  BILL_READER_KEY: z.string().default(''),
  BILL_READER_MODEL: z.string().default(''),
  /** Photos for each company, because we pay for them. */
  BILL_READER_MONTHLY_LIMIT: z.coerce.number().int().min(0).default(200),
  /** `none`: the service is free, and nobody becomes read-only. */
  BILLING_PROVIDER: z.enum(['none', 'razorpay']).default('none'),
  RAZORPAY_KEY_ID: z.string().default(''),
  RAZORPAY_KEY_SECRET: z.string().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().default(''),
  RAZORPAY_API_URL: z.url().default('https://api.razorpay.com'),
});
export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  if (env.NODE_ENV !== 'production') return checkServices(schema.parse({ ...DEV, ...env }));
  const config = checkServices(schema.parse(env));
  if (!config.WHATSAPP_API_URL.startsWith('https://')) throw new Error('WHATSAPP_API_URL must use https in production');
  if (!config.BILL_READER_API_URL.startsWith('https://')) throw new Error('BILL_READER_API_URL must use https in production');
  if (!config.RAZORPAY_API_URL.startsWith('https://')) throw new Error('RAZORPAY_API_URL must use https in production');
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

function checkServices(config: Config): Config {
  const { WHATSAPP_PROVIDER, WHATSAPP_PHONE_ID, WHATSAPP_TOKEN, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN } = config;
  if (WHATSAPP_PROVIDER === 'cloud' && !(WHATSAPP_PHONE_ID && WHATSAPP_TOKEN && WHATSAPP_APP_SECRET && WHATSAPP_VERIFY_TOKEN)) {
    throw new Error('WHATSAPP_PROVIDER=cloud needs WHATSAPP_PHONE_ID, WHATSAPP_TOKEN, WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN');
  }
  if (config.BILL_READER === 'anthropic' && !(config.BILL_READER_KEY && config.BILL_READER_MODEL)) {
    throw new Error('BILL_READER=anthropic needs BILL_READER_KEY and BILL_READER_MODEL');
  }
  const { BILLING_PROVIDER, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET } = config;
  // An empty webhook secret would let anyone sign a message.
  if (BILLING_PROVIDER === 'razorpay' && !(RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET && RAZORPAY_WEBHOOK_SECRET)) {
    throw new Error('BILLING_PROVIDER=razorpay needs RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET');
  }
  return config;
}

export const config = loadConfig(process.env);
