import { defineConfig } from 'vitest/config';
import path from 'node:path';

// The page shows clock times in the Homey's own zone, and the tests expect
// Dutch times. GitHub runs in UTC, so without this three tests read "16:48"
// where they expect "17:48" (red on GitHub since 0.4.29). Set before the test
// workers start, so they inherit it.
process.env.TZ = 'Europe/Amsterdam';

export default defineConfig({
  resolve: {
    alias: { homey: path.resolve(process.cwd(), 'test/mocks/homey.ts') },
  },
  test: {
    setupFiles: ['./test/setup.ts'],
    restoreMocks: true,
    // The default is 5 s. Tests that plan whole days take under 1 s, but with
    // coverage on a slow or busy machine they go over it (CI run 107). Tests
    // that run weeks of the service take 11 s, and over 30 s on a busy one.
    testTimeout: 120_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['lib/**/*.ts'],
      exclude: ['lib/**/*.test.ts'],
    },
  },
});
