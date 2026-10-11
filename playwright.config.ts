import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  use: { baseURL: 'http://127.0.0.1:4173' },
  projects: [
    { name: 'desktop-chromium', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'android-chrome',
      testMatch: '**/browser-hardening.spec.ts',
      use: { ...devices['Pixel 7'] },
    },
  ],
  outputDir: '/tmp/avyl-playwright-results',
  webServer: {
    command:
      'VITE_AVYL_E2E=true VITE_SUPABASE_URL=http://127.0.0.1:54321 VITE_SUPABASE_ANON_KEY=e2e-public-key pnpm --filter @avyl/web build && node scripts/prepare-e2e-service-worker.mjs && VITE_AVYL_E2E=true pnpm --filter @avyl/web preview',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
  },
});
