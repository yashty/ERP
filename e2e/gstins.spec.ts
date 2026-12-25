import { expect, type Page, test } from '@playwright/test';
import { failOnBrowserErrors, newCompany } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

const go = async (page: Page, area: string, link: string) => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: area, exact: true }).click();
  await page.getByRole('navigation', { name: area }).getByRole('link', { name: link, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: link, exact: true })).toBeVisible();
};
const addItem = async (page: Page) => {
  await page.getByRole('combobox', { name: 'Find an item to add' }).fill('basm');
  await page.getByRole('option', { name: /Basmati rice/ }).click();
};
const DELHI = '07AAPFU0939F1ZX';

test('add a second GSTIN, put a warehouse under it, and send goods there with a tax invoice', async ({ page: start }) => {
  test.setTimeout(120_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Two State Traders');
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByLabel('GST registration').selectOption({ label: 'Regular' });
  await page.getByLabel('GSTIN').fill('27AAPFU0939F1ZV');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Add GSTIN' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Your GSTIN').fill('07ZZZZZ0939F1ZX');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('This GSTIN has a different PAN. Make a separate company for it.')).toBeVisible();
  // The browser reports that one refusal, and nothing else may go wrong.
  expect(problems.splice(0)).toEqual([expect.stringContaining('409')]);
  await dialog.getByLabel('Your GSTIN').fill(DELHI);
  await dialog.getByLabel('City').fill('Delhi');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('GSTIN saved.')).toBeVisible();

  await go(page, 'Stock', 'Warehouses');
  await page.getByRole('button', { name: 'Add warehouse' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Delhi godown');
  await dialog.getByLabel('Your GSTIN').selectOption({ label: `${DELHI}, Delhi` });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /Delhi godown/ })).toContainText(DELHI);

  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Basmati rice');
  await page.getByLabel('HSN').fill('1006');
  await page.getByLabel('GST rate').selectOption({ label: '20%' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Basmati rice saved.')).toBeVisible();
  await go(page, 'Stock', 'Adjustments');
  await page.getByRole('button', { name: 'Correct stock' }).click();
  await page.getByLabel('What happened').selectOption({ label: 'Found extra goods' });
  await addItem(page);
  await page.getByLabel('Quantity, Basmati rice').fill('50');
  await page.getByLabel('Cost per unit (₹), Basmati rice').fill('60');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as /)).toBeVisible();

  // A price is asked only because the two GSTINs differ.
  await go(page, 'Stock', 'Stock transfers');
  await page.getByRole('button', { name: 'Send goods' }).click();
  await addItem(page);
  await page.getByLabel('Quantity, Basmati rice').fill('10');
  await expect(page.getByLabel('Price (₹), Basmati rice')).toHaveCount(0);
  await page.getByLabel('To warehouse').selectOption({ label: 'Delhi godown' });
  await expect(page.getByText(/^These warehouses have different GSTINs/)).toBeVisible();
  await page.getByLabel('Price (₹), Basmati rice').fill('100');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as TI\//)).toBeVisible();
  await page.getByRole('button', { name: /^TI\// }).click();
  await expect(dialog.getByText(`From 27AAPFU0939F1ZV to ${DELHI}`)).toBeVisible();
  await expect(dialog.getByText('₹1,200.00')).toBeVisible();
  await page.keyboard.press('Escape');

  // Maharashtra owes the tax. Delhi may take it as credit.
  await go(page, 'GST', 'GST credit');
  await expect(page.getByText('Nothing here.')).toBeVisible();
  await page.getByLabel('Your GSTIN').selectOption({ label: `${DELHI}, Delhi` });
  await expect(page.getByRole('row', { name: /TI\// })).toContainText('27AAPFU0939F1ZV');
  await expect(page.getByRole('row', { name: /TI\// })).toContainText('₹200.00 (1,000.00)');
  expect(problems).toEqual([]);
});
