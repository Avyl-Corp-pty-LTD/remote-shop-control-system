begin;
select no_plan();

-- Rollback-only costing fixture. Test-only release records use the accepted
-- Sprint 1C costing gate and disappear with this transaction; all operational
-- stock and sale facts are created by canonical public writers.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('4c100000-0000-4000-8000-000000000001','authenticated','authenticated',
  's4c-cost-owner@example.test','',statement_timestamp(),'{}','{}');
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('4c100000-0000-4000-8000-000000000002','authenticated','authenticated',
  's4c-cost-worker@example.test','',statement_timestamp(),'{}','{}');
insert into public.shops(id,name) values ('4c000000-0000-4000-8000-000000000001','Sprint 4C costed position');
insert into public.shop_memberships(shop_id,user_id,role)
values ('4c000000-0000-4000-8000-000000000001','4c100000-0000-4000-8000-000000000001','owner');
insert into public.shop_memberships(shop_id,user_id,role)
values ('4c000000-0000-4000-8000-000000000001','4c100000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by)
values ('4c000000-0000-4000-8000-000000000001','4c300000-0000-4000-8000-000000000001',
  '4c100000-0000-4000-8000-000000000001');
insert into public.devices(shop_id,id,first_seen_by)
values ('4c000000-0000-4000-8000-000000000001','4c300000-0000-4000-8000-000000000002',
  '4c100000-0000-4000-8000-000000000002');

create function pg_temp.s4c_cost_actor() returns void language sql as $$
  select set_config('request.jwt.claim.sub','4c100000-0000-4000-8000-000000000001',true);
  select set_config('request.jwt.claims',
    '{"sub":"4c100000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
$$;
create function pg_temp.s4c_cost_uid(prefix text,n integer) returns uuid language sql immutable as $$
  select (prefix||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.s4c_cost_env(n integer,op_type text,payload jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.s4c_cost_uid('4c800000',n),
    'operationType',op_type,'payloadVersion',case when op_type='sale.create' then 2 else 1 end,
    'shopId','4c000000-0000-4000-8000-000000000001','actorId','4c100000-0000-4000-8000-000000000001',
    'deviceId','4c300000-0000-4000-8000-000000000001','localSequence',n,
    'shopSessionId','4c200000-0000-4000-8000-000000000002',
    'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',payload,'actorMembershipId',(select id from public.shop_memberships
      where shop_id='4c000000-0000-4000-8000-000000000001'
        and user_id='4c100000-0000-4000-8000-000000000001')) $$;
create function pg_temp.s4c_cost_worker_env(n integer,op_type text,payload jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.s4c_cost_uid('4c810000',n),
    'operationType',op_type,'payloadVersion',1,'shopId','4c000000-0000-4000-8000-000000000001',
    'actorId','4c100000-0000-4000-8000-000000000002','deviceId','4c300000-0000-4000-8000-000000000002',
    'localSequence',n,'shopSessionId','4c200000-0000-4000-8000-000000000002',
    'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',payload,'actorMembershipId',(select id from public.shop_memberships
      where shop_id='4c000000-0000-4000-8000-000000000001'
        and user_id='4c100000-0000-4000-8000-000000000002')) $$;

set local role authenticated;
select pg_temp.s4c_cost_actor();
select lives_ok($$select public.open_shop_session('4c200000-0000-4000-8000-000000000001','4c000000-0000-4000-8000-000000000001')$$,
  'prior session opens through the accepted session writer');
select lives_ok($$select public.activate_shop_session('4c200000-0000-4000-8000-000000000001')$$,'prior session activates');
select lives_ok($$select public.begin_shop_closing('4c200000-0000-4000-8000-000000000001')$$,'prior session enters closing');
select lives_ok($$select public.close_shop_session('4c200000-0000-4000-8000-000000000001')$$,'prior session closes');
select lives_ok($$select public.open_shop_session('4c200000-0000-4000-8000-000000000002','4c000000-0000-4000-8000-000000000001')$$,
  'costing session opens');
select lives_ok($$select public.activate_shop_session('4c200000-0000-4000-8000-000000000002')$$,'costing session activates');
select lives_ok($$select public.create_product('4c400000-0000-4000-8000-000000000001',
  '4c000000-0000-4000-8000-000000000001','Known cost product','physical','each','fixed',
  '4c500000-0000-4000-8000-000000000001',1000)$$,'known cost test product uses the catalogue writer');
select is(public.inventory_opening_balance(pg_temp.s4c_cost_env(1,'inventory.opening_balance',jsonb_build_object(
  'openingId',pg_temp.s4c_cost_uid('4c700000',1),'lines',jsonb_build_array(jsonb_build_object(
    'lineId',pg_temp.s4c_cost_uid('4c900000',1),'productId','4c400000-0000-4000-8000-000000000001',
    'quantityThousandths','10000')))))->>'code','opening_recorded','ten units enter through canonical opening stock writer');
reset role;

-- The release approval is part of the existing costing architecture and is
-- scoped to this rollback-only fixture, not a Sprint 4B rehearsal authorization.
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
values ('luna.wac.bounded.v1','TEST-ONLY Sprint 4C rollback fixture','pgTAP Sprint 4C');
select private.issue_inventory_costing_shop_authorization(
  '4c000000-0000-4000-8000-000000000001','luna.wac.bounded.v1',
  'TEST-ONLY Sprint 4C rollback fixture','pgTAP Sprint 4C');

set local role authenticated;
select pg_temp.s4c_cost_actor();
select is(public.inventory_costing_declaration_save_v1(pg_temp.s4c_cost_env(2,'inventory.costing.declaration_save',
  jsonb_build_object('productId','4c400000-0000-4000-8000-000000000001',
    'expectedQuantityThousandths','10000','basis','known','valueMinor','6000',
    'evidence','Rollback-only exact opening value','expectedRevisionId',null)))->>'code',
  'declaration_saved','Owner records known opening value through the accepted declaration writer');
select is(public.inventory_costing_checkpoint_attest(pg_temp.s4c_cost_env(3,'inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Rollback-only known-cost position fixture')))->>'code',
  'checkpoint_attested','Owner records costing checkpoint through the accepted writer');
select is(public.inventory_costing_activate(pg_temp.s4c_cost_env(4,'inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    jsonb_build_object('productId','4c400000-0000-4000-8000-000000000001',
      'expectedQuantityThousandths','10000','basis','known','valueMinor','6000',
      'evidence','Rollback-only exact opening value')))))->>'code',
  'costing_activated','Owner activates the accepted WAC costing contract');

