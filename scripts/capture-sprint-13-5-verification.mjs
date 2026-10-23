import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = process.cwd();
const logDir = path.join(root, 'docs/evidence/sprint-13-5-implementation/logs');
mkdirSync(logDir, { recursive: true });
try {
  unlinkSync(path.join(logDir, 'continuation-runner-failure.txt'));
} catch {
  // The failure marker is absent on a first run; nothing to clear.
}
const disposableSystemId = '7699717563723075621';
const commands = [
  ['attention-taxonomy', ['node', 'scripts/attention-taxonomy-drift.test.mjs'], false],
  ['activity-taxonomy', ['node', 'scripts/activity-taxonomy-drift.test.mjs'], false],
  [
    'contracts-and-attention-ui',
    [
      'pnpm',
      'exec',
      'vitest',
      'run',
      'apps/web/src/routes/owner/OwnerAttentionResolution.test.tsx',
      'packages/sync-contracts/src/owner-reports.test.ts',
    ],
    false,
  ],
  ['owner-typecheck', ['pnpm', 'exec', 'tsc', '--noEmit', '-p', 'apps/web/tsconfig.json'], false],
  [
    'owner-eslint',
    [
      'pnpm',
      'exec',
      'eslint',
      'apps/web/src/routes/owner/OwnerPages.tsx',
      'packages/sync-contracts/src/owner-reports.ts',
    ],
    false,
  ],
  [
    'report-api-authority-r1-r2-r3-r4-r5-r6',
    [
      'node',
      'scripts/with-disposable-supabase.mjs',
      'node',
      'scripts/sprint-13-5-sales-report-api.test.mjs',
    ],
    true,
  ],
  [
    'refund-lifecycle-r1-r7-activity',
    [
      'node',
      'scripts/with-disposable-supabase.mjs',
      'node',
      'scripts/refund-lifecycle-api.test.mjs',
    ],
    true,
  ],
  [
    'real-backend-browser',
    [
      'node',
      'scripts/with-disposable-supabase.mjs',
      'pnpm',
      'exec',
      'playwright',
      'test',
      'tests/e2e/sprint-13-5-live-owner.spec.ts',
      '--project=desktop-chromium',
      '--timeout=60000',
    ],
    true,
  ],
];

const results = [];
for (const [name, argv, guarded] of commands) {
  const startedAtUTC = new Date().toISOString();
  const child = spawnSync(argv[0], argv.slice(1), {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      ...(guarded ? { RCSS_TEST_DB_SYSTEM_IDENTIFIER: disposableSystemId } : {}),
    },
    maxBuffer: 64 * 1024 * 1024,
  });
  const completedAtUTC = new Date().toISOString();
  const stdout = child.stdout ?? '';
  const stderr = child.stderr ?? '';
  writeFileSync(path.join(logDir, `${name}.stdout.log`), stdout);
  writeFileSync(path.join(logDir, `${name}.stderr.log`), stderr);
  results.push({
    name,
    command: `${guarded ? `RCSS_TEST_DB_SYSTEM_IDENTIFIER=${disposableSystemId} ` : ''}${argv.join(' ')}`,
    startedAtUTC,
    completedAtUTC,
    exitStatus: child.status ?? 1,
    signal: child.signal,
    stdoutPath: `docs/evidence/sprint-13-5-implementation/logs/${name}.stdout.log`,
    stdoutSha256: createHash('sha256').update(stdout).digest('hex'),
    stderrPath: `docs/evidence/sprint-13-5-implementation/logs/${name}.stderr.log`,
    stderrSha256: createHash('sha256').update(stderr).digest('hex'),
    database: guarded
      ? {
          projectId: 'rcss-sprint133-replay-20261021',
          workdir: '/tmp/rcss-sprint133-replay-20261021-2',
          api: 'http://127.0.0.1:54441',
          postgres: '127.0.0.1:54442/postgres',
          systemIdentifier: disposableSystemId,
        }
      : null,
  });
  writeFileSync(path.join(logDir, `${name}.exit.txt`), `${child.status ?? 1}\n`);
  if ((child.status ?? 1) !== 0) {
    writeFileSync(
      path.join(logDir, 'continuation-runner-failure.txt'),
      `${name} failed with exit ${child.status ?? 1} at ${completedAtUTC}.\n`,
    );
    process.stdout.write(`${name}: FAIL (${child.status ?? 1})\n${stderr}\n${stdout}\n`);
    break;
  }
  process.stdout.write(`${name}: PASS (${completedAtUTC})\n`);
}

