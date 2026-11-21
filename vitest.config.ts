import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Browser-style suites include several intentionally expensive IndexedDB scenarios. Keep
    // enough parallelism for a useful run while avoiding the host-wide contention that makes
    // unrelated five-second UI tests time out on developer machines.
    maxWorkers: 2,
    exclude: [...configDefaults.exclude, 'tests/e2e/**'],
    projects: [
      {
        extends: true,
        test: {
          name: 'web',
          include: ['apps/web/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          setupFiles: ['apps/web/src/test-setup.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'shared-packages',
          include: [
            'packages/domain/**/*.test.ts',
            'packages/sync-contracts/**/*.test.ts',
            'packages/sync/**/*.test.ts',
          ],
          environment: 'node',
        },
      },
    ],
  },
});
