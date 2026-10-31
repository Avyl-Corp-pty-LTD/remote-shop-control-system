import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASELINE_COMMIT = '1f9553579240388d1f13cdcfab073700242c6e83';
const BASELINE_VERSION = '20261105030000';
const SPRINT_2_MIGRATION = 'supabase/migrations/20261106010000_phase_2_sprint_2_profitability.sql';
// This database-only profile is pinned to the independently verified isolated
// Supabase PostgreSQL target for Sprint 2. It intentionally does not authorize
// arbitrary caller-selected projects, endpoints, identities, or containers.
const APPROVED_DISPOSABLE = Object.freeze({
  projectId: 'luna-s2-baseline-db-20261031',
  workdir: '/tmp/luna-s2-baseline-db-20261031',
  dbHost: '127.0.0.1',
  dbPort: '58632',
  database: 'luna_s2_pre2_baseline_20261031',
  systemIdentifier: '7702716698122952755',
  marker: 'RCSS-DISPOSABLE:luna-s2-baseline-db-20261031:7702716698122952755',
  dbContainer: 'supabase_db_luna-s2-baseline-db-20261031',
  dbVolume: 'supabase_db_luna-s2-baseline-db-20261031',
});
const action = process.argv[2];

function fail(message) {
  throw new Error(message);
}

function targetFromEnvironment() {
  const dbUrl = process.env.RCSS_TEST_DB_URL;
  const systemIdentifier = process.env.RCSS_TEST_DB_SYSTEM_IDENTIFIER;
  const disposableMarker = process.env.RCSS_TEST_DISPOSABLE_MARKER;
  const projectId = process.env.RCSS_TEST_PROJECT_ID;
  if (!dbUrl || !systemIdentifier || !disposableMarker || !projectId)
    fail(
      'Provide the explicit approved disposable project, DB URL, system identifier, and marker.',
    );
  if (
    projectId !== APPROVED_DISPOSABLE.projectId ||
    systemIdentifier !== APPROVED_DISPOSABLE.systemIdentifier ||
    disposableMarker !== APPROVED_DISPOSABLE.marker
  )
    fail('Refusing target: identity does not match the approved local disposable database.');

  const parsed = new URL(dbUrl);
  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    parsed.hostname !== APPROVED_DISPOSABLE.dbHost ||
    parsed.port !== APPROVED_DISPOSABLE.dbPort ||
    parsed.pathname !== `/${APPROVED_DISPOSABLE.database}` ||
    parsed.username !== 'postgres' ||
    parsed.search ||
    parsed.hash
  )
    fail('Refusing target: database URL does not match the approved isolated Sprint 2 database.');

  const config = readFileSync(resolve(APPROVED_DISPOSABLE.workdir, 'supabase/config.toml'), 'utf8');
  const projectMatch = config.match(/^project_id\s*=\s*"([^"]+)"/mu);
  if (
    resolve(APPROVED_DISPOSABLE.workdir) !== APPROVED_DISPOSABLE.workdir ||
    projectMatch?.[1] !== projectId
  )
    fail(
      'Refusing target: isolated Supabase workdir or project ID does not match the approved profile.',
    );

  const inspect = (format) =>
    execFileSync('docker', ['inspect', APPROVED_DISPOSABLE.dbContainer, '--format', format], {
      encoding: 'utf8',
    }).trim();
  const labels = JSON.parse(inspect('{{json .Config.Labels}}'));
  const ports = JSON.parse(inspect('{{json .NetworkSettings.Ports}}'));
  const mounts = JSON.parse(inspect('{{json .Mounts}}'));
  const [state, health] = inspect('{{.State.Status}}|{{.State.Health.Status}}').split('|');
  const dbPublished = ports?.['5432/tcp']?.some(
    (entry) => entry.HostPort === APPROVED_DISPOSABLE.dbPort,
  );
  const targetVolume = mounts?.some(
    (mount) =>
      mount.Name === APPROVED_DISPOSABLE.dbVolume &&
      mount.Destination === '/var/lib/postgresql/data',
  );
  if (
    labels['com.supabase.cli.project'] !== projectId ||
    resolve(labels['com.supabase.cli.workdir'] ?? '/') !== APPROVED_DISPOSABLE.workdir ||
    !dbPublished ||
    !targetVolume ||
    state !== 'running' ||
    health !== 'healthy'
  )
    fail(
      'Refusing target: isolated database container labels, volume, port, or health do not match.',
    );

  const live = execFileSync(
    'psql',
    [
      dbUrl,
      '-X',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      "select current_database() || '|' || (select system_identifier::text from pg_catalog.pg_control_system())",
    ],
    { cwd: ROOT, encoding: 'utf8' },
  ).trim();
  if (live !== `${APPROVED_DISPOSABLE.database}|${systemIdentifier}`)
    fail('Refusing target: live database name or PostgreSQL system identifier does not match.');

  const cliUrl = new URL(dbUrl);
  cliUrl.searchParams.set('sslmode', 'disable');
  return { dbUrl, cliUrl: cliUrl.toString() };
}

