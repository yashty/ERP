import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import type { Inbox } from './inbox.ts';

export const PASSWORD = 'copper lantern 7 monsoon';
export const newEmail = (name: string) => `${name}-${randomUUID().slice(0, 8)}@example.com`;

/** Fills the sign-up form, then opens the emailed link in a new tab, as people do. */
export async function register(inbox: Inbox, page: Page, email: string, name: string): Promise<Page> {
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Send me a link' }).click();
  await expect(page.getByText(`We have sent an email to ${email}`)).toBeVisible();
  const tab = await page.context().newPage();
  await tab.goto(await inbox.waitForLink(email, '/set-password#'));
  await tab.getByLabel('New password').fill(PASSWORD);
  await expect(tab).not.toHaveURL(/#/);
  await tab.keyboard.press('Enter');
  await expect(tab).not.toHaveURL(/set-password/);
  await page.close();
  return tab;
}

/** Language, the account page and sign out are behind this button. */
export const openMenu = (page: Page) => page.getByRole('button', { name: 'Account menu' }).click();

/** Opens a section of the company's menu. Settings is in the account menu. */
export async function openSection(page: Page, name: string): Promise<void> {
  if (name === 'Settings') {
    // Other screens have an account menu too, without Settings: wait for the company's own.
    await page.getByRole('navigation', { name: 'Menu' }).waitFor();
    await openMenu(page);
  }
  const within = name === 'Settings' ? page : page.getByRole('navigation', { name: 'Menu' });
  await within.getByRole('link', { name, exact: true }).click();
}

export function failOnBrowserErrors(page: Page): string[] {
  const problems: string[] = [];
  page.context().on('weberror', (error) => problems.push(error.error().message));
  page.context().on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  return problems;
}

/** Signs up someone new and creates their company. */
export async function newCompany(inbox: Inbox, page: Page, name: string): Promise<Page> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Create an account' }).click();
  const tab = await register(inbox, page, newEmail('meena'), 'Meena Gupta');
  await tab.getByLabel('Company name').fill(name);
  await tab.keyboard.press('Enter');
  await expect(tab.getByRole('heading', { name: 'Get started' })).toBeVisible();
  await tab.getByRole('link', { name: 'Sales', exact: true }).click();
  await tab.getByRole('link', { name: 'Customers', exact: true }).click();
  await expect(tab.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible();
  return tab;
}
