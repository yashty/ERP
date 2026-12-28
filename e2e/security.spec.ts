import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { codeAt, stepAt } from '../apps/api/src/kernel/totp.ts';
import { failOnBrowserErrors, newCompany, PASSWORD, openMenu } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

test('two-step login, and letting support look', async ({ page: start, browser }) => {
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Iyer Traders');
  const companyUrl = page.url();

  // Support, with an account made by an operator.
  const email = `s-${randomUUID().slice(0, 8)}@erp.test`;
  const made = execFileSync('node', ['apps/api/dist/operator.js', 'add', email, 'Ravi Support'], { encoding: 'utf8' });
  const staff = await (await browser.newContext()).newPage();
  await staff.goto('http://localhost:4100/');
  await staff.getByLabel('Email').fill(email);
  await staff.getByLabel('Password').fill(/Password: (\S+)/.exec(made)?.[1] ?? '');
  await staff.getByLabel('Code from your phone').fill(codeAt(/authenticator app: (\S+)/.exec(made)?.[1] ?? '', stepAt(new Date())));
  await staff.getByRole('button', { name: 'Sign in' }).click();
  await staff.getByRole('link', { name: 'Iyer Traders' }).first().click();
  await expect(staff.getByText('Not allowed.')).toBeVisible();

  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Support access' }).click();
  await page.getByLabel('What should they look at?').fill('The total on my invoice');
  await page.getByRole('button', { name: 'Allow support to look' }).click();
  await expect(page.getByText('The total on my invoice')).toBeVisible();

  await staff.reload();
  await staff.getByRole('button', { name: 'Look inside' }).click();
  const [look] = await Promise.all([staff.waitForEvent('popup'), staff.getByRole('link', { name: 'Open the company' }).click()]);
  await expect(look.getByText('You are looking as support.')).toBeVisible();
  await expect(look.getByText('Iyer Traders')).toBeVisible();
  await look.getByRole('link', { name: 'Sales', exact: true }).click();
  await expect(look.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(look.getByRole('link', { name: 'New invoice' })).toHaveCount(0);

  await page.reload();
  await expect(page.getByText(/^Ravi Support looked on/)).toBeVisible();
  await page.getByRole('button', { name: 'Withdraw' }).click();
  await expect(page.getByRole('button', { name: 'Withdraw' })).toHaveCount(0);
  await look.reload();
  await expect(look.getByRole('button', { name: 'Sign in' })).toBeVisible();

  // Two-step login.
  await openMenu(page);
  await page.getByRole('link', { name: 'Meena Gupta' }).click();
  const address = /meena-\S+/.exec(await page.getByText(/^meena-/).innerText())?.[0] ?? '';
  await page.locator('section').getByLabel('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Set it up' }).click();
  await expect(page.getByRole('img', { name: 'Picture to scan' })).toBeVisible();
  const secret = (await page.locator('p .code').innerText()).replaceAll(' ', '');
  await page.getByLabel('Code from your phone').fill(codeAt(secret, stepAt(new Date())));
  await page.getByRole('button', { name: 'Turn it on' }).click();
  const recovery = await page.getByRole('listitem').first().innerText();
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.getByText('8 recovery codes are left.')).toBeVisible();
  await openMenu(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL(/\/$|sign-in/);
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(address);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Code from your phone').fill(recovery);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'Iyer Traders' })).toBeVisible();
  await page.goto(companyUrl);
  // Being asked for the code is an answer with an error status, which the browser logs.
  expect(problems.filter((p) => !p.includes('401'))).toEqual([]);
});
