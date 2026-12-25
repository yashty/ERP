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

test('add shelves, put goods away, sell some, count by shelf, and refill a second warehouse', async ({ page: start }) => {
  test.setTimeout(150_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Shelf Traders');
  const dialog = page.getByRole('dialog');

  await go(page, 'Stock', 'Warehouses');
  await page.getByRole('button', { name: 'Add warehouse' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Shop');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Shop saved.')).toBeVisible();

  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Basmati rice');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Basmati rice saved.')).toBeVisible();

  const adjust = async (reason: string, quantity: string) => {
    await go(page, 'Stock', 'Adjustments');
    await page.getByRole('button', { name: 'Correct stock' }).click();
    await page.getByLabel('What happened').selectOption({ label: reason });
    await page.getByRole('combobox', { name: 'Find an item to add' }).fill('basm');
    await page.getByRole('option', { name: /Basmati rice/ }).click();
    await page.getByLabel('Quantity, Basmati rice').fill(quantity);
    const cost = page.getByLabel('Cost per unit (₹), Basmati rice');
    if (await cost.isVisible()) await cost.fill('80');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
  };
  await adjust('Found extra goods', '50');

  await go(page, 'Stock', 'Shelves');
  await expect(page.getByText('This warehouse has no shelves yet.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Add shelves' }).click();
  await dialog.getByLabel('Names of the shelves').fill('A-01 to B-03');
  await dialog.getByRole('button', { name: 'Add shelves' }).click();
  await expect(dialog.getByText('Write names like A-01', { exact: false })).toBeVisible();
  await dialog.getByLabel('Names of the shelves').fill('a-01 to a-03, B-01');
  await expect(dialog.getByText('4 shelves, from A-01 to B-01')).toBeVisible();
  await dialog.getByRole('button', { name: 'Add shelves' }).click();
  await expect(page.getByText('4 shelves added.')).toBeVisible();

  // Put away what has arrived.
  await page.getByRole('combobox', { name: 'Shelf', exact: true }).selectOption({ label: 'Unsorted' });
  await page.getByLabel('Put on shelf, Basmati rice').selectOption({ label: 'A-01' });
  await page.getByLabel('Quantity, Basmati rice').fill('30');
  await page.getByRole('button', { name: 'Put on shelves' }).click();
  await expect(page.getByText('1 line put on shelves.')).toBeVisible();
  // The rest is offered the same shelf.
  await expect(page.getByLabel('Put on shelf, Basmati rice').locator('option:checked')).toHaveText('A-01');
  await expect(page.getByLabel('Quantity, Basmati rice')).toHaveValue('20');

  await page.getByRole('combobox', { name: 'Shelf', exact: true }).selectOption({ label: 'A-01' });
  await page.getByRole('button', { name: 'Move Basmati rice' }).click();
  await dialog.getByLabel('Put on shelf').selectOption({ label: 'B-01' });
  await dialog.getByLabel('Quantity').fill('31');
  await dialog.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(dialog.getByText('There are not that many there now.', { exact: false })).toBeVisible();
  expect(problems.splice(0)).toEqual([expect.stringContaining('409')]);
  await dialog.getByLabel('Quantity').fill('10');
  await dialog.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(page.getByText('Basmati rice moved.')).toBeVisible();
  await expect(page.getByRole('row', { name: /Basmati rice/ })).toContainText('20');

  // Twenty were unsorted and go first, then five from A-01.
  await adjust('Lost or stolen', '25');
  await go(page, 'Stock', 'Shelves');
  await expect(page.getByRole('row', { name: /Basmati rice/ })).toHaveText([/A-01.*15/, /B-01.*10/]);
  await page.getByRole('button', { name: 'History' }).click();
  await expect(dialog.getByRole('row', { name: /-5/ })).toContainText('Adjustment');
  await dialog.getByRole('button', { name: 'Close' }).click();

  await go(page, 'Stock', 'Stock count');
  await page.getByRole('button', { name: 'Start a count' }).click();
  await dialog.getByLabel('Shelf').selectOption({ label: 'B-01' });
  await dialog.getByRole('button', { name: 'Start a count' }).click();
  await page.getByLabel('Counted, Basmati rice, B-01').fill('8');
  await page.getByRole('button', { name: 'Finish and correct stock' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Stock count' })).toBeVisible();

  // The shop needs some too.
  await go(page, 'Stock', 'Stock');
  await page.getByRole('button', { name: 'Basmati rice' }).click();
  await expect(dialog.getByText('A-01: 15, B-01: 8')).toBeVisible();
  await dialog.getByLabel('Warehouse', { exact: true }).selectOption({ label: 'Shop' });
  await dialog.getByLabel('Keep at least').fill('10');
  await dialog.getByLabel('Fill up to').fill('5');
  const minimum = dialog.locator('form').filter({ hasText: 'Minimum in a warehouse' });
  await minimum.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Enter a number not below the minimum.')).toBeVisible();
  await dialog.getByLabel('Fill up to').fill('30');
  await minimum.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Shop: at least 10, fill up to 30.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  await go(page, 'Purchases', 'To order');
  const row = page.getByRole('row', { name: /Basmati rice/ });
  await expect(row).toContainText(/23 from/);
  await expect(row).toContainText(/7$/);
  await page.getByRole('button', { name: /^Send from .* to Shop$/ }).click();
  await expect(dialog.getByLabel('Quantity, Basmati rice')).toHaveValue('23');
  await dialog.getByLabel('Quantity, Basmati rice').fill('12');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Below the minimum of a warehouse')).toHaveCount(0);
  expect(problems).toEqual([]);
});
