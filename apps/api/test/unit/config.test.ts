import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/kernel/config.ts';

const good = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://a',
  DISPATCHER_DATABASE_URL: 'postgresql://b',
  REDIS_URL: 'rediss://c',
  WEB_ORIGIN: 'https://erp.example',
  APP_SECRET: 'a'.repeat(40),
  DATA_KEY: Buffer.alloc(32, 7).toString('base64'),
  SMTP_URL: 'smtps://d',
  MAIL_FROM: 'a@erp.example',
};

describe('production configuration', () => {
  it('starts only with real secrets, https and every value set', () => {
    expect(loadConfig(good).NODE_ENV).toBe('production');
    expect(() => loadConfig({ ...good, APP_SECRET: 'dev-only-app-secret-please-change-me' })).toThrow(/APP_SECRET/);
    expect(() => loadConfig({ ...good, DATA_KEY: 'ZGV2LW9ubHktZGF0YS1rZXktcGxlYXNlLWNoYW5nZSE=' })).toThrow(/DATA_KEY/);
    expect(() => loadConfig({ ...good, DATA_KEY: 'c2hvcnQ=' })).toThrow(/32 bytes/);
    expect(() => loadConfig({ ...good, WEB_ORIGIN: 'http://erp.example' })).toThrow(/https/);
    expect(() => loadConfig({ ...good, APP_SECRET: undefined })).toThrow();
    expect(() => loadConfig({ ...good, WHATSAPP_PROVIDER: 'cloud', WHATSAPP_TOKEN: 'x' })).toThrow(/WHATSAPP_APP_SECRET/);
  });
});
