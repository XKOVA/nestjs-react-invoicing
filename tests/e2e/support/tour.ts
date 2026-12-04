import { expect, type Page } from '@playwright/test';
import AxeBuilder from './axe.js';
import { captureStep } from './capture.js';

/** Exercises the actual TourKit controls; learning/pausing must send no application mutations. */
export function tourDriver(page: Page) {
  let mutations = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST') mutations++;
  });
  return {
    async study(stage: RegExp, checkpoint?: string, finish = false) {
      const card = page.locator('.demo-tour-card');
      await expect(card).toHaveAttribute('data-demo-tour-stage', stage, {
        timeout: 10_000,
      });
      await expect(page.locator('.tourkit-card-wrap')).toBeVisible();
      const before = mutations;
      if (checkpoint) await captureStep(page, checkpoint);
      for (let index = 0; index < 6; index++) {
        await expect(page.locator('.tourkit-card-wrap')).toBeInViewport({
          ratio: 1,
        });
        const next = card.getByRole('button', { name: 'Next', exact: true });
        if (!(await next.isVisible())) break;
        const position = Number(
          await card.getAttribute('data-demo-tour-index'),
        );
        await next.click();
        await expect(card).toHaveAttribute(
          'data-demo-tour-index',
          String(position + 1),
        );
      }
      await card
        .getByRole('button', {
          name: finish ? 'Finish Guided Tour' : 'Try This Step',
        })
        .click();
      await expect(page.locator('.tourkit-root')).toHaveCount(0);
      expect(mutations).toBe(before);
    },
  };
}

/** Opt-in, Back/arrow keys, Escape, mobile layout, focus and safe missing-target behavior. No fixture actor is selected. */
export async function verifyTourControls(page: Page) {
  let mutations = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST') mutations++;
  });
  await page.goto('/');
  const launcher = page.getByRole('button', {
    name: 'Start Guided Tour',
    exact: true,
  });
  await expect(launcher).toBeEnabled();
  await expect(page.locator('.tourkit-root')).toHaveCount(0);
  await launcher.click();
  const card = page.locator('.demo-tour-card');
  await expect(card).toHaveAttribute('data-demo-tour-index', '0');
  await expect(
    card.getByRole('button', { name: 'Back', exact: true }),
  ).toBeDisabled();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press('ArrowRight');
  await expect(card).toHaveAttribute('data-demo-tour-index', '1');
  await card.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(card).toHaveAttribute('data-demo-tour-index', '0');
  await page.keyboard.press('Escape');
  await expect(page.locator('.tourkit-root')).toHaveCount(0);
  const resume = page.getByRole('button', { name: 'Resume Guided Tour' });
  await expect(resume).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await resume.click();
  const dialog = page.locator('.tourkit-card-wrap');
  await expect(dialog).toBeInViewport();
  const box = await dialog.boundingBox();
  expect(
    box &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= 390 &&
      box.y + box.height <= 844,
  ).toBe(true);
  await page.keyboard.press('Tab');
  expect(
    await dialog.evaluate((el) => el.contains(document.activeElement)),
  ).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await captureStep(page, 'tour-mobile-keyboard');
  await card.getByRole('button', { name: 'End Guided Tour' }).click();
  await expect(launcher).toBeFocused();
  // Exercise an actual missing target: abort and explain rather than silently skipping a required chapter.
  await launcher.click();
  await expect(card).toBeVisible();
  await page.locator('.role-card.recommended').evaluate((el) => el.remove());
  await card.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.locator('.toast-error')).toContainText(
    'Tour Target Unavailable',
    { timeout: 6000 },
  );
  await expect(page.locator('.tourkit-root')).toHaveCount(0);
  await page.getByRole('button', { name: 'End Tour', exact: true }).click();
  expect(mutations).toBe(0);
}
