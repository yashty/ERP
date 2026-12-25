import { defineConfig, devices } from '@playwright/test';

/** Against the staging set-up on this machine, whose emails must come here. See the CI job `staging`. */
export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  outputDir: '../test-results',
  // Caddy makes a certificate of its own for localhost.
  use: { baseURL: 'https://localhost', ignoreHTTPSErrors: true, actionTimeout: 10_000, launchOptions: { args: ['--ignore-certificate-errors'] } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
