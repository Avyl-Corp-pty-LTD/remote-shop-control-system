import { defineConfig, devices } from '@playwright/test';

/**
 * Isolated browser verification of the redesigned Owner Overview. Every backend call is answered by
 * in-browser stubs (page.route) built from the strict reader contracts, so no Supabase target, shop or
 * shared service is contacted. The dummy API URL is intentionally unroutable.
 * OVERVIEW_BASE_URL reuses an already running E2E server (for local iteration).
 */
const PORT = 4196;
const external = process.env.OVERVIEW_BASE_URL;
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/owner-overview.spec.ts',
  use: { baseURL: external ?? `http://127.0.0.1:${PORT}` },
  timeout: 90_000,
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
    {
      name: 'tablet',
      use: { ...devices['Desktop Chrome'], viewport: { width: 900, height: 1100 } },
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  outputDir: 'test-results-overview',
  webServer: external
    ? undefined
    : {
        command: `VITE_AVYL_E2E=true VITE_SUPABASE_URL=http://127.0.0.1:54399 VITE_SUPABASE_ANON_KEY=stub-anon-key pnpm --filter @avyl/web build && node scripts/prepare-e2e-service-worker.mjs && VITE_AVYL_E2E=true pnpm --filter @avyl/web exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
        url: `http://127.0.0.1:${PORT}`,
        reuseExistingServer: false,
        timeout: 300_000,
      },
});
