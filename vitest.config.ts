import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/integration/api.test.ts'],
    testTimeout: 10_000,
  },
});
