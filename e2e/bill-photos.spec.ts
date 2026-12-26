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

/** What is read comes from apps/api/test/fake-bill-reader.ts. */
test('a photo of a bill fills the form, and a person saves it', async ({ page: start }) => {
  test.setTimeout(90_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Photo Traders');
  await go(page, 'Purchases', 'Suppliers');
  await page.getByRole('button', { name: 'Add supplier' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Bharat Mills');
  await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
  await page.keyboard.press('Enter');
  await expect(page.getByText('Bharat Mills saved.')).toBeVisible();
  await go(page, 'Stock', 'Items');
  for (const name of ['Basmati rice', 'Lux soap']) {
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`${name} saved.`)).toBeVisible();
  }

  // Off until the owner agrees.
  await go(page, 'Purchases', 'Bills');
  await page.getByRole('button', { name: 'From a photo' }).click();
  await expect(page.getByText('Reading bills from photos is switched off.')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Company', exact: true }).click();
  await expect(page.getByText(/The photo goes to Anthropic, an AI company outside India/)).toBeVisible();
  // It is ticked once the server has saved it, not at the click.
  const agree = page.getByLabel('Send photos of supplier bills to be read');
  await agree.click();
  await expect(agree).toBeChecked();

  await go(page, 'Purchases', 'Bills');
  await page.getByRole('button', { name: 'From a photo' }).click();
  const input = page.getByLabel('Take or choose a photo');
  await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('no picture') });
  await expect(page.getByText(/This is not a photo the app can use/)).toBeVisible();
  // Any real picture will do.
  await input.setInputFiles({ name: 'bill.png', mimeType: 'image/png', buffer: await page.screenshot() });
  await expect(page.getByText(/Check every value against the bill/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('img', { name: 'Photo of the bill' })).toHaveJSProperty('complete', true);
  expect(await page.getByRole('img', { name: 'Photo of the bill' }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(100);
  await expect(page.getByLabel("Supplier's bill number")).toHaveValue('BM/77');
  await expect(page.getByLabel('CGST (₹)')).toHaveValue('25.00');
  await expect(page.getByLabel('Total on the bill (₹)')).toHaveValue('1050.00');
  await expect(page.getByLabel('Quantity, Basmati rice')).toHaveValue('10');

  // It says "SOAP LUX 100G", which nobody has explained yet.
  await page.getByRole('combobox', { name: 'Item for SOAP LUX 100G' }).fill('lux');
  await page.getByRole('option', { name: /Lux soap/ }).click();
  await expect(page.getByLabel('Quantity, Lux soap')).toHaveValue('20');
  await expect(page.getByText('Which items are these?')).toBeHidden();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/photo.png` });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as /)).toBeVisible();
  await expect(page.getByRole('row', { name: /Bharat Mills.*1,050\.00/ })).toBeVisible();

  // The photo is gone, and the next bill knows the soap. The same bill number is refused.
  await page.getByRole('button', { name: 'From a photo' }).click();
  await expect(page.getByText('1 of 200 photos used this month.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Photos not entered yet' })).toBeHidden();
  await page.getByLabel('Take or choose a photo').setInputFiles({ name: 'bill.png', mimeType: 'image/png', buffer: await page.screenshot() });
  await expect(page.getByLabel('Quantity, Lux soap')).toHaveValue('20', { timeout: 20_000 });
  expect(problems).toEqual([]);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
});