const benchmarkPath = path.join(logDir, 'ed15-workload-benchmark.json');
const benchmark = JSON.parse(readFileSync(benchmarkPath, 'utf8'));
const sourcePaths = [
  'scripts/attention-taxonomy-drift.test.mjs',
  'scripts/activity-taxonomy-drift.test.mjs',
  'scripts/sprint-13-5-sales-report-api.test.mjs',
  'scripts/refund-lifecycle-api.test.mjs',
  'scripts/inventory-api.test.mjs',
  'scripts/sprint-13-5-ed15-benchmark.mjs',
  'scripts/capture-sprint-13-5-verification.mjs',
  'tests/e2e/sprint-13-5-live-owner.spec.ts',
  'apps/web/src/routes/owner/OwnerPages.tsx',
  'apps/web/src/routes/owner/OwnerAttentionResolution.test.tsx',
  'packages/sync-contracts/src/owner-reports.ts',
  'packages/sync-contracts/src/owner-reports.test.ts',
  'supabase/migrations/20261103280000_sprint_13_5_sales_product_performance.sql',
  'supabase/migrations/20261103290000_sprint_13_5_possible_effect_exposure.sql',
  'supabase/migrations/20261103300000_sprint_13_5_cash_stock_variance_trend.sql',
  'supabase/migrations/20261103330000_sprint_13_5_stock_report_source_integrity.sql',
  'supabase/migrations/20261103340000_sprint_13_5_credit_report_fail_visible_integrity.sql',
  'supabase/migrations/20261103350000_sprint_13_5_activity_source_page_indexes.sql',
  'supabase/migrations/20261103360000_sprint_13_5_report_assumptions_metadata.sql',
  'supabase/migrations/20261103370000_sprint_13_5_report_assumptions_all_states.sql',
  'docs/decisions/SPRINT_13_5_ACTIVITY_TAXONOMY.md',
  'docs/decisions/SPRINT_13_5_ATTENTION_TAXONOMY.md',
];
const sourceHashes = Object.fromEntries(
  sourcePaths.map((relativePath) => [
    relativePath,
    createHash('sha256')
      .update(readFileSync(path.join(root, relativePath)))
      .digest('hex'),
  ]),
);
const evidence = {
  generatedAtUTC: new Date().toISOString(),
  gitHead: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim(),
  protectedManifestSha256: createHash('sha256')
    .update(
      readFileSync(
        path.join(root, 'docs/evidence/sprint-13-5-design/ED16_PROTECTED_BASELINE_MANIFEST.json'),
      ),
    )
    .digest('hex'),
  sourceHashes,
  disposable: {
    projectId: 'rcss-sprint133-replay-20261021',
    workdir: '/tmp/rcss-sprint133-replay-20261021-2',
    api: 'http://127.0.0.1:54441',
    postgres: '127.0.0.1:54442/postgres',
    systemIdentifier: disposableSystemId,
  },
  benchmark: {
    executedAtUTC: benchmark.executedAtUTC,
    sourceMigrationHashes: benchmark.source.migrationHashes,
    workload: benchmark.workload,
    queryResults: benchmark.queryResults,
    allMeasuredRunsPassed: benchmark.allMeasuredRunsPassed,
  },
  commands: results,
};
writeFileSync(
  path.join(logDir, 'continuation-verification.json'),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
if (results.some((result) => result.exitStatus !== 0)) process.exitCode = 1;
