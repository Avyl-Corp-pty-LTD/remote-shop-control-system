import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const target = requireDisposableSupabase(disposableConfigFromEnvironment());
const env = localSupabaseEnvironment();
const api = requireLocalUrl(env.API_URL);
const { SERVICE_ROLE_KEY: serviceKey } = env;
const uuid = () => randomUUID();

async function admin(path, method, body) {
  return fetch(`${api}${path}`, {
    method,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const email = `sprint135-ed15-${uuid()}@example.test`;
const createdUser = await fetch(`${api}/auth/v1/admin/users`, {
  method: 'POST',
  headers: {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ email, password: `Ed15-${uuid()}-Q7!`, email_confirm: true }),
});
if (createdUser.status !== 200)
  throw new Error(`Disposable Owner creation failed: ${createdUser.status}`);
const owner = await createdUser.json();
const shopId = uuid();
const shopResult = await admin('/rest/v1/shops', 'POST', {
  id: shopId,
  name: `ED-15 benchmark ${uuid()}`,
});
if (shopResult.status !== 201)
  throw new Error(`Disposable benchmark shop creation failed: ${shopResult.status}`);
const membershipResult = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: shopId,
  user_id: owner.id,
  role: 'owner',
});
if (membershipResult.status !== 201)
  throw new Error(`Disposable benchmark membership creation failed: ${membershipResult.status}`);

const asBusinessDate = (date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(date);
const businessToday = asBusinessDate(new Date());
const dayOffset = (date, delta) => {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + delta);
  return value.toISOString().slice(0, 10);
};
const lastDate = dayOffset(businessToday, -1);
const firstDate = dayOffset(businessToday, -730);
const currentMonthAnchor = dayOffset(businessToday, -1);
const repetitions = 5;
const measures = [
  [
    'sales-month',
    `select public.owner_report_sales_v1('${shopId}'::uuid,'MONTH','${currentMonthAnchor}'::date)`,
  ],
  [
    'cash-month',
    `select public.owner_report_cash_v1('${shopId}'::uuid,'MONTH','${currentMonthAnchor}'::date)`,
  ],
  [
    'procurement-month',
    `select public.owner_report_procurement_v1('${shopId}'::uuid,'MONTH','${currentMonthAnchor}'::date)`,
  ],
  [
    'credit-month',
    `select public.owner_report_credit_v1('${shopId}'::uuid,'MONTH','${currentMonthAnchor}'::date)`,
  ],
  [
    'stock-month',
    `select public.owner_report_stock_v1('${shopId}'::uuid,'MONTH','${currentMonthAnchor}'::date)`,
  ],
  ['attention-totals', `select public.owner_attention_quality_totals('${shopId}'::uuid)`],
  [
    'activity-page',
    `select public.owner_activity_feed_v2('${shopId}'::uuid,50,null,null,null,null,null)`,
  ],
];