select is(public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'classification','CONFIRMED','known opening inventory cost is confirmed');
select is(public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'carryingValueCents','6000','opening inventory carrying value uses declared cost');

select is(public.create_sale(pg_temp.s4c_cost_env(5,'sale.create',jsonb_build_object(
  'saleId',pg_temp.s4c_cost_uid('4c900000',5),'payments',jsonb_build_array(jsonb_build_object(
    'paymentId',pg_temp.s4c_cost_uid('4ca00000',5),'method','card','amountCents','1000','terminalApproved',true)),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.s4c_cost_uid('4cb00000',5),
    'productId','4c400000-0000-4000-8000-000000000001','pricingMode','fixed',
    'quantityThousandths','1000','priceId','4c500000-0000-4000-8000-000000000001','expectedLineTotalCents','1000')))))->>'code',
  'sale_recorded','one unit sells through the accepted sale writer');

reset role;
create temporary table s4c_position_oracle on commit drop as
select private.cost_round_half_even(
    coalesce((select sum(d.value_subminor) from private.inventory_costing_opening_declarations d
      where d.shop_id='4c000000-0000-4000-8000-000000000001'),0)
    +coalesce((select sum(e.value_minor_numerator*1000000/e.value_minor_denominator)
      from private.inventory_cost_entries e join public.shop_sessions s
        on s.shop_id=e.shop_id and s.id=e.shop_session_id
      where e.shop_id='4c000000-0000-4000-8000-000000000001'
        and e.entry_purpose in ('inventory_movement','cost_adjustment')
        and s.business_date<=(select business_date from public.shop_sessions
          where id='4c200000-0000-4000-8000-000000000002')),0),1000000)::text carrying_value_cents,
  (select sum(m.quantity_delta) from public.inventory_movements m join public.shop_sessions s
    on s.shop_id=m.shop_id and s.id=m.shop_session_id
   where m.shop_id='4c000000-0000-4000-8000-000000000001'
     and s.business_date<=(select business_date from public.shop_sessions
       where id='4c200000-0000-4000-8000-000000000002'))::text stock_quantity;
grant select on s4c_position_oracle to authenticated;

