import { spawnSync } from 'node:child_process';
import { disposableConfigFromEnvironment, disposableIdentityFor, requireDisposableSupabase, APPROVED_DISPOSABLE } from './disposable-supabase-identity.mjs';

const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error('Usage: node scripts/with-disposable-supabase.mjs <command> [args...]');
const statusRun = spawnSync('pnpm', ['exec', 'supabase', '--workdir', APPROVED_DISPOSABLE.workdir, 'status', '-o', 'env'], { encoding: 'utf8' });
if (statusRun.status !== 0) throw new Error(`Approved disposable Supabase status failed: ${(statusRun.stderr || statusRun.stdout).slice(-1000)}`);
const status = {};
for (const line of statusRun.stdout.split(/\r?\n/u)) {
  const match = line.match(/^([A-Z0-9_]+)=(.*)$/u);
  if (match) status[match[1]] = match[2].replace(/^['"]|['"]$/gu, '');
}
const requestedIdentity = disposableIdentityFor(
  process.env.RCSS_TEST_DB_SYSTEM_IDENTIFIER ?? APPROVED_DISPOSABLE.systemIdentifier,
);
const config = {
  workdir: APPROVED_DISPOSABLE.workdir,
  projectId: APPROVED_DISPOSABLE.projectId,
  disposableMarker: process.env.RCSS_TEST_DISPOSABLE_MARKER ?? requestedIdentity.marker,
  apiUrl: status.API_URL,
  dbUrl: status.DB_URL,
  expectedSystemIdentifier: requestedIdentity.systemIdentifier,
  expectedApiPort: '54441',
  expectedDbPort: '54442',
};
const target = requireDisposableSupabase(config);
if (!status.ANON_KEY || !status.SERVICE_ROLE_KEY) throw new Error('Approved disposable Supabase status did not provide local API credentials.');
const env = {
  ...process.env,
  RCSS_TEST_WORKDIR: target.workdir,
  RCSS_TEST_PROJECT_ID: APPROVED_DISPOSABLE.projectId,
  RCSS_TEST_DISPOSABLE_MARKER: requestedIdentity.marker,
  RCSS_TEST_API_URL: target.apiUrl,
  RCSS_TEST_DB_URL: target.dbUrl,
  RCSS_TEST_DB_SYSTEM_IDENTIFIER: requestedIdentity.systemIdentifier,
  RCSS_TEST_API_PORT: '54441',
  RCSS_TEST_DB_PORT: '54442',
  RCSS_TEST_ANON_KEY: status.ANON_KEY,
  RCSS_TEST_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
  RCSS_TEST_JWT_SECRET: status.JWT_SECRET,
};
const child = spawnSync(command, args, { env, stdio: 'inherit' });
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
