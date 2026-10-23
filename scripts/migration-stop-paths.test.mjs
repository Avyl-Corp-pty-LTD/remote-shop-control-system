// Real-migration stop-path proof (Sprint 11.4 I75/I76). Each case resets the LOCAL database to the state
// immediately before a target migration, seeds the contradictory state, applies the ACTUAL migration file,
// and asserts the migration fails visibly with its preflight message and leaves the seeded state untouched.
// Destructive to the local database only; the canonical migration chain is restored at the end.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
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
  'the canonical chain retains the migration stop-path targets',
);
assert.ok(
  readdirSync(resolve(root, 'supabase/migrations')).includes(
    '20261102080000_sprint_13_2b_freeze_finalization_child_set.sql',
  ),
  'the current chain includes the 13.2B finalization child guards',
);
// This runner resets its target repeatedly. Validate the exact project, live
// Docker labels/ports, and PostgreSQL system identifier before any reset.
const disposable = requireDisposableSupabase(disposableConfigFromEnvironment());
const databaseUrl = disposable.dbUrl;

const migration = (name) => resolve(root, 'supabase/migrations', name);
const PRE_A = '20261027010000'; // all migrations before Migration A
const PRE_B2 = '20261028011000'; // through Migration B1, before the B2 cutover
const PRE_SESSION_ORDER = '20261028016000'; // through count schema, before canonical session ordering
const PRE_11_5 = '20261028030000'; // cumulative 11.4b baseline, before M-A
const STOP_11_5_1 = '20261028031000'; // M-A choke and endpoint refusal stub
const STOP_11_5_2 = '20261028032000'; // additive count/close foundation
const STOP_11_5_3 = '20261028033000'; // visibility and custody hardening
const STOP_11_5_4 = '20261028035000'; // complete database capability, gate still absent
const MIGRATION_A = '20261028010000_sprint_11_4_inventory_initialization_receipt_safety.sql';
const MIGRATION_B2 = '20261028012000_sprint_11_4_emergency_v1_cutover.sql';
const MIGRATION_SESSION_ORDER = '20261028017000_sprint_11_4b_session_order_and_visibility.sql';

const sh = (command, args, options = {}) =>
  spawnSync(command, args, { cwd: root, encoding: 'utf8', ...options });

function resetLocal(version) {
  const args = [
    'exec',
    'supabase',
    '--workdir',
    disposable.workdir,
    'db',
    'reset',
    '--local',
    '--no-seed',
  ];
  if (version) args.splice(args.indexOf('--local') + 1, 0, '--version', version);
  let last = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    last = sh('pnpm', args, { maxBuffer: 16 * 1024 * 1024 });
    if (last.status === 0) return;
  }
  throw new Error(
    `local migration-stop reset failed twice for ${version ?? 'canonical latest'}: ${(last?.stderr || last?.stdout || last?.error?.message || 'unknown reset error').slice(-1200)}`,
  );
}

function restoreCanonical() {
  // One retry: a reset that races a just-failed migration session should not leave the database non-canonical.
  let last = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    last = sh(
      'pnpm',
      ['exec', 'supabase', '--workdir', disposable.workdir, 'db', 'reset', '--local'],
      { encoding: 'utf8' },
    );
    if (last.status === 0) return;
  }
  throw new Error(`canonical reset failed: ${(last.stderr || last.stdout).slice(-800)}`);
}