function sourceMigrations() {
  const files = readdirSync(resolve(ROOT, 'supabase/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const migrations = files.map((name) => {
    const match = name.match(/^(\d{14})_[a-zA-Z0-9_-]+\.sql$/u);
    if (!match) fail(`Invalid migration filename: ${name}`);
    return { version: match[1], path: `supabase/migrations/${name}` };
  });
  for (let i = 1; i < migrations.length; i += 1) {
    if (migrations[i - 1].version >= migrations[i].version)
      fail(`Migration ordering is not strictly increasing at ${migrations[i].path}.`);
  }
  const baseline = migrations.find((migration) => migration.version === BASELINE_VERSION);
  if (!baseline) fail(`Sprint 1D baseline migration ${BASELINE_VERSION} is missing.`);

  for (const migration of migrations.filter((entry) => entry.version <= BASELINE_VERSION)) {
    const current = readFileSync(resolve(ROOT, migration.path));
    const committed = execFileSync('git', ['show', `${BASELINE_COMMIT}:${migration.path}`], {
      cwd: ROOT,
    });
    if (
      createHash('sha256').update(current).digest('hex') !==
      createHash('sha256').update(committed).digest('hex')
    )
      fail(`Applied baseline migration source differs from ${BASELINE_COMMIT}: ${migration.path}`);
  }

  const changed = execFileSync('git', ['status', '--porcelain', '--', 'supabase/migrations'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  if (changed && changed.split(/\r?\n/u).some((entry) => !entry.endsWith(SPRINT_2_MIGRATION)))
    fail(
      'Refusing migration verification: only the single appended Sprint 2 migration may be uncommitted.',
    );
  return migrations;
}

function databaseState(dbUrl) {
  const sql = `
select jsonb_build_object(
  'database',current_database(),
  'systemIdentifier',(select system_identifier::text from pg_catalog.pg_control_system()),
  'serverVersion',current_setting('server_version_num'),
  'currentUser',current_user,
  'canCreateDatabase',has_database_privilege(current_user,current_database(),'CREATE'),
  'canCreatePublic',has_schema_privilege(current_user,'public','CREATE'),
  'canCreatePrivate',has_schema_privilege(current_user,'private','CREATE'),
  'canUseMigrationSchema',has_schema_privilege(current_user,'supabase_migrations','USAGE'),
  'canInsertMigrationLedger',has_table_privilege(current_user,'supabase_migrations.schema_migrations','INSERT'),
  'canReadMigrationLedger',has_table_privilege(current_user,'supabase_migrations.schema_migrations','SELECT'),
  'ledger',coalesce((select jsonb_agg(version order by version) from supabase_migrations.schema_migrations),'[]'::jsonb)
)::text`;
  const raw = execFileSync('psql', [dbUrl, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  return JSON.parse(raw);
}

function cliMigrationList(cliUrl) {
  const result = spawnSync(
    'pnpm',
    ['exec', 'supabase', '--workdir', ROOT, 'migration', 'list', '--db-url', cliUrl],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (result.status !== 0)
    fail(
      `Supabase CLI migration list failed: ${(result.stderr || result.stdout || '').slice(-1200)}`,
    );
  const line = `${result.stdout || ''}\n${result.stderr || ''}`
    .split(/\r?\n/u)
    .find((entry) => entry.startsWith('{"migrations":'));
  if (!line) fail('Supabase CLI migration list returned no machine-readable migration ledger.');
  return JSON.parse(line).migrations;
}

function verify(target, migrations) {
  const state = databaseState(target.dbUrl);
  if (
    state.database !== APPROVED_DISPOSABLE.database ||
    state.systemIdentifier !== APPROVED_DISPOSABLE.systemIdentifier ||
    Number(state.serverVersion) < 170000 ||
    Number(state.serverVersion) >= 180000
  )
    fail('Refusing target: live PostgreSQL identity/version does not match the approved database.');
  if (
    state.currentUser !== 'postgres' ||
    !state.canCreateDatabase ||
    !state.canCreatePublic ||
    !state.canCreatePrivate ||
    !state.canUseMigrationSchema ||
    !state.canInsertMigrationLedger ||
    !state.canReadMigrationLedger
  )
    fail('Refusing target: expected disposable migration connection privileges are unavailable.');

  const source = migrations.map((migration) => migration.version);
  const ledger = state.ledger;
  if (!Array.isArray(ledger) || ledger.length < source.filter((v) => v <= BASELINE_VERSION).length)
    fail('Refusing target: migration ledger is older than the verified Sprint 1D baseline.');
  if (!ledger.includes(BASELINE_VERSION))
    fail('Refusing target: the Sprint 1D baseline migration is absent from the database ledger.');
  if (ledger.some((version, index) => version !== source[index]))
    fail('Refusing target: applied migration ledger is not an ordered source prefix.');

  const listed = cliMigrationList(target.cliUrl);
  const cliLocal = listed.map((entry) => entry.local).filter(Boolean);
  const cliRemote = listed.map((entry) => entry.remote).filter(Boolean);
  if (JSON.stringify(cliLocal) !== JSON.stringify(source))
    fail('Supabase CLI local migration ordering differs from the verified source files.');
  if (JSON.stringify(cliRemote) !== JSON.stringify(ledger))
    fail('Supabase CLI migration ledger differs from the live database ledger.');

  return { state, source, pending: source.length - ledger.length };
}

function runSqlSuites(target, migrations, suiteNumbers) {
  if (!suiteNumbers.length) fail('Choose one or more SQL suite numbers to run.');
  if (new Set(suiteNumbers).size !== suiteNumbers.length) fail('SQL suite numbers must be unique.');

  const paths = suiteNumbers.map((suite) => {
    if (!/^\d{3}$/u.test(suite)) fail(`Invalid SQL suite number: ${suite}`);
    const matches = readdirSync(resolve(ROOT, 'supabase/tests')).filter(
      (name) => name.startsWith(`${suite}_`) && name.endsWith('.test.sql'),
    );
    if (matches.length !== 1)
      fail(`Expected one SQL test file for suite ${suite}, found ${matches.length}.`);
    const path = `supabase/tests/${matches[0]}`;
    const source = readFileSync(resolve(ROOT, path), 'utf8');
    if (!/^begin\s*;/iu.test(source.trimStart()) || !/rollback\s*;$/iu.test(source.trimEnd()))
      fail(`Refusing SQL suite ${suite}: it is not transaction-wrapped with a final rollback.`);
    return path;
  });

  const health = execFileSync(
    'docker',
    [
      'inspect',
      APPROVED_DISPOSABLE.dbContainer,
      '--format',
      '{{.State.Status}}|{{.State.Health.Status}}',
    ],
    { encoding: 'utf8' },
  ).trim();
  if (health !== 'running|healthy')
    fail(`Refusing SQL test writes to an unhealthy disposable database (${health}).`);

  const run = spawnSync(
    'pnpm',
    ['exec', 'supabase', '--workdir', ROOT, 'test', 'db', '--db-url', target.cliUrl, ...paths],
    { cwd: ROOT, stdio: 'inherit' },
  );
  if (run.error) throw run.error;
  const after = verify(target, migrations);
  console.log(
    `SQL test run finished with exit ${run.status ?? 'signal'}; disposable identity and ${after.state.ledger.length}-entry migration ledger still verify.`,
  );
  if (run.status !== 0) process.exitCode = run.status ?? 1;
}

function main() {
  if (!['verify', 'up', 'test'].includes(action))
    fail('Usage: node scripts/financial-baseline-migrations.mjs <verify|up|test> [suite ...]');
  const target = targetFromEnvironment();
  const migrations = sourceMigrations();
  const result = verify(target, migrations);
  console.log(
    `Verified disposable PostgreSQL 17 target ${result.state.database}|${result.state.systemIdentifier}; ` +
      `${result.state.ledger.length} ordered migrations match source through ${result.state.ledger.at(-1)}; ` +
      `${result.pending} pending.`,
  );
  if (action === 'verify') return;
  if (action === 'test') {
    runSqlSuites(target, migrations, process.argv.slice(3));
    return;
  }
  if (result.pending > 0) {
    const health = execFileSync(
      'docker',
      [
        'inspect',
        APPROVED_DISPOSABLE.dbContainer,
        '--format',
        '{{.State.Status}}|{{.State.Health.Status}}',
      ],
      { encoding: 'utf8' },
    ).trim();
    if (health !== 'running|healthy')
      fail(`Refusing migration writes to an unhealthy disposable database (${health}).`);
  }

  const applied = spawnSync(
    'pnpm',
    ['exec', 'supabase', '--workdir', ROOT, 'migration', 'up', '--db-url', target.cliUrl],
    { cwd: ROOT, stdio: 'inherit' },
  );
  if (applied.error) throw applied.error;
  if (applied.status !== 0) process.exitCode = applied.status ?? 1;
  const after = verify(target, migrations);
  if (after.pending !== 0) fail(`Migration CLI left ${after.pending} source migrations pending.`);
  if (result.pending === 0) {
    console.log(
      `Supabase CLI migration up completed with no pending SQL; ${after.state.ledger.length} ledger entries verified.`,
    );
  } else {
    console.log(
      `Supabase CLI applied the pending migration suffix; ${after.state.ledger.length} ledger entries verified.`,
    );
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
