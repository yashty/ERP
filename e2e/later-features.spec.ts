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
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click();
const pickParty = async (page: Page, text: string) => {
  await page.getByRole('combobox', { name: /^(Customer|Supplier)$/ }).fill(text);
  await page.getByRole('option', { name: new RegExp(text) }).click();
};
const addFan = async (page: Page, quantity: string, price: string) => {
  await page.getByRole('combobox', { name: 'Find an item to add' }).fill('table');
  await page.getByRole('listbox').getByRole('option', { name: /Table fan/ }).click();
  await page.getByLabel('Quantity, Table fan').fill(quantity);
  await page.getByLabel('Price (₹), Table fan').fill(price);
};

test('checked goods, serial numbers, an agreement and goods sent straight to the customer', async ({ page: start }) => {
  test.setTimeout(180_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Sharma Electricals');
  for (const [section, list, button, name] of [
    ['Sales', 'Customers', 'Add customer', 'Corner Shop'],
    ['Purchases', 'Suppliers', 'Add supplier', 'Cool Mills'],
  ] as const) {
    await go(page, section, list);
    await page.getByRole('button', { name: button }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
    await save(page);
    await expect(page.getByText(`${name} saved.`)).toBeVisible();
  }
  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Table fan');
  await page.getByLabel('Check quality when it arrives').check();
  await page.getByLabel('Each piece has a serial number').check();
  await page.getByLabel('Warranty (months)').fill('12');
  await save(page);
  await expect(page.getByText('Table fan saved.')).toBeVisible();

  // Goods come in and wait for the check.
  await go(page, 'Purchases', 'Goods received');
  await page.getByRole('button', { name: 'Receive goods' }).click();
  await pickParty(page, 'Cool Mills');
  await addFan(page, '2', '900');
  await save(page);
  await expect(page.getByText(/^Saved as GR\//)).toBeVisible();
  await page.getByRole('button', { name: /^GR\// }).click();
  await page.getByRole('button', { name: 'Enter numbers: Table fan' }).click();
  await page.getByLabel('Serial numbers').fill('fan-1\nfan-2');
  await save(page);
  await expect(page.getByText('FAN-1, FAN-2')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();

  await go(page, 'Stock', 'Quality checks');
  await expect(page.getByText('Waiting: 2 PCS')).toBeVisible();
  await page.getByRole('button', { name: 'Record result' }).click();
  await save(page);
  await expect(page.getByText('Nothing is waiting.')).toBeVisible();

  // An agreement, and an order drawn from it.
  await go(page, 'Sales', 'Agreements');
  await page.getByRole('button', { name: 'New agreement' }).click();
  await pickParty(page, 'Corner Shop');
  await addFan(page, '10', '1500');
  await page.getByLabel('Valid until').fill('2090-12-31');
  await save(page);
  await expect(page.getByText(/^Saved as SAG\//)).toBeVisible();
  await page.getByRole('button', { name: /^SAG\// }).click();
  await page.getByRole('button', { name: 'Make an order' }).click();
  await page.getByLabel('Quantity, Table fan').fill('3');
  await save(page);
  await expect(page.getByText(/^Saved as SO\//)).toBeVisible();

  // The supplier sends this order straight to the customer.
  await go(page, 'Sales', 'Orders');
  await page.getByRole('button', { name: /^SO\// }).click();
  await expect(page.getByText(/^Drawn from agreement SAG\//)).toBeVisible();
  await page.getByRole('button', { name: 'Buy from a supplier, sent to the customer' }).click();
  await pickParty(page, 'Cool Mills');
  await page.getByLabel('Price (₹), Table fan').fill('950');
  await save(page);
  await expect(page.getByText(/^Saved as PO\//)).toBeVisible();
  await go(page, 'Purchases', 'Orders');
  await page.getByRole('button', { name: /^PO\// }).click();
  await expect(page.getByText(/^Goes straight to Corner Shop/)).toBeVisible();
  await page.getByRole('button', { name: 'Sent to the customer' }).click();
  await save(page);
  await expect(page.getByText(/^Saved as GR\/.* and DC\//)).toBeVisible();

  // The number of a piece says where it came from.
  await go(page, 'Stock', 'Serial numbers');
  await page.getByLabel('Serial number', { exact: true }).fill('fan-1');
  await expect(page.getByText(/^From Cool Mills, GR\//)).toBeVisible();
  await expect(page.getByText(/^Delivery DC\//)).toBeVisible();
  expect(problems).toEqual([]);
});
