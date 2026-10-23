import { spawnSync } from 'node:child_process';
import {
  APPROVED_DISPOSABLE,
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

// A reset can recreate PostgreSQL and therefore change pg_control's system
// identifier. Verify the pinned live target before the destructive command;
// do not run the ordinary wrapper's post-command check against a stale id.
const target = requireDisposableSupabase(disposableConfigFromEnvironment());
const reset = spawnSync('pnpm', [
  'exec', 'supabase', '--workdir', target.workdir, 'db', 'reset', '--local',
], { stdio: 'inherit' });
if (reset.error) throw reset.error;
process.exitCode = reset.status ?? 1;
