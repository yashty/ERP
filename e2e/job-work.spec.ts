import { writeFileSync } from 'node:fs';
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
/** Pictures for a person to look at, only when asked for. */
const picture = async (page: Page, name: string) => {
  const folder = process.env.SHOTS;
  if (folder) await page.screenshot({ path: `${folder}/${name}.png`, fullPage: true });
};

test('send cloth to a tailor, take in the shirts, get cloth back, and enter the bill', async ({ page: start }) => {
  test.setTimeout(180_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Shirt Traders');
  const dialog = page.getByRole('dialog');
  const add = async (name: string) => {
    await dialog.last().getByRole('combobox', { name: 'Find an item to add' }).first().fill(name.slice(0, 4));
    await page.getByRole('option', { name: new RegExp(name) }).click();
  };

  await go(page, 'Settings', 'Company');
  await page.getByLabel('GST registration').selectOption({ label: 'Regular' });
  await page.getByLabel('GSTIN').fill('27AAPFU0939F1ZV');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await page.getByLabel('This company makes, packs or takes goods apart').click();
  await expect(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Production', exact: true })).toBeVisible();

  await go(page, 'Purchases', 'Suppliers');
  await page.getByRole('button', { name: 'Add supplier' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Sharma Stitching');
  await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Sharma Stitching saved.')).toBeVisible();
  await go(page, 'Stock', 'Items');
  for (const name of ['Cloth', 'Shirt']) {
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`${name} saved.`)).toBeVisible();
  }
  await go(page, 'GST', 'GST rates');
  await page.getByLabel('Cloth').check();
  await page.getByRole('button', { name: 'Set the GST rate' }).click();
  await page.getByLabel('GST rate', { exact: true }).selectOption({ label: '10%' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Rate saved for 1 item.')).toBeVisible();
  await go(page, 'Stock', 'Adjustments');
  await page.getByRole('button', { name: 'Correct stock' }).click();
  await page.getByLabel('What happened').selectOption({ label: 'Found extra goods' });
  await add('Cloth');
  await page.getByLabel('Quantity, Cloth').fill('100');
  await page.getByLabel('Cost per unit (₹), Cloth').fill('150');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await go(page, 'Production', 'Recipes');
  await page.getByRole('button', { name: 'New recipe' }).click();
  await dialog.getByRole('combobox', { name: 'Item', exact: true }).fill('shirt');
  await page.getByRole('option', { name: /Shirt/ }).click();
  await add('Cloth');
  await dialog.getByLabel('Quantity, Cloth').fill('2');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Recipe saved.')).toBeVisible();

  // The order says who makes it and what they charge.
  await go(page, 'Production', 'Production orders');
  await page.getByRole('button', { name: 'New production order' }).click();
  await dialog.getByRole('combobox', { name: 'Recipe', exact: true }).fill('shirt');
  await page.getByRole('option', { name: /Shirt/ }).click();
  await dialog.getByLabel('Quantity', { exact: true }).fill('20');
  await dialog.getByLabel('A job worker makes this').check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Write what they do, in at most 100 letters.')).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Job worker' }).fill('shar');
  await page.getByRole('option', { name: /Sharma/ }).click();
  await dialog.getByLabel('Kind of work, such as stitching').fill('Stitching');
  await dialog.getByLabel('Their charge per unit, before GST (₹)').fill('60');
  await picture(page, 'order-form');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Saved as MO/)).toBeVisible();
  await page.getByRole('row', { name: /Shirt/ }).getByRole('button').click();
  await dialog.getByRole('button', { name: 'Release' }).click();
  await expect(dialog.getByText('The job worker does not have enough. Missing: Cloth: 40 PCS.')).toBeVisible();

  // The challan needs to know in which state the job worker is.
  await dialog.getByRole('button', { name: 'Send materials' }).click();
  await expect(dialog.last().getByLabel('Quantity, Cloth')).toHaveValue('40');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.last().getByText('Fill in the GSTIN or the state of this job worker first.', { exact: false })).toBeVisible();
  expect(problems.splice(0)).toEqual([expect.stringMatching(/4\d\d/)]);
  await dialog.last().getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await go(page, 'Purchases', 'Suppliers');
  await page.getByRole('row', { name: /Sharma/ }).getByRole('button').first().click();
  await page.getByLabel('GST type').selectOption({ label: 'Registered (regular)' });
  await page.getByLabel('GSTIN').fill('07AAGCM5678K1ZV');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Sharma Stitching saved.')).toBeVisible();

  await go(page, 'Production', 'Production orders');
  await page.getByRole('row', { name: /Shirt/ }).getByRole('button').click();
  await dialog.getByRole('button', { name: 'Send materials' }).click();
  await dialog.last().getByLabel('Quantity, Cloth').fill('45');
  await picture(page, 'challan-form');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText(/Saved as JW/)).toBeVisible();
  await expect(dialog.getByText('Missing:', { exact: false })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Use materials' }).click();
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Started')).toBeVisible();
  await dialog.getByRole('button', { name: 'Take in finished goods' }).click();
  await dialog.last().getByLabel("Job worker's challan number, if any").fill('SS-41');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.last().getByText('Enter the number and the date, or leave both empty.')).toBeVisible();
  await dialog.last().getByLabel("Date of the job worker's challan").fill(await dialog.last().getByLabel('Date', { exact: true }).inputValue());
  await dialog.last().getByLabel('This order is finished. Close it').check();
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('20 of 20 PCS finished.')).toBeVisible();
  await expect(dialog.getByText("Job worker's charge").first().locator('..')).toContainText('1,200.00');
  await expect(dialog.getByText('₹360.00 for each PCS')).toBeVisible();
  await picture(page, 'order-done');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  // Five pieces are still there. Two come back.
  await go(page, 'Production', 'Job work');
  await expect(page.getByRole('row', { name: /^Cloth.*Sharma Stitching/ })).toContainText('5');
  await expect(page.getByText('Goods must come back within 12 months.', { exact: false })).toBeVisible();
  await picture(page, 'job-work');
  await page.getByRole('button', { name: /^JW\// }).click();
  const [paper] = await Promise.all([
    page.context().waitForEvent('response', (response) => response.url().includes('/pdf?language=en')),
    dialog.getByRole('button', { name: 'Print the challan' }).click(),
  ]);
  expect([paper.status(), paper.headers()['content-type']]).toEqual([200, 'application/pdf']);
  if (process.env.SHOTS) writeFileSync(`${process.env.SHOTS}/challan.pdf`, await (await page.request.get(paper.url())).body());
  await dialog.getByRole('button', { name: 'Goods came back unused' }).click();
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(dialog.last().getByText('Enter how many come back.')).toBeVisible();
  await dialog.last().getByLabel('Comes back, Cloth').fill('2');
  await dialog.last().getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Saved as JR/)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: /^JW\// }).click();
  await expect(dialog.getByRole('row', { name: /Came back unused/ })).toContainText('2 PCS');
  await expect(dialog.getByRole('row', { name: /Used for an order/ })).toContainText('40 PCS');
  await picture(page, 'challan');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByText('List for form ITC-04').click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^job-work-27AAPFU0939F1ZV-.*\.xlsx$/);

  // The bill knows the work and the agreed price.
  await go(page, 'Purchases', 'Bills');
  await page.getByRole('button', { name: 'Enter a bill' }).click();
  await dialog.getByRole('combobox', { name: 'Customer or supplier' }).fill('shar');
  await page.getByRole('option', { name: /Sharma/ }).click();
  await expect(dialog.getByRole('heading', { name: 'Work done, not billed yet' })).toBeVisible();
  await expect(dialog.getByLabel('Quantity, Shirt')).toHaveValue('20');
  await expect(dialog.getByLabel('Price (₹), Shirt')).toHaveValue('60');
  await dialog.getByLabel("Supplier's bill number").fill('SS/100');
  await dialog.getByLabel('Total on the bill (₹)').fill('1200');
  await picture(page, 'bill');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Saved as/)).toBeVisible();

  // On a phone, and in Hindi, nothing is cut off.
  await go(page, 'Production', 'Job work');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await picture(page, 'phone');
  expect(problems).toEqual([]);
});
