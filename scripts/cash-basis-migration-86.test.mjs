// Focused compatibility proof for migration 86 on the current canonical
// chain. It starts from the exact migration-85 state, seeds immutable
// historical cash evidence for two shops, applies the pending migrations to
// the canonical head, and restores a canonical local database in finally. The
// second shop holds a count session with no movements, which is the N-1 -> N
// boundary that a session-scoped count watermark gets wrong.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const root = resolve(import.meta.dirname, '..');
const migrations = readdirSync(resolve(root, 'supabase/migrations')).filter((name) =>
  /^\d{14}_.+\.sql$/u.test(name),
);
process.env.SUPABASE_TELEMETRY_DISABLED = 'true';
assert.ok(
  migrations.length >= 91,
  'the migration chain retains migration 86 and all subsequent slices',
);
assert.ok(migrations.includes('20261102080000_sprint_13_2b_freeze_finalization_child_set.sql'));
assert.ok(migrations.includes('20261102020000_sprint_13_0b_sale_amendment_foundation.sql'));
assert.ok(migrations.includes('20261102030000_pre_13_cash_float_anchor_basis.sql'));
assert.ok(migrations.includes('20261102040000_sprint_13_0c_sale_correction_command.sql'));
assert.ok(migrations.includes('20261102050000_sprint_13_1_evidence_foundation.sql'));
assert.ok(migrations.includes('20261102094000_sprint_13_2b_amendment_guard_capability_repin.sql'));
const disposable = requireDisposableSupabase(disposableConfigFromEnvironment());
const dbUrl = disposable.dbUrl;

const shop = 'ea000000-0000-4000-8000-000000000001';
const owner = 'ea100000-0000-4000-8000-000000000001';
const floatSession = 'ea200000-0000-4000-8000-000000000001';
const laterSession = 'ea200000-0000-4000-8000-000000000002';
const movement = 'ea300000-0000-4000-8000-000000000001';
const salePayment = 'ea400000-0000-4000-8000-000000000001';
const float = 'ea500000-0000-4000-8000-000000000001';

// Zero-movement count shop: float + sale in A, count B with no movements,
// sale in C, current session D. The correct basis for D is 1100 + 50 = 1150.
const zeroShop = 'ea000000-0000-4000-8000-000000000002';
const zeroFloatSession = 'ea210000-0000-4000-8000-00000000000a';
const zeroCountSession = 'ea210000-0000-4000-8000-00000000000b';
const zeroSaleSession = 'ea210000-0000-4000-8000-00000000000c';
const zeroCurrentSession = 'ea210000-0000-4000-8000-00000000000d';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: 'true' },
    ...options,
  });
  if (result.error || result.status !== 0)
    throw new Error(
      `${command} ${args.join(' ')} failed: ${(result.stderr || result.stdout || result.error?.message || '').slice(-3000)}`,
    );
  return result.stdout.trim();
}