set local role authenticated;
select pg_temp.s4c_cost_actor();
select is(public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'carryingValueCents','5400','sale consumption reduces known carrying value to 5400 cents');
select is((public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'carryingValueCents'),(select carrying_value_cents from s4c_position_oracle),
  'reader agrees with independent opening declaration plus exact movement-cost oracle');
select is((select stock_quantity from s4c_position_oracle),'9.000','independent inventory quantity oracle reports nine remaining units');

-- A newly received physical opening without canonical cost evidence must stay
-- unknown. The active costing lifecycle records its movement as UNKNOWN; no
-- retail price or synthetic zero is substituted for missing acquisition cost.
set local role authenticated;
select pg_temp.s4c_cost_actor();
select lives_ok($$select public.create_product('4c400000-0000-4000-8000-000000000002',
  '4c000000-0000-4000-8000-000000000001','Unknown cost product','physical','each','fixed',
  '4c500000-0000-4000-8000-000000000002',2500)$$,'second physical product uses the catalogue writer');
select is(public.inventory_opening_balance(pg_temp.s4c_cost_env(6,'inventory.opening_balance',jsonb_build_object(
  'openingId',pg_temp.s4c_cost_uid('4c700000',2),'lines',jsonb_build_array(jsonb_build_object(
    'lineId',pg_temp.s4c_cost_uid('4c900000',2),'productId','4c400000-0000-4000-8000-000000000002',
    'quantityThousandths','2000')))))->>'code','opening_recorded','two units enter without a cost declaration');
