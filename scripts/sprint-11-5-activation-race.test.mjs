// Real, two-session M-A serialization proof. Barriers are PostgreSQL relation
// locks and observed pg_blocking_pids(), never wall-clock sleeps.
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const root = resolve(import.meta.dirname, '..');
const canonicalMigrationCount = readdirSync(resolve(root, 'supabase/migrations')).filter((name) =>
  /^\d{14}_.+\.sql$/u.test(name),
).length;
assert.ok(
  canonicalMigrationCount >= 90,
  'the canonical migration chain retains the 13.0A activation migrations',
);
assert.ok(
  readdirSync(resolve(root, 'supabase/migrations')).includes(
    '20261102080000_sprint_13_2b_freeze_finalization_child_set.sql',
  ),
  'the current canonical migration chain includes the 13.2B finalization child guards',
);
const disposable = requireDisposableSupabase(disposableConfigFromEnvironment());
const databaseUrl = disposable.dbUrl;

const PRE_MA = '20261028030000';
const MIGRATION_A = resolve(
  root,
  'supabase/migrations/20261028031000_sprint_11_5a_activation_choke_and_classification.sql',
);
const migrationText = readFileSync(MIGRATION_A, 'utf8');
const afterLock = migrationText
  .replace(/^\s*begin;\s*/i, '')
  .replace(
    /^\s*lock table public\.stock_count_regime_activations in share row exclusive mode;\s*/i,
    '',
  )
  .replace(/\s*commit;\s*$/i, '');
assert.notEqual(
  afterLock,
  migrationText,
  'M-A source should contain its transaction and table lock header',
);

const SHOP = '9c000000-0000-4000-8000-000000000001';
const OWNER = '9c100000-0000-4000-8000-000000000001';

const run = (command, args, options = {}) =>
  spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });

function resetPreMA() {
  const args = [
    'exec',
    'supabase',
    '--workdir',
    disposable.workdir,
    'db',
    'reset',
    '--local',
    '--no-seed',
    '--version',
    PRE_MA,
  ];
  let result = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    result = run('pnpm', args);
    if (result.status === 0) return;
  }
  assert.equal(result?.status, 0, result?.stderr || result?.stdout || result?.error?.message);
}

function restoreCanonical() {
  const result = run('pnpm', [
    'exec',
    'supabase',
    '--workdir',
    disposable.workdir,
    'db',
    'reset',
    '--local',
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const count = query('select count(*) from supabase_migrations.schema_migrations');
  assert.equal(count, String(canonicalMigrationCount), 'canonical migration chain matches disk');
  assert.equal(
    query(
      "select count(*) from supabase_migrations.schema_migrations where version='20261102080000'",
    ),
    '1',
    'canonical migration chain includes 13.2B finalization guards',
  );
}

function query(sql) {
  const result = run('psql', [databaseUrl, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function seed() {
  const sql = `set session_replication_role=replica;
insert into auth.users(id,email,created_at,updated_at) values ('${OWNER}','m-a-race@example.test',now(),now());
insert into public.shops(id,name) values ('${SHOP}','M-A race fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values (gen_random_uuid(),'${SHOP}','${OWNER}','owner');`;
  const result = run('psql', [databaseUrl, '-X', '-v', 'ON_ERROR_STOP=1'], { input: sql });
  assert.equal(result.status, 0, result.stderr);
}

function connection() {
  const child = spawn('psql', [databaseUrl, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.output = '';
  child.errors = '';
  child.closed = false;
  // psql with ON_ERROR_STOP exits after the expected refusal in the
  // migration-first case. Treat its stdin close as expected during cleanup.
  child.stdin.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error;
  });
  child.once('close', () => {
    child.closed = true;
  });
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    child.output += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    child.errors += chunk;
  });
  child.send = (sql) => child.stdin.write(`${sql}\n`);
  child.marker = async (marker) => {
    const deadline = Date.now() + 20_000;
    while (!child.output.includes(marker)) {
      if (child.exitCode !== null) throw new Error(`psql exited before ${marker}: ${child.errors}`);
      if (Date.now() >= deadline)
        throw new Error(`timed out waiting for ${marker}: ${child.errors}`);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
    }
  };
  child.waitForError = async (pattern) => {
    if (pattern.test(child.errors)) return;
    await new Promise((resolvePromise, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`timed out waiting for psql error ${pattern}: ${child.errors}`));
      }, 20_000);
      const onData = () => {
        if (!pattern.test(child.errors)) return;
        cleanup();
        resolvePromise();
      };
      const onClose = () => {
        cleanup();
        resolvePromise();
      };
      const cleanup = () => {
        clearTimeout(timeout);
        child.stderr.off('data', onData);
        child.off('close', onClose);
      };
      child.stderr.on('data', onData);
      child.once('close', onClose);
    });
    assert.match(child.errors, pattern);
  };
  child.pidMarker = async (marker) => {
    child.send(`select pg_backend_pid();\n\\echo ${marker}`);
    await child.marker(marker);
    const match = child.output.match(/(?:^|\n)(\d+)\n/);
    assert.ok(match, `backend PID not returned: ${child.output}`);
    return Number(match[1]);
  };
  child.close = async () => {
    if (!child.closed && child.exitCode === null && child.stdin.writable) {
      child.send('\\q');
      child.stdin.end();
    }
    if (!child.closed) await new Promise((resolvePromise) => child.once('close', resolvePromise));
  };
  return child;
}

