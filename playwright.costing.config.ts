import { defineConfig, devices } from '@playwright/test';

/**
 * Isolated browser verification for Stock → Costing. Every backend call is answered by in-browser
 * stubs (page.route), so no Supabase target, shop or shared service is contacted. The dummy API
 * URL below is intentionally unroutable.
 */
const PORT = 4199;
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/owner-costing.spec.ts',
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  projects: [{ name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } }],
  outputDir: 'test-results-costing',
  webServer: {
    command: `VITE_AVYL_E2E=true VITE_SUPABASE_URL=http://127.0.0.1:54399 VITE_SUPABASE_ANON_KEY=stub-anon-key pnpm --filter @avyl/web build && node scripts/prepare-e2e-service-worker.mjs && VITE_AVYL_E2E=true pnpm --filter @avyl/web exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
