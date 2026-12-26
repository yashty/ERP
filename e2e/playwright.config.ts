import { defineConfig, devices } from '@playwright/test';

const root = new URL('..', import.meta.url).pathname;
const reuseExistingServer = !process.env.CI;

/** Payments and photos go to stand-ins that the tests start themselves. */
const services = {
  BILLING_PROVIDER: 'razorpay',
  RAZORPAY_KEY_ID: 'rzp_test_key',
  RAZORPAY_KEY_SECRET: 'test-key-secret',
  RAZORPAY_WEBHOOK_SECRET: 'test-webhook-secret',
  RAZORPAY_API_URL: 'http://localhost:4500',
  // Photos of bills too.
  BILL_READER: 'anthropic',
  BILL_READER_API_URL: 'http://localhost:4502',
  BILL_READER_KEY: 'test-reader-key',
  BILL_READER_MODEL: 'test-model',
};

/** Needs PostgreSQL and Redis running, and `npm run build` done. See README. */
export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  outputDir: `${root}test-results`,
  use: {
    baseURL: 'http://localhost:3000',
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
    ...(process.env.CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.CHROMIUM_PATH } } : {}),
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    { command: 'node apps/api/test/fake-razorpay.ts', wait: { stdout: /Fake Razorpay started/ }, cwd: root },
    { command: 'node apps/api/test/fake-bill-reader.ts', wait: { stdout: /Fake bill reader started/ }, cwd: root },
    { command: 'node apps/api/dist/server.js', url: 'http://localhost:4000/health/ready', cwd: root, reuseExistingServer, env: services },
    { command: 'node apps/api/dist/admin.js', url: 'http://localhost:4100/health/ready', cwd: root, reuseExistingServer, env: services },
    { command: 'node apps/api/dist/worker.js', wait: { stdout: /Worker started/ }, cwd: root, env: services },
    { command: 'npm run start -w @erp/web', url: 'http://localhost:3000', cwd: root, reuseExistingServer },
  ],
});
