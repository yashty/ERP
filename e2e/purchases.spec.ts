import { expect, type Page, test } from '@playwright/test';
import { failOnBrowserErrors, newCompany } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

const go = async (page: Page, section: string, name: string) => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: section, exact: true }).click();
  await page.getByRole('navigation', { name: section }).getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
};
const press = async (page: Page, ...keys: string[]) => {
  for (const key of keys) await page.keyboard.press(key);
};

test('order, receive, bill, return and count, mostly by keyboard', async ({ page: start }) => {
  test.setTimeout(120_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Verma Traders');
  await go(page, 'Purchases', 'Suppliers');
  await page.getByRole('button', { name: 'Add supplier' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Bharat Mills');
  await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
  await press(page, 'Enter');
  await expect(page.getByText('Bharat Mills saved.')).toBeVisible();
  await go(page, 'Stock', 'Items');
  for (const [name, batches] of [['Basmati rice', false], ['Cough syrup', true]] as const) {
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    if (batches) {
      await page.getByLabel('Track batches').check();
      await page.getByLabel('Track expiry dates').check();
    }
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`${name} saved.`)).toBeVisible();
  }

  // An order, without touching the mouse once the form is open.
  await go(page, 'Purchases', 'Orders');
  await page.getByRole('button', { name: 'New order' }).click();
  await page.keyboard.type('bharat');
  await expect(page.getByRole('option', { name: /Bharat Mills/ })).toBeVisible();
  await press(page, 'Enter');
  await page.getByRole('combobox', { name: 'Find an item to add' }).focus();
  for (const [text, quantity, price] of [['basm', '10', '80'], ['cough', '20', '45.50']] as const) {
    await page.keyboard.type(text);
    await expect(page.getByRole('listbox').getByRole('option')).toBeVisible();
    await press(page, 'Enter');
    await page.keyboard.type(quantity);
    await press(page, 'Tab', 'Tab');
    await page.keyboard.type(price);
    await press(page, 'Enter');
  }
  await expect(page.getByText('Total before GST: ₹1,710.00')).toBeVisible();
  await press(page, 'Enter');
  await expect(page.getByText(/^Saved as PO\//)).toBeVisible();

  // Goods come, with batch details.
  await page.getByRole('button', { name: /^PO\// }).click();
  await page.getByRole('button', { name: 'Receive goods' }).click();
  await page.getByLabel('Quantity, Basmati rice').fill('8');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Check the marked boxes.')).toBeVisible();
  await expect(page.getByLabel('Batch number, Cough syrup')).toHaveCSS('border-color', 'rgb(163, 35, 27)');
  await page.getByLabel('Batch number, Cough syrup').fill('cs-9');
  await page.getByLabel('Expiry date, Cough syrup').fill('2090-06-30');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as GR\//)).toBeVisible();
  await expect(page.getByRole('row', { name: /PO\/.*Partly done/ })).toBeVisible();

  // The bill. The total printed on it must match.
  await go(page, 'Purchases', 'Goods received');
  await page.getByRole('button', { name: /^GR\// }).click();
  await page.getByRole('button', { name: 'Enter a bill' }).click();
  await page.getByLabel("Supplier's bill number").fill('BM/501');
  await page.getByLabel('CGST (₹)').fill('38.75');
  await page.getByLabel('SGST or UTGST (₹)').fill('38.75');
  await page.getByLabel('Total on the bill (₹)').fill('1700');
  await expect(page.getByText('The lines, charges and GST add up to ₹1,627.50.')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('The lines add up to ₹1627.50')).toBeVisible();
  await page.getByLabel('Total on the bill (₹)').fill('1627.50');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as BILL\//)).toBeVisible();

  await go(page, 'Purchases', 'Bills');
  await page.getByRole('button', { name: /^BILL\// }).click();
  await page.getByRole('button', { name: 'Return goods' }).click();
  await page.getByLabel('Quantity, Basmati rice').fill('3');
  await page.getByLabel('Reason').fill('Torn bags');
  await page.getByRole('button', { name: 'Return goods' }).click();
  await expect(page.getByText(/^Saved as PR\//)).toBeVisible();
  await page.getByRole('button', { name: /^BILL\// }).click();
  await expect(page.getByRole('dialog').getByText('₹1,387.50')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  // Stock shows what is left, and a count corrects it.
  await go(page, 'Stock', 'Stock');
  await expect(page.getByRole('row', { name: /Basmati rice.*5 PCS.*400\.00/ })).toBeVisible();
  await page.getByRole('button', { name: 'Cough syrup' }).click();
  await expect(page.getByRole('dialog').getByText(/CS-9, expires 30 Jun 2090/)).toBeVisible();
  await page.getByLabel('Order when below').fill('50');
  await page.getByLabel('How many to order').fill('100');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Stop reminding' })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await go(page, 'Stock', 'Stock count');
  await page.getByRole('button', { name: 'Start a count' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start a count' }).click();
  await page.getByLabel('Counted, Basmati rice').fill('4');
  await expect(page.getByText('1 line is not counted and will not change.')).toBeVisible();
  await page.getByRole('button', { name: 'Finish and correct stock' }).click();
  await expect(page.getByText('Finished', { exact: true })).toBeVisible();
  await go(page, 'Stock', 'Adjustments');
  await expect(page.getByRole('row', { name: /SA\/.*Stock count.*-80\.00/ })).toBeVisible();

  // The app reminds to order the syrup, from the same supplier at the same price.
  await go(page, 'Purchases', 'To order');
  await page.getByRole('button', { name: 'Order from Bharat Mills' }).click();
  await expect(page.getByLabel('Quantity, Cough syrup')).toHaveValue('100');
  await expect(page.getByLabel('Price (₹), Cough syrup')).toHaveValue('45.5');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as PO\//)).toBeVisible();
  await expect(page.getByText('Nothing to order.', { exact: false })).toBeVisible();

  // The accounts followed along.
  await go(page, 'Accounts', 'Trial balance');
  await expect(page.getByRole('row', { name: /Inventory.*1,230\.00/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Trade payables.*1,387\.50/ })).toBeVisible();
  // Only the bill with the wrong total was refused.
  expect(problems).toEqual(['Failed to load resource: the server responded with a status of 409 (Conflict)']);
});
