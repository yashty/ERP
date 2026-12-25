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
/** Its heading differs from its name in the menu. */
const company = async (page: Page) => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByLabel('GST registration')).toBeVisible();
};
const press = async (page: Page, ...keys: string[]) => {
  for (const key of keys) await page.keyboard.press(key);
};
/** Types part of a name into the box that has the focus, and takes the first match. */
const pick = async (page: Page, text: string) => {
  await expect(page.locator('[role="combobox"]:focus')).toBeVisible();
  await page.keyboard.type(text);
  await expect(page.getByRole('listbox').getByRole('option').first()).toBeVisible();
  await press(page, 'Enter');
};

test('a GST invoice in under a minute with the keyboard only, then print, return and the GST month', async ({ page: start }) => {
  test.setTimeout(120_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Verma Traders');

  // The company is registered under GST.
  await company(page);
  await page.getByLabel('GST registration').selectOption({ label: 'Regular' });
  await page.getByLabel('GSTIN').fill('27AAPFU0939F1ZV');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

  // Goods with a price, but one without a GST rate.
  await go(page, 'Stock', 'Items');
  for (const [name, price, rate] of [['Basmati rice', '100', '20%'], ['Toor dal', '80', null]] as const) {
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Sale price (₹)').fill(price);
    await page.getByLabel('HSN').fill('1006');
    if (rate) await page.getByLabel('GST rate').selectOption({ label: rate });
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`${name} saved.`)).toBeVisible();
  }
  await go(page, 'Stock', 'Adjustments');
  await page.getByRole('button', { name: 'Correct stock' }).click();
  await page.getByLabel('What happened').selectOption({ label: 'Found extra goods' });
  await page.getByRole('combobox', { name: 'Find an item to add' }).focus();
  await pick(page, 'basm');
  await page.keyboard.type('50');
  await page.getByLabel('Cost per unit (₹), Basmati rice').fill('60');
  await page.getByRole('combobox', { name: 'Find an item to add' }).focus();
  await pick(page, 'toor');
  await page.keyboard.type('50');
  await page.getByLabel('Cost per unit (₹), Toor dal').fill('50');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as /)).toBeVisible();

  await go(page, 'GST', 'GST rates');
  await expect(page.getByText(/^TEST RULES/)).toBeVisible();
  await page.getByLabel(/^Only items without a rate \(1\)/).check();
  await page.getByLabel('Toor dal').check();
  await page.getByRole('button', { name: 'Set the GST rate' }).click();
  await page.getByLabel('GST rate', { exact: true }).selectOption({ label: '10%' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Rate saved for 1 item.')).toBeVisible();

  // From here, keys only. A new customer comes to the counter.
  const began = Date.now();
  await press(page, 'Alt+n');
  await expect(page.getByRole('heading', { name: 'New invoice' })).toBeVisible();
  await expect(page.locator('[role="combobox"]:focus')).toBeVisible();
  await press(page, 'Alt+c');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await page.keyboard.type('Asha Stores');
  await press(page, 'Tab', 'Tab');
  await page.keyboard.type('27AAPFU0939F1ZV');
  await press(page, 'Enter');
  await expect(page.getByText('Owes nothing.')).toBeVisible();
  await pick(page, 'basm');
  await page.keyboard.type('10');
  await expect(page.getByLabel('Price (₹), Basmati rice')).toHaveValue('100');
  await expect(page.getByText('50 PCS free')).toBeVisible();
  await press(page, 'Enter');
  await pick(page, 'toor');
  await page.keyboard.type('5');
  await press(page, 'Enter', 'Enter');
  await expect(page.getByRole('button', { name: 'Post invoice' })).toBeFocused();
  // 1000 with 20% and 400 with 10%.
  await expect(page.getByText('Total ₹1,640.00')).toBeVisible();
  await press(page, 'Enter');
  await expect(page.getByRole('heading', { name: /^Invoice INV\/.* is posted$/ })).toBeVisible();
  const seconds = (Date.now() - began) / 1000;
  test.info().annotations.push({ type: 'seconds for the invoice', description: seconds.toFixed(1) });
  expect(seconds).toBeLessThan(60);

  // P prints it, N starts the next one. A draft survives a reload.
  const paper = page.context().waitForEvent('response', (response) => response.url().includes('/pdf'));
  await press(page, 'p');
  expect((await paper).status()).toBe(200);
  await page.bringToFront();
  const copies = page.context().waitForEvent('response', (response) => response.url().includes('copies=all'));
  await page.getByRole('button', { name: 'Print all copies' }).click();
  expect((await copies).status()).toBe(200);
  await page.bringToFront();
  await press(page, 'n');
  await pick(page, 'asha');
  await expect(page.getByText('Owes ₹1,640.00.')).toBeVisible();
  await pick(page, 'basm');
  await page.keyboard.type('4');
  await page.reload();
  await expect(page.getByLabel('Quantity, Basmati rice')).toHaveValue('4');
  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByLabel('Quantity, Basmati rice')).toHaveCount(0);

  // Two bags come back, then the customer pays the rest.
  await go(page, 'Sales', 'Invoices');
  await page.getByRole('button', { name: /^INV\// }).click();
  await page.getByRole('button', { name: 'Return or change of price' }).click();
  await page.getByLabel('Quantity, Basmati rice').fill('2');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as CN\//)).toBeVisible();
  await page.getByRole('button', { name: /^INV\// }).click();
  await expect(page.getByRole('dialog').getByText('₹1,400.00').last()).toBeVisible();
  await page.getByRole('button', { name: 'Receive payment' }).click();
  await expect(page.getByLabel('Amount (₹)', { exact: true })).toHaveValue('1400.00');
  await page.getByRole('button', { name: 'Close' }).click();

  await go(page, 'GST', 'GST of a month');
  await page.getByLabel('Month', { exact: true }).fill(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7));
  await expect(page.getByRole('row', { name: /^Sales, less credit notes 1,200\.00/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /^CN\/.*Asha Stores.*-200\.00/ })).toBeVisible();

  // The same figures everywhere else.
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page.locator('.facts > div', { hasText: 'Customers owe you' })).toContainText('₹1,400.00');
  await go(page, 'Accounts', 'Profit and loss');
  await expect(page.getByRole('row', { name: /^Gross profit 470\.00/ })).toBeVisible();
  await go(page, 'Accounts', 'Balance sheet');
  const sides = page.getByRole('row', { name: /^Total: (what the company has|where it came from)/ });
  await expect(sides).toHaveCount(2);
  const totals = await sides.allInnerTexts();
  expect(new Set(totals.map((text) => text.split('\t')[1])).size).toBe(1);
  await go(page, 'Reports', 'Reports');
  await page.getByRole('link', { name: 'Sales by item' }).click();
  await expect(page.getByRole('row', { name: /^Basmati rice.*8.*800\.00/ })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search' }).fill('toor');
  await expect(page.getByRole('row', { name: /^Basmati rice/ })).toHaveCount(0);
  await page.getByLabel('Report', { exact: true }).selectOption({ label: 'Sales register' });
  await page.getByRole('link', { name: /^INV\// }).click();
  await expect(page.getByRole('dialog', { name: /INV\// })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Find the note by its number, from any page.
  await page.keyboard.press('/');
  await page.keyboard.type('00001');
  await page.getByRole('option', { name: /CN\// }).first().click();
  await expect(page.getByRole('dialog', { name: /CN\// })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // The customer's statement.
  await page.getByRole('link', { name: 'Customer dues' }).click();
  await page.getByRole('button', { name: 'Asha Stores' }).click();
  await page.getByRole('link', { name: 'Statement' }).click();
  const statement = page.context().waitForEvent('response', (response) => response.url().includes('/statement/pdf'));
  await page.getByRole('button', { name: 'Print' }).click();
  expect((await statement).status()).toBe(200);
  expect(problems).toEqual([]);
});

test('a barcode scanner adds a piece with each scan, also faster than the search answers', async ({ page: start }) => {
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Scan Traders');
  await go(page, 'Stock', 'Items');
  for (const [name, barcode] of [['Soap', '8901030000011'], ['Biscuits', '8901030000028']] as const) {
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Barcode').fill(barcode);
    await page.getByLabel('Sale price (₹)').fill('30');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`${name} saved.`)).toBeVisible();
  }
  await go(page, 'Stock', 'Adjustments');
  await page.getByRole('button', { name: 'Correct stock' }).click();
  const box = page.getByRole('combobox', { name: 'Find an item to add' });
  await box.focus();
  // Soap, biscuits, soap, soap: without a pause, and with Enter twice as some scanners do.
  for (const code of ['8901030000011', '8901030000028', '8901030000011', '8901030000011']) {
    await page.keyboard.type(code);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
  }
  await expect(page.getByLabel('Quantity, Soap')).toHaveValue('3');
  await expect(page.getByLabel('Quantity, Biscuits')).toHaveValue('1');
  await expect(box).toBeFocused();
  // An unknown code is shown, and the next one takes its place.
  await page.keyboard.type('999');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Nothing found.')).toBeVisible();
  await page.keyboard.type('8901030000028');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Quantity, Biscuits')).toHaveValue('2');
  expect(problems).toEqual([]);
});

test('quotation, order, goods sent first, and the invoice for them', async ({ page: start }) => {
  test.setTimeout(120_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Joshi Stores');
  await company(page);
  await page.getByLabel('GST registration').selectOption({ label: 'Not registered' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await go(page, 'Sales', 'Customers');
  await page.getByRole('button', { name: 'Add customer' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Ravi Kirana');
  await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
  await press(page, 'Enter');
  await expect(page.getByText('Ravi Kirana saved.')).toBeVisible();
  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Steel bucket');
  await page.getByLabel('Sale price (₹)').fill('250');
  await page.getByRole('button', { name: 'Save' }).click();
  await go(page, 'Stock', 'Adjustments');
  await page.getByRole('button', { name: 'Correct stock' }).click();
  await page.getByLabel('What happened').selectOption({ label: 'Found extra goods' });
  await page.getByRole('combobox', { name: 'Find an item to add' }).focus();
  await pick(page, 'steel');
  await page.keyboard.type('20');
  await page.getByLabel('Cost per unit (₹), Steel bucket').fill('150');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as /)).toBeVisible();

  await go(page, 'Sales', 'Quotations');
  await page.getByRole('button', { name: 'New quotation' }).click();
  await pick(page, 'ravi');
  await page.getByRole('combobox', { name: 'Find an item to add' }).focus();
  await pick(page, 'steel');
  await page.keyboard.type('6');
  await expect(page.getByText('Total before GST: ₹1,500.00')).toBeVisible();
  await press(page, 'Control+Enter');
  await expect(page.getByText(/^Saved as QT\//)).toBeVisible();
  await page.getByRole('button', { name: /^QT\// }).click();
  await page.getByRole('button', { name: 'Customer agreed: make an order' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as SO\//)).toBeVisible();

  await go(page, 'Sales', 'Orders');
  await page.getByRole('button', { name: /^SO\// }).click();
  await page.getByRole('button', { name: 'Send goods without an invoice' }).click();
  await page.getByLabel('Quantity, Steel bucket').fill('4');
  await page.getByLabel('Why without an invoice').fill('Goods on approval');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as D/)).toBeVisible();
  await expect(page.getByRole('row', { name: /SO\/.*Partly done/ })).toBeVisible();

  await press(page, 'Alt+n');
  await pick(page, 'ravi');
  await page.getByRole('button', { name: 'Add to this invoice' }).click();
  await expect(page.getByLabel('Quantity, Steel bucket')).toHaveValue('4');
  await page.getByRole('button', { name: 'Post invoice' }).click();
  await expect(page.getByRole('heading', { name: /is posted$/ })).toBeVisible();
  await go(page, 'Sales', 'Orders');
  await page.getByRole('button', { name: /^SO\// }).click();
  await page.getByRole('link', { name: 'Make the invoice' }).click();
  await expect(page.getByLabel('Quantity, Steel bucket')).toHaveValue('2');
  await page.getByRole('button', { name: 'Post invoice' }).click();
  await expect(page.getByRole('heading', { name: /is posted$/ })).toBeVisible();
  await go(page, 'Stock', 'Stock');
  await expect(page.getByRole('row', { name: /Steel bucket.*14/ })).toBeVisible();
  expect(problems).toEqual([]);
});

test('a scheme adds free goods and a discount by itself, also when saving at once', async ({ page: start }) => {
  test.setTimeout(120_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Mehta Agencies');
  await company(page);
  await page.getByLabel('GST registration').selectOption({ label: 'Not registered' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await go(page, 'Sales', 'Salespeople');
  await page.getByRole('button', { name: 'Add salesperson' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Sunil');
  await page.getByLabel('Commission %').fill('2');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Sunil saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Add route' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Station road');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Station road saved.')).toBeVisible();
  await go(page, 'Sales', 'Customers');
  await page.getByRole('button', { name: 'Add customer' }).click();
  await page.getByLabel('Salesperson').selectOption({ label: 'Sunil' });
  await page.getByLabel('Route or area').selectOption({ label: 'Station road' });
  await page.getByLabel('Name', { exact: true }).fill('Ravi Kirana');
  await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
  await press(page, 'Enter');
  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Green tea');
  await page.getByLabel('Sale price (₹)').fill('50');
  await page.getByLabel('Type').selectOption({ label: 'Service (no stock)' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Green tea saved.')).toBeVisible();

  await go(page, 'Stock', 'Schemes');
  await page.getByRole('button', { name: 'Add scheme' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Ten and one');
  await page.getByLabel('Item', { exact: true }).focus();
  await pick(page, 'green');
  await page.getByLabel('When this many are bought').fill('10');
  await expect(page.getByText('The same item')).toBeVisible();
  await page.getByLabel('Free quantity').fill('1');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Buy 10 PCS, get 1 free')).toBeVisible();
  await page.getByRole('button', { name: 'Add scheme' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Hundred');
  await page.getByLabel('Item', { exact: true }).focus();
  await pick(page, 'green');
  await page.getByLabel('When this many are bought').fill('100');
  await page.getByLabel('The customer gets').selectOption({ label: 'A discount' });
  await page.getByLabel('Discount %').fill('5');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('5% off from 100 PCS')).toBeVisible();

  await press(page, 'Alt+n');
  await pick(page, 'ravi');
  await expect(page.getByText('Owes nothing.')).toBeVisible();
  await pick(page, 'green');
  await expect(page.getByLabel('Price (₹), Green tea')).toHaveValue('50');
  await page.keyboard.type('100');
  await expect(page.getByLabel('Discount %, Green tea')).toHaveValue('5');
  await expect(page.getByLabel('Quantity, Green tea').last()).toHaveValue('10');
  await expect(page.getByText('Total ₹4,750.00')).toBeVisible();
  // Fewer: the free goods follow and the discount goes. Saved before the page could show it.
  await page.getByLabel('Quantity, Green tea').first().fill('20');
  await press(page, 'Control+Enter');
  await expect(page.getByRole('heading', { name: /INV\// })).toBeVisible();
  await page.getByRole('link', { name: /open/i }).click();
  const lines = page.getByRole('dialog').getByRole('row');
  await expect(lines.nth(2)).toContainText('2 PCS');
  await expect(lines.nth(2)).toContainText('Free');
  await expect(page.getByRole('dialog')).toContainText('1,000.00');
  await expect(page.getByText('Sold by Sunil')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await go(page, 'Reports', 'Reports');
  await page.getByRole('link', { name: 'Sales by salesperson' }).click();
  await expect(page.getByRole('row', { name: /^Sunil 1 1,000\.00 0\.00 20\.00/ })).toBeVisible();
  await page.getByLabel('Report', { exact: true }).selectOption({ label: 'Sales by route' });
  await expect(page.getByRole('row', { name: /^Station road 1 1 1,000\.00/ })).toBeVisible();
  expect(problems).toEqual([]);
});
