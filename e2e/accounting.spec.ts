import { expect, type Page, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { failOnBrowserErrors, newCompany, newEmail, register } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

const section = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name, exact: true }).click();

async function addParty(page: Page, area: 'Sales' | 'Purchases', button: string, name: string) {
  await section(page, area);
  if (area === 'Sales') await page.getByRole('link', { name: 'Customers', exact: true }).click();
  await page.getByRole('button', { name: button }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('GST type').selectOption({ label: 'Unregistered' });
  await page.keyboard.press('Enter');
  await expect(page.getByText(`${name} saved.`)).toBeVisible();
}

test('opening dues, a receipt, a large payment with approval, bank matching and the trial balance', async ({ browser, page: start }) => {
  test.setTimeout(120_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Gupta Agencies');
  await addParty(page, 'Sales', 'Add customer', 'Asha Stores');
  await addParty(page, 'Purchases', 'Add supplier', 'Bharat Mills');

  // Opening balances: money in the bank, one unpaid bill, and the capital that balances them.
  await section(page, 'Accounts');
  await page.getByRole('link', { name: 'Opening balances' }).click();
  await page.getByLabel('Account, Line 1').selectOption({ label: 'Bank account' });
  await page.getByLabel('Debit (₹), Line 1').fill('80000');
  await page.getByLabel('Account, Line 2').selectOption({ label: 'Capital' });
  await page.getByLabel('Credit (₹), Line 2').fill('90000');
  await page.getByRole('button', { name: 'Add a bill' }).click();
  await page.getByRole('combobox', { name: 'Customer or supplier' }).fill('asha');
  await page.getByRole('option', { name: /Asha Stores/ }).click();
  await page.getByLabel('Bill number').fill('OLD-7');
  await page.getByLabel('Amount (₹)').fill('12500');
  await page.getByLabel('Bill date').fill('2020-01-15');
  await page.getByRole('button', { name: 'Save opening balances' }).click();
  await expect(page.getByText('₹2,500.00 is still to be entered on the credit side.')).toBeVisible();
  await page.getByLabel('Account, Line 1').selectOption({ label: 'Loans' });
  await page.getByLabel('Credit (₹), Line 1').fill('2500');
  await page.getByRole('button', { name: 'Save opening balances' }).click();
  await expect(page.getByText('Everything you entered is in balance.')).toBeVisible();

  // The customer pays part of it, from the dues list.
  await section(page, 'Sales');
  await page.getByRole('link', { name: 'Customer dues' }).click();
  await expect(page.getByRole('row', { name: /Asha Stores.*12,500\.00/ })).toBeVisible();
  await page.getByRole('button', { name: 'Asha Stores' }).click();
  await page.getByRole('button', { name: 'Record money received' }).click();
  await page.getByLabel('Amount (₹)').fill('12000');
  await expect(page.getByLabel('Amount for OLD-7')).toHaveValue('12000.00');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^Saved as RCT\//)).toBeVisible();
  await expect(page.getByRole('row', { name: /Asha Stores.*500\.00/ })).toBeVisible();

  // What is left is late. Without an address nobody can be reminded; with one, the email goes out.
  const shop = newEmail('asha');
  await page.getByRole('button', { name: 'Asha Stores' }).click();
  await page.getByRole('button', { name: 'Remind by email now' }).click();
  await expect(page.getByText('This customer has no email')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('link', { name: 'Customers', exact: true }).click();
  await page.getByRole('button', { name: 'Asha Stores' }).click();
  await page.getByLabel('Email').fill(shop);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Asha Stores saved.')).toBeVisible();
  await page.getByRole('link', { name: 'Customer dues' }).click();
  await page.getByRole('button', { name: 'Asha Stores' }).click();
  await page.getByRole('button', { name: 'Remind by email now' }).click();
  await expect(page.getByText(shop)).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  expect(await inbox.waitFor(shop)).toContain('OLD-7');
  await page.getByRole('link', { name: 'Payment reminders' }).click();
  await expect(page.getByText('WhatsApp is not connected on this server yet.')).toBeVisible();
  await expect(page.getByText('Sent', { exact: true })).toBeVisible();
  await page.getByLabel('Send reminders by themselves').check();
  await page.getByLabel('Then again after this many days').fill('14');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

  // An accountant joins, and a payment above the limit waits for the owner.
  const email = newEmail('ravi');
  await section(page, 'Settings');
  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Invite a person' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Accountant').check();
  await page.getByRole('button', { name: 'Send invitation' }).click();
  const other = await browser.newContext();
  let ravi = await other.newPage();
  await ravi.goto(await inbox.waitForLink(email, '/invite#'));
  await ravi.getByRole('link', { name: 'Create an account' }).click();
  ravi = await register(inbox, ravi, email, 'Ravi Kumar');
  await ravi.getByRole('button', { name: 'Join' }).click();
  await section(ravi, 'Purchases');
  await ravi.getByRole('link', { name: 'Money paid' }).click();
  await ravi.getByRole('button', { name: 'Record a payment' }).click();
  await ravi.getByRole('combobox', { name: 'Customer or supplier' }).fill('bharat');
  await expect(ravi.getByRole('option', { name: /Bharat Mills/ })).toBeVisible();
  await ravi.keyboard.press('Enter');
  await ravi.getByLabel('Amount (₹)').fill('60000');
  await expect(ravi.getByText('Kept as an advance: ₹60,000.00')).toBeVisible();
  await ravi.getByRole('button', { name: 'Save' }).click();
  await expect(ravi.getByText(/^Sent for approval/)).toBeVisible();

  await section(page, 'Approvals');
  await expect(page.getByText('Payment: Bharat Mills')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Notifications (1 new)' })).toBeVisible();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Nothing waits for you.')).toBeVisible();
  await section(ravi, 'Purchases');
  await ravi.getByRole('link', { name: 'Money paid' }).click();
  await expect(ravi.getByRole('row', { name: /^PAY\/.*Bharat Mills.*60,000\.00/ })).toBeVisible();
  await ravi.getByRole('button', { name: /^Notifications/ }).click();
  await expect(ravi.getByText('Approved: Payment, Bharat Mills, ₹60,000.00')).toBeVisible();
  await other.close();

  // The bank statement: two lines match on their own, and the charge is recorded from it.
  await section(page, 'Accounts');
  await page.getByRole('link', { name: 'Bank matching' }).click();
  const today = new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' });
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Statement').addRows([
    ['Date', 'Narration', 'Withdrawal', 'Deposit'],
    [today, 'NEFT ASHA', '', 12000],
    [today, 'NEFT BHARAT', 60000, ''],
    [today, 'SMS CHARGES', 17.7, ''],
  ]);
  await page.getByLabel(/^Upload a statement/).setInputFiles({
    name: 'bank.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await expect(page.getByText('3 new lines, 2 matched for you, 0 seen before.')).toBeVisible();
  await page.getByRole('button', { name: 'Record it' }).click();
  await page.getByLabel('For', { exact: true }).selectOption({ label: 'Something else, such as rent' });
  await page.getByLabel('Account', { exact: true }).selectOption({ label: 'Bank charges' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Everything here is matched.')).toBeVisible();

  await page.getByRole('link', { name: 'Trial balance' }).click();
  await expect(page.getByRole('row', { name: /Bank account.*31,982\.30 Dr/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /92,500\.00 Dr = 92,500\.00 Cr/ })).toBeVisible();
  await page.getByRole('link', { name: 'Bank charges' }).click();
  await expect(page.getByRole('heading', { name: 'Bank charges' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Closing.*17\.70 Dr/ })).toBeVisible();

  await page.getByRole('link', { name: 'Day book' }).click();
  await page.getByRole('button', { name: 'Add a journal' }).click();
  await page.getByLabel('Account, Line 1').selectOption({ label: 'Rent' });
  await page.getByLabel('Debit (₹), Line 1').fill('100');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.getByLabel('Account, Line 2').selectOption({ label: 'Cash' });
  await page.getByLabel('Credit (₹), Line 2').fill('100');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Saved as JV\//)).toBeVisible();
  // The one is the reminder that had no address.
  expect(problems).toEqual([expect.stringContaining('409')]);
});