const sqlParts = [
  'begin;',
  'set local session_replication_role=replica;',
  `select set_config('request.jwt.claim.sub','${owner.id}',true);`,
  `insert into public.devices(shop_id,id,first_seen_by) values ('${shopId}',gen_random_uuid(),'${owner.id}');`,
  `create temporary table bench_products(id uuid primary key,name text not null) on commit drop;`,
  `insert into bench_products select gen_random_uuid(),'ED15 product '||g::text from generate_series(1,35) g;`,
  `insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
    select id,'${shopId}',name,'digital_service','each','entered_at_sale','${owner.id}','${owner.id}' from bench_products;`,
  `create temporary table bench_sessions(id uuid primary key,business_date date not null,session_no integer not null) on commit drop;`,
  `insert into bench_sessions
    select gen_random_uuid(),d::date,row_number() over(order by d)::integer
    from generate_series('${firstDate}'::date,'${lastDate}'::date,interval '1 day') d;`,
  `insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,closed_at,closed_by,business_date,session_order_basis)
    select id,'${shopId}','closed',((business_date+time '09:00') at time zone 'Africa/Johannesburg'),
      '${owner.id}',((business_date+time '17:00') at time zone 'Africa/Johannesburg'),'${owner.id}',
      business_date,'unknown' from bench_sessions;`,
  `create temporary table bench_facts on commit drop as
    select s.id session_id,s.business_date,s.session_no,n::integer sale_no,
      gen_random_uuid() operation_id,gen_random_uuid() sale_id,gen_random_uuid() line_id,
      gen_random_uuid() payment_id,p.id product_id,p.name product_name,
      (s.session_no*10+n)::bigint local_sequence,
      ((s.business_date+time '12:00') at time zone 'Africa/Johannesburg') recorded_at
    from bench_sessions s cross join generate_series(1,10) n
    join lateral (select id,name from bench_products order by id offset ((s.session_no*10+n)%35) limit 1) p on true;`,
  `insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
      actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,received_at,state,
      result_code,result_metadata,processed_at)
    select '${shopId}',f.operation_id,'sale.create',2,1,decode(repeat('01',32),'hex'),1,'${owner.id}','owner',d.id,
      f.local_sequence,f.session_id,f.recorded_at,'Africa/Johannesburg',f.recorded_at,'accepted','sale_recorded','{}'::jsonb,f.recorded_at
    from bench_facts f cross join public.devices d where d.shop_id='${shopId}';`,
  `insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents,recorded_at)
    select sale_id,'${shopId}',operation_id,session_id,'${owner.id}',1000,recorded_at from bench_facts;`,
  `insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,
      quantity,unit_price_cents,line_total_cents,product_price_id)
    select line_id,'${shopId}',sale_id,1,product_id,product_name,'digital_service','each','entered_at_sale',1,1000,1000,null
    from bench_facts;`,
  `insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id,recorded_at)
    select payment_id,'${shopId}',sale_id,'cash',1000,null,operation_id,session_id,'${owner.id}',recorded_at from bench_facts;`,
  `insert into public.operation_payloads(shop_id,operation_id,payload)
    select '${shopId}',operation_id,jsonb_build_object('saleId',sale_id,'payments',jsonb_build_array(
      jsonb_build_object('method','cash','amountCents','1000')),'lines',jsonb_build_array(jsonb_build_object(
      'productId',product_id,'quantityThousandths','1000','unitPriceCents','1000'))) from bench_facts;`,
  `do $ed15_r5_r6$
  declare week_from date; day_report jsonb; week_report jsonb; business_day date; offset_day integer;
    daily_net numeric:=0; daily_session_count integer:=0; session_ids uuid[]:='{}'; weekly_session_ids uuid[]:='{}';
    daily_gross numeric:=0; daily_corrections numeric:=0; daily_refunds numeric:=0;
    source_gross numeric; line_gross numeric; detail_gross numeric; detail_line_gross numeric; detail_count integer;
    session_ref text;
  begin
    week_from:=date_trunc('week',('${currentMonthAnchor}'::date-7)::timestamp)::date;
    for offset_day in 0..6 loop
      business_day:=week_from+offset_day;
      day_report:=public.owner_report_sales_v1('${shopId}'::uuid,'DAY',business_day);
      if day_report#>>'{period,status}'<>'CLOSED'
        or day_report#>>'{period,from}'<>business_day::text
        or day_report#>>'{period,toExclusive}'<>(business_day+1)::text then
        raise exception 'ED15_R5_DAILY_PERIOD_BOUNDARY_OR_CLOSED_STATE_FAILED:%',business_day;
      end if;
      daily_net:=daily_net+(day_report#>>'{metrics,netCompletedSalesCents}')::numeric;
      daily_gross:=daily_gross+(day_report#>>'{metrics,originalGrossCents}')::numeric;
      daily_corrections:=daily_corrections+(day_report#>>'{metrics,signedCorrectionEffectsCents}')::numeric;
      daily_refunds:=daily_refunds+(day_report#>>'{metrics,completedRefundPrincipalCents}')::numeric;
      daily_session_count:=daily_session_count+(day_report#>>'{period,sessionCount}')::integer;
      for session_ref in select item->>'sessionId' from jsonb_array_elements(day_report#>'{period,sessions}') item loop
        session_ids:=array_append(session_ids,session_ref::uuid);
      end loop;
    end loop;
    week_report:=public.owner_report_sales_v1('${shopId}'::uuid,'WEEK',week_from);
    select coalesce(array_agg((item->>'sessionId')::uuid order by (item->>'sessionId')::uuid),'{}'::uuid[])
      into weekly_session_ids from jsonb_array_elements(week_report#>'{period,sessions}') item;
    if week_report#>>'{period,status}'<>'CLOSED'
      or week_report#>>'{period,from}'<>week_from::text
      or week_report#>>'{period,toExclusive}'<>(week_from+7)::text
      or daily_net<>(week_report#>>'{metrics,netCompletedSalesCents}')::numeric
      or daily_gross<>(week_report#>>'{metrics,originalGrossCents}')::numeric
      or daily_corrections<>(week_report#>>'{metrics,signedCorrectionEffectsCents}')::numeric
      or daily_refunds<>(week_report#>>'{metrics,completedRefundPrincipalCents}')::numeric
      or daily_session_count<>(week_report#>>'{period,sessionCount}')::integer
      or cardinality(session_ids)<>(select count(distinct u.session_id) from unnest(session_ids) as u(session_id))
      or array(select u.session_id from unnest(session_ids) as u(session_id) order by u.session_id)<>weekly_session_ids then
      raise exception 'ED15_R5_ADDITIVITY_OR_SESSION_PARTITION_FAILED';
    end if;
    select coalesce(sum(s.total_cents),0),count(*),
      coalesce(sum((d.detail->>'originalGrossCents')::numeric),0),
      coalesce(sum((select coalesce(sum((line->>'lineTotalCents')::numeric),0)
        from jsonb_array_elements(d.detail->'lines') line)),0)
      into source_gross,detail_count,detail_gross,detail_line_gross
      from public.sales s
      cross join lateral (select public.owner_sale_detail_v1('${shopId}'::uuid,s.id) detail) d
      where s.shop_id='${shopId}'::uuid and s.shop_session_id=any(session_ids);
    select coalesce(sum(l.line_total_cents),0) into line_gross
      from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id
      where s.shop_id='${shopId}'::uuid and s.shop_session_id=any(session_ids);
    if source_gross<>(week_report#>>'{metrics,originalGrossCents}')::numeric
      or line_gross<>source_gross or detail_count<>(week_report#>>'{metrics,originalSaleTransactions}')::integer
      or detail_gross<>source_gross or detail_line_gross<>source_gross then
      raise exception 'ED15_R6_CANONICAL_DRILL_THROUGH_REPRODUCTION_FAILED'; end if;
  end
  $ed15_r5_r6$;`,
  `select 'dataset',count(distinct s.id),count(distinct p.id),count(distinct sales.id),count(distinct op.operation_id)
    from public.shop_sessions s cross join bench_products p
    left join public.sales on sales.shop_id=s.shop_id and sales.shop_session_id=s.id
    left join public.operations op on op.shop_id=s.shop_id and op.operation_id=sales.operation_id
    where s.shop_id='${shopId}';`,
];

