import { expect, test } from '@playwright/test';
import { failOnBrowserErrors, newEmail, PASSWORD, register } from './helpers.ts';
import { Inbox } from './inbox.ts';

const inbox = new Inbox();
test.beforeAll(() => inbox.start());
test.afterAll(() => inbox.stop());

test('sign up, create a company, invite a colleague, and see what each may do', async ({ browser, page: start }) => {
  let page = start;
  const problems = failOnBrowserErrors(page);
  const owner = newEmail('asha');
  const clerk = newEmail('ravi');

  await page.goto('/');
  await page.getByRole('link', { name: 'Create an account' }).click();
  page = await register(inbox, page, owner, 'Asha Kumar');

  await expect(page).toHaveURL(/\/companies$/);
  await page.getByLabel('Company name').fill('Sharma Traders');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Get started' })).toBeVisible();
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Users' }).click();
  await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Asha Kumar (you)' })).toBeVisible();

  await page.getByRole('button', { name: 'Invite a person' }).click();
  await expect(page.getByLabel('Email')).toBeFocused();
  await page.keyboard.type(clerk);
  await page.getByLabel('Accountant').check();
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(`Invitation sent to ${clerk}.`)).toBeVisible();

  // The colleague uses another browser, on a phone.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let ravi = await phone.newPage();
  await ravi.goto(await inbox.waitForLink(clerk, '/invite#'));
  await expect(ravi.getByRole('heading', { name: 'Join a company' })).toBeVisible();
  // The page's script takes the secret out of the address, a moment after the heading is there.
  await expect(ravi).not.toHaveURL(/#/);
  await ravi.getByRole('link', { name: 'Create an account' }).click();
  ravi = await register(inbox, ravi, clerk, 'Ravi Kumar');
  await ravi.getByRole('button', { name: 'Join' }).click();
  await expect(ravi.getByRole('heading', { name: 'Home' })).toBeVisible();
  // On a phone the menu opens over the page, and closes once a page is picked.
  await ravi.getByRole('button', { name: 'Menu' }).click();
  await ravi.getByRole('link', { name: 'Settings' }).click();
  await ravi.getByRole('link', { name: 'Number series' }).click();
  await expect(ravi.getByRole('link', { name: 'Number series' })).toBeHidden();
  await expect(ravi.getByRole('heading', { name: 'Number series' })).toBeVisible();
  await expect(ravi.getByText(/^INV\/\d\d-\d\d\/00001$/)).toBeVisible();
  await ravi.getByRole('button', { name: 'Menu' }).click();
  await expect(ravi.getByRole('link', { name: 'Number series' })).toBeVisible();
  await expect(ravi.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await ravi.keyboard.press('Escape');
  await expect(ravi.getByRole('button', { name: 'Menu' })).toBeFocused();
  await expect(ravi.getByRole('button', { name: 'Add series' })).toHaveCount(0);
  const overflow = await ravi.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await phone.close();

  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByText(/^Ravi Kumar added person in company \(Ravi Kumar\)/)).toBeVisible();
  await expect(page.getByText(/^Ravi Kumar added role of a person \(Ravi Kumar, Accountant\)/)).toBeVisible();
  await expect(page.getByText(`Asha Kumar added invitation (${clerk})`)).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  // Signed out, a page inside the app asks for sign-in and then returns to where you were going.
  await page.goto('/companies');
  await expect(page).toHaveURL(/\/sign-in\?returnTo=/);
  await page.getByLabel('Email').fill(owner);
  await page.getByLabel('Password', { exact: true }).fill('not the password');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Email or password is not right.')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: 'Sharma Traders' })).toBeVisible();

  // Forgot password.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();
  await page.getByLabel('Email').fill(owner);
  await page.keyboard.press('Enter');
  await page.goto(await inbox.waitForLink(owner, '/set-password#', 2));
  await page.getByLabel('New password').fill('walnut 42 harbour silk');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: 'Sharma Traders' })).toBeVisible();
  expect(problems.filter((p) => !p.includes('401'))).toEqual([]);
});

test('add a number series by keyboard, then switch to Hindi', async ({ page: start }) => {
  let page = start;
  const problems = failOnBrowserErrors(page);
  await page.goto('/');
  await page.getByRole('link', { name: 'Create an account' }).click();
  page = await register(inbox, page, newEmail('meena'), 'Meena Gupta');
  await page.getByLabel('Company name').fill('Gupta Agencies');
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Number series' }).click();

  await page.getByRole('button', { name: 'Add series' }).press('Enter');
  await page.getByLabel('Prefix').fill('RETAILS');
  await expect(page.getByText(/^Too long/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.getByLabel('Prefix').fill('po');
  await page.getByLabel('Prefix').press('Enter');
  await expect(page.getByText(/Another series already uses this prefix/)).toBeVisible();
  await page.getByLabel('Prefix').fill('b2c');
  await expect(page.getByText(/^Numbers will look like B2C\/\d\d-\d\d\/0001$/)).toBeVisible();
  await page.getByLabel('Prefix').press('Enter');
  await expect(page.getByText('Series saved.')).toBeVisible();
  await expect(page.getByText(/^B2C\//)).toBeVisible();

  await page.getByLabel('Language').selectOption('hi');
  await expect(page.getByRole('heading', { name: 'नंबर सीरीज़' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  await page.reload();
  await expect(page.getByRole('cell', { name: 'बिक्री बिल' }).first()).toBeVisible();
  expect(problems.filter((p) => !p.includes('409'))).toEqual([]);
});
