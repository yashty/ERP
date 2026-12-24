import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/kernel/config.ts';

const good = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://a',
  DISPATCHER_DATABASE_URL: 'postgresql://b',
  REDIS_URL: 'rediss://c',
  WEB_ORIGIN: 'https://erp.example',
  OIDC_ISSUER: 'https://login.example/realms/erp',
  OIDC_CLIENT_ID: 'erp-server',
  OIDC_CLIENT_SECRET: 'x',
  APP_SECRET: 'a'.repeat(40),
  SMTP_URL: 'smtps://d',
  MAIL_FROM: 'a@erp.example',
};

describe('production configuration', () => {
  it('starts only with real secrets, https and every value set', () => {
    expect(loadConfig(good).NODE_ENV).toBe('production');
    expect(() => loadConfig({ ...good, APP_SECRET: 'dev-only-app-secret-please-change-me' })).toThrow(/APP_SECRET/);
    expect(() => loadConfig({ ...good, WEB_ORIGIN: 'http://erp.example' })).toThrow(/https/);
    expect(() => loadConfig({ ...good, APP_SECRET: undefined })).toThrow();
  });
});
