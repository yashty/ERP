import { expect, type Page, test } from '@playwright/test';
import { failOnBrowserErrors, newCompany } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

const go = async (page: Page, area: string, link: string) => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: area, exact: true }).click();
  await page.getByRole('link', { name: link, exact: true }).click();
};

test('keep three post-dated cheques, deposit the first, let it bounce, and give one back', async ({ page: start }) => {
  test.setTimeout(90_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Cheque Traders');
  await page.getByRole('button', { name: 'Add customer' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Mehta Stores');
  await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
  await page.keyboard.press('Enter');
  await expect(page.getByText('Mehta Stores saved.')).toBeVisible();

  await go(page, 'Sales', 'Cheques received');
  await page.getByRole('button', { name: 'Add cheques' }).click();
  await page.getByRole('combobox', { name: 'Customer or supplier' }).fill('mehta');
  await page.getByRole('option', { name: /Mehta Stores/ }).click();
  await page.getByLabel('Bank on the cheque').fill('SBI');
  await page.getByLabel('Cheque number').fill('004511');
  await page.getByLabel('Amount (₹)').fill('7500');
  // The next ones are filled in: one number up, one month later, the same amount.
  await page.getByRole('button', { name: 'Add the next cheque' }).click();
  await page.getByRole('button', { name: 'Add the next cheque' }).click();
  await expect(page.getByLabel('Cheque number').nth(2)).toHaveValue('004513');
  await expect(page.getByLabel('Amount (₹)').nth(2)).toHaveValue('7500');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('The cheques are saved.')).toBeVisible();
  await expect(page.getByText('3 cheques not used yet: ₹22,500.00.')).toBeVisible();

  await go(page, 'Home', 'Home');
  await page.getByRole('link', { name: '1 cheque to deposit' }).click();
  await page.getByRole('button', { name: 'Deposit' }).click();
  await expect(page.getByText('Cheque 004511, Mehta Stores, ₹7,500.00')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/^Saved as RCT\//)).toBeVisible();
  await expect(page.getByText('2 cheques not used yet: ₹15,000.00.')).toBeVisible();

  // The bank sends it back: cancelling the receipt opens the cheque again.
  await go(page, 'Sales', 'Money received');
  await page.getByRole('button', { name: /^RCT\// }).click();
  await page.getByRole('button', { name: 'Cancel this entry' }).click();
  await page.getByLabel('Reason').fill('Cheque bounced');
  await page.getByRole('button', { name: 'Cancel this entry' }).click();
  await go(page, 'Sales', 'Cheques received');
  const bounced = page.getByRole('row', { name: /004511/ });
  await expect(bounced.getByText('Bounced')).toBeVisible();
  await bounced.getByRole('button', { name: 'Give back' }).click();
  await page.getByLabel('Reason').fill('Paid by UPI');
  await page.getByRole('dialog').getByRole('button', { name: 'Give back' }).click();
  await expect(page.getByText('Cheque 004511 is closed.')).toBeVisible();
  await expect(bounced).toHaveCount(0);
  expect(problems).toEqual([]);
});
