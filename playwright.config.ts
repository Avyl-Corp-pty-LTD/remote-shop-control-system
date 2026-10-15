import { defineConfig, devices } from '@playwright/test';
import { localSupabaseEnvironment } from './scripts/local-supabase-env.mjs';

const localSupabase = localSupabaseEnvironment();
const apiUrl = localSupabase.API_URL;
const anonKey = localSupabase.ANON_KEY;

export default defineConfig({
  testDir: './tests/e2e',
  use: { baseURL: 'http://127.0.0.1:4173' },
  projects: [
    { name: 'desktop-chromium', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'android-chrome',
      testMatch:
        '**/{browser-hardening,worker-sale,worker-expense,inventory-stock,owner-stock,inventory-recovery}.spec.ts',
      use: { ...devices['Pixel 7'] },
    },
  ],
  outputDir: '/tmp/avyl-playwright-results',
  webServer: {
    command: `VITE_AVYL_E2E=true VITE_SUPABASE_URL=${apiUrl} VITE_SUPABASE_ANON_KEY=${anonKey} pnpm --filter @avyl/web build && node scripts/prepare-e2e-service-worker.mjs && VITE_AVYL_E2E=true pnpm --filter @avyl/web preview`,
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
  },
});
