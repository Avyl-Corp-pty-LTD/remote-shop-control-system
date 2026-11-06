begin;
select no_plan();

-- Rollback-only integration proof for the Sprint 4B physical profitability reader.
-- All business facts are emitted by accepted canonical writers. Test-only costing release
-- records exist only inside this transaction and are removed by the final ROLLBACK.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('4b100000-0000-4000-8000-000000000001','authenticated','authenticated',
  's4b-known-cost-owner@example.test','',statement_timestamp(),'{}','{}');
insert into public.shops(id,name)
values ('4b000000-0000-4000-8000-000000000001','Sprint 4B costed sale test');
insert into public.shop_memberships(shop_id,user_id,role)
values ('4b000000-0000-4000-8000-000000000001','4b100000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by)
values ('4b000000-0000-4000-8000-000000000001','4b300000-0000-4000-8000-000000000001',
  '4b100000-0000-4000-8000-000000000001');

create function pg_temp.act() returns void language sql as $$
  select set_config('request.jwt.claim.sub','4b100000-0000-4000-8000-000000000001',true);
  select set_config('request.jwt.claims',
    '{"sub":"4b100000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
$$;
create function pg_temp.uid4b(prefix text,n integer) returns uuid language sql immutable as $$
  select (prefix||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.env4b(n integer,op_type text,payload jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid4b('4b800000',n),
    'operationType',op_type,'payloadVersion',case when op_type='sale.create' then 2 else 1 end,
    'shopId','4b000000-0000-4000-8000-000000000001',
    'actorId','4b100000-0000-4000-8000-000000000001',
    'deviceId','4b300000-0000-4000-8000-000000000001','localSequence',n,
    'shopSessionId','4b200000-0000-4000-8000-000000000002',
    'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',payload,
    'actorMembershipId',(select id from public.shop_memberships
      where shop_id='4b000000-0000-4000-8000-000000000001'
        and user_id='4b100000-0000-4000-8000-000000000001')) $$;

set local role authenticated;
select pg_temp.act();
select lives_ok($$select public.open_shop_session('4b200000-0000-4000-8000-000000000001',
  '4b000000-0000-4000-8000-000000000001')$$,'prior session opens through the canonical lifecycle');
select lives_ok($$select public.activate_shop_session('4b200000-0000-4000-8000-000000000001')$$,
  'prior session activates');
select lives_ok($$select public.begin_shop_closing('4b200000-0000-4000-8000-000000000001')$$,
  'prior session enters closing');
select lives_ok($$select public.close_shop_session('4b200000-0000-4000-8000-000000000001')$$,
  'prior session closes through the canonical lifecycle');
select lives_ok($$select public.open_shop_session('4b200000-0000-4000-8000-000000000002',
  '4b000000-0000-4000-8000-000000000001')$$,'costing session opens after the closed session');
select lives_ok($$select public.activate_shop_session('4b200000-0000-4000-8000-000000000002')$$,
  'costing session activates');
select lives_ok($$select public.create_product('4b400000-0000-4000-8000-000000000001',
  '4b000000-0000-4000-8000-000000000001','Known-cost 10 pack','physical','each','fixed',
  '4b500000-0000-4000-8000-000000000001',1000)$$,'physical product is created through catalogue RPC');
select is(public.inventory_opening_balance(pg_temp.env4b(1,'inventory.opening_balance',jsonb_build_object(
  'openingId',pg_temp.uid4b('4b700000',1),'lines',jsonb_build_array(jsonb_build_object(
    'lineId',pg_temp.uid4b('4b900000',1),'productId','4b400000-0000-4000-8000-000000000001',
    'quantityThousandths','10000')))))->>'code','opening_recorded',
  'ten units enter stock through canonical opening-balance writer');

reset role;
-- These are synthetic release records confined to this rollback-only pgTAP transaction.
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
values ('luna.wac.bounded.v1','TEST-ONLY 4B rollback fixture','pgTAP Sprint 4B');
select private.issue_inventory_costing_shop_authorization(
  '4b000000-0000-4000-8000-000000000001','luna.wac.bounded.v1',
  'TEST-ONLY 4B rollback fixture','pgTAP Sprint 4B');

set local role authenticated;
select pg_temp.act();
select is(public.inventory_costing_declaration_save_v1(pg_temp.env4b(2,'inventory.costing.declaration_save',
  jsonb_build_object('productId','4b400000-0000-4000-8000-000000000001',
    'expectedQuantityThousandths','10000','basis','known','valueMinor','6000',
    'evidence','Rollback-only Sprint 4B costing test','expectedRevisionId',null)))->>'code',
  'declaration_saved','Owner records total declared cost of 6000 cents through canonical declaration writer');
select is(public.inventory_costing_checkpoint_attest(pg_temp.env4b(3,'inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Rollback-only test fixture checkpoint')))->>'code',
  'checkpoint_attested','Owner attests checkpoint through canonical writer');
select is(public.inventory_costing_activate(pg_temp.env4b(4,'inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    jsonb_build_object('productId','4b400000-0000-4000-8000-000000000001',
      'expectedQuantityThousandths','10000','basis','known','valueMinor','6000',
      'evidence','Rollback-only Sprint 4B costing test')))))->>'code',
  'costing_activated','Owner activates costing through canonical operation and activation lifecycle');
