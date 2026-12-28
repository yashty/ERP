import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { failOnBrowserErrors, newCompany, newEmail, register } from './helpers.ts';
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
const save = async (page: Page, button: string) => {
  const started = page.waitForEvent('download');
  await page.getByRole('button', { name: button, exact: true }).click();
  return (await started).path();
};

test('add staff, mark a month, have the salaries approved by someone else, pay them and the offices', async ({ page: start, browser }) => {
  test.setTimeout(180_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Salary Traders');
  const dialog = page.getByRole('dialog');
  // The whole month before this one.
  const now = new Date(Date.now() + 5.5 * 3_600_000);
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).getUTCDate();

  await expect(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Staff and salaries' })).toHaveCount(0);
  await go(page, 'Settings', 'Company');
  const settings = page.locator('section', { has: page.getByRole('heading', { name: 'Staff and salaries' }) });
  await settings.getByLabel('This company works out salaries here').check();
  await settings.getByLabel('The company pays into the provident fund (PF)').check();
  await settings.getByLabel('PF number of the company').fill('MHBAN0012345000');
  await settings.getByLabel('The company pays ESI').check();
  await settings.getByRole('button', { name: 'Save salary settings' }).click();
  await expect(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Staff and salaries', exact: true })).toBeVisible();

  // Two people: one by bank with an allowance and an advance, one in cash.
  await go(page, 'Staff and salaries', 'Staff');
  await page.getByRole('button', { name: 'Add employee' }).click();
  await dialog.getByLabel('Employee code').fill('E1');
  await dialog.getByLabel('Name', { exact: true }).fill('Asha Patil');
  await dialog.getByLabel('Joined on').fill('2024-01-01');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText(/^Choose one. Some states/)).toBeVisible();
  await dialog.getByLabel('Gender').selectOption({ label: 'Female' });
  await dialog.getByLabel('UAN').fill('100200300400');
  await dialog.getByLabel('ESI number').fill('3100112233');
  await dialog.getByLabel('Account number').fill('50100012345678');
  await dialog.getByLabel('IFSC').fill('HDFC0001234');
  await picture(page, 'employee-form');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Asha Patil' })).toBeVisible();
  await expect(page.getByText(/Ends with 5678/)).toBeVisible();
  await page.getByRole('button', { name: 'New salary' }).click();
  await dialog.getByLabel('Basic salary for a month').fill('12000');
  await dialog.getByRole('button', { name: 'Add an allowance' }).click();
  await dialog.getByLabel('Allowance', { exact: true }).fill('House rent');
  await dialog.getByLabel('Amount', { exact: false }).last().fill('3000');
  await expect(dialog.getByText('Before deductions: ₹15,000.00 a month')).toBeVisible();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Salary saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Give an advance' }).click();
  await dialog.getByLabel(/^Amount/).fill('2000');
  await dialog.getByLabel('Taken back each month').fill('500');
  await dialog.getByLabel('From the month').fill(month);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Saved as SP/)).toBeVisible();
  await picture(page, 'employee');
  await page.getByRole('button', { name: /Back to the list/ }).click();
  await page.getByRole('button', { name: 'Add employee' }).click();
  await dialog.getByLabel('Employee code').fill('E2');
  await dialog.getByLabel('Name', { exact: true }).fill('Ravi Shinde');
  await dialog.getByLabel('Joined on').fill('2024-01-01');
  await dialog.getByLabel('Gender').selectOption({ label: 'Male' });
  await dialog.getByLabel('Provident fund (PF)').selectOption({ label: 'Not a member' });
  await dialog.getByLabel('ESI', { exact: true }).selectOption({ label: 'Not covered' });
  await dialog.getByLabel('Paid by').selectOption({ label: 'Cash' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'New salary' }).click();
  await dialog.getByLabel('Basic salary for a month').fill('9000');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Salary saved.')).toBeVisible();

  // Attendance: fill, change one day by keyboard, then bring in a sheet.
  await go(page, 'Staff and salaries', 'Attendance');
  await page.getByLabel('Month').fill(month);
  await page.getByRole('button', { name: 'Mark empty days as present' }).click();
  await page.getByLabel('Asha Patil, day 3', { exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByLabel('Asha Patil, day 4', { exact: true })).toBeFocused();
  await page.keyboard.type('a');
  await expect(page.getByLabel('Asha Patil, day 4', { exact: true })).toHaveValue('A');
  await picture(page, 'attendance');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Attendance saved.')).toBeVisible();
  const sheet = new ExcelJS.Workbook();
  await sheet.xlsx.load((await readFile(await save(page, 'Download the month as Excel'))) as unknown as ArrayBuffer);
  const rows = sheet.worksheets[0];
  let codeRow = 0;
  rows?.eachRow((row, number) => {
    if (row.getCell(1).text === 'E1') codeRow = number;
  });
  // Column A is the code and B the name, so day 4 is F.
  expect(rows?.getCell(`F${codeRow}`).text).toBe('A');
  if (rows) rows.getCell(`F${codeRow}`).value = 'X';
  const upload = async () =>
    page.getByLabel('Bring in the filled sheet').setInputFiles({ name: 'attendance.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await sheet.xlsx.writeBuffer()) });
  await upload();
  await expect(page.getByText(`Row ${codeRow}: use only P, H, A, L, W and F`)).toBeVisible();
  if (rows) rows.getCell(`F${codeRow}`).value = 'P';
  await upload();
  await expect(page.getByText(/taken over from the sheet/)).toBeVisible();
  await expect(page.getByLabel('Asha Patil, day 4', { exact: true })).toHaveValue('P');
  await expect(page.getByRole('row', { name: /Asha Patil/ }).getByRole('cell').last()).toHaveText(String(days));

  // Alone, nobody could approve. The owner makes a colleague an owner too.
  await go(page, 'Staff and salaries', 'Pay runs');
  await expect(page.getByText('These are made-up rates for trying things out. Do not pay anyone by them.')).toBeVisible();
  await page.getByRole('button', { name: 'Start a pay run' }).click();
  await dialog.getByLabel('Month').fill(month);
  await dialog.getByRole('button', { name: 'Start a pay run' }).click();
  await expect(page.getByText(/^Nobody else can approve this/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send for approval' })).toHaveCount(0);
  const colleague = newEmail('sunil');
  await go(page, 'Settings', 'Users');
  await page.getByRole('button', { name: 'Invite a person' }).click();
  await page.getByLabel('Email').fill(colleague);
  await dialog.getByLabel('Owner').check();
  await page.getByRole('button', { name: 'Send invitation' }).click();
  const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let sunil = await other.newPage();
  await sunil.goto(await inbox.waitForLink(colleague, '/invite#'));
  await expect(sunil).not.toHaveURL(/#/);
  await sunil.getByRole('link', { name: 'Create an account' }).click();
  sunil = await register(inbox, sunil, colleague, 'Sunil Rao');
  await sunil.getByRole('button', { name: 'Join' }).click();
  await expect(sunil.getByRole('heading', { name: 'Home' })).toBeVisible();

  await go(page, 'Staff and salaries', 'Pay runs');
  await page.getByRole('table').getByRole('button').first().click();
  await page.getByRole('button', { name: 'Asha Patil' }).click();
  await dialog.getByRole('button', { name: 'Add a line' }).click();
  await dialog.getByLabel('What', { exact: true }).selectOption({ label: 'Bonus' });
  await dialog.getByLabel(/^Amount/).fill('1000');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved for Asha Patil.')).toBeVisible();
  // 12,000 + 3,000 + 1,000, less PF and ESI on the 12,000 and an instalment.
  await expect(page.getByRole('row', { name: /Asha Patil/ })).toContainText('16,000.00');
  await picture(page, 'pay-run-draft');
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('Waiting for someone else to approve.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  await sunil.reload();
  await sunil.getByRole('button', { name: /^Notifications/ }).click();
  await sunil.getByRole('dialog').getByText(/^Salaries are waiting for your approval/).click();
  await expect(sunil.getByRole('heading', { level: 1, name: 'Pay runs' })).toBeVisible();
  await sunil.getByRole('table').getByRole('button').first().click();
  await picture(sunil, 'pay-run-phone');
  await sunil.getByRole('button', { name: 'Approve' }).click();
  await sunil.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(sunil.getByText('Approved.', { exact: true })).toBeVisible();
  const fits = async () => expect(await sunil.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await fits();
  await sunil.getByRole('button', { name: 'Menu' }).click();
  await sunil.getByRole('navigation', { name: 'Staff and salaries' }).getByRole('link', { name: 'Attendance' }).click();
  await expect(sunil.getByLabel('Asha Patil, day 1', { exact: true })).toBeVisible();
  await fits();

  // Pay by bank, then in cash.
  await page.reload();
  await page.getByRole('table').getByRole('button').first().click();
  expect((await readFile(await save(page, 'File for the bank'))).subarray(0, 2).toString()).toBe('PK');
  expect((await readFile(await save(page, 'Print payslips in Hindi'))).subarray(0, 4).toString()).toBe('%PDF');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(dialog.getByText(/^1 person, ₹/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByText(/Saved as SP/)).toBeVisible();
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(dialog.getByText('1 person, ₹9,000.00')).toBeVisible();
  await dialog.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('button', { name: 'Record payment' })).toHaveCount(0);
  await picture(page, 'pay-run-paid');

  // The offices: a file, then the payment.
  await go(page, 'Staff and salaries', 'PF, ESI and tax dues');
  await page.getByLabel('Month').fill(month);
  expect(await readFile(await save(page, 'PF return file'), 'utf8')).toMatch(/^100200300400#~#ASHA PATIL#~#/i);
  await picture(page, 'payroll-dues');
  await page.getByRole('button', { name: 'Record a payment to an office' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Saved as SP/)).toBeVisible();
  await expect(page.locator('dl > div', { hasText: 'PF office' })).toContainText('₹0.00');

  // The accounts show totals, and no name.
  await go(page, 'Accounts', 'Trial balance');
  await expect(page.getByRole('row', { name: /Salaries from pay runs/ })).toContainText('25,000.00');
  await expect(page.getByText('Asha Patil')).toHaveCount(0);
  await other.close();
  expect(problems).toEqual([]);
});
