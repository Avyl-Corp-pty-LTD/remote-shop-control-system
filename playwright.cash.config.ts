import { defineConfig, devices } from '@playwright/test';

/**
 * Isolated browser verification for Shop Cash → Movements (opening cash). Every backend call is answered
 * by in-browser stubs (page.route), so no Supabase target, shop or shared service is contacted and no
 * financial data is written anywhere. The dummy API URL below is intentionally unroutable.
 */
const PORT = 4197;
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/owner-cash-movements.spec.ts',
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } },
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  outputDir: 'test-results-cash',
  webServer: {
    command: `VITE_AVYL_E2E=true VITE_SUPABASE_URL=http://127.0.0.1:54399 VITE_SUPABASE_ANON_KEY=stub-anon-key pnpm --filter @avyl/web build && node scripts/prepare-e2e-service-worker.mjs && VITE_AVYL_E2E=true pnpm --filter @avyl/web exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