select is(public.create_sale(pg_temp.env4b(5,'sale.create',jsonb_build_object(
  'saleId',pg_temp.uid4b('4b900000',5),'payments',jsonb_build_array(jsonb_build_object(
    'paymentId',pg_temp.uid4b('4ba00000',5),'method','card','amountCents','1000','terminalApproved',true)),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid4b('4bb00000',5),
    'productId','4b400000-0000-4000-8000-000000000001','pricingMode','fixed','quantityThousandths','1000',
    'priceId','4b500000-0000-4000-8000-000000000001','expectedLineTotalCents','1000')))))->>'code',
  'sale_recorded','one 1000-cent card sale is created by canonical sale writer');
select lives_ok($$select public.begin_shop_closing('4b200000-0000-4000-8000-000000000002')$$,
  'costed sale session enters closing');
select lives_ok($$select public.close_shop_session('4b200000-0000-4000-8000-000000000002')$$,
  'costed sale session closes through the canonical lifecycle');
reset role;

-- Independent oracle from source rows; it does not call the financial reader.
create temporary table s4b_cost_oracle on commit drop as
select (select sum(l.line_total_cents)::text from public.sales s join public.sale_lines l
  on l.shop_id=s.shop_id and l.sale_id=s.id where s.shop_id='4b000000-0000-4000-8000-000000000001'
    and l.product_kind='physical') physical_sales_cents,
  (select -sum(e.value_minor_numerator/e.value_minor_denominator)
    from public.inventory_movements m join private.inventory_cost_entries e
      on e.shop_id=m.shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement'
    where m.shop_id='4b000000-0000-4000-8000-000000000001'
      and m.movement_type='sale' and m.product_kind='physical') physical_cogs_cents;
select is((select physical_sales_cents from s4b_cost_oracle),'1000',
  'source-table oracle reports physical sale principal 1000 cents');
select ok((select physical_cogs_cents=trunc(physical_cogs_cents) and physical_cogs_cents=600
  from s4b_cost_oracle),
  'source-table oracle reports exact accepted movement COGS 600 cents');

grant select on s4b_cost_oracle to authenticated;
set local role authenticated;
select pg_temp.act();
create temporary table s4b_financial_result on commit drop as
select public.owner_financial_performance_v1('4b000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4b200000-0000-4000-8000-000000000002'),
  (select business_date+1 from public.shop_sessions where id='4b200000-0000-4000-8000-000000000002')) value;
select is((select value->'revenue'->>'physicalNetRecognizedSalesCents' from s4b_financial_result),'1000',
  'Sprint 4B reader reports physical net sales of 1000 cents');
select is((select value->'physicalCogs'->>'amountCents' from s4b_financial_result),'600',
  'Sprint 4B reader reports physical COGS of 600 cents');
select is((select value->'physicalCogs'->>'grossProfitCents' from s4b_financial_result),'400',
  'Sprint 4B reader reports physical gross profit of 400 cents');
select is((select value->'physicalCogs'->>'availability' from s4b_financial_result),'AVAILABLE',
  'known cost coverage is complete and available');
