import AxePlaywrightBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

/**
 * Waits until every viewport toast has finished its enter or exit transition.
 * Sonner fades a toast in and out over 400 ms (opacity 0 to 1 on mount, 1 to 0
 * once data-removed is set). Axe blends a semi-transparent toast with the page
 * behind it, so a sample taken mid-fade reports a lower contrast than the toast
 * has at rest (for example #243b30 on #ffffff, 12.05:1, measured at 42 percent
 * opacity as 2.31:1). The check itself is unchanged: it runs on settled toasts.
 */
export async function waitForSettledToasts(page: Page) {
  await page.waitForFunction(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-sonner-toast]'),
    ).every(
      (toast) =>
        toast.dataset.mounted === 'true' &&
        toast.dataset.removed !== 'true' &&
        toast
          .getAnimations({ subtree: true })
          .every((animation) => animation.playState !== 'running'),
    ),
  );
}

/** The public axe builder, analyzing only after toast transitions have settled. */
export default class AxeBuilder extends AxePlaywrightBuilder {
  private readonly settledPage: Page;

  constructor(options: ConstructorParameters<typeof AxePlaywrightBuilder>[0]) {
    super(options);
    this.settledPage = options.page;
  }

  override async analyze() {
    await waitForSettledToasts(this.settledPage);
    return super.analyze();
  }
}
