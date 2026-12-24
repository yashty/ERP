import { expect, test } from '@playwright/test';
import { failOnBrowserErrors, newCompany } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

test('choose a plan during the trial, agree on the payment page, and change your mind', async ({ page: start }) => {
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Nair Agencies');
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Plan and payment' }).click();
  await expect(page.getByRole('heading', { name: 'Free trial' })).toBeVisible();
  await page.getByRole('radio', { name: /^Full \(test\)/ }).check();
  await expect(page.getByText('₹750.00 each month, taxes included')).toBeVisible();
  await page.getByRole('textbox', { name: /^Users/ }).fill('2');
  await expect(page.getByRole('button', { name: 'Go to payment' })).toBeDisabled();
  await page.getByRole('textbox', { name: /^Users/ }).fill('4');
  await page.getByRole('button', { name: 'Go to payment' }).click();

  await expect(page.getByRole('heading', { name: 'Test payment' })).toBeVisible();
  await page.getByRole('link', { name: 'Pay' }).click();
  await page.getByRole('link', { name: 'Nair Agencies' }).click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Plan and payment' }).click();
  await expect(page.getByText('Full (test), 4 users')).toBeVisible();
  // The signed message reaches the worker, which asks the provider.
  await expect(async () => {
    await page.reload();
    await expect(page.getByText('Payment agreed')).toBeVisible({ timeout: 1000 });
  }).toPass();

  await page.getByRole('button', { name: 'Cancel the subscription' }).click();
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Free trial' })).toBeVisible();
  expect(problems).toEqual([]);
});
