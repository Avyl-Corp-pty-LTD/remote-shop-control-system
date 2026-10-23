// Applies the actual 13.0A migration to pre-migration canonical history and
// verifies that legacy movement/count rows keep explicitly unproven provenance.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const root = resolve(import.meta.dirname, '..');
const disposable = requireDisposableSupabase(disposableConfigFromEnvironment());
const dbUrl = disposable.dbUrl;
const migration = resolve(
  root,
  'supabase/migrations/20261102010000_sprint_13_0a_inventory_ledger_watermark.sql',
);
const shop = 'a1300000-0000-4000-8000-000000000001';
const product = 'a1310000-0000-4000-8000-000000000001';
const session = 'a1320000-0000-4000-8000-000000000001';
const actor = 'a1330000-0000-4000-8000-000000000001';
const device = 'a1340000-0000-4000-8000-000000000001';
const movement = 'a1350000-0000-4000-8000-000000000001';
const count = 'a1360000-0000-4000-8000-000000000001';

const run = (command, args, options = {}) =>
  spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: 'true' },
    ...options,
  });
const query = (statement) => {
  const result = run('psql', [dbUrl, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', statement]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
};
const restoreCanonical = () => {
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
};

try {
  const reset = run('pnpm', [
    'exec',
    'supabase',
    '--workdir',
    disposable.workdir,
    'db',
    'reset',
    '--local',
    '--no-seed',
    '--version',
    '20261101010000',
  ]);
  assert.equal(reset.status, 0, reset.stderr || reset.stdout);

  const seed = run('psql', [dbUrl, '-X', '-v', 'ON_ERROR_STOP=1'], {
    input: `set session_replication_role=replica;
insert into public.shops(id,name) values ('${shop}','Sprint 13 legacy provenance fixture');
insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
  values ('${product}','${shop}','Legacy movement product','physical','each','fixed','${actor}','${actor}');
insert into public.inventory_movements(id,shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id)
  values ('${movement}','${shop}','${product}','each',3,'receipt',gen_random_uuid(),gen_random_uuid(),'${session}','${actor}');
insert into public.stock_counts(id,shop_id,shop_session_id,closing_attempt_seq,closing_history_id,operation_id,
  shop_count_ordinal,visibility_generation,blind_context_id,actor_user_id,actor_membership_id,device_id,local_unsynced_physical_count)
  values ('${count}','${shop}','${session}',1,gen_random_uuid(),gen_random_uuid(),1,1,gen_random_uuid(),
    '${actor}',gen_random_uuid(),'${device}',0);
`,
  });
  assert.equal(seed.status, 0, seed.stderr || seed.stdout);
  assert.equal(
    query(`select quantity_delta::text from public.inventory_movements where id='${movement}'`),
    '3.000',
  );
  assert.equal(query(`select count(*) from public.stock_counts where id='${count}'`), '1');

  const applied = run('psql', [dbUrl, '-X', '-v', 'ON_ERROR_STOP=1', '-f', migration]);
  assert.equal(applied.status, 0, applied.stderr || applied.stdout);
  assert.equal(
    query(
      `select ledger_seq_basis||':'||coalesce(ledger_seq::text,'NULL') from public.inventory_movements where id='${movement}'`,
    ),
    'legacy_unsequenced:NULL',
    'migration does not fabricate movement chronology',
  );
  assert.equal(
    query(
      `select inventory_watermark_basis||':'||coalesce(inventory_ledger_watermark::text,'NULL') from public.stock_counts where id='${count}'`,
    ),
    'legacy_unrecorded:NULL',
    'migration does not fabricate count watermark provenance',
  );
  assert.equal(
    query(`select quantity_delta::text from public.inventory_movements where id='${movement}'`),
    '3.000',
  );
  assert.equal(query(`select count(*) from public.stock_counts where id='${count}'`), '1');
  console.log('PASS  13.0A migration preserves legacy movement and count provenance');
} finally {
  restoreCanonical();
}
