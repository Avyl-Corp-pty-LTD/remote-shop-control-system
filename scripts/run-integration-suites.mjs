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
import { INTEGRATION_SUITES } from './integration-suites.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

function main(argv) {
  if (argv.includes('--list')) {
    for (const suite of INTEGRATION_SUITES) console.log(suite);
    return 0;
  }
  const env = {
    ...process.env,
    DEV_OWNER_PASSWORD: process.env.DEV_OWNER_PASSWORD || randomBytes(18).toString('hex'),
    DEV_WORKER_PASSWORD: process.env.DEV_WORKER_PASSWORD || randomBytes(18).toString('hex'),
  };
  const results = [];
  for (const suite of INTEGRATION_SUITES) {
    console.log(
      `\n=== integration suite ${results.length + 1}/${INTEGRATION_SUITES.length}: ${suite}`,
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
      console.error(`Passed before failure: ${results.length - 1}/${INTEGRATION_SUITES.length}`);
      return run.status || 1;
    }
  }
  console.log('\nIntegration suite summary');
  for (const { suite, seconds } of results) console.log(`  ok  ${suite} (${seconds}s)`);
  console.log(`All ${results.length} dedicated integration suites passed.`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
