import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { failOnBrowserErrors, newCompany, newEmail, register } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

const go = async (page: Page, section: string, name: string) => {
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: section, exact: true }).click();
  await page.getByRole('navigation', { name: section }).getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
};
const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

/** A bill from before the books, so that the customer owes something. */
async function owes(page: Page, amount: string) {
  const companyId = /\/c\/([\w-]+)/.exec(page.url())?.[1] ?? '';
  const status = await page.evaluate(
    async ({ companyId, amount, key }) => {
      const get = async <T>(path: string) => (await (await fetch(`/api/v1${path}`)).json()) as T;
      const { csrfToken } = await get<{ csrfToken: string }>('/session');
      const { booksFrom } = await get<{ booksFrom: string }>(`/companies/${companyId}/opening`);
      const { items } = await get<{ items: { id: string }[] }>(`/companies/${companyId}/parties?kind=customer&status=all`);
      const date = `${Number(booksFrom.slice(0, 4)) - 1}-12-01`;
      const res = await fetch(`/api/v1/companies/${companyId}/opening`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken, 'Idempotency-Key': key },
        body: JSON.stringify({ lines: [], bills: [{ partyId: items[0]?.id, side: 'receivable', reference: 'Old bill 7', date, dueDate: date, amount }] }),
      });
      return res.status;
    },
    { companyId, amount, key: randomUUID() },
  );
  expect(status).toBeLessThan(300);
}

test('a salesman sees dues and takes money, and the office books it', async ({ browser, page: start }) => {
  test.setTimeout(150_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Patel Agencies');

  const email = newEmail('sunil');
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Invite a person' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Field salesman').check();
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(`Invitation sent to ${email}.`)).toBeVisible();
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let sunil = await phone.newPage();
  await sunil.goto(await inbox.waitForLink(email, '/invite#'));
  await sunil.getByRole('link', { name: 'Create an account' }).click();
  sunil = await register(inbox, sunil, email, 'Sunil Rao');
  await sunil.getByRole('button', { name: 'Join' }).click();
  await expect(sunil.getByRole('heading', { name: 'Take orders' })).toBeVisible();

  await go(page, 'Sales', 'Salespeople');
  await page.getByRole('button', { name: 'Add salesperson' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Sunil');
  await page.getByLabel('Login').selectOption({ label: 'Sunil Rao' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Sunil saved.')).toBeVisible();
  await go(page, 'Sales', 'Customers');
  await page.getByRole('button', { name: 'Add customer' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Ravi Kirana');
  await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
  await page.getByLabel('Salesperson').selectOption({ label: 'Sunil' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Ravi Kirana saved.')).toBeVisible();
  await owes(page, '1000');

  await sunil.reload();
  await expect(sunil.getByText('₹1,000.00 overdue')).toBeVisible();
  await sunil.getByRole('button', { name: 'Ravi Kirana' }).click();
  await sunil.getByRole('button', { name: 'Dues and money' }).click();
  await expect(sunil.getByText('Old bill 7')).toBeVisible();
  await expect(sunil.getByText('Owed: ₹1,000.00. Overdue: ₹1,000.00.')).toBeVisible();
  await fits(sunil);
  await sunil.getByLabel('Amount (₹)').fill('300');
  await sunil.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sunil.getByText('₹300.00 from Ravi Kirana is saved.')).toBeVisible();
  await expect(sunil.getByRole('link', { name: 'Send a slip on WhatsApp' })).toHaveAttribute('href', /wa\.me.*not\+a\+receipt/);
  await expect(sunil.getByText('Taken, not yet accepted by the office: ₹300.00')).toBeVisible();

  // Without internet the money is kept on the phone, and goes when it is back.
  await sunil.getByRole('button', { name: 'Other customer' }).click();
  await expect(sunil.getByText('This page also works without internet')).toBeVisible();
  await expect.poll(() => sunil.evaluate(async () => (await (await caches.open('erp-pages-1')).keys()).length)).toBe(1);
  await phone.setOffline(true);
  await sunil.reload();
  await sunil.getByRole('button', { name: 'Ravi Kirana' }).click();
  await sunil.getByRole('button', { name: 'Dues and money' }).click();
  await expect(sunil.getByText('Dues are shown only with internet.')).toBeVisible();
  await sunil.getByLabel('Amount (₹)').fill('50');
  await sunil.getByLabel('Paid by').selectOption({ label: 'UPI' });
  await sunil.getByLabel('Cheque, UTR or UPI number').fill('UTR555');
  await sunil.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sunil.getByText('₹50.00 from Ravi Kirana is kept on this phone.')).toBeVisible();
  await expect(sunil.getByText('1 entry waits on this phone to be sent.')).toBeVisible();
  await fits(sunil);
  await phone.setOffline(false);
  await expect(sunil.getByText('₹50.00 from Ravi Kirana is sent to the office.')).toBeVisible();

  // The office checks and books.
  await go(page, 'Sales', 'Collections');
  await expect(page.getByText('Sunil: ₹350.00 to check')).toBeVisible();
  await page.getByRole('row', { name: /300\.00/ }).getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByRole('dialog').getByText('Old bill 7')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText(/^Accepted\. Receipt RCT\//)).toBeVisible();
  await page.getByRole('row', { name: /UTR555/ }).getByRole('button', { name: 'Refuse' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Not in the bank');
  await page.getByRole('dialog').getByRole('button', { name: 'Refuse' }).click();
  await expect(page.getByText('Nothing is waiting.')).toBeVisible();

  await sunil.reload();
  await expect(sunil.getByText('Money I took')).toBeVisible();
  await expect(sunil.getByText('Not in the bank')).toBeVisible();
  await expect(sunil.getByText('₹700.00 overdue')).toBeVisible();
  await fits(sunil);
  await sunil.screenshot({ path: '/tmp/claude-0/s/093166298246/scratchpad/list.png', fullPage: true });
  await sunil.getByRole('button', { name: 'Ravi Kirana' }).click();
  await sunil.getByRole('button', { name: 'Dues and money' }).click();
  await sunil.getByLabel('Amount (₹)').fill('700');
  await expect(sunil.getByText('Old bill 7')).toBeVisible();
  await sunil.screenshot({ path: '/tmp/claude-0/s/093166298246/scratchpad/money.png', fullPage: true });
  expect(problems.filter((p) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(p))).toEqual([]);
});