async function waitBlocked(blockedPid, blockerPid, label) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const blockers = query(`select array_to_string(pg_blocking_pids(${blockedPid}),',')`);
    if (blockers.split(',').includes(String(blockerPid))) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error(`${label}: expected PostgreSQL lock wait was not observed`);
}

const serviceActivation = `set role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',false);
select public.activate_stock_count_regime('${SHOP}','${OWNER}');`;

async function activationFirst() {
  resetPreMA();
  seed();
  const old = connection();
  const oldPid = await old.pidMarker('OLD_READY');
  old.send(`begin;\n${serviceActivation}\n\\echo OLD_ACTIVATION_COMMITTED_TO_TX`);
  await old.marker('OLD_ACTIVATION_COMMITTED_TO_TX');

  const migration = connection();
  const migrationPid = await migration.pidMarker('MA_READY');
  migration.send(`${migrationText}\n\\echo MA_COMPLETE`);
  await waitBlocked(migrationPid, oldPid, 'activation-first case');
  old.send('commit;\n\\echo OLD_COMMIT_DONE');
  await old.marker('OLD_COMMIT_DONE');
  await migration.marker('MA_COMPLETE');
  assert.equal(
    query(`select count(*) from public.stock_count_regime_activations where shop_id='${SHOP}'`),
    '1',
  );
  assert.equal(
    query(
      `select classification from public.closing_regime_cutover_classification where shop_id='${SHOP}'`,
    ),
    'idle',
    'M-A classifies the committed activation after waiting',
  );
  await Promise.all([old.close(), migration.close()]);
}

async function migrationFirst() {
  resetPreMA();
  seed();
  const migration = connection();
  const migrationPid = await migration.pidMarker('MA_READY');
  migration.send(
    `begin;\nlock table public.stock_count_regime_activations in share row exclusive mode;\n\\echo MA_LOCKED`,
  );
  await migration.marker('MA_LOCKED');

  const old = connection();
  const oldPid = await old.pidMarker('OLD_READY');
  old.send(`begin;\n${serviceActivation}\n\\echo OLD_ACTIVATION_DONE`);
  await waitBlocked(oldPid, migrationPid, 'migration-first case');
  migration.send(`${afterLock}\ncommit;\n\\echo MA_COMMITTED`);
  await migration.marker('MA_COMMITTED');
  await old.waitForError(/closing_regime_activation_not_enabled/);
  assert.equal(old.output.includes('OLD_ACTIVATION_DONE'), false);
  assert.equal(
    query(`select count(*) from public.stock_count_regime_activations where shop_id='${SHOP}'`),
    '0',
  );
  assert.equal(
    query(
      `select count(*) from public.closing_regime_cutover_classification where shop_id='${SHOP}'`,
    ),
    '0',
  );
  await Promise.all([old.close(), migration.close()]);
}

async function rollbackAtomicity() {
  resetPreMA();
  seed();
  const functionHash = query(
    `select md5(p.prosrc) from pg_proc p where p.oid='public.activate_stock_count_regime(uuid,uuid)'::regprocedure`,
  );
  const migration = connection();
  migration.send(
    `begin;\nlock table public.stock_count_regime_activations in share row exclusive mode;\n${afterLock}\nselect 1/0;`,
  );
  await migration.waitForError(/division by zero/);
  await migration.close();
  assert.match(migration.errors, /division by zero/);
  assert.equal(query("select to_regclass('public.closing_regime_activation_gate') is null"), 't');
  assert.equal(
    query("select to_regclass('public.closing_regime_cutover_classification') is null"),
    't',
  );
  assert.equal(
    query(
      `select md5(p.prosrc) from pg_proc p where p.oid='public.activate_stock_count_regime(uuid,uuid)'::regprocedure`,
    ),
    functionHash,
    'failed M-A restores the old endpoint body',
  );
  assert.equal(query("select count(*) from pg_trigger where tgname='stock_activation_choke'"), '0');
}

try {
  await activationFirst();
  console.log('PASS  M-A activation-first: old activation commits, M-A waits and classifies it');
  await migrationFirst();
  console.log('PASS  M-A migration-first: stale old body is choked with no row');
  await rollbackAtomicity();
  console.log('PASS  M-A transactional rollback restores endpoint, schema and triggers');
} finally {
  restoreCanonical();
  console.log(`PASS  canonical migration chain restored (${canonicalMigrationCount} migrations)`);
}
