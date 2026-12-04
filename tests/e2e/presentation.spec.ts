import { captureFailures } from './support/capture.js';
import { test, expect } from '@playwright/test';
import AxeBuilder from './support/axe.js';
import {
  expectButtonStates,
  expectDisabledState,
  expectFieldStates,
} from './support/presentation.js';

captureFailures();

test('T13 title-cased controls retain contrast and distinct pointer, disabled and keyboard states', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page).toHaveTitle('XKOVA Invoicing Starter · Preview');
  await expectButtonStates(page.locator('.role-card.recommended'));
  await expectButtonStates(
    page.locator('.role-card:not(.recommended)').first(),
  );
  await page.getByRole('button', { name: /Explore as Atlas Studio/ }).click();
  await expect(
    page.getByRole('heading', { name: 'Stablecoin Invoicing', exact: true }),
  ).toBeVisible();

  await expectButtonStates(
    page.getByRole('button', { name: 'Save Draft', exact: true }),
  );
  const guide = page.locator('aside .demo-guide');
  await expect(guide).toHaveAttribute('open', '');
  await expect(guide.locator('.demo-guide-role')).toContainText('Atlas Studio');
  await expect(
    page.locator('#journey-progress').getByRole('button'),
  ).toHaveCount(0);
  await expect(page.locator('#journey').getByRole('button')).toHaveCount(1);
  expect(
    await page.evaluate(() => {
      const next = document.getElementById('journey')!;
      const work = Array.from(
        document.querySelectorAll<HTMLElement>(
          'main > .card:not(#journey), main > .stats, main > .two-col',
        ),
      ).filter((element) => element.getBoundingClientRect().height > 0);
      return work.every(
        (element) =>
          element.getBoundingClientRect().bottom <=
          next.getBoundingClientRect().top,
      );
    }),
  ).toBe(true);
  await expectButtonStates(
    page.getByRole('button', { name: 'Switch Demo Role' }),
  );
  await expectButtonStates(
    page.getByRole('button', { name: 'Sign Out Atlas Studio' }),
  );
  await expectFieldStates(
    page.getByLabel('Fixed line total, including all units', { exact: true }),
  );
  await page.getByRole('button', { name: 'Switch Demo Role' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose a Demo Role' });
  await expectDisabledState(
    picker.getByRole('button', { name: /Explore as Atlas Studio/ }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({
    path: 'test-results/controls-mobile.png',
    fullPage: true,
  });
  await picker.getByRole('button', { name: 'Close Role Picker' }).click();
  await expect(guide).not.toHaveAttribute('open', '');
  await guide.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(guide).toHaveAttribute('open', '');
  await expect(guide.getByText('Key Concept', { exact: true })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({
    path: 'test-results/demo-guide-mobile.png',
    fullPage: true,
  });
  await page.keyboard.press('Enter');
  await expect(guide).not.toHaveAttribute('open', '');
  await page.screenshot({
    path: 'test-results/bottom-action-mobile.png',
    fullPage: true,
  });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const switcher = page.getByRole('button', { name: 'Switch Demo Role' });
  expect(
    await switcher.evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe('0s');
});
