import { defineConfig } from '@playwright/test';
const port = Number(process.env.E2E_SANDBOX_PORT ?? '7444');
if (
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535 ||
  port === 3444 ||
  port === 5444
)
  throw new Error('Use a distinct unused sandbox UI fixture port');
const origin = `https://localhost:${port}`;
/** Owns one fresh fixture server; it never attaches to an operator preview or a real provider. */
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'sandbox.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 30000,
  use: {
    baseURL: origin,
    ignoreHTTPSErrors: true,
    headless: true,
    trace: 'off',
    video: 'off',
  },
  webServer: {
    command: 'npm run cert && npm start',
    url: `${origin}/health/ready`,
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
    timeout: 30000,
    env: { APP_MODE: 'preview', APP_ORIGIN: origin, PORT: String(port) },
  },
});
