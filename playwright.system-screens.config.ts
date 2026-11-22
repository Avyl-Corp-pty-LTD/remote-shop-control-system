import { defineConfig, devices } from '@playwright/test';

/**
 * Browser verification of the LUNA system screens (start-up, access check, errors, 404, recovery).
 * It runs the real production build. Every backend call is answered or held by in-browser stubs, so no
 * Supabase target, shop or shared service is contacted; the dummy API URL is intentionally unroutable.
 */
const PORT = 4198;
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/system-screens.spec.ts',
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    { name: 'small-phone', use: { ...devices['Pixel 7'], viewport: { width: 320, height: 640 } } },
  ],
  outputDir: 'test-results-system-screens',
  webServer: {
    command: `VITE_AVYL_E2E=true VITE_SUPABASE_URL=http://127.0.0.1:54399 VITE_SUPABASE_ANON_KEY=stub-anon-key pnpm --filter @avyl/web build && node scripts/prepare-e2e-service-worker.mjs && VITE_AVYL_E2E=true pnpm --filter @avyl/web exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
