import { expect, test } from '@playwright/test';

const email = process.env.SEED_ADMIN_EMAIL;
const password = process.env.SEED_ADMIN_PASSWORD;

test('admin creates and publishes an event; buyers see its seat map; anonymous users are sent to login', async ({
  page,
  browser,
}) => {
  if (!email || !password) throw new Error('SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are required (make e2e loads them)');

  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL('/');

  await page.goto('/admin/events/new');
  const name = `E2E Night ${Date.now()}`;
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Starts at').fill('2030-01-01T19:00');
  const bulk = page.getByTestId('bulk-price');
  await expect(bulk.first()).toBeVisible();
  for (const input of await bulk.all()) await input.fill('1000000');
  await page.getByRole('button', { name: 'Create draft' }).click();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(/\/events\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name })).toBeVisible();

  await expect(page.getByTestId('section')).toHaveCount(9);
  await page.getByLabel(/^Section 105/).click();
  await expect(page.getByTestId('seat')).toHaveCount(112);
  await page.getByLabel('Row A seat 1', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Your selection' })).toContainText('105 · A1');

  const anonymous = await browser.newContext();
  const other = await anonymous.newPage();
  await other.goto('http://localhost:3001/admin/events/new');
  await expect(other).toHaveURL(/\/login$/);
  await anonymous.close();
});
