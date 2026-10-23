import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  APPROVED_DISPOSABLE,
  disposableAnalyticsEnabled,
  disposableConfigFromEnvironment,
  validateDisposableConfig,
} from './disposable-supabase-identity.mjs';

const valid = () => ({
  workdir: APPROVED_DISPOSABLE.workdir,
  projectId: APPROVED_DISPOSABLE.projectId,
  disposableMarker: APPROVED_DISPOSABLE.marker,
  apiUrl: APPROVED_DISPOSABLE.apiUrl,
  dbUrl: `postgresql://postgres:postgres@${APPROVED_DISPOSABLE.dbHost}:${APPROVED_DISPOSABLE.dbPort}/${APPROVED_DISPOSABLE.database}`,
  expectedSystemIdentifier: APPROVED_DISPOSABLE.systemIdentifier,
  expectedApiPort: '54441',
  expectedDbPort: '54442',
});

test('accepts only the complete approved disposable project identity (without I/O in guard-only tests)', () => {
  const config = validateDisposableConfig(valid());
  assert.equal(config.projectId, 'rcss-sprint133-replay-20261021');
  assert.equal(config.dbUrl.endsWith(':54442/postgres'), true);
});

test('rejects missing explicit environment before any connection or mutation', () => {
  assert.throws(
    () => validateDisposableConfig(disposableConfigFromEnvironment({})),
    /not explicit/,
  );
});

test('rejects preserved working RCSS project and ports', () => {
  const cases = [
    {
      ...valid(),
      projectId: 'remote-shop-control-system',
      workdir: process.cwd(),
      apiUrl: 'http://127.0.0.1:54331',
      expectedApiPort: '54331',
      expectedDbPort: '54332',
      dbUrl: 'postgresql://postgres:postgres@127.0.0.1:54332/postgres',
    },
    { ...valid(), apiUrl: 'http://127.0.0.1:54331', expectedApiPort: '54331' },
    {
      ...valid(),
      dbUrl: 'postgresql://postgres:postgres@127.0.0.1:54332/postgres',
      expectedDbPort: '54332',
    },
  ];
  for (const candidate of cases)
    assert.throws(() => validateDisposableConfig(candidate), /Refusing test target/);
});

test('rejects AVYL and mismatched project, database, marker, or cluster identity', () => {
  const cases = [
    { ...valid(), projectId: 'avyl' },
    { ...valid(), workdir: '/tmp/avyl' },
    { ...valid(), disposableMarker: 'AVYL-DISPOSABLE' },
    { ...valid(), dbUrl: 'postgresql://postgres:postgres@127.0.0.1:54442/avyl' },
    { ...valid(), expectedSystemIdentifier: '1' },
  ];
  for (const candidate of cases)
    assert.throws(() => validateDisposableConfig(candidate), /Refusing test target/);
});

test('only an explicit local analytics disable removes that service from disposable health checks', () => {
  assert.equal(disposableAnalyticsEnabled('[analytics]\nenabled = true\n'), true);
  assert.equal(disposableAnalyticsEnabled('[analytics]\nenabled = false\n'), false);
  assert.equal(
    disposableAnalyticsEnabled('[analytics]\nport = 54447\n'),
    true,
    'missing analytics setting keeps the default required-service check enabled',
  );
});

test('the real destructive and 13.3 API entrypoints fail closed when explicit identity is absent', () => {
  const cleanEnv = { ...process.env };
  for (const name of Object.keys(cleanEnv))
    if (name.startsWith('RCSS_TEST_') || name.startsWith('RCSS_SPRINT133_')) delete cleanEnv[name];
  for (const script of [
    'migration-stop-paths.test.mjs',
    'operation-resolution-api.test.mjs',
    'local-recovery-claim-api.test.mjs',
    'evidence-resolution-kinds.test.mjs',
    'credit-read-api.test.mjs',
    'evidence-capability-rls-mutation.test.mjs',
    'operation-resolution-concurrency.run.mjs',
    'operation-resolution-count-race.run.mjs',
    'stock-reconciliation-lock-cases.run.mjs',
    'sprint-13-inventory-migration.test.mjs',
    'sprint-11-5-activation-race.test.mjs',
    'cash-basis-migration-86.test.mjs',
    'credit-zero-reduction-upgrade.test.mjs',
    'run-gated-vitest.mjs',
  ]) {
    const args = [resolve(import.meta.dirname, script)];
    if (script === 'run-gated-vitest.mjs')
      args.push('apps/web/src/offline/sync-pull-rebase.integration.test.ts');
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', env: cleanEnv });
    assert.notEqual(result.status, 0, `${script} must reject missing environment`);
    assert.match(
      `${result.stderr}\n${result.stdout}`,
      /Disposable RCSS environment is not explicit/,
    );
  }
  const aggregate = spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, 'run-integration-suites.mjs')],
    { encoding: 'utf8', env: cleanEnv },
  );
  assert.notEqual(aggregate.status, 0);
  assert.match(
    `${aggregate.stderr}\n${aggregate.stdout}`,
    /Disposable RCSS environment is not explicit/,
  );
  assert.doesNotMatch(
    aggregate.stdout,
    /=== integration suite/u,
    'aggregate rejects before launching any transitive runner',
  );
});
