import { expect, type Page, test } from '@playwright/test';
import { failOnBrowserErrors, newCompany } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

const go = async (page: Page, area: string, link: string, title = link) => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: area, exact: true }).click();
  await page.getByRole('navigation', { name: area }).getByRole('link', { name: link, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
};
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
};
const addItem = async (page: Page) => {
  await page.getByRole('dialog').getByRole('combobox', { name: 'Find an item to add' }).fill('basm');
  await page.getByRole('option', { name: /Basmati rice/ }).click();
};
const pick = async (page: Page, label: string, name: string) => {
  await page.getByRole('dialog').getByRole('combobox', { name: label }).fill(name);
  await page.getByRole('option', { name: new RegExp(name) }).click();
};
/** The PDF opens in a new window. */
const opensPdf = async (page: Page) => {
  const [asked] = await Promise.all([
    page.context().waitForEvent('request', (request) => request.url().includes('/pdf?')),
    page.getByRole('dialog').getByRole('button', { name: 'Print', exact: true }).click(),
  ]);
  const res = await page.request.get(asked.url());
  expect([res.status(), res.headers()['content-type']]).toEqual([200, 'application/pdf']);
};

test('papers, credits, old returns, set-off and self-invoices', async ({ page: start }) => {
  test.setTimeout(150_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Gupta Traders');
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save' });
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByLabel('GST registration').selectOption({ label: 'Regular' });
  await page.getByLabel('GSTIN').fill('27AAPFU0939F1ZV');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

  // One party that buys and sells, and a lorry owner without a GSTIN.
  await go(page, 'Purchases', 'Suppliers');
  for (const [name, both] of [['Bharat Mills', true], ['Ramu Transport', false]] as const) {
    await page.getByRole('button', { name: 'Add supplier' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
    await dialog.getByLabel('State').first().selectOption({ label: 'Maharashtra' });
    if (both) await dialog.getByLabel(/customer/i).check();
    await save.click();
    await expect(page.getByText(`${name} saved.`)).toBeVisible();
  }
  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Basmati rice');
  await page.getByLabel('HSN').fill('1006');
  await page.getByLabel('GST rate').selectOption({ label: '20%' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Basmati rice saved.')).toBeVisible();

  // The order goes to the supplier on paper.
  await go(page, 'Purchases', 'Orders');
  await page.getByRole('button', { name: 'New order' }).click();
  await pick(page, 'Customer or supplier', 'Bharat Mills');
  await addItem(page);
  await page.getByLabel('Quantity, Basmati rice').fill('10');
  await page.getByLabel('Price (₹), Basmati rice').fill('100');
  await save.click();
  await page.getByRole('button', { name: /^PO\// }).click();
  await expect(dialog.getByRole('button', { name: 'WhatsApp' })).toBeVisible();
  await opensPdf(page);
  await page.keyboard.press('Escape');

  // A bill, then the supplier lowers the price.
  await go(page, 'Purchases', 'Bills');
  await page.getByRole('button', { name: 'Enter a bill' }).click();
  await pick(page, 'Customer or supplier', 'Bharat Mills');
  await page.getByLabel("Supplier's bill number").fill('BM/7');
  await dialog.getByText('Goods that came with this bill').click();
  await addItem(page);
  await page.getByLabel('Quantity, Basmati rice').fill('10');
  await page.getByLabel('Price (₹), Basmati rice').fill('100');
  await page.getByLabel('Total on the bill (₹)').fill('1000');
  await save.click();
  await page.getByRole('button', { name: /^BILL\// }).click();
  await dialog.getByRole('button', { name: 'Price or discount changed' }).click();
  await page.getByLabel('Amount before GST (₹), Basmati rice').fill('50');
  await expect(dialog.getByText('Total ₹50.00')).toBeVisible();
  await shot(page, 'credit');
  await save.click();
  await expect(page.getByText(/^Saved as SC\//)).toBeVisible();
  await go(page, 'Purchases', 'Credits from suppliers');
  await page.getByRole('button', { name: /^SC\// }).click();
  await expect(dialog.getByText('No credit note from the supplier yet.', { exact: false })).toBeVisible();
  await opensPdf(page);
  await page.keyboard.press('Escape');

  // Goods sold before this app come back. The customer is the supplier too.
  await go(page, 'Sales', 'Credit and debit notes');
  await page.getByRole('button', { name: 'Return without an invoice' }).click();
  await pick(page, 'Customer or supplier', 'Bharat Mills');
  await addItem(page);
  await page.getByLabel('Quantity, Basmati rice').fill('1');
  await page.getByLabel('Price (₹), Basmati rice').fill('120');
  await dialog.getByLabel('Lower the GST too').check();
  await save.click();
  await expect(dialog.getByText('Enter the number of the old invoice, or untick GST.')).toBeVisible();
  await shot(page, 'old-return');
  await dialog.getByLabel('Lower the GST too').uncheck();
  await save.click();
  await expect(page.getByText(/^Saved as CN\//)).toBeVisible();
  await page.getByRole('button', { name: /^CN\// }).click();
  await expect(dialog.getByText('No invoice was found for this.', { exact: false })).toBeVisible();
  await page.keyboard.press('Escape');

  // They owe 480 for goods, and we owe them 950.
  await go(page, 'Sales', 'Invoices');
  await page.keyboard.press('Alt+n');
  await page.getByRole('combobox', { name: 'Customer or supplier' }).fill('Bharat');
  await page.getByRole('option', { name: /Bharat Mills/ }).click();
  await page.getByRole('combobox', { name: 'Find an item to add' }).fill('basm');
  await page.getByRole('option', { name: /Basmati rice/ }).click();
  await page.getByLabel('Quantity, Basmati rice').fill('2');
  await page.getByLabel('Price (₹), Basmati rice').fill('200');
  await page.getByRole('button', { name: 'Post invoice' }).click();
  await expect(page.getByText(/^Invoice INV\/.* is posted$/)).toBeVisible();
  await go(page, 'Purchases', 'Supplier dues', 'What you owe suppliers');
  await page.getByRole('button', { name: 'Bharat Mills' }).click();
  await dialog.getByRole('button', { name: 'Set off dues' }).click();
  await expect(dialog.getByText('₹480.00 is cleared on both sides.')).toBeVisible();
  await shot(page, 'set-off');
  await dialog.getByRole('button', { name: 'Set off dues' }).click();
  await expect(page.getByText(/^Saved as JV\//)).toBeVisible();
  await expect(page.getByRole('row', { name: /Bharat Mills/ })).toContainText('470.00');

  // What is left is never asked for.
  await page.getByRole('button', { name: 'Bharat Mills' }).click();
  await dialog.getByRole('button', { name: 'Write back' }).click();
  await dialog.getByRole('textbox').first().fill('470');
  await dialog.getByLabel('Reason').fill('Closed down');
  await dialog.getByRole('button', { name: 'Write back' }).click();
  await expect(page.getByText(/^Saved as JV\//)).toBeVisible();

  // A lorry owner without a GSTIN: we pay the GST, and make the invoice.
  await go(page, 'Purchases', 'Bills');
  await page.getByRole('button', { name: 'Enter a bill' }).click();
  await pick(page, 'Customer or supplier', 'Ramu Transport');
  await page.getByLabel("Supplier's bill number").fill('LR-9');
  await dialog.getByText('Services and expenses').click();
  await dialog.getByRole('button', { name: 'Add an expense' }).click();
  await dialog.getByLabel(/^Description/).fill('Lorry hire');
  await dialog.getByLabel(/^Account/).selectOption({ label: 'Freight expense' });
  await dialog.getByLabel(/^Amount/).first().fill('1000');
  await dialog.getByLabel('CGST (₹)').fill('50');
  await dialog.getByLabel('SGST or UTGST (₹)').fill('50');
  await dialog.getByLabel('Reverse charge: we pay this GST to the government').check();
  await dialog.getByLabel('Total on the bill (₹)').fill('1000');
  await save.click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Home', exact: true }).click();
  await page.getByRole('link', { name: '1 purchase needs a self-invoice' }).click();
  await expect(page.getByText(/^Make it by /)).toBeVisible();
  await page.getByRole('button', { name: 'Make the invoice for Ramu Transport, LR-9' }).click();
  await dialog.getByLabel('HSN, Lorry hire').fill('9965');
  await dialog.getByLabel('GST rate, Lorry hire').fill('10');
  await shot(page, 'self-invoice');
  await dialog.getByRole('button', { name: 'Make the invoice' }).click();
  await expect(page.getByText(/^Saved as SI\//)).toBeVisible();
  await expect(page.getByText('Still to make')).toHaveCount(0);
  await page.getByRole('button', { name: /^SI\// }).click();
  await opensPdf(page);
  await page.keyboard.press('Escape');

  // Money given to a customer or supplier has a slip.
  await go(page, 'Purchases', 'Supplier dues', 'What you owe suppliers');
  await page.getByRole('button', { name: 'Ramu Transport' }).click();
  await dialog.getByRole('button', { name: 'Record a payment' }).click();
  await page.getByLabel('Amount (₹)').first().fill('1000');
  await save.click();
  await go(page, 'Purchases', 'Money paid');
  await page.getByRole('button', { name: /^PAY\/|^PMT\// }).click();
  await opensPdf(page);
  expect(problems).toEqual([]);
});
