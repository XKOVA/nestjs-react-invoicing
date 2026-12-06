import { captureFailures } from './support/capture.js';
import { test, expect } from '@playwright/test';
import AxeBuilder from './support/axe.js';
import { expectButtonStates } from './support/presentation.js';

captureFailures();

test('T04/T13 guided draft editing preserves input and cancellation requires an explicit confirmation', async ({
  page,
}) => {
  let cancels = 0;
  page.on('request', (req) => {
    if (req.url().endsWith('/cancel')) cancels++;
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Explore as Atlas Studio/ }).click();
  await page
    .locator('#journey')
    .getByRole('button', { name: 'Go to Invoice Form' })
    .click();
  await expect(page.getByLabel('Invoice reference')).toBeFocused();
  await page.getByLabel('Invoice reference').fill('INV-UX-EDIT');
  await page.getByLabel('Fixed line total, including all units').fill('0');
  await page.getByLabel('Description', { exact: true }).click();
  await expect(
    page.getByText('Enter an amount greater than zero.'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Save Draft', exact: true }),
  ).toBeDisabled();
  await page
    .getByLabel('Fixed line total, including all units')
    .fill('35.123456');
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await page.getByRole('button', { name: 'Start Another Invoice' }).click();
  await page.getByLabel('Invoice reference').fill('INV-UX-OTHER');
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await page.getByRole('button', { name: /INV-UX-EDIT/ }).click();
  await expect(page.locator('#invoice-detail h2')).toBeFocused();
  const description = page.getByLabel('Description', { exact: true });
  await page
    .getByRole('button', { name: 'Edit Draft', exact: true })
    .evaluate((button) => {
      if (!(button instanceof HTMLButtonElement))
        throw new Error('Expected the draft edit button');
      button.click();
      document.getElementById('description')?.focus();
    });
  // A deferred focus from Edit Draft must not interrupt input in the same frame.
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => done())),
  );
  await expect(page.getByLabel('Invoice reference')).toHaveValue('INV-UX-EDIT');
  await expect(page.getByLabel('Invoice reference')).toHaveAttribute(
    'readonly',
    '',
  );
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText('Edited workshop');
  const edit = page.waitForRequest((req) =>
    /\/api\/business\/invoices\/[^/]+\/edit$/.test(req.url()),
  );
  await page.getByRole('button', { name: 'Save Changes' }).click();
  expect((await edit).postDataJSON()).toMatchObject({
    description: 'Edited workshop',
  });
  await expect(description).toHaveValue('Edited workshop');
  await expect(
    page.getByRole('heading', { name: 'INV-UX-EDIT · Edited workshop' }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: /INV-UX-EDIT.*Revision 2/ }),
  ).toHaveAttribute('aria-pressed', 'true');
  await page
    .getByRole('button', { name: 'Cancel Invoice', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Cancel This Invoice?' });
  await expect(dialog).toBeVisible();
  await expectButtonStates(
    dialog.getByRole('button', { name: 'Confirm Cancellation' }),
  );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await dialog.getByRole('button', { name: 'Go Back' }).click();
  expect(cancels).toBe(0);
  await expect(
    page.getByRole('button', { name: 'Issue Payment Request' }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Cancel Invoice', exact: true })
    .click();
  await page.route('**/api/business/invoices/*/cancel', (route) =>
    route.abort(),
  );
  await dialog.getByRole('button', { name: 'Confirm Cancellation' }).click();
  await expect(dialog.locator('.field-error[role="alert"]')).toContainText(
    'This change could not be verified',
  );
  expect(cancels).toBe(1);
  await dialog.getByRole('button', { name: 'Go Back' }).click();
  await page.unroute('**/api/business/invoices/*/cancel');
  await page.getByRole('button', { name: 'Refresh State' }).click();
  await expect(
    page.locator('#invoice-detail').getByText('Draft', { exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Cancel Invoice', exact: true })
    .click();
  await dialog.getByRole('button', { name: 'Confirm Cancellation' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.locator('#invoice-detail').getByText('Cancelled', { exact: true }),
  ).toBeVisible();
  expect(cancels).toBe(2);
});

test('T03/T13 an explicit demo handoff changes the session and shows only the selected role’s inbox', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Explore as Atlas Studio/ }).click();
  await page.getByRole('button', { name: 'Switch Demo Role' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Explore as Alice/ })
    .click();
  await expect(
    page.getByRole('button', { name: 'Sign Out Alice' }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Save Draft', exact: true }),
  ).not.toBeVisible();
  await expect(page.locator('#workspace-start h1')).toBeFocused();
  await page.getByRole('button', { name: 'Switch Demo Role' }).click();
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('button', { name: 'Switch Demo Role' }),
  ).toBeFocused();
});
