import { expect, type Page, test } from '@playwright/test';
import { todayInIndia } from '../packages/shared/src/dates.ts';
import { failOnBrowserErrors, newCompany } from './helpers.ts';
import { Inbox } from './inbox.ts';

/** What lies beside the main path (docs/adr/0037-beside-the-main-path.md). */

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

const TODAY = todayInIndia();
const daysAgo = (days: number) => new Date(Date.parse(TODAY) - days * 86_400_000).toISOString().slice(0, 10);
const HOME = { label: 'Main', line1: '1 Market Road', line2: null, city: 'Pune', stateCode: '27', pincode: '411001' };

const go = async (page: Page, area: string, link: string, title = link) => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: area, exact: true }).click();
  await page.getByRole('navigation', { name: area }).getByRole('link', { name: link, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
};
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const pick = async (page: Page, label: string, name: string) => {
  await page.getByRole('dialog').getByRole('combobox', { name: label }).fill(name);
  await page.getByRole('option', { name: new RegExp(name) }).click();
};
const setGst = async (page: Page, type: 'Regular' | 'unregistered') => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Settings', exact: true }).click();
  if (type === 'Regular') {
    await page.getByLabel('GST registration').selectOption({ label: 'Regular' });
    await page.getByLabel('GSTIN').fill('27AAPFU0939F1ZV');
  } else await page.getByLabel('GST registration').selectOption(type);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
};

