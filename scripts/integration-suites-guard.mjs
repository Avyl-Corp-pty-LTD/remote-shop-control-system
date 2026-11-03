// Prevents a dedicated integration suite from silently falling out of the canonical aggregate.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  DATABASE_REBUILDING_SUITE,
  INTEGRATION_SUITES,
  INTEGRATION_SUITE_MANIFEST,
} from './integration-suites.mjs';
import { APPROVED_DISPOSABLE } from './disposable-supabase-identity.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PREFIX = 'supabase:test:';

// Plain unit-style node tests that `pnpm test` runs directly; they are not database suites.
const UNIT_NODE_TESTS = new Set([
  'scripts/local-supabase-env.test.mjs',
  'scripts/internal-disposable-target.test.mjs',
  'scripts/working-supabase-target.test.mjs',
  'scripts/database-types-guard.test.mjs',
  'scripts/sprint-11-6-data-matrix-guard.test.mjs',
  'scripts/cash-api-poison-fixture.test.mjs',
  'scripts/summarize-pgtap-suite.test.mjs',
  'scripts/refund-contract-drift.test.mjs',
  'scripts/attention-taxonomy-drift.test.mjs',
  'scripts/activity-taxonomy-drift.test.mjs',
  'scripts/integration-suites-guard.test.mjs',
]);

// These stateful proofs have explicit, separately invoked Sprint runners. They
// are intentionally not repeated by the broad disposable integration aggregate.
const ALTERNATE_TEST_RUNNERS = new Map([
  ['scripts/sprint-13-3-conservation-manifest.test.mjs', 'test:conservation'],
  ['scripts/owner-expense-close-concurrency.test.mjs', 'test:sprint-3b-expense-close-concurrency'],
  ['scripts/off-session-expense-concurrency.test.mjs', 'test:sprint-3c-off-session-expense-concurrency'],
  ['scripts/owner-expense-correction-concurrency.test.mjs', 'test:sprint-3d-expense-correction-concurrency'],
]);

function listFiles(directory, predicate) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist') return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return listFiles(path, predicate);
    return predicate(entry.name) ? [path] : [];
  });
}

