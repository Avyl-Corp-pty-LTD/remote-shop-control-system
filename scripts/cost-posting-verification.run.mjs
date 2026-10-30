// Phase 2 / Sprint 1 / Batch 1B verification runner.
//
// Provisions a NEW, uniquely named Supabase CLI stack under /private/tmp/rcss-b1bp-verify/<run>,
// applies every repository migration through the CLI with the real auth and storage services,
// verifies the target's identity, runs the selected pgTAP suites and the concurrency proof, and
// always destroys the stack (containers and volumes) afterwards. Nothing is deleted row by row:
// immutable cost rows disappear only with the disposable stack, so every run starts clean.
//
// Usage: node scripts/cost-posting-verification.run.mjs [--keep] [--all-sql] [--suites=130,220,470]
//   [--baseline] [--provision-only]
//   [--skip-concurrency] applies and verifies only the selected SQL suites.
// --suites runs exactly the listed suite numbers instead of 470-473. --baseline provisions the
// schema WITHOUT the Batch 1B migration and runs HEAD's version of every suite that exists at HEAD
// (new Batch 1B suites are skipped), so the failure set of a full SQL run can be compared with and
// without Batch 1B. --provision-only starts the stack and runs nothing.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const allSql = process.argv.includes('--all-sql');
const baseline = process.argv.includes('--baseline');
const provisionOnly = process.argv.includes('--provision-only');
const skipConcurrency = process.argv.includes('--skip-concurrency');
const suites = process.argv
  .find((a) => a.startsWith('--suites='))
  ?.slice('--suites='.length)
  .split(',')
  .filter(Boolean);
const B1BP_MIGRATION = '20261103440000_phase_2_sprint_1b_transactional_cost_capture.sql';
const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
const runId = `rcss-b1bp-verify-${stamp}-${randomBytes(3).toString('hex')}`;
const workdir = `/private/tmp/rcss-b1bp-verify/${runId}`;
const container = `supabase_db_${runId}`;
const EXCLUDED =
  'studio,mailpit,logflare,vector,edge-runtime,imgproxy,postgres-meta,supavisor,realtime,kong,postgrest';
const log = (line) => console.log(`[${new Date().toISOString()}] ${line}`);

async function freePortBlock() {
  const free = (port) =>
    new Promise((ok) => {
      const s = createServer().once('error', () => ok(false));
      s.listen(port, '127.0.0.1', () => s.close(() => ok(true)));
    });
  for (let base = 57400; base < 58000; base += 10) {
    const ports = Array.from({ length: 10 }, (_, i) => base + i);
    if ((await Promise.all(ports.map(free))).every(Boolean)) return base;
  }
  throw new Error('no free port block');
}

function prepareWorkdir(base) {
  mkdirSync(join(workdir, 'supabase'), { recursive: true });
  for (const entry of ['migrations', 'tests', 'seed.sql'])
    cpSync(join(repo, 'supabase', entry), join(workdir, 'supabase', entry), {
      recursive: true,
      filter: (source) => !(baseline && source.endsWith(B1BP_MIGRATION)),
    });
  let config = readFileSync(join(repo, 'supabase/config.toml'), 'utf8');
  config = config.replace(/^project_id = ".*"$/mu, `project_id = "${runId}"`);
  config = config.replace(/^health_timeout = ".*"$/mu, 'health_timeout = "20m"');
  const ports = {
    'port = 54331': base + 1,
    'port = 54332': base + 2,
    'shadow_port = 54330': base,
    'port = 54339': base + 9,
    'port = 54333': base + 3,
    'port = 54334': base + 4,
    'port = 54337': base + 7,
    'inspector_port = 8083': base + 8,
  };
  for (const [from, to] of Object.entries(ports))
    config = config.replace(from, from.replace(/\d+$/u, String(to)));
  for (const section of ['studio', 'edge_runtime', 'analytics', 'inbucket', 'realtime'])
    config = config.replace(
      new RegExp(`(\\[${section}\\]\\n(?:#.*\\n)*enabled = )true`, 'u'),
      '$1false',
    );
  writeFileSync(join(workdir, 'supabase/config.toml'), config);
}

