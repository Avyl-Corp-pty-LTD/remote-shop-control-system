import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const target = process.argv[2];
if (
  ![
    'apps/web/src/offline/sync-pull-rebase.integration.test.ts',
    'apps/web/src/offline/expense-policy-parity.integration.test.ts',
    'apps/web/src/data/remote/owner-dashboard-refund-contract.integration.test.ts',
    'apps/web/src/features/resolution/resolution-client-stack.integration.test.ts',
  ].includes(target)
) {
  throw new Error(
    'Only reviewed local Supabase integration test files may be invoked by this runner.',
  );
}
const disposable = localSupabaseEnvironment();
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const env = {
  ...process.env,
  API_URL: disposable.API_URL,
  DB_URL: disposable.DB_URL,
  ANON_KEY: disposable.ANON_KEY,
  SERVICE_ROLE_KEY: disposable.SERVICE_ROLE_KEY,
  RUN_LOCAL_SUPABASE_INTEGRATION: '1',
};
const result = spawnSync('pnpm', ['exec', 'vitest', 'run', target], {
  cwd: root,
  env,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
