// Prevents a dedicated integration suite from silently falling out of the canonical aggregate.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATABASE_REBUILDING_SUITE, INTEGRATION_SUITES } from './integration-suites.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PREFIX = 'supabase:test:';

// Plain unit-style node tests that `pnpm test` runs directly; they are not database suites.
const UNIT_NODE_TESTS = new Set([
  'scripts/local-supabase-env.test.mjs',
  'scripts/database-types-guard.test.mjs',
  'scripts/sprint-11-6-data-matrix-guard.test.mjs',
  'scripts/integration-suites-guard.test.mjs',
]);

function listFiles(directory, predicate) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist') return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return listFiles(path, predicate);
    return predicate(entry.name) ? [path] : [];
  });
}

export function validateIntegrationSuites({
  packageScripts,
  suites = INTEGRATION_SUITES,
  scriptFiles,
  gatedVitestFiles,
}) {
  const errors = [];
  const declared = Object.keys(packageScripts)
    .filter((name) => name.startsWith(PREFIX))
    .map((name) => name.slice(PREFIX.length));
  const listed = new Set(suites);
  if (listed.size !== suites.length) errors.push('The aggregate lists a suite more than once.');
  for (const name of declared)
    if (!listed.has(name)) errors.push(`package.json ${PREFIX}${name} is not in the aggregate.`);
  for (const name of suites)
    if (!declared.includes(name))
      errors.push(`Aggregate suite ${name} has no ${PREFIX}${name} package script.`);
  if (suites.at(-1) !== DATABASE_REBUILDING_SUITE)
    errors.push(`${DATABASE_REBUILDING_SUITE} rebuilds the database and must run last.`);

  const wired = Object.entries(packageScripts)
    .filter(([name]) => name.startsWith(PREFIX))
    .map(([, command]) => command)
    .join('\n');
  for (const file of scriptFiles) {
    if (UNIT_NODE_TESTS.has(file)) continue;
    if (!wired.includes(file))
      errors.push(`${file} is not run by any ${PREFIX}* script, so CI would never execute it.`);
  }
  for (const file of gatedVitestFiles) {
    if (!wired.includes(file))
      errors.push(`${file} is env-gated and not run by any ${PREFIX}* script.`);
  }
  return errors;
}

export function validateRepositoryIntegrationSuites(repositoryRoot = root) {
  const packageScripts = JSON.parse(
    readFileSync(join(repositoryRoot, 'package.json'), 'utf8'),
  ).scripts;
  const scriptFiles = readdirSync(join(repositoryRoot, 'scripts'))
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => `scripts/${name}`);
  const gatedVitestFiles = listFiles(join(repositoryRoot, 'apps'), (name) =>
    name.endsWith('.integration.test.ts'),
  )
    .filter((path) => readFileSync(path, 'utf8').includes('RUN_LOCAL_SUPABASE_INTEGRATION'))
    .map((path) => path.slice(repositoryRoot.length).replace(/^\//u, ''));
  return validateIntegrationSuites({ packageScripts, scriptFiles, gatedVitestFiles });
}
