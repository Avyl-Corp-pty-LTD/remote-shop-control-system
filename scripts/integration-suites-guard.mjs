// Prevents a dedicated integration suite from silently falling out of the canonical aggregate.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import * as ts from 'typescript';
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
  'scripts/supabase-api-keys.test.mjs',
  'scripts/local-supabase-env.test.mjs',
  'scripts/internal-disposable-target.test.mjs',
  'scripts/internal-disposable-migration-stage.test.mjs',
  'scripts/internal-disposable-provisioning-contract.test.mjs',
  'scripts/internal-disposable-docker-proxy.test.mjs',
  'scripts/internal-disposable-docker-cli.test.mjs',
  'scripts/provision-internal-disposable.test.mjs',
  'scripts/internal-disposable-process.test.mjs',
  'scripts/edge-function-origin.test.mjs',
  'scripts/cloudflare-pages-config.test.mjs',
  'scripts/migration-chain.test.mjs',
  'scripts/working-supabase-target.test.mjs',
  'scripts/database-types-guard.test.mjs',
  'scripts/sprint-11-6-data-matrix-guard.test.mjs',
  'scripts/cash-api-poison-fixture.test.mjs',
  'scripts/summarize-pgtap-suite.test.mjs',
  'scripts/luna-stock-simplification-migration.test.mjs',
  'scripts/refund-contract-drift.test.mjs',
  'scripts/attention-taxonomy-drift.test.mjs',
  'scripts/activity-taxonomy-drift.test.mjs',
  'scripts/integration-suites-guard.test.mjs',
  'scripts/sprint4-test-target-identity.test.mjs',
  'scripts/off-session-expense-runner-contract.test.mjs',
  // Pure logic tests for the LUNA dev loopback and Sprint 3F/4/4B/4E rehearsal tooling. They
  // inject their I/O and need no database, so `pnpm test` runs them on every CI push.
  'scripts/luna-dev-loopback.test.mjs',
  'scripts/sprint3f-ck19-precondition.test.mjs',
  'scripts/sprint4-financial-performance-source.test.mjs',
  'scripts/sprint4b-approval-signature.test.mjs',
  'scripts/sprint4b-c4-role-graph-observer.test.mjs',
  'scripts/sprint4b-capability-assertion-regression.test.mjs',
  'scripts/sprint4b-existing-target-adjudication.test.mjs',
  'scripts/sprint4b-local-disposable-test.test.mjs',
  'scripts/sprint4b-local-rehearsal-approval.test.mjs',
  'scripts/sprint4b-verification.test.mjs',
  'scripts/start-s4e-loopback.test.mjs',
]);

// These stateful proofs have explicit, separately invoked Sprint runners. The
// 3B and 3D fingerprints are incomplete and remain restricted legacy gates;
// neither is approved for the Sprint 4 shared-cluster clone.
const ALTERNATE_TEST_RUNNERS = new Map([
  [
    'scripts/sprint5-local-rollback-reader.test.mjs',
    {
      packageScript: 'test:sprint5-rollback-reader',
      mutates: false,
      contract: 'rollback-only-local-disposable',
    },
  ],
  [
    'scripts/sprint-13-3-conservation-manifest.test.mjs',
    {
      packageScript: 'test:conservation',
      mutates: false,
      contract: 'read-only-wrapper',
    },
  ],
  [
    'scripts/owner-expense-close-concurrency.test.mjs',
    {
      packageScript: 'test:sprint-3b-expense-close-concurrency',
      mutates: true,
      contract: 'restricted-legacy-3b',
    },
  ],
  [
    'scripts/off-session-expense-concurrency.test.mjs',
    {
      packageScript: 'test:sprint-3c-off-session-expense-concurrency',
      mutates: true,
      contract: 'sprint4-session-bound',
    },
  ],
  [
    'scripts/owner-expense-correction-concurrency.test.mjs',
    {
      packageScript: 'test:sprint-3d-expense-correction-concurrency',
      mutates: true,
      contract: 'restricted-legacy-3d',
    },
  ],
  // Sprint 4E Owner financial-position API proof. It writes test shops, memberships and sales,
  // so it runs only through the disposable wrapper, must bind and use the live-verified target
  // from requireDisposableE2ETarget, and is pinned to its reviewed source: any edit fails this
  // guard until the runner is re-reviewed and reviewedSha256 is updated. It is a separately
  // invoked gate, not part of the CI aggregate.
  [
    'scripts/owner-financial-position-api.test.mjs',
    {
      packageScript: 'test:sprint-4e-financial-position-api',
      mutates: true,
      contract: 'e2e-disposable-target',
      reviewedSha256: '717a8434b5e845a0bc3d2f6fc9e9eb96dd2d05dcfa76b4cd20a9f31c0ffd4321',
    },
  ],
]);
const E2E_DISPOSABLE_TARGET_MODULE = '../tests/e2e/support/disposable-target.ts';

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

