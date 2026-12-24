import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['packages/*/test/**/*.test.ts', 'apps/api/test/unit/**/*.test.ts', 'apps/web/test/**/*.test.ts'] } },
      {
        test: {
          name: 'integration',
          include: ['apps/api/test/integration/**/*.test.ts'],
          globalSetup: ['apps/api/test/global-setup.ts'],
          env: {
            NODE_ENV: 'test',
            LOG_LEVEL: 'silent',
            DATABASE_URL:
              process.env.TEST_DATABASE_URL ?? 'postgresql://erp_app:dev-only-app@localhost:5432/erp_test',
            DISPATCHER_DATABASE_URL:
              process.env.TEST_DISPATCHER_DATABASE_URL ??
              'postgresql://erp_dispatcher:dev-only-dispatcher@localhost:5432/erp_test',
            REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15',
            SMTP_URL: 'smtp://localhost:2599',
          },
          testTimeout: 30_000,
        },
      },
    ],
  },
});
