import { defineConfig } from '@playwright/test';
const port = Number(process.env.E2E_PORT ?? '3444');
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error('E2E_PORT must be an available unprivileged port');
const tourPort = Number(process.env.E2E_TOUR_PORT ?? String(port + 100));
if (
  !Number.isInteger(tourPort) ||
  tourPort < 1024 ||
  tourPort > 65535 ||
  tourPort === port
)
  throw new Error(
    'E2E_TOUR_PORT must be a distinct available unprivileged port',
  );
const tourURL = `https://localhost:${tourPort}`;
const baseURL = `https://localhost:${port}`;
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  use: {
    baseURL,
    ignoreHTTPSErrors: true,
    headless: true,
    trace: 'off',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: ['**/tour.spec.ts', '**/sandbox.spec.ts'],
      use: { browserName: 'chromium' },
    },
    {
      name: 'guided-tour',
      testMatch: '**/tour.spec.ts',
      use: { browserName: 'chromium', baseURL: tourURL },
    },
  ],
  webServer: [
    {
      command: 'npm run cert && npm start',
      url: `${baseURL}/health/ready`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { APP_MODE: 'preview', APP_ORIGIN: baseURL, PORT: String(port) },
    },
    {
      command: 'npm start',
      url: `${tourURL}/health/ready`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { APP_MODE: 'preview', APP_ORIGIN: tourURL, PORT: String(tourPort) },
    },
  ],
});
