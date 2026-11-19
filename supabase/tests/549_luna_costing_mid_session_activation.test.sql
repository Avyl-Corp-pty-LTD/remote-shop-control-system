begin;
select no_plan();

-- Costing activation during an ordinary open trading session (migration 20261117160000).
-- Shop A trades in one session that has NEVER been closed; shop B holds a pending operation; shop C has an
-- unresolved stock count; shop D has an anomalous session ordering.

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54910000-0000-4000-8000-000000000001','authenticated','authenticated','ms-1@example.test','',now(),'{}','{}'),
 ('54910000-0000-4000-8000-000000000002','authenticated','authenticated','ms-2@example.test','',now(),'{}','{}'),
 ('54910000-0000-4000-8000-000000000003','authenticated','authenticated','ms-3@example.test','',now(),'{}','{}'),
 ('54910000-0000-4000-8000-000000000004','authenticated','authenticated','ms-4@example.test','',now(),'{}','{}'),
 ('54910000-0000-4000-8000-000000000005','authenticated','authenticated','ms-5@example.test','',now(),'{}','{}'),
 ('54910000-0000-4000-8000-000000000006','authenticated','authenticated','ms-6@example.test','',now(),'{}','{}'),
 ('54910000-0000-4000-8000-000000000007','authenticated','authenticated','ms-7@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54900000-0000-4000-8000-000000000001','Mid-session shop A'),('54900000-0000-4000-8000-000000000002','Mid-session shop B'),('54900000-0000-4000-8000-000000000003','Mid-session shop C'),('54900000-0000-4000-8000-000000000004','Mid-session shop D');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54900000-0000-4000-8000-000000000001','54910000-0000-4000-8000-000000000001','owner'),
 ('54900000-0000-4000-8000-000000000001','54910000-0000-4000-8000-000000000002','worker'),
 ('54900000-0000-4000-8000-000000000002','54910000-0000-4000-8000-000000000003','owner'),
 ('54900000-0000-4000-8000-000000000002','54910000-0000-4000-8000-000000000004','worker'),
 ('54900000-0000-4000-8000-000000000003','54910000-0000-4000-8000-000000000005','owner'),
 ('54900000-0000-4000-8000-000000000003','54910000-0000-4000-8000-000000000007','worker'),
 ('54900000-0000-4000-8000-000000000004','54910000-0000-4000-8000-000000000006','owner');
insert into public.devices(shop_id,id,first_seen_by) values
 ('54900000-0000-4000-8000-000000000001','54930000-0000-4000-8000-000000000001','54910000-0000-4000-8000-000000000001'),
 ('54900000-0000-4000-8000-000000000001','54930000-0000-4000-8000-000000000002','54910000-0000-4000-8000-000000000002'),
 ('54900000-0000-4000-8000-000000000002','54930000-0000-4000-8000-000000000003','54910000-0000-4000-8000-000000000003'),
 ('54900000-0000-4000-8000-000000000002','54930000-0000-4000-8000-000000000004','54910000-0000-4000-8000-000000000004'),
 ('54900000-0000-4000-8000-000000000003','54930000-0000-4000-8000-000000000005','54910000-0000-4000-8000-000000000005'),
 ('54900000-0000-4000-8000-000000000003','54930000-0000-4000-8000-000000000007','54910000-0000-4000-8000-000000000007'),
 ('54900000-0000-4000-8000-000000000004','54930000-0000-4000-8000-000000000006','54910000-0000-4000-8000-000000000006');
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.env(n integer, actor uuid, device uuid, session_id uuid, shop uuid, op_type text, version integer, payload jsonb, created text default '2026-11-17T10:00:00+02:00')
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',('549c0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
    'operationType',op_type,'payloadVersion',version,'shopId',shop,'actorId',actor,'deviceId',device,'localSequence',n,
    'shopSessionId',session_id,'clientCreatedAt',created,'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',payload,'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id=shop and m.user_id=actor));
