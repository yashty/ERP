import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PickList, StockCard } from '@erp/shared';
import { chromium, expect, type Page, test } from '@playwright/test';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/writer';
import { failOnBrowserErrors, newCompany } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

/** Talks to the API as the person signed in, to fill the warehouse quickly. */
class Office {
  private constructor(
    private readonly page: Page,
    private readonly token: string,
    readonly companyId: string,
  ) {}
  static async open(page: Page): Promise<Office> {
    const session = (await (await page.request.get('/api/v1/session')).json()) as { csrfToken: string };
    return new Office(page, session.csrfToken, /\/c\/([^/]+)/.exec(page.url())?.[1] ?? '');
  }
  async send<T>(method: 'get' | 'post' | 'put', path: string, data?: object): Promise<T> {
    const res = await this.page.request.fetch(`/api/v1/companies/${this.companyId}/${path}`, {
      method,
      headers: { 'X-CSRF-Token': this.token, 'Idempotency-Key': crypto.randomUUID(), Origin: 'http://localhost:3000' },
      ...(data ? { data } : {}),
    });
    expect(res.ok(), `${method} ${path}: ${await res.text()}`).toBe(true);
    return (res.status() === 204 ? undefined : await res.json()) as T;
  }
  /** Shelves, goods on them, and an order for two of each. */
  async fill(goods: { name: string; sku: string; barcode?: string; batch?: string }[], quantity: string) {
    const TODAY = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const warehouseId = (await this.send<{ id: string; isDefault: boolean }[]>('get', 'warehouses')).find((w) => w.isDefault)?.id ?? '';
    const unitId = (await this.send<{ id: string; code: string }[]>('get', 'units')).find((u) => u.code === 'PCS')?.id ?? '';
    const codes = goods.map((_, index) => `${'ABCD'[index % 4]}-${String(Math.floor(index / 4) + 1).padStart(2, '0')}`);
    await this.send('post', `warehouses/${warehouseId}/shelves`, { codes });
    const shelves = await this.send<{ id: string; code: string }[]>('get', `warehouses/${warehouseId}/shelves`);
    const lines: object[] = [];
    const items: string[] = [];
    for (const [index, { name, sku, barcode = null, batch = null }] of goods.entries()) {
      const { id: itemId } = await this.send<{ id: string }>('post', 'items', {
        name, sku, barcode, kind: 'stocked', hsnCode: null, groupId: null, unitId, packs: [], mrp: null, salePrice: '50', trackBatch: batch !== null, trackExpiry: false, isActive: true,
      });
      items.push(itemId);
      await this.send('post', 'adjustments', {
        date: TODAY, warehouseId, reason: 'found', notes: null,
        lines: [{ itemId, unitId, quantity: '10', unitCost: '30', batch: batch && { number: batch, expiryDate: null, mrp: null } }],
      });
      const { places } = await this.send<StockCard>('get', `stock/${itemId}`);
      await this.send('post', `warehouses/${warehouseId}/shelf-moves`, {
        lines: [{ itemId, batchId: places[0]?.batchId ?? null, fromShelfId: null, toShelfId: shelves.find(({ code }) => code === codes[index])?.id, quantity: '10' }],
      });
      lines.push({ itemId, unitId, quantity, price: '50', discount: '0', free: false });
    }
    const partyId = (await this.send<{ items: { id: string }[] }>('get', 'parties?kind=customer&q=ravi')).items[0]?.id;
    await this.send('post', 'sales-orders', { kind: 'order', date: TODAY, partyId, warehouseId, quotationId: null, dueDate: null, reference: null, notes: null, lines });
    return { items };
  }
}

const go = async (page: Page, section: string, name: string) => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: section, exact: true }).click();
  await page.getByRole('navigation', { name: section }).getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
};

