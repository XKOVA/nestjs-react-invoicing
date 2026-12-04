import { test, expect } from '@playwright/test';
import { captureFailures, captureStep } from './support/capture.js';
import { tourDriver, verifyTourControls } from './support/tour.js';
captureFailures();

test('T13 TourKit is opt-in, keyboard/mobile accessible and reports missing targets without mutations', async ({
  page,
}) => verifyTourControls(page));
test('T13 TourKit follows business issue, payer approval, separate authorization and receipt', async ({
  page,
  context,
  baseURL,
}) => {
  const external: string[] = [];
  await context.route('**/*', (route) => {
    if (new URL(route.request().url()).origin !== baseURL) {
      external.push('external request');
      return route.abort();
    }
    return route.continue();
  });
  const tour = tourDriver(page);
  await page.goto('/');
  await page
    .getByRole('button', { name: 'Start Guided Tour', exact: true })
    .click();
  await tour.study(/^welcome$/, 'tour-welcome');
  await page.getByRole('button', { name: /Explore as Atlas Studio/ }).click();
  await tour.study(/:draft$/, 'tour-business-draft');
  await page.getByLabel('Invoice reference').fill('INV-TOUR');
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await tour.study(/:issue$/, 'tour-issue-request');
  await page.getByRole('button', { name: 'Issue Payment Request' }).click();
  await tour.study(/:handoff:alice:/, 'tour-payer-handoff');
  await page
    .locator('#journey')
    .getByRole('button', { name: 'Continue as Alice' })
    .click();
  await tour.study(/:approve$/, 'tour-payer-review');
  await page
    .getByRole('button', { name: 'Approve Request', exact: true })
    .click();
  await tour.study(/:authorize$/, 'tour-separate-authorization');
  await page
    .getByRole('button', { name: 'Simulate Payer Authorization' })
    .click();
  await tour.study(/:receipt$/, 'tour-confirmed-payment');
  await page.getByRole('button', { name: 'View Printable Receipt' }).click();
  await tour.study(/:receipt-open$/, 'tour-receipt-dialog', true);
  const receipt = page.getByRole('dialog', {
    name: 'Payment Receipt',
    exact: true,
  });
  await expect(
    receipt.getByRole('button', { name: 'Close', exact: true }),
  ).toBeFocused();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#receipt')).toBeVisible();
  await expect(page.locator('.demo-tour-controls')).not.toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await receipt.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Sign Out Alice' }).click();
  expect((await page.request.get('/api/snapshot')).status()).toBe(401);
  await captureStep(page, 'tour-logged-out');
  expect(external).toEqual([]);
});
