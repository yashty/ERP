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
const PHONE = { viewport: { width: 390, height: 844 } };

test('orders from the shop: a salesman on a phone, and a customer with a link', async ({ browser, page: start }) => {
  test.setTimeout(150_000);
  const problems = failOnBrowserErrors(start);
  const page = await newCompany(inbox, start, 'Patel Agencies');
  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Green tea');
  await page.getByLabel('Sale price (₹)').fill('50');
  await page.getByLabel('Type').selectOption({ label: 'Service (no stock)' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Green tea saved.')).toBeVisible();

  // A new salesman joins on a phone, and sees only that one page.
  const email = newEmail('sunil');
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Invite a person' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Field salesman').check();
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(`Invitation sent to ${email}.`)).toBeVisible();
  const phone = await browser.newContext(PHONE);
  let sunil = await phone.newPage();
  await sunil.goto(await inbox.waitForLink(email, '/invite#'));
  await sunil.getByRole('link', { name: 'Create an account' }).click();
  sunil = await register(inbox, sunil, email, 'Sunil Rao');
  await sunil.getByRole('button', { name: 'Join' }).click();
  await expect(sunil.getByRole('heading', { name: 'Take orders' })).toBeVisible();
  await expect(sunil.getByText('Your login is not given to a salesperson yet.')).toBeVisible();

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

  await sunil.reload();
  await sunil.getByRole('button', { name: 'Ravi Kirana' }).click();
  await sunil.getByRole('button', { name: 'One more: Green tea' }).click();
  await sunil.getByRole('button', { name: 'One more: Green tea' }).click();
  await expect(sunil.getByLabel('Quantity, Green tea')).toHaveValue('2');
  await fits(sunil);
  await sunil.getByRole('button', { name: 'See prices and total' }).click();
  await expect(sunil.getByRole('heading', { name: 'Check your order' })).toBeFocused();
  await expect(sunil.getByText('Total before GST')).toBeVisible();
  await fits(sunil);
  await sunil.getByRole('button', { name: 'Save order' }).click();
  await expect(sunil.getByText(/^SO\/.* saved for Ravi Kirana\.$/)).toBeVisible();
  await expect(sunil.getByText('₹100.00')).toBeVisible();

  // The internet goes away. The page opens again from the phone, and takes orders all the same.
  await expect(sunil.getByText('This page also works without internet')).toBeVisible();
  await expect.poll(() => sunil.evaluate(async () => (await (await caches.open('erp-pages-1')).keys()).length)).toBe(1);
  await phone.setOffline(true);
  await sunil.reload();
  await expect(sunil.getByText('No internet. You can go on')).toBeVisible();
  await sunil.getByRole('searchbox', { name: 'Find a customer' }).fill('kirana');
  await sunil.getByRole('button', { name: 'Ravi Kirana' }).click();
  await sunil.getByLabel('Quantity, Green tea').fill('4');
  await sunil.getByRole('button', { name: 'See prices and total' }).click();
  await expect(sunil.getByText('₹200.00')).toBeVisible();
  await fits(sunil);
  await sunil.getByRole('button', { name: 'Save order' }).click();
  await expect(sunil.getByText('1 order waits on this phone to be sent.')).toBeVisible();
  // It can still be changed, and it is still there after closing the page.
  await sunil.getByRole('button', { name: 'Change' }).click();
  await expect(sunil.getByLabel('Quantity, Green tea')).toHaveValue('4');
  await sunil.getByLabel('Quantity, Green tea').fill('5');
  await sunil.getByRole('button', { name: 'See prices and total' }).click();
  await sunil.getByRole('button', { name: 'Save order' }).click();
  await expect(sunil.getByText('Green tea 5')).toBeVisible();
  await sunil.reload();
  await expect(sunil.getByText('Green tea 5')).toBeVisible();
  await fits(sunil);
  // The sign-out would lose it, so it asks.
  await sunil.getByRole('button', { name: 'Menu' }).click();
  await sunil.getByRole('button', { name: 'Sign out' }).click();
  await expect(sunil.getByText('1 order is still on this phone')).toBeVisible();
  await sunil.getByRole('button', { name: 'Stay signed in' }).click();
  await sunil.keyboard.press('Escape');
  // Meanwhile the price goes up.
  await go(page, 'Stock', 'Items');
  await page.getByRole('button', { name: 'Green tea' }).click();
  await page.getByLabel('Sale price (₹)').fill('60');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Green tea saved.')).toBeVisible();
  await phone.setOffline(false);
  await expect(sunil.getByText(/^SO\/.* saved for Ravi Kirana\.$/)).toBeVisible();
  await expect(sunil.getByText('The price changed: ₹300.00 instead of ₹250.00. Tell the customer.')).toBeVisible();
  await expect(sunil.getByText('Not sent yet')).toBeHidden();
  await sunil.reload();
  await expect(sunil.getByText('₹300.00')).toHaveCount(1);
  // The order arrives but the answer is lost: it is sent again, and there is still only one.
  const orders = /\/field\/orders$/;
  await phone.route(orders, async (route) => {
    if (route.request().method() === 'POST') await route.fetch();
    await route.abort();
  });
  const order = async (quantity: string) => {
    await sunil.getByRole('button', { name: 'Ravi Kirana' }).click();
    await sunil.getByLabel('Quantity, Green tea').fill(quantity);
    await sunil.getByRole('button', { name: 'See prices and total' }).click();
    await sunil.getByRole('button', { name: 'Save order' }).click();
  };
  await order('7');
  await expect(sunil.getByText('1 order waits on this phone to be sent.')).toBeVisible();
  await expect(sunil.getByRole('button', { name: 'Delete this order' })).toBeHidden();
  await phone.unroute(orders);
  await sunil.getByRole('button', { name: 'Send now' }).click();
  await expect(sunil.getByText(/^SO\/.* saved for Ravi Kirana\.$/)).toBeVisible();
  await sunil.reload();
  await expect(sunil.getByText('₹420.00')).toHaveCount(1);
  // The office stops selling it while the phone is away: the order comes back to the person.
  const sell = async (active: boolean) => {
    await page.getByLabel('Show').selectOption({ label: 'All' });
    await page.getByRole('button', { name: 'Green tea' }).click();
    await page.getByLabel('In use').setChecked(active);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  };
  await phone.setOffline(true);
  await order('8');
  await expect(sunil.getByText('1 order waits on this phone to be sent.')).toBeVisible();
  await sell(false);
  await phone.setOffline(false);
  await expect(sunil.getByText('1 order was not accepted. Correct or delete it.')).toBeVisible();
  await sunil.getByRole('button', { name: 'Delete this order' }).click();
  await sunil.getByRole('dialog').getByRole('button', { name: 'Delete this order' }).click();
  await expect(sunil.getByText('Not sent yet')).toBeHidden();
  await sell(true);
  // Signed out, nothing is left on the phone.
  await sunil.getByRole('button', { name: 'Menu' }).click();
  await sunil.getByRole('button', { name: 'Sign out' }).click();
  await expect(sunil.getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect(await sunil.evaluate(() => caches.keys())).toEqual([]);

  await go(page, 'Sales', 'Customers');
  // The shopkeeper, on another phone and without signing in.
  await page.getByRole('button', { name: 'Ravi Kirana' }).click();
  await page.getByRole('button', { name: 'Make a link' }).click();
  const url = await page.getByRole('textbox', { name: 'Link for ordering' }).inputValue();
  await page.getByRole('button', { name: 'Close' }).click();
  const shopPhone = await browser.newContext(PHONE);
  const shop = await shopPhone.newPage();
  const shopProblems = failOnBrowserErrors(shop);
  await shop.goto(url);
  await expect(shop.getByRole('heading', { name: 'Patel Agencies' })).toBeVisible();
  await shop.getByLabel('Quantity, Green tea').fill('3');
  // What was chosen is still there after closing the page.
  await shop.reload();
  await expect(shop.getByLabel('Quantity, Green tea')).toHaveValue('3');
  await shop.getByRole('button', { name: 'See prices and total' }).click();
  await shop.getByLabel('Note for the seller').fill('Before noon');
  await fits(shop);
  await shop.getByRole('button', { name: 'Send order' }).click();
  await expect(shop.getByText('Sent to Patel Agencies.')).toBeVisible();
  await expect(shop.getByText('Waiting for the seller')).toBeVisible();
  await expect(shop.getByLabel('Quantity, Green tea')).toHaveValue('');

  await go(page, 'Sales', 'Orders from customers');
  await page.getByRole('row', { name: /Ravi Kirana/ }).getByRole('button').first().click();
  await expect(page.getByText('Before noon')).toBeVisible();
  // On a slow connection the warehouses come late. Saving waits for them.
  await page.route('**/warehouses', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await page.getByRole('button', { name: 'Accept: make an order' }).click();
  await expect(page.getByLabel('Quantity, Green tea')).toHaveValue('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/SO\/.*/).first()).toBeVisible();
  await page.unroute('**/warehouses');
  await shop.reload();
  await expect(shop.getByText('Accepted')).toBeVisible();
  await shop.getByRole('button', { name: 'Order this again' }).click();
  await expect(shop.getByLabel('Quantity, Green tea')).toHaveValue('3');

  // Switched off, the link opens nothing.
  await go(page, 'Sales', 'Customers');
  await page.getByRole('button', { name: 'Ravi Kirana' }).click();
  await page.getByRole('button', { name: 'Switch off' }).click();
  await expect(page.getByRole('button', { name: 'Make a link' })).toBeVisible();
  await shop.goto('about:blank');
  await shop.goto(url);
  await expect(shop.getByText('This link does not work any more.')).toBeVisible();
  expect(problems).toEqual([]);
  expect(shopProblems.filter((p) => !/40[04]|410/.test(p))).toEqual([]);
});