/** A company without GST, with one customer. */
async function start(first: Page, name: string): Promise<Page> {
  const page = await newCompany(inbox, first, name);
  await page.getByRole('button', { name: 'Add customer' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Ravi Stores');
  await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
  await page.keyboard.press('Enter');
  await expect(page.getByText('Ravi Stores saved.')).toBeVisible();
  const office = await Office.open(page);
  const { rowVersion } = await office.send<{ rowVersion: number }>('get', 'details');
  await office.send('put', 'details', {
    legalName: name, gstScheme: 'unregistered', gstin: null, phone: null, email: null, line1: '1 Yard', line2: null, city: 'Pune', stateCode: '27', pincode: '411001', rowVersion,
  });
  return page;
}

/** The answer to a scan. */
const said = (page: Page) => page.locator('.scan').getByRole('status');

/** What a hand-held scanner does: it types the code and presses Enter. */
async function scan(page: Page, code: string) {
  await page.getByLabel(/^Scan /).fill(code);
  await page.keyboard.press('Enter');
}

test('an order of 20 lines is picked, packed and invoiced on a phone with scanning only', async ({ page: first }) => {
  test.setTimeout(150_000);
  const problems = failOnBrowserErrors(first);
  const page = await start(first, 'Pick Traders');
  const office = await Office.open(page);
  const goods = Array.from({ length: 20 }, (_, i) => ({ name: `Item ${String(i + 1).padStart(2, '0')}`, sku: `SKU-${i + 1}`, ...(i === 3 ? { batch: 'B7' } : {}), ...(i === 5 ? { barcode: '8901234567894' } : {}) }));
  const { items } = await office.fill(goods, '2');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/c/${office.companyId}/picking`);
  await page.getByRole('checkbox', { name: /Ravi Stores/ }).check();
  await page.getByRole('button', { name: 'Start picking' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^PL\// })).toBeVisible();
  // Shelf by shelf: A-01 to A-05 first.
  await expect(page.locator('.picks .shelf').first()).toHaveText('A-01');
  await expect(page.locator('.picks > li')).toHaveCount(20);

  await scan(page, 'NOT-OURS');
  await expect(said(page)).toContainText('NOT-OURS is not on this list. Put it back.');
  await scan(page, 'SKU-4/B8');
  await expect(said(page)).toContainText('Wrong batch.');
  await scan(page, 'a-01');
  await expect(said(page)).toContainText('You are at A-01.');
  // The code of the item alone does not say which batch this is.
  await scan(page, 'SKU-4');
  await page.getByRole('button', { name: 'Yes, B7' }).click();
  await expect(said(page)).toContainText('Item 04: 1 PCS more.');
  // The tap took the cursor away. A scanner types all the same.
  await page.keyboard.type('sku-4/b7');
  await page.keyboard.press('Enter');
  await expect(said(page)).toContainText('Item 04: all here.');
  await scan(page, 'SKU-4/B7');
  await expect(said(page)).toContainText('You have all of this already.');
  const codeOf = (item: { sku: string; barcode?: string }) => item.barcode ?? item.sku;
  for (const item of goods.filter(({ batch }) => !batch)) {
    // As fast as a scanner goes, without waiting for the answer.
    await scan(page, codeOf(item));
    await scan(page, codeOf(item));
  }
  await expect(page.locator('.picks > .over')).toHaveCount(20);
  await page.getByRole('button', { name: 'Finish picking' }).click();
  await expect(page.getByText('Picked. Now pack the goods or make the invoice.')).toBeVisible();

  await page.getByRole('button', { name: 'Pack', exact: true }).click();
  for (const [index, item] of goods.entries()) {
    if (index === 10) await page.getByRole('button', { name: 'Next box' }).click();
    const code = item.batch ? `${item.sku}/${item.batch}` : codeOf(item);
    await scan(page, code);
    await scan(page, code);
  }
  await expect(page.getByText('Everything is in a box.')).toBeVisible();
  await page.getByRole('button', { name: 'Save the boxes' }).click();
  await expect(page.getByText('2 boxes saved.')).toBeVisible();

  const listId = new URL(page.url()).searchParams.get('open') ?? '';
  const orderId = (await office.send<PickList>('get', `pick-lists/${listId}`)).orders[0]?.id ?? '';
  for (const file of ['pdf', `orders/${orderId}/packing-slip`, `orders/${orderId}/box-labels?size=roll`]) {
    const res = await page.request.get(`/api/v1/companies/${office.companyId}/pick-lists/${listId}/${file}`);
    expect((await res.body()).subarray(0, 4).toString()).toBe('%PDF');
  }

  await page.getByRole('link', { name: 'Make the invoice' }).click();
  await expect(page.getByLabel(/^Quantity, Item/)).toHaveCount(20);
  await expect(page.getByLabel('Batch, Item 04').locator('option:checked')).toContainText('B7');
  await page.getByRole('button', { name: 'Post invoice' }).click();
  await expect(page.getByRole('heading', { name: /is posted$/ })).toBeVisible();
  for (const id of [items[0], items[3], items[19]]) expect((await office.send<StockCard>('get', `stock/${id}`)).quantity).toBe('8');
  await page.goto(`/c/${office.companyId}/picking?open=${listId}`);
  await expect(page.getByText('Sent', { exact: true })).toBeVisible();
  expect(problems).toEqual([]);
});

test('goods that are missing stay on the order, and the seller sees why', async ({ page: first }) => {
  const problems = failOnBrowserErrors(first);
  const page = await start(first, 'Short Traders');
  const office = await Office.open(page);
  await office.fill([{ name: 'Steel cup', sku: 'CUP-1' }, { name: 'Steel lid', sku: 'LID-1' }], '3');

  await go(page, 'Stock', 'Pick and pack');
  await page.getByRole('checkbox', { name: /Ravi Stores/ }).check();
  await page.getByRole('button', { name: 'Start picking' }).click();
  await page.getByRole('button', { name: 'Take all of Steel cup' }).click();
  await page.getByRole('button', { name: 'Take one Steel lid' }).click();
  await page.getByRole('button', { name: 'Put back one Steel cup' }).click();
  await page.getByRole('button', { name: 'Finish picking' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Steel cup: 1 PCS').selectOption({ label: 'Damaged' });
  await dialog.getByRole('button', { name: 'Finish picking' }).click();
  await expect(page.getByRole('heading', { name: 'Not picked' })).toBeVisible();

  await go(page, 'Stock', 'Stock');
  await page.getByRole('button', { name: 'Steel cup' }).click();
  await expect(dialog.getByText('picked for orders: 2', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  await go(page, 'Sales', 'Orders');
  await page.getByRole('button', { name: /^SO\// }).click();
  await expect(dialog.getByText('Picked and ready to send:')).toBeVisible();
  await expect(dialog.getByText('Steel cup: 1 PCS, Damaged')).toBeVisible();
  await expect(dialog.getByText('Steel lid: 2 PCS, Not found')).toBeVisible();
  await dialog.getByRole('link', { name: 'Make the invoice' }).click();
  await expect(page.getByLabel('Quantity, Steel cup')).toHaveValue('2');
  await expect(page.getByLabel('Quantity, Steel lid')).toHaveValue('1');
  await page.getByRole('button', { name: 'Post invoice' }).click();
  await expect(page.getByRole('heading', { name: /is posted$/ })).toBeVisible();

  // The rest waits for the next list, which can be cancelled.
  await go(page, 'Stock', 'Pick and pack');
  await page.getByRole('checkbox', { name: /Ravi Stores/ }).check();
  await page.getByRole('button', { name: 'Start picking' }).click();
  await expect(page.getByLabel('Steel lid', { exact: true })).toContainText('0 of 2 PCS');
  page.once('dialog', (question) => void question.accept());
  await page.getByRole('button', { name: 'Cancel the list' }).click();
  await expect(page.getByText(/^PL\/.* is cancelled\.$/)).toBeVisible();

  await go(page, 'Stock', 'Shelves');
  await page.getByRole('button', { name: 'Print shelf labels' }).click();
  const [printed] = await Promise.all([
    page.context().waitForEvent('response', (res) => res.url().includes('/shelf-labels?size=sheet')),
    dialog.getByRole('button', { name: 'Print', exact: true }).click(),
  ]);
  expect(printed.headers()['content-type']).toContain('application/pdf');
  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Steel cup' }).click();
  await page.getByRole('button', { name: 'Print labels' }).click();
  await expect(page.getByLabel('How many labels')).toHaveValue('24');
  expect(problems).toEqual([]);
});

/** A film of one barcode, which the browser takes for the picture of its camera. */
async function filmOf(code: string): Promise<string> {
  const wasm = createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm');
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(readFileSync(wasm)).buffer } });
  const { symbol } = await writeBarcode(code, { format: 'Code128', withQuietZones: true });
  const [width, height, scale] = [640, 480, 5];
  const left = (width - symbol.width * scale) / 2;
  const bright = Buffer.alloc(width * height, 200);
  for (let y = 140; y < 340; y += 1) {
    for (let x = 0; x < symbol.width * scale; x += 1) bright[y * width + left + x] = symbol.data[Math.floor(x / scale)] ? 235 : 20;
  }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), bright, Buffer.alloc((width * height) / 2, 128)]);
  const file = join(mkdtempSync(join(tmpdir(), 'film-')), 'camera.y4m');
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420\n`), ...Array.from({ length: 10 }, () => frame)]));
  return file;
}

