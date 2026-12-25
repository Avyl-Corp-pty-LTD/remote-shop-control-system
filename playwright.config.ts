import { defineConfig, devices } from '@playwright/test';
import { localSupabaseEnvironment } from './scripts/local-supabase-env.mjs';

const localSupabase = localSupabaseEnvironment();
const apiUrl = localSupabase.API_URL;
const anonKey = localSupabase.ANON_KEY;

export default defineConfig({
  testDir: './tests/e2e',
  // First-run onboarding is a serial three-test journey with module-level identity state. It runs
  // once against an empty migration-only database; keep it out of the later seeded-baseline run.
  testIgnore:
    process.env.AVYL_E2E_SEEDED_BASELINE === 'true'
      ? '**/luna-first-run-journey.spec.ts'
      : undefined,
  // The first-run journey intentionally starts from an uninitialized disposable database. Keep
  // DB-backed browser journeys ordered so another live fixture cannot initialize that target first.
  workers: process.env.CI ? 1 : undefined,
  use: { baseURL: 'http://127.0.0.1:4173' },
  projects: [
    { name: 'desktop-chromium', testMatch: '**/*.spec.ts', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'android-chrome',
      testMatch:
        '**/{browser-hardening,worker-sale,worker-expense,inventory-stock,owner-stock,owner-dashboard,inventory-recovery,sprint-4e-owner-financial-position}.spec.ts',
      use: { ...devices['Pixel 7'] },
    },
    {
      name: 'tablet-chromium',
      testMatch: ['**/owner-dashboard.spec.ts', '**/sprint-4e-owner-financial-position.spec.ts'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 900, height: 1024 } },
    },
    {
      name: 'tablet-768-chromium',
      testMatch: ['**/owner-dashboard.spec.ts', '**/sprint-4e-owner-financial-position.spec.ts'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 768, height: 1024 } },
    },
  ],
  outputDir: '/tmp/avyl-playwright-results',
  webServer: {
    command: `VITE_AVYL_E2E=true VITE_SUPABASE_URL=${apiUrl} VITE_SUPABASE_ANON_KEY=${anonKey} pnpm --filter @avyl/web build && node scripts/prepare-e2e-service-worker.mjs && VITE_AVYL_E2E=true pnpm --filter @avyl/web preview`,
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    // A cold production build can exceed the 60s default on a busy machine.
    timeout: 240_000,
  },
});
