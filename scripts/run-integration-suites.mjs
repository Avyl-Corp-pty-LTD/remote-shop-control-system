// Runs every dedicated local-Supabase integration suite, in order, one at a time.
// Usage: pnpm test:integration            (all suites; stops at the first failure)
//        pnpm test:integration --list     (print the ordered suite names)
// Prerequisites: a running, freshly reset local Supabase stack (`pnpm supabase:start && pnpm supabase:reset`).
// DEV_OWNER_PASSWORD / DEV_WORKER_PASSWORD are local-only; when unset, random throwaway values are
// generated for this run. Nothing is hardcoded or persisted.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INTEGRATION_SUITES,
  INTEGRATION_SUITE_MANIFEST,
  integrationSuitesFrom,
} from './integration-suites.mjs';
import {
  disposableConfigFromEnvironment,
  observeRebuiltDisposableIdentity,
  requireDisposableSupabase,
  waitForDisposableServices,
} from './disposable-supabase-identity.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

function main(argv) {
  const continueOnFailure =
    argv.includes('--continue-on-failure') ||
    process.env.RCSS_INTEGRATION_CONTINUE_ON_FAILURE === 'true';
  if (argv.includes('--list')) {
    for (const suite of INTEGRATION_SUITES) console.log(suite);
    return 0;
  }
  const suites = integrationSuitesFrom(process.env.RCSS_INTEGRATION_START ?? '');
  // Refuse the aggregate before launching any suite unless the explicit,
  // live-verified disposable target is the reviewed RCSS scratch project.
  requireDisposableSupabase(disposableConfigFromEnvironment());
  const env = {
    ...process.env,
    DEV_OWNER_PASSWORD: process.env.DEV_OWNER_PASSWORD || randomBytes(18).toString('hex'),
    DEV_WORKER_PASSWORD: process.env.DEV_WORKER_PASSWORD || randomBytes(18).toString('hex'),
  };
  const results = [];
  const failures = [];
  const resetDisposableForSuite = (suite) => {
    // Every child is declared mutating. Give it an empty, source-identical
    // RCSS database so one child's test corpus cannot cause another child's
    // finite-timeout or uniqueness failures. The live identity is checked
    // before the destructive reset and again after PostgreSQL is recreated.
    let reset;
    let before;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      before = requireDisposableSupabase(disposableConfigFromEnvironment(env));
      reset = spawnSync(
        'pnpm',
        ['exec', 'supabase', '--workdir', before.workdir, 'db', 'reset', '--local'],
        { cwd: root, env, stdio: 'inherit' },
      );
      if (!reset.error && reset.status === 0) break;
      if (attempt === 2)
        throw new Error(
          `Refusing to run ${suite}: guarded disposable database reset failed twice (${reset.status ?? reset.error?.message}).`,
        );
      console.warn(
        `Disposable reset attempt 1 failed for ${suite}; waiting for the verified stack to recover before one guarded retry.`,
      );
      waitForDisposableServices();
      const recovered = observeRebuiltDisposableIdentity(before.dbUrl);
      env.RCSS_TEST_DB_SYSTEM_IDENTIFIER = recovered.systemIdentifier;
      env.RCSS_TEST_DISPOSABLE_MARKER = recovered.marker;
    }
    waitForDisposableServices();
    const refreshed = observeRebuiltDisposableIdentity(before.dbUrl);
    env.RCSS_TEST_DB_SYSTEM_IDENTIFIER = refreshed.systemIdentifier;
    env.RCSS_TEST_DISPOSABLE_MARKER = refreshed.marker;
    const after = requireDisposableSupabase(disposableConfigFromEnvironment(env));
    const baseline = spawnSync(
      'psql',
      [
        after.dbUrl,
        '-X',
        '-v',
        'ON_ERROR_STOP=1',
        '-f',
        resolve(root, 'supabase/local/sprint-13-3-platform-baseline.sql'),
      ],
      { cwd: root, env, encoding: 'utf8' },
    );
    if (baseline.status !== 0)
      throw new Error(
        `Refusing to run ${suite}: reviewed disposable platform baseline failed (${(baseline.stderr || baseline.stdout || '').slice(-1000)}).`,
      );
    console.log(
      `Verified clean disposable target for ${suite}: ${refreshed.projectId}|${refreshed.systemIdentifier}; platform baseline applied.`,
    );
  };
  for (const suite of suites) {
    resetDisposableForSuite(suite);
    console.log(
      `\n=== integration suite ${INTEGRATION_SUITES.indexOf(suite) + 1}/${INTEGRATION_SUITES.length}: ${suite}`,
    );
    const started = Date.now();
    const run = spawnSync('pnpm', ['run', `supabase:test:${suite}`], {
      cwd: root,
      env,
      stdio: 'inherit',
    });
    const seconds = Math.round((Date.now() - started) / 1000);
    results.push({ suite, status: run.status, seconds });
    if (run.status !== 0) {
      console.error(
        `\nFAILED: supabase:test:${suite} (exit ${run.status ?? 'signal'}) after ${seconds}s`,
      );
      failures.push(suite);
      if (!continueOnFailure) {
        console.error(`Passed before failure: ${results.length - 1}/${INTEGRATION_SUITES.length}`);
        return run.status || 1;
      }
    }
    if (INTEGRATION_SUITE_MANIFEST[suite].rebuildsDatabase === true) {
      const refreshed = observeRebuiltDisposableIdentity(env.RCSS_TEST_DB_URL);
      env.RCSS_TEST_DB_SYSTEM_IDENTIFIER = refreshed.systemIdentifier;
      env.RCSS_TEST_DISPOSABLE_MARKER = refreshed.marker;
      console.log(
        `Verified post-rebuild disposable identity: ${refreshed.projectId}|${refreshed.systemIdentifier}`,
      );
      // PostgreSQL role settings and pg_net are platform provisioning, not
      // migration objects. Re-establish the reviewed local baseline only after
      // the reset has been positively identified as the disposable RCSS DB.
      const rebuiltTarget = requireDisposableSupabase(disposableConfigFromEnvironment(env));
      const baseline = spawnSync(
        'psql',
        [
          rebuiltTarget.dbUrl,
          '-X',
          '-v',
          'ON_ERROR_STOP=1',
          '-f',
          resolve(root, 'supabase/local/sprint-13-3-platform-baseline.sql'),
        ],
        { cwd: root, env, encoding: 'utf8' },
      );
      if (baseline.status !== 0) {
        console.error(
          `Disposable RCSS platform baseline failed after ${suite}: ${(baseline.stderr || baseline.stdout || '').slice(-1200)}`,
        );
        failures.push(`${suite}:platform-baseline`);
        if (!continueOnFailure) return baseline.status || 1;
      } else {
        console.log(`Reapplied reviewed disposable platform baseline after ${suite}.`);
      }
    }
  }
  console.log('\nIntegration suite summary');
  for (const { suite, status, seconds } of results)
    console.log(`  ${status === 0 ? 'ok' : 'FAIL'} ${suite} (${seconds}s)`);
  if (failures.length) {
    console.error(`Failed suites: ${failures.join(', ')}`);
    console.error(
      `Completed ${results.length}/${INTEGRATION_SUITES.length} dedicated integration suites.`,
    );
    return 1;
  }
  console.log(`All ${results.length} dedicated integration suites passed.`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