/** Makes what a test starts from. What it is about is done on the screen. */
async function seeder(page: Page) {
  const companyId = /\/c\/([^/]+)/.exec(page.url())?.[1] ?? '';
  const { csrfToken } = (await (await page.request.get('/api/v1/session')).json()) as { csrfToken: string };
  const call = async <T = { id: string; number: string }>(method: 'get' | 'post' | 'put', path: string, data?: object): Promise<T> => {
    const res = await page.request[method](`/api/v1/companies/${companyId}/${path}`, {
      headers: { 'X-CSRF-Token': csrfToken, 'Idempotency-Key': crypto.randomUUID(), Origin: new URL(page.url()).origin },
      ...(data ? { data } : {}),
    });
    expect(res.status(), `${method} ${path}: ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as T;
  };
  const warehouses = await call<{ id: string; isDefault: boolean }[]>('get', 'warehouses');
  const units = await call<{ id: string; code: string }[]>('get', 'units');
  const accounts = await call<{ id: string; role: string | null }[]>('get', 'accounts');
  const warehouseId = warehouses.find((w) => w.isDefault)?.id;
  const unitId = units.find((u) => u.code === 'PCS')?.id;
  const account = (role: string) => accounts.find((a) => a.role === role)?.id;
  const party = (name: string, kind: 'customer' | 'supplier', gstin: string | null = null) =>
    call('post', 'parties', {
      name, isCustomer: kind === 'customer', isSupplier: kind === 'supplier', gstTreatment: gstin ? 'registered' : 'unregistered', gstin,
      contactName: null, phone: null, email: null, priceListId: null, addresses: [HOME], isActive: true,
    });
  const item = async (name: string) => {
    const made = await call('post', 'items', {
      name, sku: null, barcode: null, kind: 'stocked', hsnCode: '0902', groupId: null, unitId, packs: [], mrp: null, salePrice: null,
      trackBatch: false, trackExpiry: false, isActive: true,
    });
    return { itemId: made.id, unitId };
  };
  return { call, warehouseId, account, party, item };
}

test('buying: freight, self-invoice number, credit after 180 days, small suppliers, claims, a changed order and a file', async ({ page: start }) => {
  test.setTimeout(180_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Gupta Traders');
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save' });
  await setGst(page, 'Regular');
  const { call, warehouseId, account, party, item } = await seeder(page);
  const mills = await party('Bharat Mills', 'supplier', '27SUPPL1234K1Z9');
  const lorry = await party('Ramu Transport', 'supplier');
  const tea = await item('Tea 500 g');
  const line = { ...tea, quantity: '10' };
  const bill = (number: string, date: string) =>
    call('post', 'bills', {
      date, partyId: mills.id, supplierNumber: number, billDate: date, dueDate: date, warehouseId, notes: null,
      lines: [{ kind: 'goods', ...line, price: '100', batch: null }], cgst: '90', sgst: '90', total: '1180',
    });
  const old = daysAgo(200);
  const stale = await bill('TD/OLD', old);
  await bill('TD/1', TODAY);
  const unaccepted = await call<{ items: { documentId: string; sourceId: string }[] }>('get', 'gst-credit?show=open');
  const documentId = unaccepted.items.find((row) => row.sourceId === stale.id)?.documentId;
  await call('post', 'gst-credit/accept', { date: old, documents: [{ documentId, lineId: null, note: 'Checked by phone' }] });
  await call('post', 'bills', {
    date: TODAY, partyId: lorry.id, supplierNumber: 'LR-9', billDate: TODAY, dueDate: TODAY, warehouseId: null, notes: null,
    lines: [{ kind: 'expense', accountId: account('freight_expense'), description: 'Lorry hire', amount: '1000' }],
    cgst: '50', sgst: '50', total: '1000', reverseCharge: true,
  });
  await call('post', 'purchase-orders', {
    date: TODAY, partyId: mills.id, warehouseId, expectedDate: TODAY, notes: null, lines: [{ ...line, price: '100' }],
  });

  // Freight billed later goes onto the goods.
  await go(page, 'Purchases', 'Freight on goods');
  await page.getByRole('button', { name: 'Add freight to goods' }).click();
  await dialog.getByLabel('Freight expense').selectOption({ index: 1 });
  const goods = dialog.getByLabel('Goods it brought');
  await goods.selectOption((await goods.locator('option', { hasText: '1,000.00' }).first().getAttribute('value')) ?? '');
  await dialog.getByLabel('Amount (₹)').fill('300');
  await shot(page, 'freight-new');
  await save.click();
  await page.getByRole('button', { name: /^FC\// }).click();
  await expect(dialog.getByRole('cell', { name: '300.00' })).toBeVisible();
  await shot(page, 'freight-view');
  await page.keyboard.press('Escape');

  // Our own invoice for the lorry hire, and its number from the portal.
  await go(page, 'Purchases', 'Self-invoices');
  await page.getByRole('button', { name: 'Make the invoice for Ramu Transport, LR-9' }).click();
  await dialog.getByLabel('HSN, Lorry hire').fill('9965');
  await dialog.getByLabel('GST rate, Lorry hire').fill('10');
  await dialog.getByRole('button', { name: 'Make the invoice' }).click();
  await page.getByRole('button', { name: /^SI\// }).click();
  await dialog.getByLabel('E-invoice number (IRN)').fill('a'.repeat(64));
  await dialog.getByRole('button', { name: 'Save the number' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button', { name: /^SI\// }).click();
  await expect(dialog.getByText(`IRN: ${'a'.repeat(64)}`)).toBeVisible();
  await shot(page, 'self-invoice-irn');
  await expect(page.getByText(/^Saved as SI\//)).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Remove the number (cancelled on the portal)' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  // A bill nobody paid for 200 days: the credit goes back, and returns with the payment.
  await go(page, 'GST', 'GST credit');
  await expect(page.getByRole('heading', { name: 'Suppliers not paid in time' })).toBeVisible();
  await expect(page.getByText('Give back ₹180.00')).toBeVisible();
  await shot(page, 'credit-back');
  await page.getByRole('button', { name: 'Post for Bharat Mills, bill TD/OLD' }).click();
  await expect(page.getByRole('heading', { name: 'Suppliers not paid in time' })).toBeHidden();
  const dues = await call<{ id: string; reference: string | null }[]>('get', `parties/${mills.id}/open-items`);
  const due = dues.find((row) => row.reference?.includes('TD/OLD'));
  expect(due, JSON.stringify(dues)).toBeDefined();
  await call('post', 'vouchers', {
    kind: 'payment', date: TODAY, moneyAccountId: account('bank'), partyId: mills.id, accountId: null, mode: 'bank_transfer',
    reference: 'UTR 1', amount: '1180', narration: null, settlements: [{ openItemId: due?.id, amount: '1180' }],
  });
  await page.reload();
  await expect(page.getByText('Claim ₹180.00 again')).toBeVisible();
  await page.getByRole('button', { name: 'Post for Bharat Mills, bill TD/OLD' }).click();
  await expect(page.getByRole('heading', { name: 'Suppliers not paid in time' })).toBeHidden();

  // A small supplier has a last day for each bill.
  await go(page, 'Purchases', 'Small suppliers');
  await page.getByRole('button', { name: 'Mark a supplier' }).click();
  await pick(page, 'Customer or supplier', 'Bharat Mills');
  await save.click();
  await expect(page.getByText(/^Pay by /)).toBeVisible();
  await shot(page, 'small-suppliers');

  // A claim is followed until the money has come.
  await go(page, 'Purchases', 'Claims');
  await page.getByRole('button', { name: 'New claim' }).click();
  await pick(page, 'Customer or supplier', 'Bharat Mills');
  await dialog.getByLabel('Amount (₹)').fill('500');
  await dialog.getByLabel('What is claimed').fill('20 packs past date');
  await save.click();
  await page.getByRole('button', { name: /CLM/ }).click();
  await dialog.getByRole('button', { name: 'Their answer' }).click();
  await dialog.getByLabel('Amount (₹)').fill('400');
  await save.click();
  await expect(dialog.getByText('Still to come ₹400.00')).toBeVisible();
  await dialog.getByRole('button', { name: 'Money or credit came' }).click();
  await dialog.getByLabel('Amount (₹)').fill('400');
  await save.click();
  await expect(dialog.getByText('Still to come ₹0.00')).toBeVisible();
  await shot(page, 'claim-settled');
  await page.keyboard.press('Escape');
  await expect(page.getByText('No claims to follow.')).toBeVisible();

  // Changing an order leaves the old one cancelled.
  await go(page, 'Purchases', 'Orders');
  await page.getByRole('button', { name: /^PO\// }).click();
  await dialog.getByRole('button', { name: 'Change', exact: true }).last().click();
  await page.getByLabel('Quantity, Tea 500 g').fill('8');
  await save.click();
  await expect(page.getByRole('row', { name: /00002.*Open.*800\.00/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /00001.*Cancelled/ })).toBeVisible();

  // The supplier's own paper is kept with the bill.
  await go(page, 'Purchases', 'Bills');
  await page.getByRole('row', { name: /TD\/1/ }).getByRole('button').click();
  await dialog.locator('input[type=file]').setInputFiles({ name: 'their-bill.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 theirs') });
  const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Open their-bill.pdf' }).click()]);
  expect(file.suggestedFilename()).toBe('their-bill.pdf');
  await shot(page, 'bill-file');
  await dialog.getByRole('button', { name: 'Remove their-bill.pdf' }).click();
  await expect(dialog.getByText('their-bill.pdf')).toBeHidden();
  expect(problems).toEqual([]);
});

test('selling: a price below cost, late orders, a changed order and a trip', async ({ page: start }) => {
  test.setTimeout(150_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Mehta Traders');
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save' });
  await setGst(page, 'unregistered');
  const { call, warehouseId, account, party, item } = await seeder(page);
  const supplier = await party('Bharat Mills', 'supplier');
  const customer = await party('Asha Stores', 'customer');
  const tea = await item('Tea 500 g');
  const line = { ...tea, quantity: '2', price: '60' };
  await call('post', 'adjustments', {
    date: TODAY, warehouseId, reason: 'found', notes: null, lines: [{ ...tea, quantity: '50', unitCost: '40', batch: null }],
  });
  const yesterday = daysAgo(1);
  await call('post', 'sales-orders', {
    kind: 'order', date: yesterday, dueDate: yesterday, partyId: customer.id, warehouseId, reference: null, notes: null, lines: [line],
  });
  await call('post', 'purchase-orders', {
    date: yesterday, partyId: supplier.id, warehouseId, expectedDate: yesterday, notes: null, lines: [{ ...line, price: '40' }],
  });
  const invoice = await call('post', 'invoices', {
    date: TODAY, dueDate: TODAY, partyId: customer.id, warehouseId, orderId: null, reference: null, notes: null, shipTo: null,
    sentToAnother: false, charges: '0', lines: [line],
  });

  // Selling for less than the goods cost is pointed out.
  await go(page, 'Sales', 'Invoices');
  await page.keyboard.press('Alt+n');
  await page.getByRole('combobox', { name: 'Customer or supplier' }).fill('Asha');
  await page.getByRole('option', { name: /Asha Stores/ }).click();
  await page.getByRole('combobox', { name: 'Find an item to add' }).fill('Tea');
  await page.getByRole('option', { name: /Tea 500 g/ }).click();
  await page.getByLabel('Quantity, Tea 500 g').fill('1');
  await page.getByLabel('Price (₹), Tea 500 g').fill('10');
  await expect(page.getByText('Below what it cost: Tea 500 g')).toBeInViewport();
  await shot(page, 'below-cost');
  await page.getByLabel('Price (₹), Tea 500 g').fill('90');
  await expect(page.getByText('Below what it cost')).toBeHidden();

  const companyUrl = /^.*\/c\/[^/]+/.exec(page.url())?.[0] ?? '';
  for (const [report, name, who] of [
    ['late_to_customers', 'Late to customers', 'Asha Stores'],
    ['late_from_suppliers', 'Late from suppliers', 'Bharat Mills'],
  ] as const) {
    await page.goto(`${companyUrl}/reports?report=${report}`);
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(page.getByRole('cell', { name: who })).toBeVisible();
    await shot(page, report);
  }

  // A changed sales order takes the place of the old one.
  await go(page, 'Sales', 'Orders');
  await page.getByRole('button', { name: /^SO\// }).click();
  await dialog.getByRole('button', { name: 'Change', exact: true }).last().click();
  await expect(dialog.getByText('Saving replaces the old one', { exact: false })).toBeVisible();
  await page.getByLabel('Quantity, Tea 500 g').fill('5');
  await shot(page, 'sales-order-change');
  await save.click();
  await expect(page.getByRole('row', { name: /00002.*Open.*300\.00/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /00001.*Cancelled/ })).toBeVisible();

  // The van takes the invoice, and the money comes back with it.
  await go(page, 'Sales', 'Trips');
  await page.getByRole('button', { name: 'New trip' }).click();
  await dialog.getByLabel('Vehicle number').fill('MH12AB1234');
  await dialog.getByRole('checkbox').check();
  await save.click();
  const trip = page.getByRole('button', { name: /TRP/ });
  const number = /TRP\S+/.exec((await trip.textContent()) ?? '')?.[0] ?? '';
  await trip.click();
  await dialog.getByLabel(`Who took ${invoice.number}, or why it came back`).fill('Owner signed');
  await dialog.getByRole('button', { name: `${invoice.number} delivered` }).click();
  await expect(dialog.getByText(/Delivered .*Owner signed/)).toBeVisible();
  const [owed] = await call<{ id: string }[]>('get', `parties/${customer.id}/open-items`);
  await call('post', 'vouchers', {
    kind: 'receipt', date: TODAY, moneyAccountId: account('cash'), partyId: customer.id, accountId: null, mode: 'cash',
    reference: number, amount: '120', narration: null, settlements: [{ openItemId: owed?.id, amount: '120' }],
  });
  await page.keyboard.press('Escape');

  // The same on a phone, where nothing may be cut off at the side.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('checkbox', { name: 'Show finished trips too' }).check();
  await trip.click();
  await expect(dialog.getByText('Received against this trip: ₹120.00.', { exact: false })).toBeVisible();
  await shot(page, 'trip-phone');
  expect(await dialog.evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
  expect(problems).toEqual([]);
});