test('the camera reads a barcode', async () => {
  const film = await filmOf('CUP-1');
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`],
  });
  try {
    const context = await browser.newContext({ baseURL: 'http://localhost:3000' });
    const first = await context.newPage();
    const problems = failOnBrowserErrors(first);
    const page = await start(first, 'Camera Traders');
    const office = await Office.open(page);
    await office.fill([{ name: 'Steel cup', sku: 'CUP-1' }], '3');
    await go(page, 'Stock', 'Pick and pack');
    await page.getByRole('checkbox', { name: /Ravi Stores/ }).check();
    await page.getByRole('button', { name: 'Start picking' }).click();
    await page.getByRole('button', { name: 'Scan with the camera' }).click();
    await expect(said(page)).toContainText('Steel cup: 2 PCS more.');
    // It stays in view, so it is the same cup.
    await page.waitForTimeout(2000);
    await expect(page.getByLabel('Steel cup', { exact: true })).toContainText('1 of 3 PCS');
    await page.getByRole('button', { name: 'Camera off' }).click();
    await expect(page.locator('video')).toHaveCount(0);

    await page.goto(`/c/${office.companyId}/invoices/new`);
    await page.getByRole('button', { name: 'Scan with the camera' }).click();
    await expect(page.getByLabel('Quantity, Steel cup')).toHaveValue('1');
    await expect(page.locator('video')).toHaveCount(0);
    expect(problems).toEqual([]);
  } finally {
    await browser.close();
  }
});
