import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

/** Saves a named synthetic checkpoint and attaches it to the test. Live or hosted pages need separate redacted capture outside this repository. */
export async function captureStep(page: Page, stage: string) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(stage))
    throw new Error('Use a fixed screenshot stage label');
  const url = new URL(page.url());
  if (
    url.protocol !== 'https:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    throw new Error(
      'Public screenshots are restricted to the loopback preview',
    );
  await expect(page.locator('.preview-banner')).toContainText(/synthetic/i);
  const file = test.info().outputPath('steps', `${stage}.png`);
  await mkdir(dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  await test.info().attach(stage, { path: file, contentType: 'image/png' });
}

/** Failure capture is limited to visibly synthetic pages; no authentication screenshots are taken by public tests. */
export function captureFailures() {
  test.afterEach(async ({ page }, info) => {
    if (info.status !== info.expectedStatus && !page.isClosed()) {
      try {
        await captureStep(page, 'failure');
      } catch {
        await info.attach('screenshot-omitted', {
          body: 'No safe synthetic preview checkpoint was available.',
          contentType: 'text/plain',
        });
      }
    }
  });
}