function sql(statement) {
  return run('psql', [dbUrl, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', statement]);
}

function applyPlatformBaseline() {
  run('psql', [
    dbUrl,
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-f',
    resolve(root, 'supabase/local/sprint-13-3-platform-baseline.sql'),
  ]);
}

function reset(version) {
  const args = ['exec', 'supabase', '--workdir', disposable.workdir, 'db', 'reset', '--local'];
  if (version) args.push('--version', version);
  if (version) args.push('--no-seed');
  run('pnpm', args);
  // The canonical assertion path requires the separately reviewed local
  // platform baseline (finite role timeouts and pg_net provisioning). A
  // migration reset does not provision platform-owned settings.
  if (!version) applyPlatformBaseline();
}

function seed() {
  run('psql', [dbUrl, '-X', '-v', 'ON_ERROR_STOP=1'], {
    input: `set session_replication_role = replica;
insert into public.shops(id,name) values ('${shop}','Migration 86 cash history fixture');
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,closed_at,closed_by,business_date,session_ordinal,session_order_basis)
values
 ('${floatSession}','${shop}','closed','2026-11-04T08:00:00Z','${owner}','2026-11-04T09:00:00Z','${owner}','2026-11-04',1,'backfilled_proven'),
 ('${laterSession}','${shop}','active','2026-11-04T10:00:00Z','${owner}',null,null,'2026-11-04',2,'backfilled_proven');
insert into public.shop_session_state_history(id,session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
values
 ('ea600000-0000-4000-8000-000000000001','${floatSession}','${shop}',1,null,'open','${owner}','owner','2026-11-04T08:00:00Z'),
 ('ea600000-0000-4000-8000-000000000002','${floatSession}','${shop}',2,'open','active','${owner}','owner','2026-11-04T08:01:00Z'),
 ('ea600000-0000-4000-8000-000000000003','${floatSession}','${shop}',3,'active','closing','${owner}','owner','2026-11-04T08:59:00Z'),
 ('ea600000-0000-4000-8000-000000000004','${floatSession}','${shop}',4,'closing','closed','${owner}','owner','2026-11-04T09:00:00Z'),
 ('ea600000-0000-4000-8000-000000000005','${laterSession}','${shop}',1,null,'open','${owner}','owner','2026-11-04T10:00:00Z'),
 ('ea600000-0000-4000-8000-000000000006','${laterSession}','${shop}',2,'open','active','${owner}','owner','2026-11-04T10:01:00Z');
insert into public.cash_opening_floats(id,shop_id,shop_session_id,amount_cents,actor_user_id,recorded_at)
values ('${float}','${shop}','${floatSession}',1000,'${owner}','2026-11-04T08:10:00Z');
insert into public.cash_movements(id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id,recorded_at)
values ('${movement}','${shop}','ea700000-0000-4000-8000-000000000001','${floatSession}','${owner}','cash_sale',100,'in','${salePayment}','2026-11-04T08:20:00Z');
insert into public.closing_regime_activations(shop_id,activated_by,capability_version)
values ('${shop}','${owner}','migration-86-compatibility-v1');

insert into public.shops(id,name) values ('${zeroShop}','Migration 86 zero-movement count fixture');
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,closed_at,closed_by,business_date,session_ordinal,session_order_basis)
values
 ('${zeroFloatSession}','${zeroShop}','closed','2026-11-05T08:00:00Z','${owner}','2026-11-05T09:00:00Z','${owner}','2026-11-05',1,'backfilled_proven'),
 ('${zeroCountSession}','${zeroShop}','closed','2026-11-05T10:00:00Z','${owner}','2026-11-05T11:00:00Z','${owner}','2026-11-05',2,'backfilled_proven'),
 ('${zeroSaleSession}','${zeroShop}','closed','2026-11-05T12:00:00Z','${owner}','2026-11-05T13:00:00Z','${owner}','2026-11-05',3,'backfilled_proven'),
 ('${zeroCurrentSession}','${zeroShop}','active','2026-11-05T14:00:00Z','${owner}',null,null,'2026-11-05',4,'backfilled_proven');
insert into public.shop_session_state_history(id,session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
values
 ('ea610000-0000-4000-8000-00000000000a','${zeroFloatSession}','${zeroShop}',3,'active','closing','${owner}','owner','2026-11-05T08:59:00Z'),
 ('ea610000-0000-4000-8000-00000000000b','${zeroFloatSession}','${zeroShop}',4,'closing','closed','${owner}','owner','2026-11-05T09:00:00Z'),
 ('ea610000-0000-4000-8000-00000000000c','${zeroCountSession}','${zeroShop}',3,'active','closing','${owner}','owner','2026-11-05T10:59:00Z'),
 ('ea610000-0000-4000-8000-00000000000d','${zeroCountSession}','${zeroShop}',4,'closing','closed','${owner}','owner','2026-11-05T11:00:00Z'),
 ('ea610000-0000-4000-8000-00000000000e','${zeroSaleSession}','${zeroShop}',3,'active','closing','${owner}','owner','2026-11-05T12:59:00Z'),
 ('ea610000-0000-4000-8000-00000000000f','${zeroSaleSession}','${zeroShop}',4,'closing','closed','${owner}','owner','2026-11-05T13:00:00Z');
insert into public.cash_opening_floats(id,shop_id,shop_session_id,amount_cents,actor_user_id,recorded_at)
values ('ea510000-0000-4000-8000-000000000001','${zeroShop}','${zeroFloatSession}',1000,'${owner}','2026-11-05T08:10:00Z');
insert into public.cash_movements(id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id,recorded_at)
values
 ('ea310000-0000-4000-8000-000000000001','${zeroShop}','ea710000-0000-4000-8000-000000000001','${zeroFloatSession}','${owner}','cash_sale',100,'in','ea410000-0000-4000-8000-000000000001','2026-11-05T08:20:00Z'),
 ('ea310000-0000-4000-8000-000000000002','${zeroShop}','ea710000-0000-4000-8000-000000000002','${zeroSaleSession}','${owner}','cash_sale',50,'in','ea410000-0000-4000-8000-000000000002','2026-11-05T12:20:00Z');
insert into public.cash_counts(id,shop_id,operation_id,shop_session_id,actor_user_id,closing_attempt_seq,basis_cents,basis_source,movement_watermark,movement_net_cents,expected_cents,counted_cents,variance_cents,supersedes_count_id,count_regime,recorded_at)
values ('ea520000-0000-4000-8000-000000000001','${zeroShop}','ea720000-0000-4000-8000-000000000001','${zeroCountSession}','${owner}',3,1100,'carried_uncounted',0,0,1100,1100,0,null,1,'2026-11-05T10:59:30Z');
insert into public.closing_regime_activations(shop_id,activated_by,capability_version,boundary_session_id,boundary_closing_attempt_seq)
values ('${zeroShop}','${owner}','migration-86-zero-movement-v1','${zeroCountSession}',3);
set session_replication_role = origin;
`,
  });
}

function shopSnapshot(shopId) {
  return sql(`select jsonb_build_object(
    'sessions',(select jsonb_agg(jsonb_build_object('id',id,'state',state,'opened_at',opened_at,'closed_at',closed_at,'business_date',business_date) order by id) from public.shop_sessions where shop_id='${shopId}'),
    'session_history',(select jsonb_agg(jsonb_build_object('id',id,'session',session_id,'seq',seq,'from',from_state,'to',to_state,'changed_at',changed_at) order by session_id,seq) from public.shop_session_state_history where shop_id='${shopId}'),
    'float',(select jsonb_agg(jsonb_build_object('id',id,'amount',amount_cents,'session',shop_session_id,'recorded_at',recorded_at) order by id) from public.cash_opening_floats where shop_id='${shopId}'),
    'movements',(select jsonb_agg(jsonb_build_object('id',id,'ledger_seq',ledger_seq,'type',movement_type,'amount',amount_cents,'direction',direction,'delta',delta_cents,'session',shop_session_id,'recorded_at',recorded_at) order by ledger_seq) from public.cash_movements where shop_id='${shopId}'),
    'counts',(select jsonb_agg(jsonb_build_object('id',id,'expected',expected_cents,'actual',counted_cents,'variance',variance_cents,'watermark',movement_watermark,'basis',basis_cents,'basis_source',basis_source) order by id) from public.cash_counts where shop_id='${shopId}'),
    'activation',(select jsonb_agg(jsonb_build_object('shop',shop_id,'boundary_session',boundary_session_id,'boundary_seq',boundary_closing_attempt_seq,'version',capability_version) order by shop_id) from public.closing_regime_activations where shop_id='${shopId}')
  )::text`);
}

function historySnapshot() {
  return `${shopSnapshot(shop)}|${shopSnapshot(zeroShop)}`;
}

function basis(helper, shopId = shop, sessionId = laterSession) {
  return sql(
    `select coalesce((select basis_cents::text||':'||basis_source from private.${helper}('${shopId}'::uuid,'${sessionId}'::uuid)),'NULL')`,
  );
}

let error;
try {
  reset('20261102020000');
  assert.equal(sql('select count(*) from supabase_migrations.schema_migrations'), '85');
  seed();
  const before = historySnapshot();
  assert.equal(sql(`select count(*) from public.cash_counts where shop_id='${shop}'`), '0');
  assert.equal(sql(`select count(*) from public.cash_counts where shop_id='${zeroShop}'`), '1');
  const preLegacy = basis('cash_session_basis_legacy');
  const preActivated = basis('cash_session_basis');
  assert.equal(preLegacy.split(':')[0], '1000');
  assert.equal(preActivated.split(':')[0], '1000');
  // Migration-85 behaviour for the zero-movement count shop. The activated path
  // was already correct at 85 because it anchors on count B and sums sessions
  // after B. The legacy helper at 85 ignores the count in its fallback, starts
  // from the float, and sums sessions strictly after the float session, which
  // drops the float session's own +100 sale. Migration 86 corrects that and
  // keeps the activated result unchanged.
  const preZeroActivated = basis('cash_session_basis', zeroShop, zeroCurrentSession);
  const preZeroLegacy = basis('cash_session_basis_legacy', zeroShop, zeroCurrentSession);
  assert.equal(preZeroActivated, '1150:carried_uncounted');
  assert.equal(preZeroLegacy, '1050:carried_uncounted');
  console.log(
    `migration-85 fixture seeded; legacy=${preLegacy}; activated=${preActivated}; zero-movement activated=${preZeroActivated}; zero-movement legacy=${preZeroLegacy}`,
  );

  // Migration 86 and the correction migration are pending at version 85.
  // Applying through the canonical head verifies the anchored cash basis
  // remains intact after correction support is installed.
  run('pnpm', ['exec', 'supabase', '--workdir', disposable.workdir, 'migration', 'up', '--local']);
  applyPlatformBaseline();
  assert.equal(
    sql('select count(*) from supabase_migrations.schema_migrations'),
    String(migrations.length),
  );
  assert.equal(
    sql(
      "select count(*) from supabase_migrations.schema_migrations where version='20261102080000'",
    ),
    '1',
  );
  assert.equal(
    historySnapshot(),
    before,
    'migration 86 through the canonical head preserve all seeded cash evidence',
  );
  assert.equal(sql(`select count(*) from public.cash_counts where shop_id='${shop}'`), '0');
  sql('select private.assert_closing_regime_capabilities()');
  assert.equal(basis('cash_session_basis_legacy'), '1100:carried_uncounted');
  assert.equal(basis('cash_session_basis'), '1100:carried_uncounted');
  assert.equal(
    basis('cash_session_basis', zeroShop, zeroCurrentSession),
    '1150:carried_uncounted',
    'zero-movement count: activated basis carries only the later sale',
  );
  assert.equal(
    basis('cash_session_basis_legacy', zeroShop, zeroCurrentSession),
    '1150:carried_uncounted',
    'zero-movement count: legacy basis carries only the later sale',
  );
  assert.equal(
    sql("select count(*) from pg_proc where proname in ('cash_correction','cash_refund')"),
    '0',
  );
  console.log(
    `migration 85 -> ${migrations.length} compatibility passed: history preserved; capability and both basis paths passed, including the zero-movement count shop`,
  );
} catch (caught) {
  error = caught;
} finally {
  try {
    reset();
    assert.equal(
      sql('select count(*) from supabase_migrations.schema_migrations'),
      String(migrations.length),
    );
    assert.equal(
      sql(
        "select count(*) from supabase_migrations.schema_migrations where version='20261102080000'",
      ),
      '1',
    );
    console.log(`canonical ${migrations.length}-migration reset restored`);
  } catch (restoreError) {
    if (error) error.message += `\ncanonical restore also failed: ${restoreError.message}`;
    else error = restoreError;
  }
}

if (error) throw error;
