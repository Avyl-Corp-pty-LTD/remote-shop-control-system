import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { APPROVED_DISPOSABLE } from './disposable-supabase-identity.mjs';
import { INTEGRATION_SUITES, integrationSuitesFrom } from './integration-suites.mjs';
import {
  validateIntegrationSuites,
  validateRepositoryIntegrationSuites,
} from './integration-suites-guard.mjs';

test('the aggregate covers every dedicated integration suite in the repository', () => {
  assert.deepEqual(validateRepositoryIntegrationSuites(), []);
});

const syntheticEntry = (command, externalExecutable) => ({
  command,
  guardContract: 'live-disposable-identity',
  mutates: true,
  rebuildsDatabase: false,
  connectionSource: 'scripts/local-supabase-env.mjs from the verified RCSS_TEST environment',
  target: {
    projectId: APPROVED_DISPOSABLE.projectId,
    workdir: APPROVED_DISPOSABLE.workdir,
    apiUrl: APPROVED_DISPOSABLE.apiUrl,
    dbUrl: `postgresql://postgres:postgres@${APPROVED_DISPOSABLE.dbHost}:${APPROVED_DISPOSABLE.dbPort}/${APPROVED_DISPOSABLE.database}`,
  },
  transitiveScripts: [],
  externalExecutables: [externalExecutable],
});

const base = {
  packageScripts: {
    'supabase:test:a-api':
      'node scripts/with-disposable-supabase.mjs node scripts/run-integration-suite.mjs a-api',
    'supabase:test:migration-stop-paths':
      'node scripts/with-disposable-supabase.mjs node scripts/run-integration-suite.mjs migration-stop-paths',
    'supabase:test:gated':
      'node scripts/with-disposable-supabase.mjs node scripts/run-integration-suite.mjs gated',
  },
  suites: ['a-api', 'gated', 'migration-stop-paths'],
  suiteManifest: {
    'a-api': syntheticEntry('node scripts/a-api.test.mjs', 'node'),
    'migration-stop-paths': syntheticEntry('node scripts/fake-migration.test.mjs', 'node'),
    gated: syntheticEntry('pnpm exec vitest run apps/web/src/gated.integration.test.ts', 'pnpm'),
  },
  scriptFiles: ['scripts/a-api.test.mjs', 'scripts/fake-migration.test.mjs'],
  gatedVitestFiles: ['apps/web/src/gated.integration.test.ts'],
};

test('accepts a complete, correctly ordered aggregate', () => {
  assert.deepEqual(validateIntegrationSuites(base), []);
});

test('rejects a new package suite that the aggregate omits', () => {
  const errors = validateIntegrationSuites({
    ...base,
    packageScripts: {
      ...base.packageScripts,
      'supabase:test:new-api': 'node scripts/new.test.mjs',
    },
  });
  assert.match(errors.join('\n'), /supabase:test:new-api is not in the aggregate/u);
});

test('rejects a test file or env-gated Vitest file that no script runs', () => {
  const errors = validateIntegrationSuites({
    ...base,
    scriptFiles: [...base.scriptFiles, 'scripts/orphan.test.mjs'],
    gatedVitestFiles: [...base.gatedVitestFiles, 'apps/web/src/orphan.integration.test.ts'],
  });
  assert.match(errors.join('\n'), /scripts\/orphan\.test\.mjs is not run/u);
  assert.match(errors.join('\n'), /orphan\.integration\.test\.ts is env-gated/u);
});

