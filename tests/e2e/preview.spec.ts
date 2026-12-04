import { captureStep, captureFailures } from './support/capture.js';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from './support/axe.js';
import { expectButtonStates } from './support/presentation.js';
async function login(page: Page, name: string) {
  await page
    .getByRole('button', { name: new RegExp(`Explore as ${name}`) })
    .click();
  await expect(
    page.getByRole('button', { name: `Sign Out ${name}` }),
  ).toBeVisible();
}
captureFailures();

test('T03–T09/T11/T13 business issues, payer approves then simulates authorization, both see receipt', async ({
  page,
  context,
  baseURL,
}) => {
  const external: string[] = [];
  await context.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== baseURL) {
      external.push(u.origin);
      return r.abort();
    }
    return r.continue();
  });
  await page.goto('/');
  await expect(
    page.getByRole('button', { name: /Explore as Atlas Studio/ }),
  ).toBeVisible();
  await captureStep(page, '01-welcome');
  await login(page, 'Atlas Studio');
  await captureStep(page, '02-business-workspace');
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'INV-001 · Integration workshop' }),
  ).toBeVisible();
  await captureStep(page, '03-invoice-draft');
  await page.getByRole('button', { name: 'Issue Payment Request' }).click();
  await expect(
    page
      .locator('#invoice-detail')
      .getByText('Awaiting Payer', { exact: true }),
  ).toBeVisible();
  await captureStep(page, '04-issued-request');
  await page.getByRole('button', { name: 'Sign Out Atlas Studio' }).click();
  await login(page, 'Alice');
  await page.getByLabel('Test Funding amount').fill('10');
  await page.getByRole('button', { name: 'Add Synthetic Funds' }).click();
  await page
    .getByRole('button', { name: 'Approve Request', exact: true })
    .click();
  await expect(
    page.getByText('Needs Authorization', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'View Printable Receipt' }),
  ).not.toBeVisible();
  await captureStep(page, '05-payer-payment-review');
  await page
    .getByRole('button', { name: 'Simulate Payer Authorization' })
    .click();
  await expect(
    page.getByRole('button', { name: 'View Printable Receipt' }),
  ).toBeVisible();
  await expectButtonStates(page.locator('.entity-row').first());
  await page.getByRole('button', { name: 'View Printable Receipt' }).click();
  await expect(
    page.getByRole('heading', { name: 'Payment Receipt' }),
  ).toBeVisible();
  await captureStep(page, '06-payer-receipt');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({
    path: 'test-results/invoicing-desktop.png',
    fullPage: true,
  });
  await page.emulateMedia({ media: 'print' });
  await expect(
    page.getByRole('heading', { name: 'Payment Receipt' }),
  ).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await page
    .getByRole('dialog', { name: 'Payment Receipt' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  let releaseReceipt!: () => void, receiptFetched!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseReceipt = resolve;
  });
  const fetched = new Promise<void>((resolve) => {
    receiptFetched = resolve;
  });
  await page.route('**/api/invoices/*/receipt', async (route) => {
    const actual = await route.fetch();
    receiptFetched();
    await held;
    await route.fulfill({ response: actual });
  });
  await page.getByRole('button', { name: 'View Printable Receipt' }).click();
  await fetched;
  await page.getByRole('button', { name: 'Switch Demo Role' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose a Demo Role' });
  await picker.getByText('More Demo Roles', { exact: true }).click();
  await picker.getByRole('button', { name: /Explore as Bob/ }).click();
  await expect(
    page.getByRole('button', { name: 'Sign Out Bob' }),
  ).toBeVisible();
  const delivered = page.waitForResponse(
    (response) =>
      response.url().includes('/receipt') &&
      response.request().method() === 'GET',
  );
  releaseReceipt();
  await (await delivered).finished();
  expect((await page.request.get('/api/snapshot')).status()).toBe(200);
  await page.getByRole('button', { name: 'Refresh State' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Payment Receipt' }),
  ).not.toBeVisible();
  await expect(page.getByText('No authorized invoices yet.')).toBeVisible();
  await captureStep(page, 'late-receipt-excluded-after-role-change');
  await page.unroute('**/api/invoices/*/receipt');
  await page.getByRole('button', { name: 'Sign Out Bob' }).click();
  await login(page, 'Atlas Studio');
  await page.getByRole('button', { name: 'View Printable Receipt' }).click();
  await expect(
    page.getByRole('heading', { name: 'Payment Receipt' }),
  ).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Payment Receipt' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await page.getByRole('button', { name: 'Sign Out Atlas Studio' }).click();
  await expect(
    page.getByRole('button', { name: /Explore as Atlas Studio/ }),
  ).toBeVisible();
  await captureStep(page, '07-logged-out');
  expect((await page.request.get('/api/snapshot')).status()).toBe(401);
  expect(external).toEqual([]);
});
test('T03/T13 keyboard and narrow wrong-payer view stays empty', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByText('More Demo Roles', { exact: true }).click();
  await page.getByRole('button', { name: /Explore as Bob/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('No authorized invoices yet.')).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({
    path: 'test-results/invoicing-mobile.png',
    fullPage: true,
  });
});
