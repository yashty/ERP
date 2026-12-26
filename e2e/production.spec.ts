import { expect, type Page, test } from '@playwright/test';
import { failOnBrowserErrors, newCompany } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

const go = async (page: Page, area: string, link: string) => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: area, exact: true }).click();
  await page.getByRole('navigation', { name: area }).getByRole('link', { name: link, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: link })).toBeVisible();
};

test('write a recipe, make goods, run a production order, and trace a batch', async ({ page: start }) => {
  test.setTimeout(180_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Tea Packers');
  const dialog = page.getByRole('dialog');
  const add = async (name: string) => {
    await dialog.last().getByRole('combobox', { name: 'Find an item to add' }).first().fill(name.slice(0, 5));
    await page.getByRole('option', { name: new RegExp(name) }).click();
  };

  // Nobody sees any of it before the company wants it.
  const menu = page.getByRole('navigation', { name: 'Menu' });
  await expect(menu.getByRole('link', { name: 'Settings', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Production', exact: true })).toHaveCount(0);
  await go(page, 'Settings', 'Company');
  await page.getByLabel('This company makes, packs or takes goods apart').click();
  await expect(menu.getByRole('link', { name: 'Production', exact: true })).toBeVisible();

  await go(page, 'Stock', 'Items');
  for (const [name, batches] of [['Loose tea', true], ['Pouch', false], ['Tea pack', true]] as const) {
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    if (batches) await page.getByLabel('Track batches').check();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`${name} saved.`)).toBeVisible();
  }
  await go(page, 'Stock', 'Adjustments');
  await page.getByRole('button', { name: 'Correct stock' }).click();
  await page.getByLabel('What happened').selectOption({ label: 'Found extra goods' });
  await add('Loose tea');
  await page.getByLabel('Quantity, Loose tea').fill('30');
  await page.getByLabel('Cost per unit (₹), Loose tea').fill('100');
  await page.getByLabel('Batch number, Loose tea').fill('TEA-1');
  await add('Pouch');
  await page.getByLabel('Quantity, Pouch').fill('30');
  await page.getByLabel('Cost per unit (₹), Pouch').fill('2');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);

  await go(page, 'Production', 'Recipes');
  await page.getByRole('button', { name: 'New recipe' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Choose from the list.').or(dialog.getByText('Choose an item.'))).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Item', exact: true }).fill('tea p');
  await page.getByRole('option', { name: /Tea pack/ }).click();
  await add('Loose tea');
  await dialog.getByLabel('Quantity, Loose tea').fill('1');
  await add('Pouch');
  await dialog.getByLabel('Quantity, Pouch').fill('1');
  await dialog.getByLabel('Waste %, Pouch').fill('10');
  await dialog.getByLabel('Own work per unit (₹)').fill('0.50');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Recipe saved.')).toBeVisible();

  // One step: everything is filled in from the recipe.
  await go(page, 'Production', 'Make goods');
  await page.getByRole('button', { name: 'Make goods' }).click();
  await dialog.getByRole('combobox', { name: 'Recipe', exact: true }).fill('tea');
  await page.getByRole('option', { name: /Tea pack/ }).click();
  await dialog.getByLabel('Quantity', { exact: true }).fill('40');
  await expect(dialog.getByRole('status')).toContainText('Missing: Loose tea: 10 PCS, Pouch: 14 PCS');
  await dialog.getByLabel('Quantity', { exact: true }).fill('10');
  await expect(dialog.getByLabel('Quantity, Pouch')).toHaveValue('11');
  await dialog.getByLabel('Batch number', { exact: true }).fill('PACK-1');
  await dialog.getByLabel('Quantity, Pouch').fill('12');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Saved as PE/)).toBeVisible();
  await page.getByRole('row', { name: /Tea pack/ }).getByRole('button').click();
  await expect(dialog.getByRole('row', { name: /TEA-1/ })).toContainText('10 PCS');
  await expect(dialog.getByText('Cost of the finished goods').locator('..')).toContainText('1,029.00');
  await dialog.getByRole('button', { name: 'Close' }).click();

  // Work that takes days. 25 packs need more than there is.
  await go(page, 'Production', 'Production orders');
  await page.getByRole('button', { name: 'New production order' }).click();
  await dialog.getByRole('combobox', { name: 'Recipe', exact: true }).fill('tea');
  await page.getByRole('option', { name: /Tea pack/ }).click();
  await dialog.getByLabel('Quantity', { exact: true }).fill('25');
  await expect(dialog.getByRole('status')).toContainText('Missing: Loose tea: 5 PCS');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Saved as MO/)).toBeVisible();
  await page.getByRole('row', { name: /Tea pack/ }).getByRole('button').click();
  await dialog.getByRole('button', { name: 'Order what is missing' }).click();
  await expect(dialog.last().getByLabel('Quantity, Loose tea')).toHaveValue('5');
  await dialog.last().getByRole('button', { name: 'Close' }).click();
  await dialog.getByRole('button', { name: 'Change order' }).click();
  await expect(dialog.last().getByLabel('Quantity, Loose tea')).toHaveValue('25');
  await dialog.last().getByLabel('Quantity', { exact: true }).fill('10');
  await expect(dialog.last().getByLabel('Quantity, Loose tea')).toHaveValue('10');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('0 of 10 PCS finished.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Release' }).click();
  await expect(dialog.getByText('Ready to start')).toBeVisible();

  await dialog.getByRole('button', { name: 'Use materials' }).click();
  await expect(dialog.last().getByLabel('Quantity, Loose tea')).toHaveValue('10');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Started')).toBeVisible();
  await dialog.getByRole('button', { name: 'Bring back materials' }).click();
  await dialog.last().getByLabel('Comes back, Pouch').fill('99');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.last().getByText('More would come back than was used.', { exact: false })).toBeVisible();
  expect(problems.splice(0)).toEqual([expect.stringContaining('409')]);
  await dialog.last().getByLabel('Comes back, Pouch').fill('1');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('row', { name: /^Pouch.*11 PCS.*10/ })).toBeVisible();

  await dialog.getByRole('button', { name: 'Take in finished goods' }).click();
  await dialog.last().getByLabel('Quantity', { exact: true }).fill('4');
  await dialog.last().getByLabel('Batch number', { exact: true }).fill('PACK-2');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('4 of 10 PCS finished.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Take in finished goods' }).click();
  await expect(dialog.last().getByLabel('Quantity', { exact: true })).toHaveValue('6');
  await dialog.last().getByLabel('Quantity', { exact: true }).fill('5');
  await dialog.last().getByLabel('Batch number', { exact: true }).fill('PACK-2');
  await dialog.last().getByLabel('This order is finished. Close it').check();
  await dialog.last().getByLabel('Spoiled goods').fill('1');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('9 of 10 PCS finished.')).toBeVisible();
  await expect(dialog.getByText('Closed', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Still in work')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  // The tea was bad. Where is it?
  await go(page, 'Production', 'Trace a batch');
  await page.getByRole('combobox', { name: 'Batch number or item' }).fill('TEA-1');
  await page.getByRole('option', { name: /TEA-1/ }).click();
  await expect(page.getByRole('heading', { name: 'Loose tea, TEA-1' })).toBeVisible();
  await expect(page.getByText('No customer got it.')).toBeVisible();
  await page.getByRole('button', { name: 'PACK-1' }).first().click();
  await expect(page.getByRole('heading', { name: 'Tea pack, PACK-1' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Pouch/ })).toContainText('No batch, so not followed');

  // On a phone nothing is cut off.
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(problems).toEqual([]);
});
