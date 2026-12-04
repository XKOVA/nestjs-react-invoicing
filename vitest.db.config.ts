import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: [
      'tests/integration/webhooks-retention.test.ts',
      'tests/integration/database.test.ts',
      'tests/integration/sdk-database.test.ts',
      'tests/integration/sandbox-bff.test.ts',
      'tests/integration/sandbox-invoices.test.ts',
      'tests/integration/sandbox-pool.test.ts',
      'tests/integration/sandbox-upstream-errors.test.ts',
    ],
    testTimeout: 20_000,
    hookTimeout: 20_000,
    fileParallelism: false,
  },
});
