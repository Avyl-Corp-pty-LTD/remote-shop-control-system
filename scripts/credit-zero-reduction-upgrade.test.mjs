// N-1 -> N proof using one seeded database. The writer transactions roll back
// so the exact same operation IDs can be compared before and after the credit
// reduction and refund lifecycle migrations.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const root = resolve(import.meta.dirname, '..');
const migrationCount = readdirSync(resolve(root, 'supabase/migrations')).filter((name) =>
  /^\d{14}_.+\.sql$/u.test(name),
).length;
const disposable = localSupabaseEnvironment();
const dbUrl = disposable.DB_URL;
const shop = '44210000-0000-4000-8000-000000000001';
const customer = '44240000-0000-4000-8000-000000000001';
const owner = '44200000-0000-4000-8000-000000000001';
const worker = '44200000-0000-4000-8000-000000000002';
const sale = '44290000-0000-4000-8000-000000000099';
const repayment = '442c0000-0000-4000-8000-000000000099';
const paidCustomer = '44240000-0000-4000-8000-000000000002';
const bannedCustomer = '44240000-0000-4000-8000-000000000003';
const cutoverCustomer = '44240000-0000-4000-8000-000000000004';
const asOfDate = '2026-10-21';
let cutoverDueOn;

function run(command, args, input) {
  return execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    input,
    timeout: 360_000,
    env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: 'true' },
  }).trim();
}
function sql(statement) {
  return run('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], statement);
}
function reset(version) {
  const args = ['exec', 'supabase', '--workdir', disposable.E2E_WORKDIR, 'db', 'reset', '--local'];
  if (version) args.push('--version', version, '--no-seed');
  run('pnpm', args);
}
function seed() {
  cutoverDueOn = sql('select (current_date + 7)::text');
  let fixture = readFileSync(
    resolve(root, 'supabase/local/credit-reduction-concurrency.setup.sql'),
    'utf8',
  );
  // The pre-upgrade schema predates Sprint 14's digital policy and writer RPC.
  assert.match(fixture, /^select public\.set_digital_sale_policy\([^\n]+\);$/mu);
  fixture = fixture.replace(/^select public\.set_digital_sale_policy\([^\n]+\);\n/mu, '');
  assert.equal((fixture.match(/public\.record_digital_sale\(/gu) ?? []).length, 2);
  // The migration-88 create_sale contract is physical-only for this test's sale rows.
  fixture = fixture.replaceAll('public.record_digital_sale(', 'public.create_sale(');
  assert.equal((fixture.match(/'digital_service'/gu) ?? []).length, 4);
  fixture = fixture.replaceAll("'digital_service'", "'physical'");
  const workerClaim =
    "select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000002',true);\n";
  assert.equal(fixture.split(workerClaim).length - 1, 1);
  fixture = fixture.replace(
    workerClaim,
    `select is(public.inventory_opening_balance(pg_temp.env(
      '44280000-0000-4000-8000-000000000010','inventory.opening_balance',90,
      jsonb_build_object('openingId','442d0000-0000-4000-8000-000000000001','lines',jsonb_build_array(
        jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000010','productId','44260000-0000-4000-8000-000000000001','quantityThousandths','5000'),
        jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000011','productId','44260000-0000-4000-8000-000000000002','quantityThousandths','5000'),
        jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000012','productId','44260000-0000-4000-8000-000000000003','quantityThousandths','5000'),
        jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000013','productId','44260000-0000-4000-8000-000000000004','quantityThousandths','5000')
      )),1))->>'code','opening_recorded','legacy credit sale products have initialized stock');
${workerClaim}`,
  );
  fixture = fixture.replace(
    /^select is\(\(select count\(\*\)::int from private\.credit_obligation_reductions\).*\n/m,
    '',
  );
  assert.ok(!fixture.includes('private.credit_obligation_reductions'));
  sql(fixture);
  const scenarios = sql(`begin;
    select set_config('request.jwt.claim.sub','${owner}',true);
    select set_config('request.jwt.claim.role','authenticated',true);
    select set_config('avyl.customer_write','trusted:${shop}:${paidCustomer}',true);
    insert into public.customers(shop_id,id,created_by) values('${shop}','${paidCustomer}','${owner}');
    select set_config('avyl.customer_write','trusted:${shop}:${bannedCustomer}',true);
    insert into public.customers(shop_id,id,created_by) values('${shop}','${bannedCustomer}','${owner}');
    select set_config('avyl.customer_write','trusted:${shop}:${cutoverCustomer}',true);
    insert into public.customers(shop_id,id,created_by) values('${shop}','${cutoverCustomer}','${owner}');
    select public.record_legacy_credit_balance('${shop}','44270000-0000-4000-8000-000000000010','${paidCustomer}','1000','2025-01-01',null);
    select public.record_legacy_credit_balance('${shop}','44270000-0000-4000-8000-000000000011','${bannedCustomer}','1200','2026-05-01',null);
    select public.record_legacy_credit_balance('${shop}','44270000-0000-4000-8000-000000000012','${cutoverCustomer}','800',null,'${cutoverDueOn}');
    create function pg_temp.upgrade_env(op uuid,seq bigint,payload jsonb) returns jsonb language sql as $$
      select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','credit.repayment.record',
       'payloadVersion',1,'shopId','${shop}','actorId',auth.uid(),
       'actorMembershipId',(select id from public.shop_memberships where shop_id='${shop}' and user_id=auth.uid()),
       'deviceId','44230000-0000-4000-8000-000000000001','localSequence',seq,
       'shopSessionId','44250000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-18T10:00:00+02:00',
       'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
    $$;
    select public.record_credit_repayment(pg_temp.upgrade_env('44280000-0000-4000-8000-000000000100',100,
      jsonb_build_object('repaymentId','442c0000-0000-4000-8000-000000000100','customerId','${paidCustomer}',
        'method','card','amountCents','1000','terminalApproved',true)))->>'code';
    commit;`);
  assert.match(scenarios, /repayment_recorded/, scenarios);
}
function readerSnapshot() {
  return sql(`set request.jwt.claim.sub = '${owner}';
    select jsonb_build_object(
      'position',(select to_jsonb(p) from private.credit_position_current('${shop}','${customer}') p),
      'state',(select to_jsonb(s) from private.customer_credit_state('${shop}','${customer}','2026-10-18') s),
      'delinquency',(select to_jsonb(d) from private.credit_delinquency_state('${shop}','${customer}','2026-10-18') d),
      'obligations',(public.list_customer_credit_obligations('${shop}','${customer}','all',50,null)->'items'),
      'list',(public.list_customer_credit_obligations('${shop}','${customer}','all',50,null)->'items'),
      'owner',(select jsonb_build_object('outstanding',s->>'outstandingCents','customerCount',s->>'customerCount',
        'overdue',s->>'overdueCents') from (select public.owner_credit_summary('${shop}') s) q),
      'scenarios',(select jsonb_agg(jsonb_build_object('customer',x.customer_id,'position',to_jsonb(p),
        'state',to_jsonb(s),'delinquency',to_jsonb(d),'obligations',
        public.list_customer_credit_obligations('${shop}',x.customer_id,'all',50,null)->'items') order by x.customer_id)
        from (values('${paidCustomer}'::uuid),('${bannedCustomer}'::uuid),('${cutoverCustomer}'::uuid)) x(customer_id)
        cross join lateral private.credit_position_current('${shop}',x.customer_id) p
        cross join lateral private.customer_credit_state('${shop}',x.customer_id,'${asOfDate}') s
        cross join lateral private.credit_delinquency_state('${shop}',x.customer_id,'${asOfDate}') d),
      'sessionBusinessDate',(select business_date from public.shop_sessions where shop_id='${shop}' limit 1),
      'facts',jsonb_build_object('sales',(select count(*) from public.sales where shop_id='${shop}'),
        'lines',(select count(*) from public.sale_lines where shop_id='${shop}'),
        'payments',(select count(*) from public.sale_payments where shop_id='${shop}'),
        'inventory',(select count(*) from public.inventory_movements where shop_id='${shop}'),
        'cash',(select count(*) from public.cash_movements where shop_id='${shop}'),
        'obligations',(select count(*) from public.credit_obligations where shop_id='${shop}' and source='sale'))
    )::text;`);
}
function writerSnapshot() {
  const output = sql(`begin;
    select set_config('request.jwt.claim.sub','${worker}',true);
    create function pg_temp.env(op uuid,kind text,seq bigint,payload jsonb,version integer default 1)
    returns jsonb language sql as $$
      select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',kind,'payloadVersion',version,
        'shopId','${shop}','actorId',auth.uid(),
        'actorMembershipId',(select id from public.shop_memberships where shop_id='${shop}' and user_id=auth.uid()),
        'deviceId',case when auth.uid()='${worker}'::uuid then '44230000-0000-4000-8000-000000000002'
          else '44230000-0000-4000-8000-000000000001' end,
        'localSequence',seq,'shopSessionId','44250000-0000-4000-8000-000000000001',
        'clientCreatedAt','2026-10-18T10:00:00+02:00','timezone','Africa/Johannesburg',
        'dependencyIds','[]'::jsonb,'payload',payload)
    $$;
    create temp table reserved as select public.reserve_credit_sale_operation('${shop}',
      '44280000-0000-4000-8000-000000000099','sale.create',3) result;
    create temp table sale_result as select public.create_sale(pg_temp.env(
      (select (result->>'operationId')::uuid from reserved),'sale.create',99,
      jsonb_build_object('saleId','${sale}','customerId','${customer}',
        'payments',jsonb_build_array(jsonb_build_object('paymentId','442a0000-0000-4000-8000-000000000099',
          'method','credit','amountCents','5000')),
        'lines',jsonb_build_array(jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000099',
          'productId','44260000-0000-4000-8000-000000000001','pricingMode','fixed',
          'quantityThousandths','1000','priceId','44270000-0000-4000-8000-000000000001',
          'expectedLineTotalCents','5000'))),3)) result;
    create temp table sale_position as select outstanding,effective_limit
      from private.credit_position_current('${shop}','${customer}');
    select set_config('request.jwt.claim.sub','${owner}',true);
    create temp table repayment_result as select public.record_credit_repayment(pg_temp.env(
      '44280000-0000-4000-8000-000000000098','credit.repayment.record',98,
      jsonb_build_object('repaymentId','${repayment}','customerId','${customer}',
        'method','card','amountCents','100','terminalApproved',true))) result;
    select jsonb_build_object(
      'saleResult',(select result from sale_result),
      'repaymentResult',(select result from repayment_result),
      'saleOperation',(select jsonb_build_object('state',state,'result',result_code)
        from public.operations where shop_id='${shop}' and operation_id=
          (select (result->>'operationId')::uuid from reserved)),
      'repaymentOperation',(select jsonb_build_object('state',state,'result',result_code)
        from public.operations where shop_id='${shop}' and operation_id='44280000-0000-4000-8000-000000000098'),
      'obligation',(select jsonb_build_object('original',original_cents,'seq',ledger_seq,'due',due_on)
        from public.credit_obligations where shop_id='${shop}' and sale_id='${sale}'),
      'repayment',(select jsonb_build_object('amount',amount_cents,'method',method,'terminal',terminal_approved)
        from public.credit_repayments where shop_id='${shop}' and id='${repayment}'),
      'salePosition',(select jsonb_build_object('outstanding',outstanding::text,'limit',effective_limit::text)
        from sale_position),
      'allocations',(select jsonb_agg(jsonb_build_object('obligation',a.obligation_id,'seq',a.allocation_seq,
        'ledgerSeq',o.ledger_seq,'amount',a.amount_cents) order by o.ledger_seq,a.allocation_seq)
        from public.credit_repayment_allocations a join public.credit_obligations o
          on o.shop_id=a.shop_id and o.id=a.obligation_id where a.shop_id='${shop}' and a.repayment_id='${repayment}'),
      'tenders',(select jsonb_agg(jsonb_build_object('method',method,'amount',amount_cents) order by method)
        from public.sale_payments where shop_id='${shop}' and sale_id='${sale}'),
      'cashMovements',(select count(*) from public.cash_movements m join public.sale_payments p
        on p.shop_id=m.shop_id and p.id=m.sale_payment_id where p.shop_id='${shop}' and p.sale_id='${sale}')
    )::text;
    rollback;`);
  const json = output.split('\n').find((line) => line.startsWith('{'));
  assert.ok(json, output);
  const result = JSON.parse(json);
  assert.equal(result.saleResult?.code, 'sale_recorded');
  assert.equal(result.repaymentResult?.code, 'repayment_recorded');
  assert.equal(
    result.salePosition.outstanding,
    result.salePosition.limit,
    'upgrade writer probe reaches the exact credit limit',
  );
  assert.equal(
    result.allocations[0].ledgerSeq,
    1,
    'upgrade writer probe retains customer-wide FIFO allocation',
  );
  for (const key of ['saleResult', 'repaymentResult']) {
    const { code, kind, state, metadata, replayed, payloadHash } = result[key];
    result[key] = { code, kind, state, metadata, replayed, payloadHash };
  }
  return JSON.stringify(result);
}

let error;
try {
  reset('20261102050000');
  assert.equal(sql('select count(*) from supabase_migrations.schema_migrations'), '88');
  seed();
  const readersBefore = readerSnapshot();
  const writersBefore = writerSnapshot();
  const readerData = JSON.parse(readersBefore);
  assert.equal(
    readerData.obligations.length,
    2,
    'pre-upgrade customer has multiple open obligations',
  );
  assert.ok(
    readerData.obligations.every((obligation) => BigInt(obligation.remainingCents) > 0n),
    'pre-upgrade canonical obligations remain open',
  );
  const scenarioByCustomer = Object.fromEntries(
    readerData.scenarios.map((scenario) => [scenario.customer, scenario]),
  );
  assert.equal(
    String(scenarioByCustomer[paidCustomer].position.outstanding),
    '0',
    'fully repaid legacy obligation has zero balance',
  );
  assert.equal(
    scenarioByCustomer[bannedCustomer].state.ban_active,
    true,
    'historically overdue obligation has an active 90-day ban at the pinned date',
  );
  assert.equal(
    String(scenarioByCustomer[bannedCustomer].state.overdue_outstanding_cents),
    '1200',
    'active-ban scenario retains its independently seeded overdue amount',
  );
  assert.equal(
    scenarioByCustomer[cutoverCustomer].obligations[0].kind,
    'legacy_opening_balance',
    'covered legacy cutover date retains its canonical ageing basis',
  );
  assert.equal(scenarioByCustomer[cutoverCustomer].obligations[0].dueOn, cutoverDueOn);
  run('pnpm', [
    'exec',
    'supabase',
    '--workdir',
    disposable.E2E_WORKDIR,
    'migration',
    'up',
    '--local',
  ]);
  assert.equal(
    sql('select count(*) from supabase_migrations.schema_migrations'),
    String(migrationCount),
  );
  assert.equal(
    sql(
      "select count(*) from supabase_migrations.schema_migrations where version='20261102080000'",
    ),
    '1',
  );
  assert.equal(sql('select count(*) from private.credit_obligation_reductions'), '0');
  assert.equal(readerSnapshot(), readersBefore, 'zero-reduction reader outputs remain identical');
  assert.equal(
    writerSnapshot(),
    writersBefore,
    'rolled-back sale and repayment effects remain identical',
  );
  console.log(
    `Migration 88 → ${migrationCount} preserved zero-reduction readers and rolled-back writer effects.`,
  );
} catch (caught) {
  error = caught;
} finally {
  try {
    reset();
  } catch (caught) {
    error ??= caught;
  }
}
if (error) throw error;