reset role;
create temporary table s4c_unknown_cost_oracle on commit drop as
select round((coalesce((select sum(d.value_subminor) from private.inventory_costing_opening_declarations d
    where d.shop_id='4c000000-0000-4000-8000-000000000001'),0)
    +coalesce((select sum(e.value_minor_numerator*1000000/e.value_minor_denominator)
      from private.inventory_cost_entries e join public.shop_sessions s
        on s.shop_id=e.shop_id and s.id=e.shop_session_id
      where e.shop_id='4c000000-0000-4000-8000-000000000001'
        and e.entry_purpose in ('inventory_movement','cost_adjustment')
        and s.business_date<=(select business_date from public.shop_sessions
          where id='4c200000-0000-4000-8000-000000000002')),0))/1000000,0)::text known_cost_cents,
  (select sum(m.quantity_delta)::text from public.inventory_movements m
    join public.shop_sessions s on s.shop_id=m.shop_id and s.id=m.shop_session_id
   where m.shop_id='4c000000-0000-4000-8000-000000000001'
     and s.business_date<=(select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002')) total_quantity,
  (select sum(m.quantity_delta)::text from public.inventory_movements m
    join public.shop_sessions s on s.shop_id=m.shop_id and s.id=m.shop_session_id
   where m.shop_id='4c000000-0000-4000-8000-000000000001' and m.product_id='4c400000-0000-4000-8000-000000000001'
     and s.business_date<=(select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002')) known_quantity,
  (select sum(m.quantity_delta)::text from public.inventory_movements m
    join public.shop_sessions s on s.shop_id=m.shop_id and s.id=m.shop_session_id
   where m.shop_id='4c000000-0000-4000-8000-000000000001' and m.product_id='4c400000-0000-4000-8000-000000000002'
     and s.business_date<=(select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002')) unknown_quantity;
grant select on s4c_unknown_cost_oracle to authenticated;
set local role authenticated;
select pg_temp.s4c_cost_actor();
select is((public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'classification'),'INCOMPLETE','known and unknown remaining stock has incomplete valuation');
select is((public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'knownCostSubtotalCents'),(select known_cost_cents from s4c_unknown_cost_oracle),
  'reported known-cost subtotal matches independent movement-cost source oracle');
select is((public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'carryingValueCents'),null,'incomplete known plus unknown stock has no total carrying value');
select is(public.inventory_costing_declaration_save_v1(pg_temp.s4c_cost_env(10,'inventory.costing.declaration_save',
  jsonb_build_object('productId','4c400000-0000-4000-8000-000000000002',
    'expectedQuantityThousandths','2000','basis','unknown','valueMinor',null,
    'evidence','No accepted acquisition cost is available','expectedRevisionId',null)))->>'code',
  'invalid_payload','accepted declaration writer rejects an unknown-basis declaration without cost evidence');
select is((select count(*)::text from private.inventory_costing_opening_declarations
  where shop_id='4c000000-0000-4000-8000-000000000001'
    and product_id='4c400000-0000-4000-8000-000000000002'),'0',
  'rejected unknown-basis declaration does not manufacture an opening cost fact');
select is(public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'classification','INCOMPLETE',
  'unknown-cost inventory remains incomplete after rejected declaration');
select is(public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date-1 from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'carryingValueCents','0','inventory position before the session business date excludes all later movements');
select is(public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date-1 from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'classification','CONFIRMED','pre-activation historical cutoff with no stock is confirmed zero');
select is((select total_quantity from s4c_unknown_cost_oracle),'11.000','independent source oracle reports eleven units remaining');
select is((select known_quantity from s4c_unknown_cost_oracle),'9.000','independent source oracle identifies nine known-cost units');
select is((select unknown_quantity from s4c_unknown_cost_oracle),'2.000','independent source oracle identifies two unknown-cost units');
select ok((public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->'reasons') @> '["Some remaining stock has unknown unit cost; the known-cost subtotal is not a complete valuation."]'::jsonb,
  'incomplete valuation explains that unknown stock is excluded from the known-cost subtotal');

select is(public.inventory_write_off(pg_temp.s4c_cost_env(7,'inventory.write_off',jsonb_build_object(
  'writeOffId',pg_temp.s4c_cost_uid('4cc00000',7),'lines',jsonb_build_array(jsonb_build_object(
    'lineId',pg_temp.s4c_cost_uid('4cd00000',7),'productId','4c400000-0000-4000-8000-000000000001',
    'quantityThousandths','2000','reasonCode','damaged')))))->>'code','write_off_recorded',
  'accepted write-off writer records two damaged known-cost units');
reset role;
create temporary table s4c_loss_oracle on commit drop as
select round((coalesce((select sum(d.value_subminor) from private.inventory_costing_opening_declarations d
    where d.shop_id='4c000000-0000-4000-8000-000000000001'),0)
    +coalesce((select sum(e.value_minor_numerator*1000000/e.value_minor_denominator)
      from private.inventory_cost_entries e join public.shop_sessions s
        on s.shop_id=e.shop_id and s.id=e.shop_session_id
      where e.shop_id='4c000000-0000-4000-8000-000000000001'
        and e.entry_purpose in ('inventory_movement','cost_adjustment')
        and s.business_date<=(select business_date from public.shop_sessions
          where id='4c200000-0000-4000-8000-000000000002')),0))/1000000,0)::text known_cost_cents,
  (select sum(m.quantity_delta)::text from public.inventory_movements m
    join public.shop_sessions s on s.shop_id=m.shop_id and s.id=m.shop_session_id
   where m.shop_id='4c000000-0000-4000-8000-000000000001'
     and s.business_date<=(select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002')) total_quantity;
grant select on s4c_loss_oracle to authenticated;
set local role authenticated;
select pg_temp.s4c_cost_actor();
select is((public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'knownCostSubtotalCents'),(select known_cost_cents from s4c_loss_oracle),
  'loss valuation agrees with independent opening and movement-cost oracle');
select is((select known_cost_cents from s4c_loss_oracle),'4200','two-unit write-off removes 1200 cents at accepted pool cost');
select is((select total_quantity from s4c_loss_oracle),'9.000','loss source rows leave nine total units including unknown stock');

select lives_ok($$select public.begin_shop_closing('4c200000-0000-4000-8000-000000000002')$$,
  'costing session enters canonical closing before physical adjustment count');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','4c100000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"4c100000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
create temporary table s4c_count_context on commit drop as
select public.list_count_scope('4c000000-0000-4000-8000-000000000001','4c200000-0000-4000-8000-000000000002') result;
select is(jsonb_typeof((select result->'products' from s4c_count_context)),'array',
  'canonical stock count exposes the current product scope');
select is(public.stock_count_submit(pg_temp.s4c_cost_worker_env(8,'stock.count_submit',jsonb_build_object(
  'countId',pg_temp.s4c_cost_uid('4ce00000',8),
  'closingAttemptSeq',((select result->'blindContext' from s4c_count_context)->>'closingAttemptSeq')::integer,
  'blindContext',(select result->'blindContext' from s4c_count_context),
  'localUnsyncedPhysicalCount',0,
  'lines',jsonb_build_array(
    jsonb_build_object('productId','4c400000-0000-4000-8000-000000000001','unitCode','each',
      'entryMarker','entered','countedQuantityThousandths','6000'),
    jsonb_build_object('productId','4c400000-0000-4000-8000-000000000002','unitCode','each',
      'entryMarker','entered','countedQuantityThousandths','3000')))))->>'code','stock_count_recorded',
  'Worker submits exact physical stock through canonical count writer');
reset role;
set local role authenticated;
select pg_temp.s4c_cost_actor();
select is(public.stock_reconciliation_decide(pg_temp.s4c_cost_env(9,'stock.reconciliation_decide',jsonb_build_object(
  'decisionId',pg_temp.s4c_cost_uid('4cf00000',9),'countId',pg_temp.s4c_cost_uid('4ce00000',8),
  'lines',jsonb_build_array(
    jsonb_build_object('decisionLineId',pg_temp.s4c_cost_uid('4d000000',9),
      'countLineProductId','4c400000-0000-4000-8000-000000000001','decision','approve',
      'seenDifferenceThousandths','-1000','reasonCode','count_confirmed'),
    jsonb_build_object('decisionLineId',pg_temp.s4c_cost_uid('4d000000',10),
      'countLineProductId','4c400000-0000-4000-8000-000000000002','decision','approve',
      'seenDifferenceThousandths','1000','reasonCode','count_confirmed')))))->>'code','reconciliation_decided',
  'Owner approves negative and positive count adjustments through canonical reconciliation writer');
reset role;
create temporary table s4c_adjustment_oracle on commit drop as
select round((coalesce((select sum(d.value_subminor) from private.inventory_costing_opening_declarations d
    where d.shop_id='4c000000-0000-4000-8000-000000000001'),0)
    +coalesce((select sum(e.value_minor_numerator*1000000/e.value_minor_denominator)
      from private.inventory_cost_entries e join public.shop_sessions s
        on s.shop_id=e.shop_id and s.id=e.shop_session_id
      where e.shop_id='4c000000-0000-4000-8000-000000000001'
        and e.entry_purpose in ('inventory_movement','cost_adjustment')
        and s.business_date<=(select business_date from public.shop_sessions
          where id='4c200000-0000-4000-8000-000000000002')),0))/1000000,0)::text known_cost_cents,
  (select sum(m.quantity_delta)::text from public.inventory_movements m
    join public.shop_sessions s on s.shop_id=m.shop_id and s.id=m.shop_session_id
   where m.shop_id='4c000000-0000-4000-8000-000000000001'
     and s.business_date<=(select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002')) total_quantity,
  (select string_agg(m.movement_type||':'||m.product_id::text||':'||m.quantity_delta::text||':'||e.cost_state,
      ';' order by m.product_id)
    from public.inventory_movements m join private.inventory_cost_entries e
      on e.shop_id=m.shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement'
    where m.shop_id='4c000000-0000-4000-8000-000000000001' and m.movement_type='count_adjustment') adjustment_fact;
grant select on s4c_adjustment_oracle to authenticated;
set local role authenticated;
select pg_temp.s4c_cost_actor();
select is((select adjustment_fact from s4c_adjustment_oracle),
  'count_adjustment:4c400000-0000-4000-8000-000000000001:-1.000:KNOWN;count_adjustment:4c400000-0000-4000-8000-000000000002:1.000:UNKNOWN',
  'source oracle distinguishes a negative known-pool issue from a positive unknown-cost increase');
select is((select total_quantity from s4c_adjustment_oracle),'9.000',
  'movement oracle reports nine remaining units after both adjustments');
select is((select known_cost_cents from s4c_adjustment_oracle),'3600',
  'negative adjustment consumes 600 cents from the accepted known-cost pool');
select is((public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'knownCostSubtotalCents'),(select known_cost_cents from s4c_adjustment_oracle),
  'reader known-cost subtotal agrees with independent adjustment source oracle');
select is((public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'carryingValueCents'),null,
  'unknown stock keeps adjusted inventory total incomplete');
select is((public.owner_financial_position_v1('4c000000-0000-4000-8000-000000000001',
  (select business_date-1 from public.shop_sessions where id='4c200000-0000-4000-8000-000000000002'))
  ->'inventory'->>'knownCostSubtotalCents'),'0','historical inventory cutoff excludes subsequent losses and count adjustments');
reset role;
select * from finish();
rollback;
