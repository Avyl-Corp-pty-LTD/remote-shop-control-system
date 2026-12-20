import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assertNoSymlinkWorkdirAncestors } from './internal-disposable-workdir.mjs';

const script = fileURLToPath(new URL('./provision-internal-disposable.mjs', import.meta.url));
const provisionerSource = readFileSync(script, 'utf8');
const processRunnerSource = readFileSync(
  fileURLToPath(new URL('./internal-disposable-process.mjs', import.meta.url)),
  'utf8',
);

function invoke(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

test('Docker-proxied Supabase commands yield the proxy event loop while running', () => {
  assert.match(provisionerSource, /const statusOutput = await runAsync\(/u);
  const databaseResetStart = provisionerSource.indexOf('const resetInvocation = [');
  const databaseResetEnd = provisionerSource.indexOf('const resetStartedAt', databaseResetStart);
  const databaseResetCommand = provisionerSource.slice(databaseResetStart, databaseResetEnd);
  assert.match(databaseResetCommand, /'db',\s*'reset'/u);
  assert.match(databaseResetCommand, /'--network-id',\s*networkName/u);
  assert.match(provisionerSource, /const finalStatusOutput = await runAsync\(/u);
});

test('provisioned profile records the exact ordered source migration manifest and checksum', () => {
  assert.match(provisionerSource, /migrationVersions: \[\]/u);
  assert.match(provisionerSource, /migrationVersionsSha256: migrationVersionsSha256\(\[\]\)/u);
  assert.match(provisionerSource, /profile\.migrationVersions = sourceVersions/u);
  assert.match(
    provisionerSource,
    /profile\.migrationVersionsSha256 = migrationVersionsSha256\(sourceVersions\)/u,
  );
  assert.doesNotMatch(provisionerSource, /profile\.sourceMigrationVersions = sourceVersions/u);
});

test('migration reset diagnostics are bounded and capture process, migration, readiness and PostgreSQL evidence', () => {
  assert.match(provisionerSource, /timeoutMs: 300_000/u);
  assert.match(processRunnerSource, /timeoutMs = 120_000/u);
  assert.match(provisionerSource, /function run\([\s\S]*?timeout: 30_000/u);
  assert.match(provisionerSource, /function verifiedDockerRunner\([\s\S]*?timeout: 10_000/u);
  assert.match(
    processRunnerSource,
    /exitCode: status,[\s\S]*signal,[\s\S]*timedOut,[\s\S]*stdout: safeStdout,[\s\S]*stderr: safeStderr/u,
  );
  assert.match(processRunnerSource, /outputLimitBytes = 16 \* 1024 \* 1024/u);
  assert.match(processRunnerSource, /child\.once\('close'/u);
  assert.match(provisionerSource, /supabaseCliVersion/u);
  assert.match(provisionerSource, /apiHealthStatus/u);
  assert.match(provisionerSource, /migrationImmediatelyBeforeFailure/u);
  assert.match(provisionerSource, /migrationAtFailure/u);
  assert.match(provisionerSource, /pg_stat_activity/u);
  assert.match(provisionerSource, /pg_blocking_pids\(pid\)/u);
  assert.match(provisionerSource, /transaction_age_seconds/u);
  assert.match(provisionerSource, /capturePostgresLogs\(resetStartedAt\)/u);
  assert.match(provisionerSource, /activity: redactProvisioningOutput\(activity\)/u);
  assert.match(provisionerSource, /activity: redactProvisioningOutput\(activity\)/u);
  assert.match(provisionerSource, /postResetContainerState/u);
  assert.match(provisionerSource, /activitySamples\.length < 65/u);
  assert.match(processRunnerSource, /redactProvisioningOutput\(output\)/u);
});

test('failed-reset cleanup re-lists project-owned containers before ignoring a one-shot helper race', () => {
  assert.match(provisionerSource, /inspectStableDockerContainers\(\s*listNewContainerIds/u);
  assert.match(
    provisionerSource,
    /label=com\.supabase\.cli\.project=\$\{projectId\}[\s\S]*?label=com\.supabase\.cli\.workdir=\$\{workdir\}/u,
  );
});

test('provisioner initializes platform Storage schema while excluding its persistent service by CLI alias', () => {
  const optionalSections =
    provisionerSource.match(/const disabledOptionalSections = \[([\s\S]*?)\];/u)?.[1] ?? '';
  assert.doesNotMatch(optionalSections, /'storage'/u);
  assert.match(
    provisionerSource,
    /storageMigrationImage = 'public\.ecr\.aws\/supabase\/storage-api:v1\.69\.0'/u,
  );
  assert.match(provisionerSource, /command: \['node', 'dist\/scripts\/migrate-call\.js'\]/u);
  assert.match(
    provisionerSource,
    /storageMigrationContainerName,\s*\{ memoryBytes: 384 \* 1024 \* 1024/u,
  );
  assert.match(provisionerSource, /internalDisposableExcludedServices\.join\(','\)/u);
  assert.match(provisionerSource, /delete dockerEnv\.EXPERIMENTAL_PG_DELTA/u);
  assert.match(
    provisionerSource,
    /prepareInternalDisposableConfig\(config, disabledOptionalSections\)/u,
  );
  assert.match(provisionerSource, /platformRoleTimeoutSql\(platformBaseline\)/u);
  const roleBaseline = provisionerSource.indexOf('platformRoleTimeoutSql(platformBaseline)');
  const startup = provisionerSource.indexOf("'start',\n");
  assert.ok(roleBaseline >= 0 && startup > roleBaseline);
});

test('provisioner refuses a project outside the internal disposable namespace before Docker access', () => {
  const result = invoke([
    'protected-preview',
    '/private/tmp/rcss-s14-internal/new-project',
    '57843',
    '57844',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /RCSS internal prefix/u);
});

test('provisioner refuses a project ID long enough for the Supabase CLI to rewrite ownership', () => {
  const result = spawnSync(
    process.execPath,
    [
      script,
      'rcss-s14-internal-stock-simplification-20261121',
      '/private/tmp/rcss-s14-internal/not-created',
      '57843',
      '57844',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /at most 40 characters/u);
});

test('provisioner refuses a workdir outside the approved new-stack root before Docker access', () => {
  const result = invoke([
    'rcss-s14-internal-stocksimpl-20261121',
    '/tmp/not-an-internal-target',
    '57843',
    '57844',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /new child of \/private\/tmp\/rcss-s14-internal/u);
});

test('provisioner refuses a workdir beneath a symlinked ancestor', () => {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), 'rcss-s14-internal-provision-link-test-')),
  );
  const link = join(directory, 'redirect');
  try {
    symlinkSync(tmpdir(), link, 'dir');
    assert.throws(
      () => assertNoSymlinkWorkdirAncestors(join(link, 'escaped-child'), directory),
      /workdir ancestors must be real directories/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('provisioner refuses an API/database port collision before Docker access', () => {
  const result = invoke([
    'rcss-s14-internal-stocksimpl-20261121',
    '/private/tmp/rcss-s14-internal/not-created',
    '57843',
    '57843',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ports must differ/u);
});

test('provisioner refuses a privileged or malformed endpoint port before Docker access', () => {
  const result = invoke([
    'rcss-s14-internal-stocksimpl-20261121',
    '/private/tmp/rcss-s14-internal/not-created',
    '543',
    '57844',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unprivileged TCP port/u);
});