$$;
create function pg_temp.sale(n integer, actor uuid, device uuid, session_id uuid, shop uuid, product uuid, price uuid, created text default '2026-11-17T10:00:00+02:00')
returns jsonb language sql as $$
  select public.create_sale(pg_temp.env(n,actor,device,session_id,shop,'sale.create',2,jsonb_build_object(
    'saleId',('549a0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
    'payments',jsonb_build_array(jsonb_build_object('paymentId',('549b0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId',('549d0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'productId',product,
      'pricingMode','fixed','quantityThousandths','1000','priceId',price,'expectedLineTotalCents','1000'))),created))
$$;
-- ====================== shop A: ordinary mid-session activation ======================
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001')$$,'shop A: the session opens');
select lives_ok($$select public.activate_shop_session('54920000-0000-4000-8000-000000000001')$$,'shop A: the session activates');
select lives_ok($$select public.create_product('54940000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','Mid product A1','physical','each','fixed','54950000-0000-4000-8000-000000000001',1000)$$,'shop A: product 1 created');
select lives_ok($$select public.create_product('54940000-0000-4000-8000-000000000002','54900000-0000-4000-8000-000000000001','Mid product A2','physical','each','fixed','54950000-0000-4000-8000-000000000002',1000)$$,'shop A: product 2 created');
select is(public.inventory_opening_balance(pg_temp.env(10,'54910000-0000-4000-8000-000000000001','54930000-0000-4000-8000-000000000001','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','inventory.opening_balance',1,
  jsonb_build_object('openingId','54960000-0000-4000-8000-000000000010','lines',jsonb_build_array(
   jsonb_build_object('lineId','54970000-0000-4000-8000-000000000010','productId','54940000-0000-4000-8000-000000000001','quantityThousandths','3000'),
   jsonb_build_object('lineId','54970000-0000-4000-8000-000000000011','productId','54940000-0000-4000-8000-000000000002','quantityThousandths','2000')))))->>'code','opening_recorded','shop A: opening stock recorded');
reset role;
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000002');
select is(pg_temp.sale(20,'54910000-0000-4000-8000-000000000002','54930000-0000-4000-8000-000000000002','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','54940000-0000-4000-8000-000000000001','54950000-0000-4000-8000-000000000001')->>'code','sale_recorded','shop A: a Worker sells before activation');
reset role;
select is((select count(*)::integer from public.shop_sessions where shop_id='54900000-0000-4000-8000-000000000001' and state='closed'),0,'shop A has never closed a session');
create temporary table a_pre as
select (select md5(string_agg(m.id::text||m.quantity_delta::text||m.recorded_at::text||m.movement_type,'|' order by m.ledger_seq))
        from public.inventory_movements m where m.shop_id='54900000-0000-4000-8000-000000000001') mv,
       (select count(*) from public.sales where shop_id='54900000-0000-4000-8000-000000000001') sales;
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000001');
select is(public.inventory_costing_declaration_save_v1(pg_temp.env(41,'54910000-0000-4000-8000-000000000001','54930000-0000-4000-8000-000000000001','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','inventory.costing.declaration_save',1,
  jsonb_build_object('productId','54940000-0000-4000-8000-000000000001','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Receipt book','expectedRevisionId',null)))->>'code','declaration_saved','declaration 41 saved');
select is(public.inventory_costing_declaration_save_v1(pg_temp.env(42,'54910000-0000-4000-8000-000000000001','54930000-0000-4000-8000-000000000001','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','inventory.costing.declaration_save',1,
  jsonb_build_object('productId','54940000-0000-4000-8000-000000000002','expectedQuantityThousandths','2000','basis','known','valueMinor','600','evidence','Receipt book','expectedRevisionId',null)))->>'code','declaration_saved','declaration 42 saved');
select is(public.inventory_costing_checkpoint_attest(pg_temp.env(43,'54910000-0000-4000-8000-000000000001','54930000-0000-4000-8000-000000000001','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','inventory.costing.checkpoint_attest',1,
  jsonb_build_object('knownDeviceCount',2,'evidence','Owner checked both devices')))->>'code','checkpoint_attested','shop A: the device check is attested mid-session, with no prior closed session');
reset role;
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values('luna.wac.bounded.v1','TEST ONLY suite 549','pgTAP suite 549');
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.env(44,'54910000-0000-4000-8000-000000000001','54930000-0000-4000-8000-000000000001','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object('productId','54940000-0000-4000-8000-000000000001','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Receipt book'),jsonb_build_object('productId','54940000-0000-4000-8000-000000000002','expectedQuantityThousandths','2000','basis','known','valueMinor','600','evidence','Receipt book')))))->>'code','costing_activated','shop A: the Owner activates costing in the live session');
reset role;
select is((select state from public.shop_sessions where id='54920000-0000-4000-8000-000000000001'),'active','the trading session is still active: nothing was closed');
select is((select count(*)::integer from public.shop_sessions where shop_id='54900000-0000-4000-8000-000000000001'),1,'no second session was created');
select is((select count(*)::integer from public.cash_counts where shop_id='54900000-0000-4000-8000-000000000001'),0,'no cash count was required');
select is((select count(*)::integer from public.stock_counts where shop_id='54900000-0000-4000-8000-000000000001'),0,'no stock count was required');
select is((select a.shop_session_id from private.inventory_costing_activations a where a.shop_id='54900000-0000-4000-8000-000000000001'),'54920000-0000-4000-8000-000000000001'::uuid,'the activation records the live session as its boundary session');
select is((select md5(string_agg(m.id::text||m.quantity_delta::text||m.recorded_at::text||m.movement_type,'|' order by m.ledger_seq))
  from public.inventory_movements m where m.shop_id='54900000-0000-4000-8000-000000000001' and m.recorded_at<(select activated_at from private.inventory_costing_activations where shop_id='54900000-0000-4000-8000-000000000001')),(select mv from a_pre),'every pre-activation movement is byte-identical after activation');
select is((select count(*)::integer from private.inventory_cost_entries e join public.inventory_movements m on m.shop_id=e.shop_id and m.id=e.movement_id
  where m.shop_id='54900000-0000-4000-8000-000000000001' and m.recorded_at<(select activated_at from private.inventory_costing_activations where shop_id='54900000-0000-4000-8000-000000000001')),0,'no pre-activation movement is retroactively costed');
select is((select count(*) from public.sales where shop_id='54900000-0000-4000-8000-000000000001'),(select sales from a_pre),'accepted sales are unchanged');
-- Late offline sale: created on a device BEFORE activation, synchronized AFTER it.
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000002');
select is(pg_temp.sale(21,'54910000-0000-4000-8000-000000000002','54930000-0000-4000-8000-000000000002','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','54940000-0000-4000-8000-000000000001','54950000-0000-4000-8000-000000000001','2026-11-17T08:00:00+02:00')->>'code','sale_recorded','shop A: a sale created offline before activation synchronizes after it');
select is(pg_temp.sale(22,'54910000-0000-4000-8000-000000000002','54930000-0000-4000-8000-000000000002','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','54940000-0000-4000-8000-000000000002','54950000-0000-4000-8000-000000000002')->>'code','sale_recorded','shop A: an ordinary post-activation sale');
reset role;
select is((select e.cost_state||'|'||round(e.value_minor_numerator/e.value_minor_denominator)::bigint::text from private.inventory_cost_entries e
  join public.inventory_movements m on m.shop_id=e.shop_id and m.id=e.movement_id where m.operation_id='549c0000-0000-4000-8000-000000000021' and e.entry_purpose='inventory_movement'),
  'KNOWN|-200','the late offline sale is costed once at the declared opening cost (200 per unit)');
select ok((select m.recorded_at>=(select activated_at from private.inventory_costing_activations where shop_id='54900000-0000-4000-8000-000000000001') from public.inventory_movements m where m.operation_id='549c0000-0000-4000-8000-000000000021'),'the late offline sale is recorded at or after the activation instant');
select is((select count(*)::integer from public.inventory_movements m where m.shop_id='54900000-0000-4000-8000-000000000001' and m.movement_type='sale'),3,'all three sales are present exactly once');
select is((select count(*)::integer from private.inventory_cost_entries e where e.shop_id='54900000-0000-4000-8000-000000000001' and e.entry_purpose='inventory_movement'),2,'only the two post-activation sales carry cost entries');
select is((select sum(m.quantity_delta)*1000 from public.inventory_movements m where m.shop_id='54900000-0000-4000-8000-000000000001' and m.product_id='54940000-0000-4000-8000-000000000001'),1000::numeric,'product 1 stock is 1 unit (3 - 1 pre - 1 late)');
select is((select x.costed_milli+x.uncosted_milli from private.cost_position('54900000-0000-4000-8000-000000000001','54940000-0000-4000-8000-000000000001') x),1000::numeric,'the cost position equals stock');
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000001');
create temporary table a_report as select public.owner_report_profitability_v1('54900000-0000-4000-8000-000000000001','DAY',(select business_date from public.shop_sessions where id='54920000-0000-4000-8000-000000000001')) r;
reset role;
select is((select r->'grossProfit'->>'availability' from a_report),'PARTIAL_COST_COVERAGE','the day that straddles the activation reports partial cost coverage, not a wrong profit');
select is((select r->'revenue'->>'physicalNetSalesCents' from a_report),'3000','revenue counts all three sales, before and after activation');
select is((select r->'cost'->>'coveredEventCount' from a_report),'2','exactly the two post-activation sales are covered by cost');
select ok((select r::text like '%PRE_ACTIVATION_EVENT%' from a_report),'the report names the pre-activation event as the reason');
select is((select r->'grossProfit'->>'physicalProductGrossProfitCents' from a_report),null,'gross profit is withheld rather than invented for the straddling day');
-- A second activation of the same shop cannot succeed, and an exact replay of the activation operation is idempotent.
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000001');
select isnt(public.inventory_costing_activate(pg_temp.env(45,'54910000-0000-4000-8000-000000000001','54930000-0000-4000-8000-000000000001','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object('productId','54940000-0000-4000-8000-000000000001','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Receipt book'),jsonb_build_object('productId','54940000-0000-4000-8000-000000000002','expectedQuantityThousandths','2000','basis','known','valueMinor','600','evidence','Receipt book')))))->>'code','costing_activated','shop A: a second activation of the same shop is refused');
select is(public.inventory_costing_activate(pg_temp.env(44,'54910000-0000-4000-8000-000000000001','54930000-0000-4000-8000-000000000001','54920000-0000-4000-8000-000000000001','54900000-0000-4000-8000-000000000001','inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object('productId','54940000-0000-4000-8000-000000000001','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Receipt book'),jsonb_build_object('productId','54940000-0000-4000-8000-000000000002','expectedQuantityThousandths','2000','basis','known','valueMinor','600','evidence','Receipt book')))))->>'code','costing_activated','shop A: an exact replay of the activation operation returns the original result');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='54900000-0000-4000-8000-000000000001'),1,'still exactly one activation');
-- ====================== shop B: a pending operation blocks both steps ======================
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('54920000-0000-4000-8000-000000000002','54900000-0000-4000-8000-000000000002')$$,'shop B: the session opens');
select lives_ok($$select public.activate_shop_session('54920000-0000-4000-8000-000000000002')$$,'shop B: the session activates');
select lives_ok($$select public.create_product('54940000-0000-4000-8000-000000000003','54900000-0000-4000-8000-000000000002','Mid product B1','physical','each','fixed','54950000-0000-4000-8000-000000000003',1000)$$,'shop B: product 1 created');
select lives_ok($$select public.create_product('54940000-0000-4000-8000-000000000004','54900000-0000-4000-8000-000000000002','Mid product B2','physical','each','fixed','54950000-0000-4000-8000-000000000004',1000)$$,'shop B: product 2 created');
select is(public.inventory_opening_balance(pg_temp.env(30,'54910000-0000-4000-8000-000000000003','54930000-0000-4000-8000-000000000003','54920000-0000-4000-8000-000000000002','54900000-0000-4000-8000-000000000002','inventory.opening_balance',1,
  jsonb_build_object('openingId','54960000-0000-4000-8000-000000000030','lines',jsonb_build_array(
   jsonb_build_object('lineId','54970000-0000-4000-8000-000000000030','productId','54940000-0000-4000-8000-000000000003','quantityThousandths','3000'),
   jsonb_build_object('lineId','54970000-0000-4000-8000-000000000031','productId','54940000-0000-4000-8000-000000000004','quantityThousandths','2000')))))->>'code','opening_recorded','shop B: opening stock recorded');
reset role;
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000003');
select is(public.inventory_costing_declaration_save_v1(pg_temp.env(51,'54910000-0000-4000-8000-000000000003','54930000-0000-4000-8000-000000000003','54920000-0000-4000-8000-000000000002','54900000-0000-4000-8000-000000000002','inventory.costing.declaration_save',1,
  jsonb_build_object('productId','54940000-0000-4000-8000-000000000003','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Receipt book','expectedRevisionId',null)))->>'code','declaration_saved','declaration 51 saved');
select is(public.inventory_costing_declaration_save_v1(pg_temp.env(52,'54910000-0000-4000-8000-000000000003','54930000-0000-4000-8000-000000000003','54920000-0000-4000-8000-000000000002','54900000-0000-4000-8000-000000000002','inventory.costing.declaration_save',1,
  jsonb_build_object('productId','54940000-0000-4000-8000-000000000004','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Receipt book','expectedRevisionId',null)))->>'code','declaration_saved','declaration 52 saved');
select is(public.inventory_costing_checkpoint_attest(pg_temp.env(56,'54910000-0000-4000-8000-000000000003','54930000-0000-4000-8000-000000000003','54920000-0000-4000-8000-000000000002','54900000-0000-4000-8000-000000000002','inventory.costing.checkpoint_attest',1,
  jsonb_build_object('knownDeviceCount',2,'evidence','Owner checked both devices')))->>'code','checkpoint_attested','shop B: the device check is attested while nothing is pending');
select is((public.create_sale(pg_temp.env(53,'54910000-0000-4000-8000-000000000003','54930000-0000-4000-8000-000000000003','54920000-0000-4000-8000-000000000002','54900000-0000-4000-8000-000000000002','sale.create',2,jsonb_build_object('saleId','549a0000-0000-4000-8000-000000000053',
  'payments',jsonb_build_array(jsonb_build_object('paymentId','549b0000-0000-4000-8000-000000000053','method','cash','amountCents','1000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId','549d0000-0000-4000-8000-000000000053','productId','54940000-0000-4000-8000-000000000003','pricingMode','fixed','quantityThousandths','1000','priceId','54950000-0000-4000-8000-000000000003','expectedLineTotalCents','1000'))))
  || jsonb_build_object('dependencyIds',jsonb_build_array('549f0000-0000-4000-8000-000000000001')))->>'state'),'awaiting_dependencies','shop B: an operation waits on a missing dependency');
select is(public.inventory_costing_checkpoint_attest(pg_temp.env(54,'54910000-0000-4000-8000-000000000003','54930000-0000-4000-8000-000000000003','54920000-0000-4000-8000-000000000002','54900000-0000-4000-8000-000000000002','inventory.costing.checkpoint_attest',1,
  jsonb_build_object('knownDeviceCount',2,'evidence','Owner checked both devices')))->>'code','operational_checkpoint_incomplete','shop B: a fresh device check is refused while an operation is unresolved');
reset role;
select is((select count(*)::integer from private.inventory_costing_checkpoint_attestations where shop_id='54900000-0000-4000-8000-000000000002'),1,'shop B: only the earlier attestation exists');
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000003');
select is(public.inventory_costing_activate(pg_temp.env(55,'54910000-0000-4000-8000-000000000003','54930000-0000-4000-8000-000000000003','54920000-0000-4000-8000-000000000002','54900000-0000-4000-8000-000000000002','inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb)))->>'code','pending_operation','shop B: activation is refused while an operation is unresolved');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='54900000-0000-4000-8000-000000000002'),0,'shop B stays unactivated');
-- The no-overlap invariant: a second non-closed session cannot exist beside the live one.
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000003');
select throws_ok($$select public.open_shop_session('54920000-0000-4000-8000-000000000009','54900000-0000-4000-8000-000000000002')$$,'P0001','session_already_open','shop B: a second open session is refused at the database level');
reset role;
-- ====================== shop C: an unresolved stock count blocks both steps ======================
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000005');
select lives_ok($$select public.open_shop_session('54920000-0000-4000-8000-000000000005','54900000-0000-4000-8000-000000000003')$$,'shop C: prior session opens');
select lives_ok($$select public.activate_shop_session('54920000-0000-4000-8000-000000000005')$$,'shop C: prior session activates');
select lives_ok($$select public.create_product('54940000-0000-4000-8000-000000000005','54900000-0000-4000-8000-000000000003','Mid product C1','physical','each','fixed','54950000-0000-4000-8000-000000000005',1000)$$,'shop C: product created');
select is(public.inventory_opening_balance(pg_temp.env(60,'54910000-0000-4000-8000-000000000005','54930000-0000-4000-8000-000000000005','54920000-0000-4000-8000-000000000005','54900000-0000-4000-8000-000000000003','inventory.opening_balance',1,
  jsonb_build_object('openingId','54960000-0000-4000-8000-000000000060','lines',jsonb_build_array(jsonb_build_object('lineId','54970000-0000-4000-8000-000000000060','productId','54940000-0000-4000-8000-000000000005','quantityThousandths','1000')))))->>'code','opening_recorded','shop C: opening stock');
select lives_ok($$select public.begin_shop_closing_v2('54920000-0000-4000-8000-000000000005',3)$$,'shop C: the session enters a count checkpoint');
select pg_temp.act('54910000-0000-4000-8000-000000000007');
create temporary table c_scope(result jsonb) on commit drop;
insert into c_scope select public.list_count_scope('54900000-0000-4000-8000-000000000003','54920000-0000-4000-8000-000000000005');
select is(public.stock_count_submit(pg_temp.env(61,'54910000-0000-4000-8000-000000000007','54930000-0000-4000-8000-000000000007','54920000-0000-4000-8000-000000000005','54900000-0000-4000-8000-000000000003','stock.count_submit',1,
  jsonb_build_object('countId','54960000-0000-4000-8000-000000000061','closingAttemptSeq',((select result->'blindContext' from c_scope)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from c_scope),'localUnsyncedPhysicalCount',0,
    'lines',jsonb_build_array(jsonb_build_object('productId','54940000-0000-4000-8000-000000000005','unitCode','each','entryMarker','zero_confirmed','countedQuantityThousandths','0')))))->>'code','stock_count_recorded','shop C: a count with an unresolved difference');
select pg_temp.act('54910000-0000-4000-8000-000000000005');
select lives_ok($$select public.close_shop_session('54920000-0000-4000-8000-000000000005')$$,'shop C: session closes with the unresolved count');
select lives_ok($$select public.open_shop_session('54920000-0000-4000-8000-000000000006','54900000-0000-4000-8000-000000000003')$$,'shop C: a fresh session opens');
select lives_ok($$select public.activate_shop_session('54920000-0000-4000-8000-000000000006')$$,'shop C: the fresh session activates');
select is(public.inventory_costing_checkpoint_attest(pg_temp.env(62,'54910000-0000-4000-8000-000000000005','54930000-0000-4000-8000-000000000005','54920000-0000-4000-8000-000000000006','54900000-0000-4000-8000-000000000003','inventory.costing.checkpoint_attest',1,
  jsonb_build_object('knownDeviceCount',2,'evidence','Owner checked both devices')))->>'code','operational_checkpoint_incomplete','shop C: the device check is refused while a stock count is unreconciled');
select is(public.inventory_costing_activate(pg_temp.env(63,'54910000-0000-4000-8000-000000000005','54930000-0000-4000-8000-000000000005','54920000-0000-4000-8000-000000000006','54900000-0000-4000-8000-000000000003','inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb)))->>'code','pending_reconciliation','shop C: activation is refused while a stock count is unreconciled');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='54900000-0000-4000-8000-000000000003'),0,'shop C stays unactivated');
-- ====================== shop D: an anomalous session ordering is still refused ======================
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000006');
select lives_ok($$select public.open_shop_session('54920000-0000-4000-8000-000000000007','54900000-0000-4000-8000-000000000004')$$,'shop D: prior session opens');
select lives_ok($$select public.activate_shop_session('54920000-0000-4000-8000-000000000007')$$,'shop D: prior session activates');
select lives_ok($$select public.begin_shop_closing('54920000-0000-4000-8000-000000000007')$$,'shop D: prior session begins closing');
select lives_ok($$select public.close_shop_session('54920000-0000-4000-8000-000000000007')$$,'shop D: prior session closes');
select lives_ok($$select public.open_shop_session('54920000-0000-4000-8000-000000000008','54900000-0000-4000-8000-000000000004')$$,'shop D: the live session opens');
select lives_ok($$select public.activate_shop_session('54920000-0000-4000-8000-000000000008')$$,'shop D: the live session activates');
select is(public.inventory_costing_checkpoint_attest(pg_temp.env(70,'54910000-0000-4000-8000-000000000006','54930000-0000-4000-8000-000000000006','54920000-0000-4000-8000-000000000008','54900000-0000-4000-8000-000000000004','inventory.costing.checkpoint_attest',1,
  jsonb_build_object('knownDeviceCount',2,'evidence','Owner checked both devices')))->>'code','checkpoint_attested','shop D: a normal prior-closed ordering still attests');
reset role;
set local session_replication_role=replica;
update public.shop_sessions set closed_at=clock_timestamp()+interval '1 hour' where id='54920000-0000-4000-8000-000000000007';
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('54910000-0000-4000-8000-000000000006');
select is(public.inventory_costing_checkpoint_attest(pg_temp.env(71,'54910000-0000-4000-8000-000000000006','54930000-0000-4000-8000-000000000006','54920000-0000-4000-8000-000000000008','54900000-0000-4000-8000-000000000004','inventory.costing.checkpoint_attest',1,
  jsonb_build_object('knownDeviceCount',2,'evidence','Owner checked both devices')))->>'code','operational_checkpoint_incomplete','shop D: a live session that opened at or before the latest close is refused');
reset role;
-- ====================== the costing boundary ======================
select is((select count(*)::integer from public.inventory_movements m where m.shop_id='54900000-0000-4000-8000-000000000001' and m.movement_type<>'opening_balance'
  and (m.recorded_at>=(select activated_at from private.inventory_costing_activations where shop_id='54900000-0000-4000-8000-000000000001')) <> exists(select 1 from private.inventory_cost_entries e where e.shop_id=m.shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement')),0,
  'in the activated shop a movement is costed exactly when it was recorded at or after the activation');
select ok(position('for update' in substr(pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure),
    position('from public.products p where p.shop_id=p_shop_id order by p.id' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure)),120))>0
  and position('from public.products p where p.shop_id=p_shop_id order by p.id' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))
    < position('pg_advisory_xact_lock(private.cost_gate_key' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure)),
  'activation locks every product FOR UPDATE before it takes the exclusive costing gate and reads stock');
select ok(position('closed_at is not null and current_session.opened_at<=closed_at' in pg_get_functiondef('public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure))>0,'the attest function keeps the anomaly guard');
select ok(position('closed_at is null or' in pg_get_functiondef('public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure))=0,'the attest function no longer requires a prior closed session');
select ok(position('OPEN_SESSION' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0
  and position('PENDING_OPERATION' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0
  and position('PENDING_RECONCILIATION' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0,
  'the activation itself keeps the open-session, pending-operation and reconciliation refusals');
select ok(not exists(select 1 from pg_trigger where tgrelid='public.inventory_movements'::regclass and tgname='inventory_movements_activation_clock'),'no extra trigger was added to the movement ledger');
-- Lock ORDER, not mere presence: the first product lock must precede the first movement insert in every
-- registered writer's source, and a writer that inserts movements must contain a lock at all.
select is((select array_agg(w.writer_signature order by w.writer_signature) from private.inventory_cost_registered_writers w
  join pg_proc p on p.oid=w.writer_signature::regprocedure
  where p.prosrc ~* 'insert into public\.inventory_movements'
    and (p.prosrc !~* '(inventory_lock_products|from public\.products p where [^;]*for update|from public\.products where [^;]*for update)'
      or length((regexp_split_to_array(p.prosrc,'(inventory_lock_products|from public\.products p where [^;]*for update|from public\.products where [^;]*for update)','i'))[1])
       > length((regexp_split_to_array(p.prosrc,'insert into public\.inventory_movements','i'))[1]))),
  null::text[],'in every registered inventory writer the first product lock precedes the first movement insert');
select is((select count(*)::integer from private.inventory_cost_registered_writers w join pg_proc p on p.oid=w.writer_signature::regprocedure
  where p.prosrc !~* '(inventory_lock_products|from public\.products p where [^;]*for update|from public\.products where [^;]*for update)'),0,
  'every registered inventory writer locks its products FOR UPDATE, so each is serialized with activation');
-- The unregistered-writer net: a function that inserts movements without being registered fails the activation preflight.
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private')
  and p.prosrc ilike '%insert into public.'||'inventory_movements%'
  and not exists(select 1 from private.inventory_cost_registered_writers w where w.writer_signature::regprocedure::oid=p.oid)),0,
  'no unregistered function inserts inventory movements');

select * from finish();
rollback;