select is((select value->'reconciliation'->>'physicalSalesCrossCheck' from s4b_financial_result),'PASS',
  'physical sales reconstruction reconciles');
select is((select value->'completeness'->>'physicalCogs' from s4b_financial_result),'AVAILABLE',
  'physical COGS completeness is available');
select ok((select (value->'physicalCogs'->>'grossProfitCents')::numeric =
  (select physical_sales_cents::numeric-physical_cogs_cents::numeric from s4b_cost_oracle)
  from s4b_financial_result),'golden, source oracle and SQL reader agree exactly in integer cents');
create temporary table s4b_max_range_result on commit drop as
select public.owner_financial_performance_v1('4b000000-0000-4000-8000-000000000001',
  (statement_timestamp() at time zone 'Africa/Johannesburg')::date-365,
  (statement_timestamp() at time zone 'Africa/Johannesburg')::date+1) value;
select is((select value->'period'->>'toExclusive' from s4b_max_range_result),
  ((statement_timestamp() at time zone 'Africa/Johannesburg')::date+1)::text,
  '366-day inclusive-to-exclusive Johannesburg range is accepted');
select is((select value->'physicalCogs'->>'grossProfitCents' from s4b_max_range_result),'400',
  'maximum-range aggregation preserves the known-cost result');
select throws_ok($$select public.owner_financial_performance_v1('4b000000-0000-4000-8000-000000000001',
  (statement_timestamp() at time zone 'Africa/Johannesburg')::date-366,
  (statement_timestamp() at time zone 'Africa/Johannesburg')::date+1)$$,
  '22023','invalid_period','367-day range is rejected');
select throws_ok($$select public.owner_financial_performance_v1('4b000000-0000-4000-8000-000000000001',
  (statement_timestamp() at time zone 'Africa/Johannesburg')::date+1,
  (statement_timestamp() at time zone 'Africa/Johannesburg')::date+2)$$,
  '22023','invalid_period','tomorrow-only reporting range is rejected');
reset role;

-- Bounded rollback-only PostgreSQL measurements over the actual canonical
-- two-session fixture above. The prior closed session and costed-sale session
-- are distinct, and the fixture contains one sale plus its inventory events.
select is((select count(*)::integer from public.shop_sessions
    where shop_id='4b000000-0000-4000-8000-000000000001'),2,
  'multi-session benchmark fixture contains exactly two canonical sessions');
select jsonb_build_object('kind','SPRINT4B_MULTISESSION_BENCHMARK_FIXTURE',
  'shopId','4b000000-0000-4000-8000-000000000001',
  'sessionCount',(select count(*) from public.shop_sessions where shop_id='4b000000-0000-4000-8000-000000000001'),
  'saleCount',(select count(*) from public.sales where shop_id='4b000000-0000-4000-8000-000000000001'),
  'inventoryMovementCount',(select count(*) from public.inventory_movements where shop_id='4b000000-0000-4000-8000-000000000001'),
  'expenseCount',(select count(*) from public.expenses where shop_id='4b000000-0000-4000-8000-000000000001'),
  'businessDate',(select business_date::text from public.shop_sessions
    where id='4b200000-0000-4000-8000-000000000002'));
set local statement_timeout='10s';
set local lock_timeout='1s';
set local role authenticated;
select pg_temp.act();
explain (analyze, buffers, format json)
select public.owner_financial_performance_v1('4b000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4b200000-0000-4000-8000-000000000002'),
  (select business_date+1 from public.shop_sessions where id='4b200000-0000-4000-8000-000000000002'));
explain (analyze, buffers, format json)
select public.owner_financial_performance_v1('4b000000-0000-4000-8000-000000000001',
  (select business_date-29 from public.shop_sessions where id='4b200000-0000-4000-8000-000000000002'),
  (select business_date+1 from public.shop_sessions where id='4b200000-0000-4000-8000-000000000002'));
explain (analyze, buffers, format json)
select public.owner_financial_performance_v1('4b000000-0000-4000-8000-000000000001',
  (select business_date-365 from public.shop_sessions where id='4b200000-0000-4000-8000-000000000002'),
  (select business_date+1 from public.shop_sessions where id='4b200000-0000-4000-8000-000000000002'));
reset role;

select * from finish();
rollback;
