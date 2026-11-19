begin;
select no_plan();

-- CROSS-SHOP ISOLATION (CEO decision 1, review finding 1). Preparing a new shop for closing must never change how
-- any other shop closes; the begin-closing preflight stays authoritative but is enabled only by the operator's
-- explicit deployment gate. Also: the cash cutover write token is single-use and survives no handled failure
-- (finding 8), and the activation choke accepts only the narrow history-free automatic shape.

set local session_replication_role = replica;
truncate public.shops cascade;
delete from auth.users;
set local session_replication_role = origin;

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('55000000-0000-4000-8000-000000000001','authenticated','authenticated','iso-l1-owner@example.test','',now(),'{}','{}'),
 ('55000000-0000-4000-8000-000000000002','authenticated','authenticated','iso-l1-worker@example.test','',now(),'{}','{}'),
 ('55000000-0000-4000-8000-000000000003','authenticated','authenticated','iso-n2-owner@example.test','',now(),'{}','{}'),
 ('55000000-0000-4000-8000-000000000004','authenticated','authenticated','iso-n2-worker@example.test','',now(),'{}','{}'),
 ('55000000-0000-4000-8000-000000000005','authenticated','authenticated','iso-l3-owner@example.test','',now(),'{}','{}'),
 ('55000000-0000-4000-8000-000000000006','authenticated','authenticated','iso-l3-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('55000000-0000-4000-8000-0000000000a1','Legacy shop one'),('55000000-0000-4000-8000-0000000000a2','Newly prepared shop'),('55000000-0000-4000-8000-0000000000a3','Legacy shop three');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('55000000-0000-4000-8000-0000000000a1','55000000-0000-4000-8000-000000000001','owner'),('55000000-0000-4000-8000-0000000000a1','55000000-0000-4000-8000-000000000002','worker'),
 ('55000000-0000-4000-8000-0000000000a2','55000000-0000-4000-8000-000000000003','owner'),('55000000-0000-4000-8000-0000000000a2','55000000-0000-4000-8000-000000000004','worker'),
 ('55000000-0000-4000-8000-0000000000a3','55000000-0000-4000-8000-000000000005','owner'),('55000000-0000-4000-8000-0000000000a3','55000000-0000-4000-8000-000000000006','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('55000000-0000-4000-8000-0000000000a1','55030000-0000-4000-8000-000000000001','55000000-0000-4000-8000-000000000001'),('55000000-0000-4000-8000-0000000000a1','55030000-0000-4000-8000-000000000002','55000000-0000-4000-8000-000000000002'),
 ('55000000-0000-4000-8000-0000000000a2','55030000-0000-4000-8000-000000000003','55000000-0000-4000-8000-000000000003'),('55000000-0000-4000-8000-0000000000a2','55030000-0000-4000-8000-000000000004','55000000-0000-4000-8000-000000000004'),
 ('55000000-0000-4000-8000-0000000000a3','55030000-0000-4000-8000-000000000005','55000000-0000-4000-8000-000000000005'),('55000000-0000-4000-8000-0000000000a3','55030000-0000-4000-8000-000000000006','55000000-0000-4000-8000-000000000006');
create function pg_temp.act(a uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',a::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',a,'role','authenticated','aud','authenticated')::text,true);
$$;
revoke all on function pg_temp.act(uuid) from public; grant execute on function pg_temp.act(uuid) to authenticated;
create function pg_temp.env(n integer, actor uuid, device uuid, sess uuid, shop uuid, op_type text, version integer, payload jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',('550c0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'operationType',op_type,'payloadVersion',version,
    'shopId',shop,'actorId',actor,'deviceId',device,'localSequence',n,'shopSessionId',sess,'clientCreatedAt','2026-11-18T10:00:00+02:00','timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',payload);
$$;
revoke all on function pg_temp.env(integer,uuid,uuid,uuid,uuid,text,integer,jsonb) from public; grant execute on function pg_temp.env(integer,uuid,uuid,uuid,uuid,text,integer,jsonb) to authenticated;

select ok(not exists(select 1 from public.closing_regime_activation_gate) and not exists(select 1 from public.closing_regime_activations),
  'precondition: no gate and no activation anywhere');

-- L1: legacy day 1 (count R90), then session 2 open and ACTIVE
set local role authenticated;
select pg_temp.act('55000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('55020000-0000-4000-8000-000000000001','55000000-0000-4000-8000-0000000000a1')$$,'L1: session 1 opens');
select ok((public.record_opening_cash_float('55000000-0000-4000-8000-0000000000a1','55010000-0000-4000-8000-000000000001','55020000-0000-4000-8000-000000000001','10000')->>'amount_cents')='10000','L1: opening float R100');
select lives_ok($$select public.activate_shop_session('55020000-0000-4000-8000-000000000001')$$,'L1: session 1 activates');
select lives_ok($$select public.begin_shop_closing('55020000-0000-4000-8000-000000000001')$$,'L1: legacy closing 1 begins');
select pg_temp.act('55000000-0000-4000-8000-000000000002');
select is(public.cash_count(pg_temp.env(1,'55000000-0000-4000-8000-000000000002','55030000-0000-4000-8000-000000000002','55020000-0000-4000-8000-000000000001','55000000-0000-4000-8000-0000000000a1','cash.count',1,
  jsonb_build_object('countId','55040000-0000-4000-8000-000000000001','countedCents','9000')))->>'code','cash_counted','L1: legacy count');
select pg_temp.act('55000000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session('55020000-0000-4000-8000-000000000001')$$,'L1: legacy close 1');
select lives_ok($$select public.open_shop_session('55020000-0000-4000-8000-000000000002','55000000-0000-4000-8000-0000000000a1')$$,'L1: session 2 opens');
select lives_ok($$select public.activate_shop_session('55020000-0000-4000-8000-000000000002')$$,'L1: session 2 activates');
reset role;

-- L3: legacy day 1 (count R90), then session 2 open and ACTIVE
set local role authenticated;
select pg_temp.act('55000000-0000-4000-8000-000000000005');
select lives_ok($$select public.open_shop_session('55020000-0000-4000-8000-000000000005','55000000-0000-4000-8000-0000000000a3')$$,'L3: session 1 opens');
select ok((public.record_opening_cash_float('55000000-0000-4000-8000-0000000000a3','55010000-0000-4000-8000-000000000003','55020000-0000-4000-8000-000000000005','10000')->>'amount_cents')='10000','L3: opening float R100');
select lives_ok($$select public.activate_shop_session('55020000-0000-4000-8000-000000000005')$$,'L3: session 1 activates');
select lives_ok($$select public.begin_shop_closing('55020000-0000-4000-8000-000000000005')$$,'L3: legacy closing 1 begins');
select pg_temp.act('55000000-0000-4000-8000-000000000006');
select is(public.cash_count(pg_temp.env(3,'55000000-0000-4000-8000-000000000006','55030000-0000-4000-8000-000000000006','55020000-0000-4000-8000-000000000005','55000000-0000-4000-8000-0000000000a3','cash.count',1,
  jsonb_build_object('countId','55040000-0000-4000-8000-000000000003','countedCents','9000')))->>'code','cash_counted','L3: legacy count');
select pg_temp.act('55000000-0000-4000-8000-000000000005');
select lives_ok($$select public.close_shop_session('55020000-0000-4000-8000-000000000005')$$,'L3: legacy close 1');
select lives_ok($$select public.open_shop_session('55020000-0000-4000-8000-000000000006','55000000-0000-4000-8000-0000000000a3')$$,'L3: session 2 opens');
select lives_ok($$select public.activate_shop_session('55020000-0000-4000-8000-000000000006')$$,'L3: session 2 activates');
reset role;


-- A second shop is prepared for closing through the new-shop path while L1 and L3 are legacy and unactivated -------
select is(private.activate_closing_regime_for_new_shop_v1('55000000-0000-4000-8000-0000000000a2','55000000-0000-4000-8000-000000000003')->>'activated','true','N2: prepared through the automatic new-shop path');
select ok(not exists(select 1 from public.closing_regime_activation_gate),
  'ISOLATION: preparing N2 recorded no deployment-wide gate');
select ok(not exists(select 1 from public.closing_regime_activations where shop_id in ('55000000-0000-4000-8000-0000000000a1','55000000-0000-4000-8000-0000000000a3'))
  and not exists(select 1 from public.stock_count_regime_activations where shop_id in ('55000000-0000-4000-8000-0000000000a1','55000000-0000-4000-8000-0000000000a3')),
  'ISOLATION: the legacy shops gained and lost nothing');
select is((select count(*)::integer from public.closing_regime_activations),1,'only N2 is activated');

-- L1 keeps closing normally: legacy v1 path, legacy count, legacy close --------------------------------------
set local role authenticated;
select pg_temp.act('55000000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing('55020000-0000-4000-8000-000000000002')$$,'ISOLATION L1: the existing shop still enters CLOSING after N2 was prepared');
select pg_temp.act('55000000-0000-4000-8000-000000000002');
select is(public.cash_count(pg_temp.env(11,'55000000-0000-4000-8000-000000000002','55030000-0000-4000-8000-000000000002','55020000-0000-4000-8000-000000000002','55000000-0000-4000-8000-0000000000a1','cash.count',1,
  jsonb_build_object('countId','55040000-0000-4000-8000-000000000011','countedCents','9500')))->>'code','cash_counted','ISOLATION L1: its Worker still records the blind legacy count');
select pg_temp.act('55000000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session('55020000-0000-4000-8000-000000000002')$$,'ISOLATION L1: and closes the day');
reset role;
select is((select state::text from public.shop_sessions where id='55020000-0000-4000-8000-000000000002'),'closed','ISOLATION L1: session closed');

-- N2 completes the full blind-count journey: stock count, cash count, normal close ---------------------------
set local role authenticated;
select pg_temp.act('55000000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('55020000-0000-4000-8000-000000000003','55000000-0000-4000-8000-0000000000a2')$$,'N2: Owner opens a session');
select lives_ok($$select public.activate_shop_session('55020000-0000-4000-8000-000000000003')$$,'N2: and activates it');
select lives_ok($$select public.create_product('55050000-0000-4000-8000-000000000001','55000000-0000-4000-8000-0000000000a2','Iso product','physical','each','fixed','55060000-0000-4000-8000-000000000001',1000)$$,'N2: one stocked product');
select is(public.inventory_opening_balance(pg_temp.env(20,'55000000-0000-4000-8000-000000000003','55030000-0000-4000-8000-000000000003','55020000-0000-4000-8000-000000000003','55000000-0000-4000-8000-0000000000a2','inventory.opening_balance',1,
  jsonb_build_object('openingId','55070000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','55080000-0000-4000-8000-000000000001','productId','55050000-0000-4000-8000-000000000001','quantityThousandths','5000')))))->>'code',
  'opening_recorded','N2: opening stock 5');
select pg_temp.act('55000000-0000-4000-8000-000000000004');
select lives_ok($$select public.begin_shop_closing_v2('55020000-0000-4000-8000-000000000003',3)$$,'N2 STEP 1: the Worker starts closing');
create temporary table n2_ctx(result jsonb);
insert into n2_ctx select public.get_cash_count_context('55000000-0000-4000-8000-0000000000a2','55020000-0000-4000-8000-000000000003');
select ok((select result ? 'contextId' from n2_ctx) and not (select result ? 'expectedCents' from n2_ctx),'N2 STEP 2: the BLIND cash context loads and hides expected cash');
create temporary table n2_scope(result jsonb);
insert into n2_scope select public.list_count_scope('55000000-0000-4000-8000-0000000000a2','55020000-0000-4000-8000-000000000003');
select is((public.stock_count_submit(pg_temp.env(21,'55000000-0000-4000-8000-000000000004','55030000-0000-4000-8000-000000000004','55020000-0000-4000-8000-000000000003','55000000-0000-4000-8000-0000000000a2','stock.count_submit',1,
  jsonb_build_object('countId','55090000-0000-4000-8000-000000000001','closingAttemptSeq',((select result->'blindContext' from n2_scope)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from n2_scope),'localUnsyncedPhysicalCount',0,
    'lines',jsonb_build_array(jsonb_build_object('productId','55050000-0000-4000-8000-000000000001','unitCode','each',
      'entryMarker','entered','countedQuantityThousandths','5000')))))->>'code'),'stock_count_recorded','N2 STEP 3: the blind stock count is recorded');
select is((public.cash_count(pg_temp.env(22,'55000000-0000-4000-8000-000000000004','55030000-0000-4000-8000-000000000004','55020000-0000-4000-8000-000000000003','55000000-0000-4000-8000-0000000000a2','cash.count',2,
  jsonb_build_object('countId','55090000-0000-4000-8000-000000000002','countedCents','0','blindContext',(select result from n2_ctx),
    'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))))->>'code'),
  'cash_counted','N2 STEP 4: the blind cash count is recorded');
select lives_ok($$select public.close_shop_session_v2('55020000-0000-4000-8000-000000000003',((select result from n2_ctx)->>'closingAttemptSeq')::integer,
  '550d0000-0000-4000-8000-000000000001',jsonb_build_object('countId','55090000-0000-4000-8000-000000000002'))$$,'N2 STEP 5: normal close');
reset role;
select is((select state::text from public.shop_sessions where id='55020000-0000-4000-8000-000000000003'),'closed','N2: session closed');

-- Only now does the operator enable the deployment gate: the preflight becomes authoritative for unactivated shops -----
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select throws_ok($$select public.enable_closing_regime_activation('automatic-new-shop-v1','55000000-0000-4000-8000-000000000001')$$,'42501','not_authorized',
  'RESERVED: the operator cannot enable the gate under the superseded automatic version, which the preflight ignores');
reset role;
select is((select count(*)::integer from public.closing_regime_activation_gate),0,'RESERVED: the refused attempt recorded no gate');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.enable_closing_regime_activation('iso-test-v1','55000000-0000-4000-8000-000000000001')->>'enabled','true','the operator enables the gate explicitly');
reset role;
set local role authenticated;
select pg_temp.act('55000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('55020000-0000-4000-8000-000000000004','55000000-0000-4000-8000-0000000000a1')$$,'L1: Owner opens session 3');
select lives_ok($$select public.activate_shop_session('55020000-0000-4000-8000-000000000004')$$,'L1: and activates it');
select pg_temp.act('55000000-0000-4000-8000-000000000002');
select throws_ok($$select public.begin_shop_closing_v2('55020000-0000-4000-8000-000000000004',3)$$,'P0001','closing_not_activated','GATE ENABLED BY THE OPERATOR: an unactivated shop is refused before any state change');
select pg_temp.act('55000000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('55020000-0000-4000-8000-000000000007','55000000-0000-4000-8000-0000000000a2')$$,'N2: next-day session opens');
select lives_ok($$select public.activate_shop_session('55020000-0000-4000-8000-000000000007')$$,'N2: and activates');
select pg_temp.act('55000000-0000-4000-8000-000000000004');
select lives_ok($$select public.begin_shop_closing_v2('55020000-0000-4000-8000-000000000007',3)$$,'ISOLATION N2: the prepared shop still enters CLOSING with the gate on');
reset role;
select is((select state::text from public.shop_sessions where id='55020000-0000-4000-8000-000000000004'),'active','L1 stayed ACTIVE after the refusal');

-- Legacy cash-history integrity: the operator activation anchors L1's latest verified legacy count (R95) -------------
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.activate_stock_count_regime('55000000-0000-4000-8000-0000000000a1','55000000-0000-4000-8000-000000000001')->>'activated','true','the operator activates L1');
reset role;
select is((select anchor_counted_cents from public.cash_regime_cutover_anchors where shop_id='55000000-0000-4000-8000-0000000000a1'),9500::bigint,'LEGACY CASH: L1 is anchored to its R95 verified legacy count');
select is((select count(*)::integer from public.cash_counts where shop_id='55000000-0000-4000-8000-0000000000a1' and count_regime=1),2,'LEGACY CASH: both legacy counts are untouched');
select ok(not exists(select 1 from public.cash_regime_cutover_anchors where shop_id in ('55000000-0000-4000-8000-0000000000a2')),'LEGACY CASH: the prepared shop has no legacy anchor');
set local role authenticated;
select pg_temp.act('55000000-0000-4000-8000-000000000002');
select lives_ok($$select public.begin_shop_closing_v2('55020000-0000-4000-8000-000000000004',3)$$,'L1: once activated, its Worker closes through the blind-count regime');
reset role;

-- FINDING 8: the cash cutover write token is single-use and is not left elevated by a handled failure ------------
select ok(current_setting('avyl.cash_cutover_write', true) is distinct from 'trusted','TOKEN: not elevated before the test');
do $$
begin
  begin
    -- selected_by does not exist in auth.users: the foreign key fails AFTER the guard has authorised the row.
    perform private.record_cash_cutover_anchor_v1('55000000-0000-4000-8000-0000000000a3','55ffffff-ffff-4fff-8fff-ffffffffffff');
    raise exception 'expected the recorder to fail';
  exception when foreign_key_violation then null;
  end;
end $$;
select ok(current_setting('avyl.cash_cutover_write', true) is distinct from 'trusted','TOKEN: a handled recorder failure leaves the write token unelevated');
select is((select count(*)::integer from public.cash_regime_cutover_anchors where shop_id='55000000-0000-4000-8000-0000000000a3'),0,'TOKEN: the failed recorder wrote no anchor');
select throws_ok($$insert into public.cash_regime_cutover_anchors(shop_id,anchor_count_id,anchor_session_id,anchor_counted_cents,selected_by)
  select '55000000-0000-4000-8000-0000000000a3',c.id,c.shop_session_id,c.counted_cents,'55000000-0000-4000-8000-000000000005' from public.cash_counts c where c.shop_id='55000000-0000-4000-8000-0000000000a3' and c.count_regime=1$$,
  '42501',null,'TOKEN: a direct insert after the handled failure is refused (immutable, written only at activation)');
select set_config('avyl.cash_cutover_write','trusted',true);
insert into public.cash_regime_cutover_anchors(shop_id,anchor_count_id,anchor_session_id,anchor_counted_cents,selected_by)
  select '55000000-0000-4000-8000-0000000000a3',c.id,c.shop_session_id,c.counted_cents,'55000000-0000-4000-8000-000000000005' from public.cash_counts c where c.shop_id='55000000-0000-4000-8000-0000000000a3' and c.count_regime=1;
select is((select count(*)::integer from public.cash_regime_cutover_anchors where shop_id='55000000-0000-4000-8000-0000000000a3'),1,'TOKEN: one authorised insert is accepted');
select ok(current_setting('avyl.cash_cutover_write', true) is distinct from 'trusted','TOKEN: the guard spent the token with that row');
select throws_ok($$insert into public.cash_regime_cutover_anchors(shop_id,anchor_count_id,anchor_session_id,anchor_counted_cents,selected_by)
  select '55000000-0000-4000-8000-0000000000a3',c.id,c.shop_session_id,c.counted_cents,'55000000-0000-4000-8000-000000000005' from public.cash_counts c where c.shop_id='55000000-0000-4000-8000-0000000000a3' and c.count_regime=1$$,
  '42501',null,'TOKEN: a second insert in the same transaction needs a new authorisation (single-use)');

-- The activation choke accepts only the narrow history-free automatic shape -------------------------------------------
select set_config('avyl.closing_regime_activation','new_shop',true);
select throws_ok($$insert into public.closing_regime_activations(shop_id,boundary_session_id,boundary_closing_attempt_seq,boundary_history_seq,activated_by,capability_version)
  values ('55000000-0000-4000-8000-0000000000a3','55020000-0000-4000-8000-000000000006',null,null,'55000000-0000-4000-8000-000000000005','automatic-new-shop-v1')$$,'P0001','closing_regime_activation_not_enabled',
  'CHOKE: the automatic token cannot write a row that has a boundary session (a shop with history needs the operator path)');
select set_config('avyl.closing_regime_activation','untrusted',true);
select throws_ok($$insert into public.closing_regime_activations(shop_id,boundary_session_id,boundary_closing_attempt_seq,boundary_history_seq,activated_by,capability_version)
  values ('55000000-0000-4000-8000-0000000000a3',null,null,null,'55000000-0000-4000-8000-000000000005','x')$$,'P0001','closing_regime_activation_not_enabled','CHOKE: any other token is refused');
select set_config('avyl.closing_regime_activation','',true);
select throws_ok($$insert into public.closing_regime_activations(shop_id,boundary_session_id,boundary_closing_attempt_seq,boundary_history_seq,activated_by,capability_version)
  values ('55000000-0000-4000-8000-0000000000a3',null,null,null,'55000000-0000-4000-8000-000000000005','x')$$,'P0001','closing_regime_activation_not_enabled','CHOKE: no token is refused');
select throws_ok($$update public.closing_regime_activations set capability_version='x'$$,'42501',null,'CHOKE: activations stay immutable');

select * from finish();
rollback;
