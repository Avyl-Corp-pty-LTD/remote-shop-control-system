// Runs one local fault-injection suite: install its fault objects, run the suite, then remove
// exactly the objects that setup created. Teardown runs in `finally`, so a failed suite cannot
// leave fault triggers or wrappers in the shared local database.
import { execFileSync, spawnSync } from 'node:child_process';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

// Explicit ownership manifests. Every entry is an object created by the matching
// supabase/local/*-faults.setup.sql file. Teardown order is fixed: triggers, public wrappers,
// private trigger functions, barrier tables, then test registrations.
const faultSetups = {
  sales: {
    setup: 'scripts/setup-sales-faults.mjs',
    triggers: [
      ['sales_local_line_fault', 'public.sale_lines'],
      ['sales_local_finish_fault', 'public.operations'],
      ['sales_local_deferred_fault', 'public.sales'],
    ],
    publicFunctions: ['public.create_sale_with_local_fault(jsonb,text,uuid)'],
    privateFunctions: ['private.sales_local_fault()', 'private.sales_local_deferred_fault()'],
    tables: [],
    registrations: ['public.create_sale_with_local_fault(jsonb,text,uuid)'],
  },
  inventory: {
    setup: 'scripts/setup-inventory-faults.mjs',
    triggers: [
      ['inventory_local_movement_fault', 'public.inventory_movements'],
      ['inventory_local_unique_fault', 'public.purchase_lines'],
      ['inventory_local_conversion_unique_fault', 'public.conversion_lines'],
      ['inventory_local_finish_fault', 'public.operations'],
      ['inventory_local_deferred_fault', 'public.inventory_movements'],
    ],
    publicFunctions: [
      'public.submit_inventory_with_local_fault(jsonb,text)',
      'public.hold_inventory_products_local(uuid,uuid,uuid[],text,numeric)',
      'public.submit_inventory_while_holding_products_local(jsonb,uuid[],text,numeric)',
      'public.begin_shop_closing_while_holding_session_local(uuid,integer,numeric)',
      'public.begin_shop_closing_v2_while_holding_session_local(uuid,integer,numeric)',
      'public.mutate_catalogue_while_holding_shop_local(text,uuid,uuid,text,boolean,numeric)',
      'public.decide_stock_reconciliation_while_holding_shop_local(jsonb,numeric)',
      'public.resume_shop_trading_while_holding_session_local(uuid,integer,numeric)',
      'public.submit_inventory_and_wait_barrier_local(jsonb,uuid[],uuid)',
      'public.submit_count_and_wait_barrier_local(jsonb,uuid)',
      'public.begin_closing_and_wait_barrier_local(uuid,integer,uuid)',
    ],
    privateFunctions: [
      'private.inventory_local_fault()',
      'private.inventory_local_deferred_fault()',
    ],
    tables: ['public.inventory_test_barriers_local'],
    registrations: [
      'public.submit_inventory_with_local_fault(jsonb,text)',
      'public.submit_inventory_while_holding_products_local(jsonb,uuid[],text,numeric)',
      'public.submit_inventory_and_wait_barrier_local(jsonb,uuid[],uuid)',
    ],
  },
  cash: {
    setup: 'scripts/setup-cash-faults.mjs',
    triggers: [
      ['cash_local_fault_expense', 'public.expenses'],
      ['cash_local_fault_sale_payment', 'public.sale_payments'],
      ['cash_local_fault_inventory_movement', 'public.inventory_movements'],
      ['cash_local_fault_deposit', 'public.bank_deposits'],
      ['cash_local_fault_count', 'public.cash_counts'],
      ['cash_local_fault_movement', 'public.cash_movements'],
      ['cash_local_fault_finish', 'public.operations'],
      ['cash_local_fault_deferred', 'public.cash_movements'],
      ['cash_local_fault_deferred_count', 'public.cash_counts'],
      ['cash_local_fault_policy_unique', 'public.cash_policies'],
      ['cash_local_fault_float_unique', 'public.cash_opening_floats'],
      ['cash_local_transition_hold_expense', 'public.expenses'],
      ['cash_local_transition_hold_deposit', 'public.bank_deposits'],
      ['cash_local_transition_hold_count', 'public.cash_counts'],
      ['cash_local_transition_hold_sale', 'public.cash_movements'],
      ['cash_local_transition_hold_close', 'public.shop_session_closes'],
      ['cash_local_transition_hold_resume', 'public.shop_session_state_history'],
    ],
    publicFunctions: [
      'public.cash_with_local_fault(jsonb,text)',
      'public.cash_set_policy_with_local_fault(uuid,uuid,text,smallint[])',
      'public.cash_record_float_with_local_fault(uuid,uuid,uuid,text)',
      'public.cash_with_session_hold_local(jsonb,text)',
      'public.close_with_session_hold_local(uuid,integer,uuid,text,text[])',
      'public.resume_with_session_hold_local(uuid,integer)',
    ],
    privateFunctions: [
      'private.cash_local_fault()',
      'private.cash_local_deferred_fault()',
      'private.cash_local_transition_hold()',
    ],
    tables: [],
    registrations: [
      'public.cash_with_local_fault(jsonb,text)',
      'public.cash_with_session_hold_local(jsonb,text)',
    ],
  },
};