const supabase = (args, timeout) =>
  spawnSync('pnpm', ['exec', 'supabase', '--workdir', workdir, ...args], {
    cwd: repo,
    encoding: 'utf8',
    timeout,
  });
const psql = (text) =>
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      container,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-U',
      'postgres',
      '-h',
      '127.0.0.1',
      '-d',
      'postgres',
    ],
    { encoding: 'utf8', input: text, maxBuffer: 64 * 1024 * 1024 },
  );

function testSource(file) {
  if (!baseline) return readFileSync(join(repo, 'supabase/tests', file), 'utf8');
  const head = spawnSync('git', ['show', `HEAD:supabase/tests/${file}`], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return head.status === 0 ? head.stdout : null;
}

function runTap(file) {
  const out = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      container,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-U',
      'postgres',
      '-h',
      '127.0.0.1',
      '-d',
      'postgres',
    ],
    {
      encoding: 'utf8',
      input: testSource(file),
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const text = `${out.stdout}\n${out.stderr}`;
  const ok = (text.match(/^ok \d+/gmu) ?? []).length;
  const notOk = text.match(/^not ok \d+.*$/gmu) ?? [];
  const plan = text.match(/^1\.\.(\d+)$/mu)?.[1] ?? null;
  const errors = text.match(/^(ERROR|psql:).*$/gmu) ?? [];
  return {
    file,
    ok,
    notOk,
    plan,
    errors,
    pass: plan !== null && notOk.length === 0 && errors.length === 0 && Number(plan) === ok,
  };
}

const result = { runId, workdir, started: new Date().toISOString() };
let exitCode = 1;
try {
  const base = await freePortBlock();
  prepareWorkdir(base);
  result.portBlock = base;
  result.mode = baseline ? 'baseline-without-1b-p' : '1b-p';
  const expectedMigrations = readdirSync(join(workdir, 'supabase/migrations')).filter((f) =>
    f.endsWith('.sql'),
  ).length;
  if (!baseline)
    result.migrationSha256 = createHash('sha256')
      .update(readFileSync(join(workdir, 'supabase/migrations', B1BP_MIGRATION)))
      .digest('hex');
  log(
    `provisioning ${runId} in ${workdir} (ports ${base}-${base + 9}, ${expectedMigrations} migrations)`,
  );
  const start = supabase(['start', '--ignore-health-check', '-x', EXCLUDED], 45 * 60 * 1000);
  writeFileSync(join(workdir, 'start.log'), `${start.stdout}\n${start.stderr}`);
  assert.equal(start.status, 0, `supabase start failed (see ${workdir}/start.log)`);

  let healthyStreak = 0;
  const storageContainer = `supabase_storage_${runId}`;
  for (let attempt = 0; attempt < 540; attempt += 1) {
    const health = spawnSync(
      'docker',
      ['inspect', '--format', '{{.State.Health.Status}}', container, storageContainer],
      { encoding: 'utf8' },
    );
    healthyStreak =
      health.status === 0 &&
      health.stdout
        .trim()
        .split('\n')
        .every((state) => state === 'healthy')
        ? healthyStreak + 1
        : 0;
    if (healthyStreak >= 6) break;
    await sleep(10_000);
  }
  assert.ok(
    healthyStreak >= 6,
    `disposable postgres/storage services did not become healthy (see ${workdir}/start.log)`,
  );

  // `supabase start` can return after the stack is healthy while its migration
  // application is still incomplete. Explicitly drain pending migrations before
  // verifying the disposable target or running suites.
  let migrationUp;
  let migrationLog = '';
  for (let attempt = 0; attempt < 6; attempt += 1) {
    migrationUp = supabase(['migration', 'up', '--local'], 45 * 60 * 1000);
    const attemptOutput = `${migrationUp.stdout}\n${migrationUp.stderr}`;
    migrationLog += `Attempt ${attempt + 1}:\n${attemptOutput}\n`;
    if (migrationUp.status === 0) break;
    if (
      !/LegacyDbConnectError|failed to connect to postgres|container is not ready/u.test(
        attemptOutput,
      )
    )
      break;
    await sleep(10_000);
  }
  writeFileSync(join(workdir, 'migration-up.log'), migrationLog);
  assert.equal(
    migrationUp.status,
    0,
    `supabase migration up failed (see ${workdir}/migration-up.log)`,
  );

  const labels = JSON.parse(execFileSync('docker', ['inspect', container], { encoding: 'utf8' }))[0]
    .Config.Labels;
  assert.equal(labels['com.supabase.cli.project'], runId);
  assert.equal(resolve(labels['com.supabase.cli.workdir']), workdir);
  result.identity =
    psql(`select json_build_object('system_identifier',(select system_identifier::text from pg_control_system()),
    'migrations',(select count(*) from supabase_migrations.schema_migrations),
    'latest',(select max(version) from supabase_migrations.schema_migrations),
    'storage_migrations',(select count(*) from storage.migrations),
    'auth_migrations',(select count(*) from auth.schema_migrations),
    'server_version',current_setting('server_version_num'))`).trim();
  const identity = JSON.parse(result.identity);
  assert.notEqual(
    identity.system_identifier,
    '7699070262237757477',
    'refusing the working database',
  );
  assert.equal(
    Number(identity.migrations),
    expectedMigrations,
    'not every repository migration was applied',
  );
  assert.ok(
    Number(identity.storage_migrations) > 0 && Number(identity.auth_migrations) > 0,
    'auth/storage not real',
  );
  log(`target verified: ${result.identity} migration_sha256=${result.migrationSha256 ?? 'n/a'}`);

  const files = readdirSync(join(repo, 'supabase/tests'))
    .filter((f) => f.endsWith('.test.sql'))
    .filter((f) => (suites ? suites.includes(f.split('_')[0]) : allSql || /^47[0-3]_/u.test(f)))
    .filter((f) => testSource(f) !== null)
    .filter(() => !provisionOnly)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  result.sql = files.map(runTap);
  for (const r of result.sql)
    log(
      `${r.pass ? 'PASS' : 'FAIL'} ${r.file} ok=${r.ok} plan=${r.plan} not_ok=${r.notOk.length} errors=${r.errors.length}`,
    );

  const conc =
    baseline || provisionOnly || skipConcurrency
      ? { status: 0, stdout: 'cost-posting concurrency skipped by explicit selection', stderr: '' }
      : spawnSync('node', [join(repo, 'scripts/cost-posting-concurrency.run.mjs')], {
          cwd: repo,
          encoding: 'utf8',
          env: {
            ...process.env,
            RCSS_B1BP_PROJECT: runId,
            RCSS_B1BP_EXPECTED_MIGRATIONS: String(expectedMigrations),
          },
          timeout: 30 * 60 * 1000,
        });
  result.concurrency = { status: conc.status, output: `${conc.stdout}\n${conc.stderr}`.trim() };
  log(result.concurrency.output);
  exitCode = result.sql.every((r) => r.pass) && conc.status === 0 ? 0 : 1;
} catch (error) {
  result.error = String(error.stack ?? error);
  log(result.error);
} finally {
  if (!keep) {
    const stop = supabase(['stop', '--no-backup'], 10 * 60 * 1000);
    const containers = execFileSync(
      'docker',
      ['ps', '-aq', '--filter', `label=com.supabase.cli.project=${runId}`],
      {
        encoding: 'utf8',
      },
    ).trim();
    const volumes = execFileSync(
      'docker',
      ['volume', 'ls', '-q', '--filter', `label=com.supabase.cli.project=${runId}`],
      {
        encoding: 'utf8',
      },
    ).trim();
    result.teardown = {
      status: stop.status,
      containersLeft: containers.split('\n').filter(Boolean).length,
      volumesLeft: volumes.split('\n').filter(Boolean).length,
    };
    log(`teardown: ${JSON.stringify(result.teardown)}`);
    if (stop.status !== 0 || result.teardown.containersLeft || result.teardown.volumesLeft)
      exitCode = 1;
  }
  result.finished = new Date().toISOString();
  mkdirSync(workdir, { recursive: true });
  writeFileSync(join(workdir, 'result.json'), JSON.stringify(result, null, 2));
  log(`result: ${join(workdir, 'result.json')} exit=${exitCode}`);
}
process.exit(exitCode);