function commandGraph(command, repositoryRoot = root) {
  const scripts = new Set();
  const inspect = (source) => {
    for (const match of source.matchAll(/scripts\/[A-Za-z0-9_./-]+\.mjs/gu)) {
      const relative = match[0];
      const absolute = resolve(repositoryRoot, relative);
      if (!scripts.has(relative) && readFileExists(absolute)) {
        scripts.add(relative);
        inspect(readFileSync(absolute, 'utf8'));
      }
    }
  };
  inspect(command);
  const executables = new Set();
  for (const file of scripts) {
    const source = readFileSync(resolve(repositoryRoot, file), 'utf8');
    for (const match of source.matchAll(
      /(?:execFileSync|spawnSync|spawn|execSync)\s*\(\s*['"]([^'"]+)['"]/gu,
    ))
      executables.add(match[1]);
    if (/execFileSync\(\s*['"]supabase['"]/u.test(source))
      return {
        scripts: [...scripts].sort(),
        executables: [...executables].sort(),
        unscopedSupabaseCli: file,
      };
  }
  for (const part of command.split(/&&/u)) {
    const executable = part.trim().match(/^(?:[A-Z0-9_]+=\S+\s+)*([A-Za-z0-9._-]+)/u)?.[1];
    if (executable) executables.add(executable);
  }
  return {
    scripts: [...scripts].sort(),
    executables: [...executables].sort(),
    unscopedSupabaseCli: null,
  };
}

function readFileExists(path) {
  try {
    readFileSync(path);
    return true;
  } catch {
    return false;
  }
}

export function validateIntegrationSuites({
  packageScripts,
  suites = INTEGRATION_SUITES,
  suiteManifest = INTEGRATION_SUITE_MANIFEST,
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
  for (const name of suites) {
    const entry = suiteManifest[name];
    if (!entry?.command)
      errors.push(`Aggregate suite ${name} has no child-runner manifest command.`);
    if (entry?.guardContract !== 'live-disposable-identity' || entry?.mutates !== true)
      errors.push(`Aggregate suite ${name} lacks the required live disposable-target contract.`);
    if (typeof entry?.rebuildsDatabase !== 'boolean')
      errors.push(`Aggregate suite ${name} must declare whether it rebuilds the database.`);
    if (!entry?.connectionSource?.includes('local-supabase-env.mjs'))
      errors.push(`Aggregate suite ${name} does not declare its guarded connection source.`);
    if (
      entry?.target?.projectId !== APPROVED_DISPOSABLE.projectId ||
      entry?.target?.workdir !== APPROVED_DISPOSABLE.workdir ||
      entry?.target?.apiUrl !== APPROVED_DISPOSABLE.apiUrl ||
      !entry?.target?.dbUrl?.endsWith(
        `:${APPROVED_DISPOSABLE.dbPort}/${APPROVED_DISPOSABLE.database}`,
      )
    )
      errors.push(
        `Aggregate suite ${name} does not pin the approved project, workdir, API and database target.`,
      );
    if (entry?.command) {
      const graph = commandGraph(entry.command);
      if (JSON.stringify(graph.scripts) !== JSON.stringify(entry.transitiveScripts))
        errors.push(`Aggregate suite ${name} child-script inventory is stale or incomplete.`);
      if (JSON.stringify(graph.executables) !== JSON.stringify(entry.externalExecutables))
        errors.push(`Aggregate suite ${name} external-command inventory is stale or incomplete.`);
      if (graph.unscopedSupabaseCli)
        errors.push(
          `Aggregate suite ${name} invokes unscoped Supabase CLI from ${graph.unscopedSupabaseCli}.`,
        );
      const rebuildsDatabase = graph.scripts.some((file) => {
        const source = readFileSync(resolve(root, file), 'utf8').replace(/^\s*\/\/.*$/gmu, '');
        return /['"]db['"]\s*,\s*['"]reset['"]/u.test(source) || /\bdb reset\b/u.test(source);
      });
      if (rebuildsDatabase !== entry?.rebuildsDatabase)
        errors.push(`Aggregate suite ${name} has an inaccurate database-rebuild declaration.`);
    }
    const expectedRunner = `node scripts/with-disposable-supabase.mjs node scripts/run-integration-suite.mjs ${name}`;
    if (packageScripts[`${PREFIX}${name}`] !== expectedRunner)
      errors.push(`package.json ${PREFIX}${name} does not enter through its guarded child runner.`);
    if (/\bsupabase\s+(?:status|start|stop|db\s+reset)\b/u.test(entry?.command ?? ''))
      errors.push(`Aggregate suite ${name} contains an unscoped Supabase lifecycle command.`);
  }
  if (suites.at(-1) !== DATABASE_REBUILDING_SUITE)
    errors.push(`${DATABASE_REBUILDING_SUITE} rebuilds the database and must run last.`);
  const firstRebuild = suites.findIndex((name) => suiteManifest[name]?.rebuildsDatabase === true);
  if (
    firstRebuild >= 0 &&
    suites.slice(firstRebuild).some((name) => suiteManifest[name]?.rebuildsDatabase !== true)
  )
    errors.push('All database-rebuilding suites must be a contiguous suffix of the aggregate.');

  const wired = Object.values(suiteManifest)
    .map(({ command = '' }) => command)
    .join('\n');
  for (const file of scriptFiles) {
    if (UNIT_NODE_TESTS.has(file)) {
      if (!packageScripts.test?.includes(file))
        errors.push(`${file} is not run by the package test command.`);
      continue;
    }
    const alternateRunner = ALTERNATE_TEST_RUNNERS.get(file);
    if (alternateRunner) {
      if (!packageScripts[alternateRunner]?.includes(file))
        errors.push(`${file} is not run by its declared alternate runner ${alternateRunner}.`);
      if (wired.includes(file))
        errors.push(`${file} is duplicated in both the integration aggregate and an alternate runner.`);
      continue;
    }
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
  const errors = validateIntegrationSuites({ packageScripts, scriptFiles, gatedVitestFiles });
  const lifecycle = packageScripts['supabase:start'];
  if (lifecycle !== 'node scripts/disposable-supabase-lifecycle.mjs start')
    errors.push('supabase:start must use the pinned disposable lifecycle guard.');
  if (packageScripts['supabase:stop'] !== 'node scripts/disposable-supabase-lifecycle.mjs stop')
    errors.push('supabase:stop must use the pinned disposable lifecycle guard.');
  if (
    packageScripts['supabase:reset'] !==
    'node scripts/with-disposable-supabase.mjs node scripts/reset-disposable-supabase.mjs'
  )
    errors.push('supabase:reset must verify the pinned disposable identity before resetting.');
  return errors;
}