function usesSprint4IdentityModule(source) {
  const ast = ts.createSourceFile(
    'runner.mjs',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const imports = ast.statements.filter(ts.isImportDeclaration);
  const identityImport = imports.find(
    (declaration) =>
      ts.isStringLiteral(declaration.moduleSpecifier) &&
      declaration.moduleSpecifier.text === './sprint4-test-target-identity.mjs',
  );
  const importedNames = new Set(
    identityImport &&
      ts.isImportDeclaration(identityImport) &&
      identityImport.importClause?.namedBindings &&
      ts.isNamedImports(identityImport.importClause.namedBindings)
      ? identityImport.importClause.namedBindings.elements.map((element) => element.name.text)
      : [],
  );
  const guardedFunctions = new Map();
  const calls = new Set();
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression))
      calls.add(node.expression.text);
    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      ['executePsqlBatch', 'interpretPsqlOutcome'].includes(node.name.text)
    ) {
      const expectedCall =
        node.name.text === 'executePsqlBatch' ? 'guardSprint4Sql' : 'parseOperationResponse';
      let callsExpected = false;
      const inspect = (child) => {
        if (
          ts.isCallExpression(child) &&
          ts.isIdentifier(child.expression) &&
          child.expression.text === expectedCall
        )
          callsExpected = true;
        ts.forEachChild(child, inspect);
      };
      if (node.body) inspect(node.body);
      guardedFunctions.set(node.name.text, callsExpected);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return (
    importedNames.has('guardSprint4Sql') &&
    importedNames.has('requireSprint4TargetInContainer') &&
    importedNames.has('buildOffSessionConcurrencyBatch') &&
    guardedFunctions.get('executePsqlBatch') === true &&
    guardedFunctions.get('interpretPsqlOutcome') === true &&
    calls.has('buildOffSessionConcurrencyBatch') &&
    calls.has('requireSprint4TargetInContainer') &&
    calls.has('runConcurrentOperations') &&
    calls.has('executePsqlBatch')
  );
}

/**
 * The runner imports the shared, live-verified disposable E2E target resolver, binds its result
 * to one top-level constant, and uses that constant. A bare, unused or dead-code call fails.
 */
function usesE2EDisposableTarget(source) {
  const ast = ts.createSourceFile(
    'runner.mjs',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const imported = ast.statements
    .filter(ts.isImportDeclaration)
    .some(
      (declaration) =>
        ts.isStringLiteral(declaration.moduleSpecifier) &&
        declaration.moduleSpecifier.text === E2E_DISPOSABLE_TARGET_MODULE &&
        declaration.importClause?.namedBindings &&
        ts.isNamedImports(declaration.importClause.namedBindings) &&
        declaration.importClause.namedBindings.elements.some(
          (element) => element.name.text === 'requireDisposableE2ETarget' && !element.propertyName,
        ),
    );
  const isResolverCall = (node) =>
    node &&
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'requireDisposableE2ETarget' &&
    node.arguments.length === 0;
  const bindings = ast.statements
    .filter(ts.isVariableStatement)
    .filter((statement) => statement.declarationList.flags & ts.NodeFlags.Const)
    .flatMap((statement) => statement.declarationList.declarations)
    .filter(
      (declaration) => ts.isIdentifier(declaration.name) && isResolverCall(declaration.initializer),
    );
  let resolverCalls = 0;
  const references = new Map();
  const visit = (node) => {
    // Count every call of the resolver, with or without arguments: exactly one, the binding.
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'requireDisposableE2ETarget'
    )
      resolverCalls += 1;
    if (ts.isIdentifier(node)) references.set(node.text, (references.get(node.text) ?? 0) + 1);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  if (!imported || bindings.length !== 1 || resolverCalls !== 1) return false;
  // The declaration itself is one reference; the target must also be read at least once.
  return (references.get(bindings[0].name.text) ?? 0) >= 2;
}

export function validateIntegrationSuites({
  packageScripts,
  suites = INTEGRATION_SUITES,
  suiteManifest = INTEGRATION_SUITE_MANIFEST,
  scriptFiles,
  gatedVitestFiles,
  alternateTestRunners = ALTERNATE_TEST_RUNNERS,
  sourceFiles = new Map(),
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
    const alternateRunner = alternateTestRunners.get(file);
    if (alternateRunner) {
      const command = packageScripts[alternateRunner.packageScript] ?? '';
      if (!command.includes(file))
        errors.push(
          `${file} is not run by its declared alternate runner ${alternateRunner.packageScript}.`,
        );
      const source =
        sourceFiles.get(file) ??
        (readFileExists(resolve(root, file)) ? readFileSync(resolve(root, file), 'utf8') : '');
      const mutates = alternateRunner.mutates !== false;
      if (mutates && !source)
        errors.push(`${file} is an unknown mutating runner without inspectable registered code.`);
      if (mutates && alternateRunner.contract === 'sprint4-session-bound') {
        if (!usesSprint4IdentityModule(source) || !command.includes(file))
          errors.push(
            `${file} does not use the real Sprint 4 identity module for every SQL helper.`,
          );
      } else if (mutates && alternateRunner.contract === 'restricted-legacy-3b') {
        if (command !== 'node scripts/owner-expense-close-concurrency.test.mjs')
          errors.push(`${file} restricted legacy entry command changed and requires review.`);
      } else if (mutates && alternateRunner.contract === 'restricted-legacy-3d') {
        if (
          !command.startsWith(
            'node scripts/with-disposable-supabase.mjs node scripts/owner-expense-correction-concurrency.test.mjs',
          )
        )
          errors.push(`${file} restricted legacy entry command changed and requires review.`);
      } else if (mutates && alternateRunner.contract === 'e2e-disposable-target') {
        if (command !== `node scripts/with-disposable-supabase.mjs node ${file}`)
          errors.push(`${file} must enter only through the disposable Supabase wrapper.`);
        if (!usesE2EDisposableTarget(source))
          errors.push(`${file} does not resolve its target with requireDisposableE2ETarget.`);
        if (createHash('sha256').update(source).digest('hex') !== alternateRunner.reviewedSha256)
          errors.push(
            `${file} changed since its reviewed digest; re-review it and update reviewedSha256.`,
          );
      } else if (
        mutates &&
        alternateRunner.contract !== 'restricted-legacy-3b' &&
        alternateRunner.contract !== 'restricted-legacy-3d'
      ) {
        errors.push(
          `${file} mutates database state without a trusted registered identity contract.`,
        );
      }
      if (wired.includes(file))
        errors.push(
          `${file} is duplicated in both the integration aggregate and an alternate runner.`,
        );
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