const suites = {
  'sales-api': { fault: 'sales', test: 'scripts/sales-api.test.mjs' },
  'inventory-api': { fault: 'inventory', test: 'scripts/inventory-api.test.mjs' },
  'cash-api': { fault: 'cash', test: 'scripts/cash-api.test.mjs' },
  'cash-concurrency': { fault: 'cash', test: 'scripts/cash-concurrency.test.mjs' },
};

const suiteName = process.argv[2];
const suite = suites[suiteName];
if (!suite) throw new Error(`Unsupported local fault suite: ${suiteName ?? '(missing)'}`);
// The package script names the test file explicitly, so the integration-suite guard can see it.
if (process.argv[3] !== suite.test)
  throw new Error(`${suiteName} must be invoked with ${suite.test}.`);
const manifest = faultSetups[suite.fault];

const env = localSupabaseEnvironment();
const db = new URL(env.DB_URL);
const guardedInternalProfile = Boolean(process.env.RCSS_INTERNAL_TEST_PROFILE);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(db.hostname) ||
  !['postgresql:', 'postgres:'].includes(db.protocol) ||
  (!guardedInternalProfile && db.port !== '54442') ||
  db.pathname !== '/postgres'
) {
  throw new Error('Local fault cleanup is restricted to this project’s local database port 54442.');
}

const quote = (value) => `'${value.replaceAll("'", "''")}'`;
const list = (values) => `array[${values.map(quote).join(',')}]`;
const triggerKeys = manifest.triggers.map(([name, table]) => `${table}|${name}`);

// One query per object class; it returns one text row for every owned object still present.
function leftoverQuery() {
  return `
    select 'trigger ' || c.relname || '.' || t.tgname
    from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
    where not t.tgisinternal and (n.nspname || '.' || c.relname || '|' || t.tgname) = any(${list(triggerKeys)})
    union all select 'function ' || sig from unnest(${list(manifest.publicFunctions.concat(manifest.privateFunctions))}::text[]) sig
      where to_regprocedure(sig) is not null
    union all select 'table ' || tbl from unnest(${list(manifest.tables)}::text[]) tbl where to_regclass(tbl) is not null
    union all select 'registration ' || consumer_signature from private.credit_consumer_test_registry
      where consumer_signature = any(${list(manifest.registrations)})`;
}

// Presence check run after setup: fails if the manifest does not describe what setup created.
function missingAfterSetupQuery() {
  return `
    select 'trigger ' || t.tg from unnest(${list(triggerKeys)}::text[]) t(tg)
      where not exists (select 1 from pg_trigger x join pg_class c on c.oid=x.tgrelid
        join pg_namespace n on n.oid=c.relnamespace
        where not x.tgisinternal and (n.nspname || '.' || c.relname || '|' || x.tgname) = t.tg)
    union all select 'function ' || sig from unnest(${list(manifest.publicFunctions.concat(manifest.privateFunctions))}::text[]) sig
      where to_regprocedure(sig) is null
    union all select 'table ' || tbl from unnest(${list(manifest.tables)}::text[]) tbl where to_regclass(tbl) is null
    union all select 'registration ' || sig from unnest(${list(manifest.registrations)}::text[]) sig
      where not exists (select 1 from private.credit_consumer_test_registry r where r.consumer_signature=sig)`;
}

function psqlValue(statement) {
  return execFileSync(
    'psql',
    [env.DB_URL, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    {
      encoding: 'utf8',
    },
  ).trim();
}

function teardownSql() {
  const drops = [
    ...manifest.triggers.map(([name, table]) => `drop trigger if exists ${name} on ${table};`),
    ...manifest.publicFunctions.map((sig) => `drop function if exists ${sig};`),
    ...manifest.privateFunctions.map((sig) => `drop function if exists ${sig};`),
    ...manifest.tables.map((table) => `drop table if exists ${table};`),
    `delete from private.credit_consumer_test_registry where consumer_signature = any(${list(manifest.registrations)});`,
  ];
  return `begin;
    ${drops.join('\n    ')}
    do $teardown$
    declare leftovers text;
    begin
      select string_agg(x, '; ') into leftovers from (${leftoverQuery()}) left_objects(x);
      if leftovers is not null then
        raise exception 'fault teardown left owned objects: %', leftovers;
      end if;
    end
    $teardown$;
    commit;`;
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

let testStatus;
let cleanupStatus;
try {
  const setupStatus = run('node', [manifest.setup]);
  if (setupStatus !== 0)
    throw new Error(`${suiteName} fault setup failed with exit ${setupStatus}.`);
  const missing = psqlValue(missingAfterSetupQuery());
  if (missing !== '')
    throw new Error(`${suiteName} fault manifest does not match setup output:\n${missing}`);
  testStatus = run('node', [suite.test]);
} finally {
  cleanupStatus = run('psql', [env.DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-c', teardownSql()]);
  if (cleanupStatus === 0) {
    const remaining = psqlValue(`select count(*) from (${leftoverQuery()}) remaining`);
    if (remaining !== '0') {
      console.error(`${suiteName} teardown verification found ${remaining} owned object(s).`);
      cleanupStatus = 1;
    }
  }
}

process.exitCode = cleanupStatus !== 0 ? cleanupStatus : (testStatus ?? 1);