const psqlQuery = (sql) => {
  const result = sh('psql', [databaseUrl, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

/** Seeds through replica mode: foreign keys and triggers are skipped, check constraints still apply. */
function seed(sql) {
  const script = `set session_replication_role = replica;\n${sql}\n`;
  const result = sh('psql', [databaseUrl, '-X', '-v', 'ON_ERROR_STOP=1'], { input: script });
  assert.equal(result.status, 0, `seed failed: ${result.stderr}`);
}

function applyMigration(file) {
  return sh('psql', [databaseUrl, '-X', '-v', 'ON_ERROR_STOP=1', '-f', migration(file)]);
}

const SHOP = '9a000000-0000-4000-8000-000000000001';
const PRODUCT = '9a100000-0000-4000-8000-000000000001';
const SESSION = '9a200000-0000-4000-8000-000000000001';
const ACTOR = '9a300000-0000-4000-8000-000000000001';
const DEVICE = '9a400000-0000-4000-8000-000000000001';
const ORDER_SHOP_PROVEN = '9a600000-0000-4000-8000-000000000001';
const ORDER_SHOP_UNKNOWN = '9a600000-0000-4000-8000-000000000002';
const PROVEN_ONE = '9a700000-0000-4000-8000-000000000001';
const PROVEN_TWO = '9a700000-0000-4000-8000-000000000002';
const UNKNOWN_ONE = '9a800000-0000-4000-8000-000000000001';
const UNKNOWN_TWO = '9a800000-0000-4000-8000-000000000002';
const counts = (tables) => tables.map((t) => psqlQuery(`select count(*) from public.${t}`));
const ACTIVATION_SHOP = '9b000000-0000-4000-8000-000000000001';
const ACTIVATION_OWNER = '9b200000-0000-4000-8000-000000000001';

function seedActivationFixture() {
  seed(`
insert into auth.users(id,email,created_at,updated_at) values ('${ACTIVATION_OWNER}','sprint115-stop@example.test',now(),now());
insert into public.shops(id,name) values ('${ACTIVATION_SHOP}','Sprint 11.5 stop-path fixture');
insert into public.shop_memberships(id,shop_id,user_id,role)
  values (gen_random_uuid(),'${ACTIVATION_SHOP}','${ACTIVATION_OWNER}','owner');
`);
}

function serviceActivationSql(functionName = 'activate_stock_count_regime') {
  return `set role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',false);
select public.${functionName}('${ACTIVATION_SHOP}','${ACTIVATION_OWNER}');`;
}

function assertActivationRefuses(stopName) {
  const result = sh('psql', [databaseUrl, '-X', '-v', 'ON_ERROR_STOP=1'], {
    input: serviceActivationSql(),
  });
  assert.notEqual(result.status, 0, `${stopName}: canonical endpoint must refuse`);
  assert.match(result.stderr, /closing_regime_activation_not_enabled/);
  assert.equal(
    psqlQuery(
      `select count(*) from public.closing_regime_activations where shop_id='${ACTIVATION_SHOP}'`,
    ),
    '0',
    `${stopName}: no closing activation row was written`,
  );
}

const results = [];
function record(name, fn) {
  try {
    fn();
    results.push({ name, status: 'PASS' });
  } catch (error) {
    results.push({ name, status: 'FAIL', message: error.message });
    throw error;
  }
}

const seedCore = `
insert into public.shops(id,name) values ('${SHOP}','Stop-path fixture');
insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,is_active,created_at,created_by,updated_at,updated_by)
  values ('${PRODUCT}','${SHOP}','Stop-path product','physical','each','fixed',true,now(),'${ACTOR}',now(),'${ACTOR}');
`;
const OPENING_TABLES = ['inventory_openings', 'inventory_opening_lines', 'inventory_movements'];

try {
  // A-control: the real Migration A applies cleanly on a clean pre-state (the harness is not vacuous).
  record('Migration A applies on a clean pre-state (positive control)', () => {
    resetLocal(PRE_A);
    const applied = applyMigration(MIGRATION_A);
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(
      psqlQuery(
        "select to_regprocedure('private.physical_products_uninitialized(uuid,uuid[])') is not null",
      ),
      't',
    );
  });

  // A-case 1: physical movement without any canonical opening.
  record('Migration A stops on a physical movement with no canonical opening', () => {
    resetLocal(PRE_A);
    seed(`${seedCore}
insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id,recorded_at)
  values (gen_random_uuid(),'${SHOP}','${PRODUCT}','physical','each',3,'receipt',gen_random_uuid(),gen_random_uuid(),'${SESSION}','${ACTOR}',now());`);
    const before = counts(OPENING_TABLES);
    const applied = applyMigration(MIGRATION_A);
    assert.notEqual(applied.status, 0, 'migration must fail');
    assert.match(applied.stderr, /movement\(s\) exist for products without a canonical opening/);
    assert.deepEqual(
      counts(OPENING_TABLES),
      before,
      'no opening was synthesized and no movement changed',
    );
  });

  // A-case 2: a positive opening line whose exact opening movement disagrees with it.
  record('Migration A stops on an opening line whose movement does not match its quantity', () => {
    resetLocal(PRE_A);
    const opening = 'b1000000-0000-4000-8000-000000000001';
    const line = 'b2000000-0000-4000-8000-000000000001';
    seed(`${seedCore}
insert into public.inventory_openings(id,shop_id,operation_id,shop_session_id,actor_user_id,recorded_at)
  values ('${opening}','${SHOP}',gen_random_uuid(),'${SESSION}','${ACTOR}',now());
insert into public.inventory_opening_lines(id,shop_id,opening_id,product_id,product_kind,unit_code,quantity)
  values ('${line}','${SHOP}','${opening}','${PRODUCT}','physical','each',5);
insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,opening_line_id,operation_id,shop_session_id,actor_user_id,recorded_at)
  values (gen_random_uuid(),'${SHOP}','${PRODUCT}','physical','each',4,'opening_balance','${line}',gen_random_uuid(),'${SESSION}','${ACTOR}',now());`);
    const before = counts(OPENING_TABLES);
    const applied = applyMigration(MIGRATION_A);
    assert.notEqual(applied.status, 0, 'migration must fail');
    assert.match(applied.stderr, /lack an exact opening movement/);
    assert.deepEqual(counts(OPENING_TABLES), before, 'the contradiction is left as found');
  });

  // A-case 3: a movement that precedes its product's canonical opening.
  record('Migration A stops when a movement precedes its canonical opening', () => {
    resetLocal(PRE_A);
    const opening = 'b1000000-0000-4000-8000-000000000002';
    const line = 'b2000000-0000-4000-8000-000000000002';
    seed(`${seedCore}
insert into public.inventory_openings(id,shop_id,operation_id,shop_session_id,actor_user_id,recorded_at)
  values ('${opening}','${SHOP}',gen_random_uuid(),'${SESSION}','${ACTOR}','2026-10-01T08:00:00Z');
insert into public.inventory_opening_lines(id,shop_id,opening_id,product_id,product_kind,unit_code,quantity)
  values ('${line}','${SHOP}','${opening}','${PRODUCT}','physical','each',3);
insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,opening_line_id,operation_id,shop_session_id,actor_user_id,recorded_at)
  values (gen_random_uuid(),'${SHOP}','${PRODUCT}','physical','each',3,'opening_balance','${line}',gen_random_uuid(),'${SESSION}','${ACTOR}','2026-10-01T08:00:00Z');
insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id,recorded_at)
  values (gen_random_uuid(),'${SHOP}','${PRODUCT}','physical','each',1,'receipt',gen_random_uuid(),gen_random_uuid(),'${SESSION}','${ACTOR}','2026-09-01T08:00:00Z');`);
    const before = counts(OPENING_TABLES);
    const applied = applyMigration(MIGRATION_A);
    assert.notEqual(applied.status, 0, 'migration must fail');
    assert.match(applied.stderr, /precede their canonical opening/);
    assert.deepEqual(counts(OPENING_TABLES), before, 'the contradiction is left as found');
  });

  // A-case 4: opening line/movement CARDINALITY. A positive line needs exactly one opening movement. Duplicate movements
  // are unconstructible here (inventory_movement_opening_source_uidx) and zero lines are unconstructible
  // (quantity>0), so the constructible contradiction is a positive line with NO opening movement. It is also visible to
  // the later "lack an exact opening movement" check, so the case discriminates on the cardinality preflight's own
  // message, which fires first. No movement exists for the product, so the earlier "movement without opening" stop
  // cannot fire.
  record('Migration A stops on an opening line with invalid movement cardinality', () => {
    resetLocal(PRE_A);
    const opening = 'b1000000-0000-4000-8000-000000000004';
    const line = 'b2000000-0000-4000-8000-000000000004';
    seed(`${seedCore}
insert into public.inventory_openings(id,shop_id,operation_id,shop_session_id,actor_user_id,recorded_at)
  values ('${opening}','${SHOP}',gen_random_uuid(),'${SESSION}','${ACTOR}',now());
insert into public.inventory_opening_lines(id,shop_id,opening_id,product_id,product_kind,unit_code,quantity)
  values ('${line}','${SHOP}','${opening}','${PRODUCT}','physical','each',5);`);
    const before = counts(OPENING_TABLES);
    assert.deepEqual(
      before,
      ['1', '1', '0'],
      'fixture: one opening, one positive line, no opening movement',
    );
    const applied = applyMigration(MIGRATION_A);
    assert.notEqual(applied.status, 0, 'migration must fail');
    assert.match(applied.stderr, /1 opening line\(s\) have an invalid movement cardinality/);
    assert.doesNotMatch(
      applied.stderr,
      /without a canonical opening/,
      'no earlier unrelated stop fired',
    );
    assert.doesNotMatch(
      applied.stderr,
      /lack an exact opening movement/,
      'the cardinality stop fired first',
    );
    assert.deepEqual(counts(OPENING_TABLES), before, 'the contradiction is left as found');
  });

  const OP = '9a500000-0000-4000-8000-000000000001';
  const OP_CLEAN = '9a500000-0000-4000-8000-000000000002';
  const v1Operation = (op) => `
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
  actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,received_at,state,result_metadata)
  values ('${SHOP}','${op}','purchase.record_emergency',1,1,decode(repeat('00',32),'hex'),1,'${ACTOR}','worker','${DEVICE}',1,'${SESSION}',now(),'Africa/Johannesburg',now(),'claimed','{}'::jsonb);
insert into public.operation_payloads(shop_id,operation_id,payload) values ('${SHOP}','${op}','{"fixture":"sprint_11_4_stop_path"}'::jsonb);`;

  // C-control: a fact-free nonterminal v1 is deterministically terminalized, never executed or guessed.
  record(
    'Migration B2 terminalizes a fact-free nonterminal v1 emergency (positive control)',
    () => {
      resetLocal(PRE_B2);
      seed(`${seedCore}${v1Operation(OP_CLEAN)}`);
      const applied = applyMigration(MIGRATION_B2);
      assert.equal(applied.status, 0, applied.stderr);
      assert.equal(
        psqlQuery(
          `select state||'/'||result_code from public.operations where operation_id='${OP_CLEAN}'`,
        ),
        'needs_attention/unsupported_payload_version',
      );
    },
  );

  // C-case: a nonterminal v1 with canonical business facts must stop the cutover, unchanged.
  record('Migration B2 stops on a nonterminal v1 emergency that already has business facts', () => {
    resetLocal(PRE_B2);
    seed(`${seedCore}${v1Operation(OP)}
insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_id,supplier_name,purchase_date,recorded_at)
  values (gen_random_uuid(),'${SHOP}','${OP}','${SESSION}','${ACTOR}','emergency_local',null,'Stop-path supplier','2026-10-12',now());`);
    const before = psqlQuery(
      `select state||'/'||coalesce(result_code,'null') from public.operations where operation_id='${OP}'`,
    );
    assert.equal(before, 'claimed/null');
    const applied = applyMigration(MIGRATION_B2);
    assert.notEqual(applied.status, 0, 'cutover must fail');
    assert.match(applied.stderr, /has business facts; stop for controlled investigation/);
    assert.equal(
      psqlQuery(
        `select state||'/'||coalesce(result_code,'null') from public.operations where operation_id='${OP}'`,
      ),
      'claimed/null',
      'the operation was neither terminalized nor guessed into v2',
    );
  });

  record(
    'Sprint 11.4b ordering migration backfills only proven history and leaves ambiguity unknown',
    () => {
      resetLocal(PRE_SESSION_ORDER);
      const provenOne = {
        id: PROVEN_ONE,
        open: '2025-01-01T07:00:00Z',
        active: '2025-01-01T07:01:00Z',
        closing: '2025-01-01T17:00:00Z',
        closed: '2025-01-01T17:01:00Z',
      };
      const provenTwo = {
        id: PROVEN_TWO,
        open: '2025-01-02T07:00:00Z',
        active: '2025-01-02T07:01:00Z',
        closing: '2025-01-02T17:00:00Z',
        closed: '2025-01-02T17:01:00Z',
      };
      const unknownOne = {
        id: UNKNOWN_ONE,
        open: '2025-02-01T07:00:00Z',
        active: '2025-02-01T07:01:00Z',
        closing: '2025-02-01T17:00:00Z',
        closed: '2025-02-02T08:01:00Z',
      };
      const unknownTwo = {
        id: UNKNOWN_TWO,
        open: '2025-02-02T07:00:00Z',
        active: '2025-02-02T07:01:00Z',
        closing: '2025-02-02T17:00:00Z',
        closed: '2025-02-02T17:01:00Z',
      };
      const sessionSql = (shop, row) => `
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,closed_at,closed_by,created_at,business_date)
  values ('${row.id}','${shop}','closed','${row.open}','${ACTOR}','${row.closed}','${ACTOR}','${row.open}','2025-01-01');
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at) values
  ('${row.id}','${shop}',1,null,'open','${ACTOR}','owner','${row.open}'),
  ('${row.id}','${shop}',2,'open','active','${ACTOR}','owner','${row.active}'),
  ('${row.id}','${shop}',3,'active','closing','${ACTOR}','owner','${row.closing}'),
  ('${row.id}','${shop}',4,'closing','closed','${ACTOR}','owner','${row.closed}');`;
      seed(`
insert into auth.users(id,email,created_at,updated_at) values ('${ACTOR}','ordering-proof@example.test',now(),now());
insert into public.shops(id,name) values ('${ORDER_SHOP_PROVEN}','Proven order'),('${ORDER_SHOP_UNKNOWN}','Unknown order');
${sessionSql(ORDER_SHOP_PROVEN, provenOne)}
${sessionSql(ORDER_SHOP_PROVEN, provenTwo)}
${sessionSql(ORDER_SHOP_UNKNOWN, unknownOne)}
${sessionSql(ORDER_SHOP_UNKNOWN, unknownTwo)}
`);
      const applied = applyMigration(MIGRATION_SESSION_ORDER);
      assert.equal(applied.status, 0, applied.stderr);
      assert.equal(
        psqlQuery(
          `select string_agg(session_ordinal::text||'/'||session_order_basis,',' order by session_ordinal) from public.shop_sessions where shop_id='${ORDER_SHOP_PROVEN}'`,
        ),
        '1/backfilled_proven,2/backfilled_proven',
        'serial, consistent legacy history receives deterministic ordinals',
      );
      assert.equal(
        psqlQuery(
          `select count(*)||'/'||count(session_ordinal)||'/'||count(*) filter(where session_order_basis='unknown') from public.shop_sessions where shop_id='${ORDER_SHOP_UNKNOWN}'`,
        ),
        '2/0/2',
        'overlapping legacy history remains explicitly unknown with NULL ordinals',
      );
      assert.equal(
        psqlQuery(
          `select last_session_ordinal from public.shop_session_counters where shop_id='${ORDER_SHOP_UNKNOWN}'`,
        ),
        '0',
        'unknown legacy sessions do not fabricate consumed ordinal values',
      );
    },
  );

  record('Sprint 11.5 STOP 0 preserves historical 11.4b activation behavior', () => {
    resetLocal(PRE_11_5);
    seedActivationFixture();
    const result = sh('psql', [databaseUrl, '-X', '-At', '-v', 'ON_ERROR_STOP=1'], {
      input: serviceActivationSql(),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /"activated": true/);
    assert.equal(
      psqlQuery(
        `select count(*) from public.stock_count_regime_activations where shop_id='${ACTIVATION_SHOP}'`,
      ),
      '1',
      'STOP 0 actual endpoint writes the historical stock activation row',
    );
  });

  for (const [name, version] of [
    ['STOP 1 after M-A', STOP_11_5_1],
    ['STOP 2 after M-B', STOP_11_5_2],
    ['STOP 3 after M-C', STOP_11_5_3],
    ['STOP 4 after M-D with gate absent', STOP_11_5_4],
  ]) {
    record(`Sprint 11.5 ${name}: canonical activation endpoint refuses`, () => {
      resetLocal(version);
      seedActivationFixture();
      assertActivationRefuses(name);
    });
  }

  record('Sprint 11.5 STOP 5 enables only after preflight, then activates Path A', () => {
    resetLocal(STOP_11_5_4);
    seedActivationFixture();
    const enable = sh('psql', [databaseUrl, '-X', '-At', '-v', 'ON_ERROR_STOP=1'], {
      input: `set role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',false);
select public.enable_closing_regime_activation('migration-stop-proof-v1','${ACTIVATION_OWNER}');`,
    });
    assert.equal(enable.status, 0, enable.stderr);
    assert.match(enable.stdout, /"enabled": true/);
    const activate = sh('psql', [databaseUrl, '-X', '-At', '-v', 'ON_ERROR_STOP=1'], {
      input: serviceActivationSql(),
    });
    assert.equal(activate.status, 0, activate.stderr);
    assert.match(activate.stdout, /"activated": true/);
    assert.equal(
      psqlQuery(`select count(*) from public.closing_regime_activation_gate where id`),
      '1',
      'deployment enablement is a separate singleton truth',
    );
    assert.equal(
      psqlQuery(
        `select count(*) from public.stock_count_regime_activations where shop_id='${ACTIVATION_SHOP}'`,
      ),
      '1',
      'Path A creates stock activation history',
    );
    assert.equal(
      psqlQuery(
        `select count(*) from public.closing_regime_activations where shop_id='${ACTIVATION_SHOP}'`,
      ),
      '1',
      'Path A creates separate closing-regime activation history',
    );
    assert.equal(
      psqlQuery(
        `select (boundary_session_id is null and boundary_history_seq is null)::text from public.stock_count_regime_activations where shop_id='${ACTIVATION_SHOP}'`,
      ),
      'true',
      'idle Path A creates no fabricated historical boundary',
    );
  });
} finally {
  restoreCanonical();
  const migrationCount = psqlQuery('select count(*) from supabase_migrations.schema_migrations');
  results.push({
    name: `canonical chain restored (${migrationCount} migrations)`,
    status:
      migrationCount === String(canonicalMigrationCount) &&
      psqlQuery(
        "select count(*) from supabase_migrations.schema_migrations where version='20261102080000'",
      ) === '1'
        ? 'PASS'
        : 'FAIL',
  });
  for (const r of results)
    console.log(`${r.status}  ${r.name}${r.message ? ` :: ${r.message.split('\n')[0]}` : ''}`);
  if (results.some((r) => r.status !== 'PASS')) process.exitCode = 1;
}
