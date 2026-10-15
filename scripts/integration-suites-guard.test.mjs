import assert from 'node:assert/strict';
import test from 'node:test';
import { INTEGRATION_SUITES } from './integration-suites.mjs';
import {
  validateIntegrationSuites,
  validateRepositoryIntegrationSuites,
} from './integration-suites-guard.mjs';

test('the aggregate covers every dedicated integration suite in the repository', () => {
  assert.deepEqual(validateRepositoryIntegrationSuites(), []);
});

const base = {
  packageScripts: {
    'supabase:test:a-api': 'node scripts/a-api.test.mjs',
    'supabase:test:migration-stop-paths': 'node scripts/migration-stop-paths.test.mjs',
    'supabase:test:gated':
      'RUN_LOCAL_SUPABASE_INTEGRATION=1 pnpm exec vitest run apps/web/src/gated.integration.test.ts',
  },
  suites: ['a-api', 'gated', 'migration-stop-paths'],
  scriptFiles: ['scripts/a-api.test.mjs', 'scripts/migration-stop-paths.test.mjs'],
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