test('accepts unit tests and standalone concurrency checks through their explicit package runners', () => {
  const packageScripts = {
    ...base.packageScripts,
    test: 'vitest run && node --test scripts/cash-api-poison-fixture.test.mjs scripts/summarize-pgtap-suite.test.mjs',
    'test:sprint-3b-expense-close-concurrency':
      'node scripts/owner-expense-close-concurrency.test.mjs',
    'test:sprint-3c-off-session-expense-concurrency':
      'node scripts/off-session-expense-concurrency.test.mjs',
    'test:sprint-3d-expense-correction-concurrency':
      'node scripts/with-disposable-supabase.mjs node scripts/owner-expense-correction-concurrency.test.mjs',
    'test:conservation':
      'node scripts/with-disposable-supabase.mjs node scripts/sprint-13-3-conservation-manifest.test.mjs',
  };
  assert.deepEqual(
    validateIntegrationSuites({
      ...base,
      packageScripts,
      scriptFiles: [
        'scripts/cash-api-poison-fixture.test.mjs',
        'scripts/summarize-pgtap-suite.test.mjs',
        'scripts/owner-expense-close-concurrency.test.mjs',
        'scripts/off-session-expense-concurrency.test.mjs',
        'scripts/owner-expense-correction-concurrency.test.mjs',
        'scripts/sprint-13-3-conservation-manifest.test.mjs',
      ],
    }),
    [],
  );
});

test('rejects an alternate test runner that omits its registered test file', () => {
  const errors = validateIntegrationSuites({
    ...base,
    packageScripts: {
      ...base.packageScripts,
      'test:sprint-3b-expense-close-concurrency': 'node scripts/other.test.mjs',
    },
    scriptFiles: ['scripts/owner-expense-close-concurrency.test.mjs'],
  });
  assert.match(
    errors.join('\n'),
    /owner-expense-close-concurrency\.test\.mjs is not run by its declared alternate runner/u,
  );
});

test('rejects a database-mutating alternate runner without a registered identity mechanism', () => {
  const errors = validateIntegrationSuites({
    ...base,
    scriptFiles: ['scripts/owner-expense-close-concurrency.test.mjs'],
    alternateTestRunners: new Map([
      [
        'scripts/owner-expense-close-concurrency.test.mjs',
        {
          packageScript: 'test:sprint-3b-expense-close-concurrency',
          mutates: true,
          contract: null,
        },
      ],
    ]),
  });
  assert.match(errors.join('\n'), /without a trusted registered identity contract/u);
});

test('alternate runner cannot pass by declaring an identity mechanism without importing it', () => {
  const file = 'scripts/off-session-expense-concurrency.test.mjs';
  const errors = validateIntegrationSuites({
    ...base,
    packageScripts: {
      ...base.packageScripts,
      'test:sprint-3c-off-session-expense-concurrency': `node ${file}`,
    },
    scriptFiles: [file],
    sourceFiles: new Map([
      [file, 'const targetIdentityMechanism = "runner-self-verified-sprint4-manifest";'],
    ]),
  });
  assert.match(errors.join('\n'), /does not use the real Sprint 4 identity module/u);
});

test('unknown database runner defaults to mutating and must be explicitly registered', () => {
  const errors = validateIntegrationSuites({
    ...base,
    scriptFiles: ['scripts/unregistered-db-runner.test.mjs'],
    sourceFiles: new Map([
      ['scripts/unregistered-db-runner.test.mjs', 'await database.exec(sql);'],
    ]),
  });
  assert.match(errors.join('\n'), /is not run by any supabase:test/u);
});

test('rejects duplicates, stale entries and a database-rebuilding suite that is not last', () => {
  const errors = validateIntegrationSuites({
    ...base,
    suites: ['migration-stop-paths', 'a-api', 'a-api', 'gated', 'removed'],
  });
  const text = errors.join('\n');
  assert.match(text, /more than once/u);
  assert.match(text, /must run last/u);
  assert.match(text, /Aggregate suite removed has no supabase:test:removed/u);
});

test('the real aggregate ends with the database-rebuilding suite', () => {
  assert.equal(INTEGRATION_SUITES.at(-1), 'migration-stop-paths');
});

test('integration resume defaults to all suites and accepts only a registered suite boundary', () => {
  assert.deepEqual(integrationSuitesFrom(), INTEGRATION_SUITES);
  assert.deepEqual(integrationSuitesFrom('cash-custody-api'), INTEGRATION_SUITES.slice(47));
  assert.throws(() => integrationSuitesFrom('unknown-suite'), /Unknown integration suite start/u);
});

