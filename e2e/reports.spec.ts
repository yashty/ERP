import { expect, test } from '@playwright/test';
import { failOnBrowserErrors, newEmail, register } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

test('a new company is guided through its first steps, and can take its data out', async ({ page: start }) => {
  const problems = failOnBrowserErrors(start);
  await start.goto('/');
  await start.getByRole('link', { name: 'Create an account' }).click();
  const page = await register(inbox, start, newEmail('kiran'), 'Kiran Rao');
  await page.getByLabel('Company name').fill('Rao Distributors');
  await page.keyboard.press('Enter');

  await expect(page.getByRole('heading', { name: 'Get started' })).toBeVisible();
  await page.getByLabel('GST registration').selectOption({ label: 'Not registered' });
  await page.getByLabel('City').fill('Pune');
  await page.getByLabel('State', { exact: true }).selectOption({ label: 'Maharashtra' });
  await page.getByRole('button', { name: 'Save' }).click();
  // The first step is done, and the next one opens.
  await expect(page.getByRole('listitem').filter({ hasText: 'Your company and GST' })).toContainText('Done');
  await page.getByRole('link', { name: 'Bring from Excel' }).click();
  await expect(page.getByRole('heading', { name: 'Excel import' })).toBeVisible();
  await expect(page.getByLabel(/what/i).first()).toHaveValue('items');

  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page.getByText(/^1 of \d steps are done/)).toBeVisible();
  await page.getByRole('link', { name: 'Your items' }).click();
  await page.getByRole('button', { name: 'Do this later' }).click();
  await expect(page.getByText('Names, phone numbers, GSTIN and addresses.')).toBeVisible();
  await page.getByRole('button', { name: 'Hide these steps' }).click();
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await expect(page.getByText(/steps are done/)).toHaveCount(0);

  // The worker makes the files.
  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  await page.getByRole('link', { name: 'Exports and Tally' }).click();
  for (const [button, file] of [['Make a full copy', /\.zip$/], ['Make the file', /\.zip$/]] as const) {
    await page.getByRole('button', { name: button }).click();
    await expect(page.getByText('Being made')).toBeVisible();
    await expect(page.getByText('Being made')).toHaveCount(0, { timeout: 40_000 });
    const saved = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download' }).first().click();
    expect((await saved).suggestedFilename()).toMatch(file);
  }
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await page.getByText('Your export is ready to download.').first().click();
  await expect(page.getByRole('heading', { name: 'Exports and Tally' })).toBeVisible();
  expect(problems).toEqual([]);
});
