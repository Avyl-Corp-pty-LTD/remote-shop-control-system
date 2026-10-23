import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
  waitForDisposableServices,
} from './disposable-supabase-identity.mjs';
import { INTEGRATION_SUITE_MANIFEST } from './integration-suites.mjs';

const suiteName = process.argv[2];
const suite = INTEGRATION_SUITE_MANIFEST[suiteName];
if (!suite) throw new Error(`Unknown integration suite: ${suiteName ?? '(missing)'}`);
if (suite.guardContract !== 'live-disposable-identity' || suite.mutates !== true)
  throw new Error(`Integration suite ${suiteName} has no approved disposable-target contract.`);

// Recheck in the child process before any suite command, so direct package
// invocations and aggregate invocations enforce the same live identity.
requireDisposableSupabase(disposableConfigFromEnvironment());
waitForDisposableServices();
requireDisposableSupabase(disposableConfigFromEnvironment());
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const child = spawnSync('sh', ['-c', suite.command], {
  cwd: root,
  env: process.env,
  stdio: 'inherit',
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