test('rejects a registered suite whose manifest omits the live disposable-target contract', () => {
  const suiteManifest = {
    ...base.suiteManifest,
    'a-api': { ...base.suiteManifest['a-api'], guardContract: 'none' },
  };
  assert.match(
    validateIntegrationSuites({ ...base, suiteManifest }).join('\n'),
    /a-api lacks the required live disposable-target contract/u,
  );
});

test('the real aggregate and destructive runners require the same explicit disposable identity', () => {
  const root = resolve(import.meta.dirname, '..');
  const aggregate = readFileSync(resolve(root, 'scripts/run-integration-suites.mjs'), 'utf8');
  const childRunner = readFileSync(resolve(root, 'scripts/run-integration-suite.mjs'), 'utf8');
  const stopPaths = readFileSync(resolve(root, 'scripts/migration-stop-paths.test.mjs'), 'utf8');
  const resetScripts = [
    'scripts/sprint-11-5-activation-race.test.mjs',
    'scripts/sprint-13-inventory-migration.test.mjs',
    'scripts/cash-basis-migration-86.test.mjs',
    'scripts/credit-zero-reduction-upgrade.test.mjs',
  ].map((file) => readFileSync(resolve(root, file), 'utf8'));
  assert.match(aggregate, /requireDisposableSupabase\(disposableConfigFromEnvironment\(\)\)/u);
  assert.match(
    childRunner,
    /requireDisposableSupabase\(disposableConfigFromEnvironment\(\)\)[\s\S]*?waitForDisposableServices\(\)[\s\S]*?requireDisposableSupabase\(disposableConfigFromEnvironment\(\)\)[\s\S]*?spawnSync/u,
    'a direct child suite revalidates its target after waiting for the complete disposable stack to become healthy',
  );
  assert.match(
    aggregate,
    /const suites = integrationSuitesFrom\(process\.env\.RCSS_INTEGRATION_START \?\? ''\);[\s\S]*?for \(const suite of suites\) \{\s*resetDisposableForSuite\(suite\);/u,
    'default CI covers the whole manifest, while a reviewed resume starts at an exact suite boundary and resets before every suite',
  );
  assert.match(
    aggregate,
    /process\.env\.RCSS_INTEGRATION_CONTINUE_ON_FAILURE === 'true'/u,
    'diagnostic CI runs every selected suite while collecting failures',
  );
  assert.match(
    aggregate,
    /for \(let attempt = 1; attempt <= 2; attempt \+= 1\) \{\s*before = requireDisposableSupabase\(disposableConfigFromEnvironment\(env\)\)[\s\S]*?'db', 'reset', '--local'/u,
    'the per-child destructive reset is pinned to the verified disposable workdir',
  );
  assert.match(
    aggregate,
    /waitForDisposableServices\(\)[\s\S]*?observeRebuiltDisposableIdentity\(before\.dbUrl\)[\s\S]*?sprint-13-3-platform-baseline\.sql/u,
    'the reset is health-checked, identity-refreshed and followed by reviewed platform provisioning',
  );
  assert.match(
    aggregate,
    /observeRebuiltDisposableIdentity[\s\S]*?requireDisposableSupabase\(disposableConfigFromEnvironment\(env\)\)[\s\S]*?sprint-13-3-platform-baseline\.sql/u,
    'every rebuilt disposable database is identity-checked before reviewed platform provisioning is restored',
  );
  assert.match(
    stopPaths,
    /import \{ localSupabaseEnvironment \} from '\.\/local-supabase-env\.mjs';[\s\S]*?const disposable = localSupabaseEnvironment\(\);[\s\S]*?disposable\.E2E_WORKDIR/u,
    'the destructive stop-path runner uses the shared guarded target and its approved workdir',
  );
  assert.match(stopPaths, /--workdir',[\s\S]*?disposable\.E2E_WORKDIR/u);
  assert.deepEqual(
    validateRepositoryIntegrationSuites(),
    [],
    'reset and lifecycle scripts remain identity-guarded',
  );
  for (const script of resetScripts)
    assert.match(
      script,
      /import \{ localSupabaseEnvironment \} from '\.\/local-supabase-env\.mjs';[\s\S]*?const disposable = localSupabaseEnvironment\(\);[\s\S]*?--workdir',[\s\S]*?disposable\.E2E_WORKDIR/u,
      'each reset script passes the guarded target workdir to the destructive CLI',
    );
});

const e2eRunner = 'scripts/owner-financial-position-api.test.mjs';
const e2eCommand = `node scripts/with-disposable-supabase.mjs node ${e2eRunner}`;
const resolverImport =
  "import { requireDisposableE2ETarget } from '../tests/e2e/support/disposable-target.ts';";
const e2eSource = [
  resolverImport,
  'const target = requireDisposableE2ETarget();',
  'await fetch(`${target.apiUrl}/rest/v1/rpc/reader`);',
].join('\n');
const digest = (source) => createHash('sha256').update(source).digest('hex');
const validateE2ERunner = (command, source, reviewedSource = source) =>
  validateIntegrationSuites({
    ...base,
    packageScripts: {
      ...base.packageScripts,
      'test:sprint-4e-financial-position-api': command,
    },
    scriptFiles: [e2eRunner],
    sourceFiles: new Map([[e2eRunner, source]]),
    alternateTestRunners: new Map([
      [
        e2eRunner,
        {
          packageScript: 'test:sprint-4e-financial-position-api',
          mutates: true,
          contract: 'e2e-disposable-target',
          reviewedSha256: digest(reviewedSource),
        },
      ],
    ]),
  }).join('\n');
const unresolved = /does not resolve its target with requireDisposableE2ETarget/u;

test('an e2e disposable-target runner passes through the wrapper with its bound, used target', () => {
  assert.equal(validateE2ERunner(e2eCommand, e2eSource), '');
});

test('an e2e disposable-target runner cannot bypass the disposable Supabase wrapper', () => {
  assert.match(
    validateE2ERunner(`node ${e2eRunner}`, e2eSource),
    /must enter only through the disposable Supabase wrapper/u,
  );
});

test('an e2e disposable-target runner must call the resolver it imports', () => {
  assert.match(validateE2ERunner(e2eCommand, resolverImport), unresolved);
});

test('an e2e disposable-target runner cannot satisfy the contract with a local look-alike', () => {
  const source = [
    'function requireDisposableE2ETarget() { return { apiUrl: "http://elsewhere" }; }',
    'const target = requireDisposableE2ETarget();',
    'await fetch(target.apiUrl);',
  ].join('\n');
  assert.match(validateE2ERunner(e2eCommand, source), unresolved);
});

test('an e2e disposable-target runner cannot call the resolver and then ignore its target', () => {
  const unused = [
    resolverImport,
    'const target = requireDisposableE2ETarget();',
    "await fetch('http://127.0.0.1:54331/rest/v1/rpc/reader');",
  ].join('\n');
  assert.match(validateE2ERunner(e2eCommand, unused), unresolved);
  const deadCode = [
    resolverImport,
    'if (false) requireDisposableE2ETarget();',
    "await fetch('http://127.0.0.1:54331/rest/v1/rpc/reader');",
  ].join('\n');
  assert.match(validateE2ERunner(e2eCommand, deadCode), unresolved);
  const secondCall = `${e2eSource}\nrequireDisposableE2ETarget();`;
  assert.match(validateE2ERunner(e2eCommand, secondCall), unresolved);
});

test('any edit to a reviewed e2e disposable-target runner fails until it is re-reviewed', () => {
  const edited = `${e2eSource}\nawait fetch('http://127.0.0.1:54331/rest/v1/rpc/other');`;
  assert.match(
    validateE2ERunner(e2eCommand, edited, e2eSource),
    /changed since its reviewed digest; re-review it and update reviewedSha256/u,
  );
});

test('the registered Sprint 4E runner matches its reviewed digest', () => {
  const errors = validateRepositoryIntegrationSuites().join('\n');
  assert.doesNotMatch(errors, /owner-financial-position-api/u);
});
