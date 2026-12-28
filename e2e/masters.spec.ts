import { expect, type Page, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { failOnBrowserErrors, newCompany } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

const PAGES = [
  'home', 'start', 'billing', 'support', 'reports', 'reports?report=sales_register', 'reports?report=stock_value', 'exports', 'profit-loss', 'balance-sheet',
  'invoices', 'invoices/new', 'sales-orders', 'quotations', 'deliveries', 'sales-notes', 'sales-settings', 'gst-month', 'gst-credit',
  'gst-rates', 'tax-payments', 'e-documents', 'customers', 'receipts', 'cheques-received', 'cheques-issued', 'customer-dues', 'suppliers', 'payments', 'supplier-dues', 'items', 'price-lists', 'schemes', 'salespeople', 'order-requests', 'field', 'reminders', 'warehouses',
  'units', 'stock', 'shelves', 'stock-transfers', 'adjustments', 'counts', 'expiring', 'reorder', 'purchase-orders', 'goods-receipts',
  'bills', 'purchase-returns', 'day-book', 'ledger', 'trial-balance', 'transfers', 'bank', 'chart', 'opening', 'periods', 'approvals', 'company',
  'users', 'roles', 'limits', 'series', 'import', 'audit', 'staff', 'attendance', 'payroll', 'payroll-dues',
];

async function expectFits(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, page.url()).toBeLessThanOrEqual(0);
}

test('add a customer and an item by keyboard, find them, and give a special price', async ({ page: start }) => {
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Gupta Agencies');

  await page.getByRole('button', { name: 'Add customer' }).press('Enter');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await page.keyboard.type('Asha Stores');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: 'GSTIN' })).toBeFocused();
  await page.keyboard.type('27aapfu0939f1zx');
  await expect(page.getByText(/^The last character does not match/)).toBeVisible();
  await expect(page.getByLabel('State', { exact: true })).toHaveValue('27');
  await page.getByRole('textbox', { name: 'GSTIN' }).fill('27AAPFU0939F1ZV');
  await expect(page.getByText(/^The last character does not match/)).toHaveCount(0);
  await page.getByLabel('PIN code').fill('4110');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Enter the 6-digit PIN code.')).toBeVisible();
  await page.getByLabel('PIN code').fill('411001');
  await page.getByLabel('City').fill('Pune');
  await page.getByLabel('Credit limit (₹)').fill('50000');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Asha Stores saved.')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Pune' })).toBeVisible();

  await page.getByRole('link', { name: 'Stock', exact: true }).click();
  await page.getByRole('link', { name: 'Items', exact: true }).click();
  await page.getByRole('button', { name: 'Add item' }).press('Enter');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await page.keyboard.type('Assam Tea 250g');
  await page.getByLabel('Item code').fill('tea-250');
  await page.getByRole('combobox', { name: 'Group' }).last().fill('Beverages');
  await page.getByLabel('HSN').fill('0902');
  await page.getByLabel('Sale price (₹)').fill('1,20');
  await page.getByRole('button', { name: 'Add a pack' }).click();
  await page.getByLabel('Pack quantity').fill('24');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^Enter an amount with at most 4 decimals/)).toBeVisible();
  await page.getByLabel('Sale price (₹)').fill('120.50');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Assam Tea 250g saved.')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Beverages' })).toBeVisible();

  // Jump to the search box from anywhere, pick with the keyboard, and land on the record.
  await page.getByRole('heading', { name: 'Items' }).click();
  await page.keyboard.press('/');
  await page.keyboard.type('asha');
  await expect(page.getByRole('option', { name: /Asha Stores/ })).toBeVisible();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Asha Stores' });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/customers\?open=/);
  await expect(dialog.getByLabel('Credit limit (₹)')).toHaveValue('50000.00');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await page.getByRole('link', { name: 'Stock', exact: true }).click();
  await page.getByRole('link', { name: 'Price lists' }).click();
  await page.getByRole('button', { name: 'Add price list' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Wholesale');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Prices in Wholesale' }).click();
  await page.getByRole('combobox', { name: 'Find an item' }).fill('tea');
  await expect(page.getByRole('option', { name: /Assam Tea/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await page.getByLabel('Price (₹)').fill('110');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('row', { name: /Assam Tea 250g 120.50 110.00/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // GST details of the company itself, then the trail of it all.
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('GST registration').selectOption({ label: 'Regular' });
  await page.getByLabel('GSTIN').fill('27AAPFU0939F1ZV');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByText(/^Meena Gupta added customer or supplier \(Asha Stores\)/)).toBeVisible();
  expect(problems).toEqual([]);
});

test('import items from Excel on a phone: match columns, fix a row, finish, and export', async ({ page: start }) => {
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Shree Distributors');
  await page.setViewportSize({ width: 390, height: 844 });

  const book = new ExcelJS.Workbook();
  book.addWorksheet('Stock').addRows([
    ['Item Name', 'Packing', 'Rate', 'HSN Code'],
    ['Soap', 'PCS', 10.5, 3401],
    ['Shampoo', 'Barrel', 99, 3305],
    ['Brush', 'PCS', 5, ''],
  ]);
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Excel import' }).click();
  await page.getByLabel('What is in the file?').selectOption({ label: 'Items' });
  await page.getByLabel('Excel file (.xlsx)').setInputFiles({
    name: 'my stock.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await page.getByRole('button', { name: 'Upload and check' }).click();

  await expect(page.getByRole('heading', { name: 'Match the columns' })).toBeVisible();
  await expect(page.getByLabel('Sale price (₹)')).toHaveValue('2');
  await expectFits(page);
  await page.getByLabel('Unit', { exact: true }).selectOption({ label: 'Packing' });
  await page.getByRole('button', { name: 'Check the rows' }).click();

  await expect(page.getByText('2 new rows, 0 updates, 1 with a problem, 0 skipped')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import 2 rows' })).toBeDisabled();
  await expect(page.getByText('Unit: is not in your list.')).toBeVisible();
  await expectFits(page);
  await page.getByRole('button', { name: 'Fix: Row 3' }).click();
  await page.getByLabel('Unit', { exact: true }).fill('pcs');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Import 3 rows' }).click();
  await expect(page.getByText('Done: 3 added and 0 updated.')).toBeVisible({ timeout: 30_000 });

  await page.getByRole('link', { name: 'See the list' }).click();
  await expect(page.getByRole('button', { name: 'Shampoo' })).toBeVisible();
  await expectFits(page);
  const saving = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Excel' }).click();
  const file = await (await saving).path();
  const exported = new ExcelJS.Workbook();
  await exported.xlsx.readFile(file);
  expect(exported.worksheets[0]?.getColumn(1).values.slice(1)).toEqual(['Name', 'Brush', 'Shampoo', 'Soap']);

  // Every page fits a phone, in both languages.
  test.setTimeout(180_000);
  const base = page.url().replace(/\/items.*/, '');
  for (const language of ['en', 'hi']) {
    // The menu button's name changes with the language, so find it by what it opens.
    await page.locator('button[popovertarget]').click();
    await page.locator('select').filter({ hasText: 'हिन्दी' }).selectOption(language);
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    for (const name of PAGES) {
      await page.goto(`${base}/${name}`);
      await expect(page.locator('h1')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expectFits(page);
    }
  }
  expect(problems).toEqual([]);
});
