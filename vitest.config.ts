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
            LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
            DATABASE_URL:
              process.env.TEST_DATABASE_URL ?? 'postgresql://erp_app:dev-only-app@localhost:5432/erp_test',
            DISPATCHER_DATABASE_URL:
              process.env.TEST_DISPATCHER_DATABASE_URL ??
              'postgresql://erp_dispatcher:dev-only-dispatcher@localhost:5432/erp_test',
            BILLING_PROVIDER: 'razorpay',
            RAZORPAY_KEY_ID: 'rzp_test_key',
            RAZORPAY_KEY_SECRET: 'test-key-secret',
            RAZORPAY_WEBHOOK_SECRET: 'test-webhook-secret',
            RAZORPAY_API_URL: 'http://127.0.0.1:4511',
            ADMIN_DATABASE_URL: 'postgresql://erp_admin:dev-only-admin@localhost:5432/erp_test',
            REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15',
          },
          testTimeout: 30_000,
        },
      },
    ],
  },
});