for (const [, query] of measures) {
  for (let index = 0; index < repetitions; index += 1) {
    sqlParts.push(`explain (analyze,buffers,format json) ${query};`);
  }
}
sqlParts.push('rollback;');
const execution = execFileSync(
  'psql',
  [target.dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'],
  {
    input: sqlParts.join('\n'),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  },
);
const planBlocks = [];
let planLines = [];
for (const line of execution.split(/\r?\n/u)) {
  if (planLines.length === 0) {
    if (line.trim() !== '[') continue;
    planLines.push(line);
    continue;
  }
  planLines.push(line);
  if (line === ']') {
    planBlocks.push(JSON.parse(planLines.join('\n'))[0]);
    planLines = [];
  }
}
const plans = planBlocks;
if (plans.length !== measures.length * repetitions) {
  throw new Error(
    `Expected ${measures.length * repetitions} measured query plans; observed ${plans.length}`,
  );
}
const results = Object.fromEntries(
  measures.map(([label], index) => {
    const samples = plans
      .slice(index * repetitions, (index + 1) * repetitions)
      .map((plan) => plan['Execution Time'])
      .sort((a, b) => a - b);
    return [
      label,
      {
        repetitions,
        warmExecutionMs: samples,
        p95Ms: samples[Math.ceil(samples.length * 0.95) - 1],
        maximumMs: samples.at(-1),
        passed10sCeiling: samples.every((duration) => duration <= 10_000),
      },
    ];
  }),
);
const output = {
  executedAtUTC: new Date().toISOString(),
  command:
    'RCSS_TEST_DB_SYSTEM_IDENTIFIER=<verified-system-id> node scripts/with-disposable-supabase.mjs node scripts/sprint-13-5-ed15-benchmark.mjs',
  source: {
    head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    benchmarkScriptSha256: createHash('sha256')
      .update(readFileSync('scripts/sprint-13-5-ed15-benchmark.mjs'))
      .digest('hex'),
    migrationHashes: Object.fromEntries(
      [
        'supabase/migrations/20261103280000_sprint_13_5_sales_product_performance.sql',
        'supabase/migrations/20261103290000_sprint_13_5_possible_effect_exposure.sql',
        'supabase/migrations/20261103300000_sprint_13_5_cash_stock_variance_trend.sql',
        'supabase/migrations/20261103330000_sprint_13_5_stock_report_source_integrity.sql',
        'supabase/migrations/20261103340000_sprint_13_5_credit_report_fail_visible_integrity.sql',
        'supabase/migrations/20261103350000_sprint_13_5_activity_source_page_indexes.sql',
        'supabase/migrations/20261103360000_sprint_13_5_report_assumptions_metadata.sql',
        'supabase/migrations/20261103370000_sprint_13_5_report_assumptions_all_states.sql',
      ].map((path) => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]),
    ),
  },
  identity: {
    projectId: target.projectId,
    workdir: target.workdir,
    apiUrl: target.apiUrl,
    dbUrl: `${new URL(target.dbUrl).hostname}:${new URL(target.dbUrl).port}/${new URL(target.dbUrl).pathname.slice(1)}`,
    systemIdentifier: process.env.RCSS_TEST_DB_SYSTEM_IDENTIFIER,
  },
  workload: {
    shopCount: 1,
    sessionCount: 730,
    productCount: 35,
    salesPerSession: 10,
    saleCount: 7300,
    activityEventCount: 7300,
    selectedPeriod: 'MONTH',
    dateRange: { from: firstDate, to: lastDate },
    fixtures:
      'Synthetic accepted cash sales, closed sessions, generated source identities; entire canonical data fixture rolled back after timing.',
    cacheCondition:
      'Five consecutive warm executions per reader in one disposable PostgreSQL transaction.',
  },
  queryResults: results,
  planSummary: plans.map((plan, index) => ({
    label: measures[Math.floor(index / repetitions)][0],
    planningMs: plan['Planning Time'],
    executionMs: plan['Execution Time'],
    sharedHitBlocks: plan['Plan']?.['Shared Hit Blocks'] ?? null,
    sharedReadBlocks: plan['Plan']?.['Shared Read Blocks'] ?? null,
    tempReadBlocks: plan['Plan']?.['Temp Read Blocks'] ?? null,
    tempWrittenBlocks: plan['Plan']?.['Temp Written Blocks'] ?? null,
  })),
  ceilingMs: 10_000,
  allMeasuredRunsPassed: Object.values(results).every((result) => result.passed10sCeiling),
};
const outputPath = resolve(
  'docs/evidence/sprint-13-5-implementation/logs/ed15-workload-benchmark.json',
);
mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`);
console.log(JSON.stringify(output, null, 2));
