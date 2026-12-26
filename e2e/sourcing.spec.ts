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

test('ask for goods, compare two suppliers and order from one', async ({ page: start }) => {
  test.setTimeout(120_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Gupta Stores');
  await go(page, 'Purchases', 'Suppliers');
  for (const name of ['Anand Mills', 'Bharat Mills']) {
    await page.getByRole('button', { name: 'Add supplier' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`${name} saved.`)).toBeVisible();
  }
  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Basmati rice');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Basmati rice saved.')).toBeVisible();

  const addRice = async (quantity: string) => {
    await page.getByRole('combobox', { name: 'Find an item to add' }).fill('basm');
    await page.getByRole('listbox').getByRole('option', { name: /Basmati rice/ }).click();
    await page.getByLabel('Quantity, Basmati rice').fill(quantity);
  };
  await go(page, 'Purchases', 'Requisitions');
  await page.getByRole('button', { name: 'New requisition' }).click();
  await addRice('10');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as REQ\//)).toBeVisible();

  await page.getByRole('button', { name: /^REQ\// }).click();
  await page.getByRole('button', { name: 'Ask suppliers' }).click();
  for (const name of ['Anand', 'Bharat']) {
    await page.getByRole('combobox', { name: 'Customer or supplier' }).fill(name);
    await page.getByRole('option', { name: new RegExp(`${name} Mills`) }).click();
  }
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as RFQ\//)).toBeVisible();

  await go(page, 'Purchases', 'Quote requests');
  await page.getByRole('button', { name: /^RFQ\// }).click();
  // One quote typed in by us, the other sent by the supplier from their link.
  await page.getByRole('button', { name: 'Enter their quote' }).first().click();
  await page.getByLabel('Price (₹), Basmati rice').fill('80');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Change their quote' })).toBeVisible();
  await page.getByRole('button', { name: 'Link to reply online' }).nth(1).click();
  const url = await page.getByLabel('Link for Bharat Mills').inputValue();
  const stranger = await start.context().browser()!.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await stranger.newPage();
  const theirs = failOnBrowserErrors(phone);
  await phone.goto(url);
  await expect(phone.getByRole('heading', { name: 'Gupta Stores' })).toBeVisible();
  await phone.getByLabel('Price (₹), Basmati rice').fill('90');
  await phone.getByRole('button', { name: 'Send quote' }).click();
  await expect(phone.getByText('Sent to Gupta Stores.')).toBeVisible();
  expect(theirs).toEqual([]);
  await stranger.close();
  await page.reload();
  await expect(page.getByText('Sent by the supplier')).toBeVisible();
  await expect(page.getByRole('row', { name: /^Total/ })).toContainText('₹800.00Lowest');
  await page.getByRole('button', { name: 'Order from Bharat Mills' }).click();
  await expect(page.getByRole('button', { name: 'Make the purchase order' })).toBeDisabled();
  await page.getByLabel('Reason').fill('Better quality');
  await page.getByRole('button', { name: 'Make the purchase order' }).click();
  await expect(page.getByText(/^Saved as PO\//)).toBeVisible();

  await page.getByRole('button', { name: /^RFQ\// }).click();
  await expect(page.getByText(/^Ordered: PO\//)).toBeVisible();
  expect(problems).toEqual([]);
});
