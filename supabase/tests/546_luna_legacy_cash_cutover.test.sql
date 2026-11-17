begin;
select no_plan();

-- Legacy cash carry-forward at closing-regime cutover: immutable provenance-linked anchor, continuity with the
-- legacy engine, no history rewritten, regime-2 precedence, unknown stays unknown, guard pins unchanged in meaning.

-- Privilege and shape ------------------------------------------------------------------------------------
select ok(not has_table_privilege('authenticated','public.cash_regime_cutover_anchors','select')
  and not has_table_privilege('service_role','public.cash_regime_cutover_anchors','insert')
  and (select relrowsecurity and relforcerowsecurity from pg_class where oid='public.cash_regime_cutover_anchors'::regclass),
  'the anchor table is RLS-protected with no API grants');
select ok(not has_function_privilege('authenticated','private.record_cash_cutover_anchor_v1(uuid,uuid)','execute')
  and not has_function_privilege('authenticated','private.select_legacy_cash_anchor_v1(uuid)','execute')
  and not has_function_privilege('service_role','private.record_cash_cutover_anchor_v1(uuid,uuid)','execute'),
  'no API role can call the selector or the recorder');
select ok(has_function_privilege('authenticated','public.owner_cash_cutover_provenance_v1(uuid)','execute')
  and not has_function_privilege('anon','public.owner_cash_cutover_provenance_v1(uuid)','execute'),
  'the provenance reader is authenticated-only');
select ok((select bool_and(prosecdef and proconfig @> array['search_path=""']) from pg_proc where oid in (
  'private.record_cash_cutover_anchor_v1(uuid,uuid)'::regprocedure,'private.select_legacy_cash_anchor_v1(uuid)'::regprocedure,
  'private.guard_cash_cutover_anchor()'::regprocedure,'public.owner_cash_cutover_provenance_v1(uuid)'::regprocedure)),
  'new SECURITY DEFINER functions pin an empty search_path');

-- Guard pins equal the digest of the live function (cannot drift) ------------------------------------------
select is(encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  '9efdd6b45aaa4ac079b735128711270166f82c00d07cb922da666c17abf265a9','cash_session_basis equals the reviewed digest');
select ok(pg_get_functiondef('private.assert_closing_regime_capabilities_sprint13pre()'::regprocedure) like '%9efdd6b45aaa4ac079b735128711270166f82c00d07cb922da666c17abf265a9%'
  and pg_get_functiondef('private.assert_closing_regime_capabilities_sprint13pre()'::regprocedure) not like '%f7556ac8a905f0d1439d1d172a92b73e00129d02388b284b65837944efa45dd4%',
  'the closing capability guard is pinned to the reviewed digest and holds no stale pin');
select ok(pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure) like '%9efdd6b45aaa4ac079b735128711270166f82c00d07cb922da666c17abf265a9%'
  and pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure) not like '%f7556ac8a905f0d1439d1d172a92b73e00129d02388b284b65837944efa45dd4%',
  'the sale-correction guard is pinned to the reviewed digest and holds no stale pin');
select lives_ok($$select private.assert_closing_regime_capabilities()$$,'the platform capability assertion passes with the re-pinned guards');

-- Fixtures ----------------------------------------------------------------------------------------------------
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54600000-0000-4000-8000-000000000001','authenticated','authenticated','cut-owner@example.test','',now(),'{}','{}'),
 ('54600000-0000-4000-8000-000000000002','authenticated','authenticated','cut-worker@example.test','',now(),'{}','{}'),
 ('54600000-0000-4000-8000-000000000003','authenticated','authenticated','cut2-owner@example.test','',now(),'{}','{}'),
 ('54600000-0000-4000-8000-000000000004','authenticated','authenticated','cut2-worker@example.test','',now(),'{}','{}'),
 ('54600000-0000-4000-8000-000000000005','authenticated','authenticated','cut3-owner@example.test','',now(),'{}','{}'),
 ('54600000-0000-4000-8000-000000000006','authenticated','authenticated','cut3-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('54600000-0000-4000-8000-0000000000a1','Cutover shop with counts'),
 ('54600000-0000-4000-8000-0000000000a2','Cutover shop float only'),
 ('54600000-0000-4000-8000-0000000000a3','Cutover shop closing at activation');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54600000-0000-4000-8000-0000000000a1','54600000-0000-4000-8000-000000000001','owner'),
 ('54600000-0000-4000-8000-0000000000a1','54600000-0000-4000-8000-000000000002','worker'),
 ('54600000-0000-4000-8000-0000000000a2','54600000-0000-4000-8000-000000000003','owner'),
 ('54600000-0000-4000-8000-0000000000a2','54600000-0000-4000-8000-000000000004','worker'),
 ('54600000-0000-4000-8000-0000000000a3','54600000-0000-4000-8000-000000000005','owner'),
 ('54600000-0000-4000-8000-0000000000a3','54600000-0000-4000-8000-000000000006','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('54600000-0000-4000-8000-0000000000a1','54630000-0000-4000-8000-000000000001','54600000-0000-4000-8000-000000000001'),
 ('54600000-0000-4000-8000-0000000000a1','54630000-0000-4000-8000-000000000002','54600000-0000-4000-8000-000000000002'),
 ('54600000-0000-4000-8000-0000000000a2','54630000-0000-4000-8000-000000000003','54600000-0000-4000-8000-000000000003'),
 ('54600000-0000-4000-8000-0000000000a3','54630000-0000-4000-8000-000000000005','54600000-0000-4000-8000-000000000005'),
 ('54600000-0000-4000-8000-0000000000a3','54630000-0000-4000-8000-000000000006','54600000-0000-4000-8000-000000000006');
create function pg_temp.act(a uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',a::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',a,'role','authenticated','aud','authenticated')::text,true);
$$;
revoke all on function pg_temp.act(uuid) from public; grant execute on function pg_temp.act(uuid) to authenticated;
create function pg_temp.env(n integer, actor uuid, device uuid, sess uuid, shop uuid, op_type text, version integer, payload jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',('546c0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'operationType',op_type,'payloadVersion',version,
    'shopId',shop,'actorId',actor,'deviceId',device,'localSequence',n,'shopSessionId',sess,'clientCreatedAt','2026-11-17T10:00:00+02:00','timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',payload);
$$;
revoke all on function pg_temp.env(integer,uuid,uuid,uuid,uuid,text,integer,jsonb) from public; grant execute on function pg_temp.env(integer,uuid,uuid,uuid,uuid,text,integer,jsonb) to authenticated;

-- LEGACY HISTORY, shop A: float R100, legacy counts R90 and R95, then session 3 open ------------------------------
set local role authenticated;
select pg_temp.act('54600000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-000000000001','54600000-0000-4000-8000-0000000000a1')$$,'A: session 1 opens');
select ok((public.record_opening_cash_float('54600000-0000-4000-8000-0000000000a1','54610000-0000-4000-8000-000000000001','54620000-0000-4000-8000-000000000001','10000')->>'amount_cents')='10000','A: opening float R100');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-000000000001')$$,'A: session 1 activates');
select lives_ok($$select public.begin_shop_closing('54620000-0000-4000-8000-000000000001')$$,'A: legacy closing begins');
select pg_temp.act('54600000-0000-4000-8000-000000000002');
select is(public.cash_count(pg_temp.env(1,'54600000-0000-4000-8000-000000000002','54630000-0000-4000-8000-000000000002','54620000-0000-4000-8000-000000000001','54600000-0000-4000-8000-0000000000a1','cash.count',1,
  jsonb_build_object('countId','54640000-0000-4000-8000-000000000001','countedCents','9000')))->>'code','cash_counted','A: legacy count R90');
select pg_temp.act('54600000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session('54620000-0000-4000-8000-000000000001')$$,'A: legacy close 1');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-000000000002','54600000-0000-4000-8000-0000000000a1')$$,'A: session 2 opens');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-000000000002')$$,'A: session 2 activates');
select lives_ok($$select public.begin_shop_closing('54620000-0000-4000-8000-000000000002')$$,'A: legacy closing 2 begins');
select pg_temp.act('54600000-0000-4000-8000-000000000002');
select is(public.cash_count(pg_temp.env(2,'54600000-0000-4000-8000-000000000002','54630000-0000-4000-8000-000000000002','54620000-0000-4000-8000-000000000002','54600000-0000-4000-8000-0000000000a1','cash.count',1,
  jsonb_build_object('countId','54640000-0000-4000-8000-000000000002','countedCents','9500')))->>'code','cash_counted','A: legacy count R95');
select pg_temp.act('54600000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session('54620000-0000-4000-8000-000000000002')$$,'A: legacy close 2');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-000000000003','54600000-0000-4000-8000-0000000000a1')$$,'A: session 3 opens');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-000000000003')$$,'A: session 3 activates');
reset role;

select is((select row(basis_cents,basis_source)::text from private.cash_session_basis('54600000-0000-4000-8000-0000000000a1','54620000-0000-4000-8000-000000000003')),
  '(9500,prior_count)','A: the LEGACY basis for session 3 is R95.00 from the last verified count');
select set_config('cut.hist_before',(select md5(coalesce(string_agg(row(c.*)::text,'|' order by c.id),'')) from public.cash_counts c where c.shop_id='54600000-0000-4000-8000-0000000000a1')
  ||'/'||(select md5(coalesce(string_agg(row(m.*)::text,'|' order by m.id),'')) from public.cash_movements m where m.shop_id='54600000-0000-4000-8000-0000000000a1')
  ||'/'||(select md5(coalesce(string_agg(row(f.*)::text,'|' order by f.id),'')) from public.cash_opening_floats f where f.shop_id='54600000-0000-4000-8000-0000000000a1')
  ||'/'||(select md5(coalesce(string_agg(row(s.*)::text,'|' order by s.id),'')) from public.shop_sessions s where s.shop_id='54600000-0000-4000-8000-0000000000a1')
  ,true);

-- LEGACY HISTORY of the other shops is built BEFORE the deployment gate is enabled (once the gate is on, an
-- unactivated shop can no longer enter CLOSING, by migration 20261117130000).
-- Shop B: opening float only, no counts: no anchor, basis unchanged (no float or count is ever created) --------------------
set local role authenticated;
select pg_temp.act('54600000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000b1','54600000-0000-4000-8000-0000000000a2')$$,'B: session opens');
select ok((public.record_opening_cash_float('54600000-0000-4000-8000-0000000000a2','54610000-0000-4000-8000-0000000000b1','54620000-0000-4000-8000-0000000000b1','20000')->>'amount_cents')='20000','B: opening float R200');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-0000000000b1')$$,'B: session activates');
reset role;
select is((select row(basis_cents,basis_source)::text from private.cash_session_basis('54600000-0000-4000-8000-0000000000a2','54620000-0000-4000-8000-0000000000b1')),'(20000,opening_float)','B: the legacy basis is the float');
-- Shop C: activated while CLOSING: the grandfathered attempt is untouched, the anchor is the latest CLOSED session ---------
set local role authenticated;
select pg_temp.act('54600000-0000-4000-8000-000000000005');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000c1','54600000-0000-4000-8000-0000000000a3')$$,'C: session 1 opens');
select ok((public.record_opening_cash_float('54600000-0000-4000-8000-0000000000a3','54610000-0000-4000-8000-0000000000c1','54620000-0000-4000-8000-0000000000c1','10000')->>'amount_cents')='10000','C: opening float');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-0000000000c1')$$,'C: session 1 activates');
select lives_ok($$select public.begin_shop_closing('54620000-0000-4000-8000-0000000000c1')$$,'C: legacy closing 1');
select pg_temp.act('54600000-0000-4000-8000-000000000006');
select is(public.cash_count(pg_temp.env(31,'54600000-0000-4000-8000-000000000006','54630000-0000-4000-8000-000000000006','54620000-0000-4000-8000-0000000000c1','54600000-0000-4000-8000-0000000000a3','cash.count',1,
  jsonb_build_object('countId','54640000-0000-4000-8000-0000000000c1','countedCents','8000')))->>'code','cash_counted','C: legacy count R80');
select pg_temp.act('54600000-0000-4000-8000-000000000005');
select lives_ok($$select public.close_shop_session('54620000-0000-4000-8000-0000000000c1')$$,'C: legacy close 1');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000c2','54600000-0000-4000-8000-0000000000a3')$$,'C: session 2 opens');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-0000000000c2')$$,'C: session 2 activates');
select lives_ok($$select public.begin_shop_closing('54620000-0000-4000-8000-0000000000c2')$$,'C: legacy closing 2 begins');
select pg_temp.act('54600000-0000-4000-8000-000000000006');
select is(public.cash_count(pg_temp.env(32,'54600000-0000-4000-8000-000000000006','54630000-0000-4000-8000-000000000006','54620000-0000-4000-8000-0000000000c2','54600000-0000-4000-8000-0000000000a3','cash.count',1,
  jsonb_build_object('countId','54640000-0000-4000-8000-0000000000c2','countedCents','8500')))->>'code','cash_counted','C: legacy count R85 for the in-progress attempt');
reset role;
-- Shop D: history includes a closed session of UNKNOWN order: no anchor, explicit unknown ------------------------------------------
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54600000-0000-4000-8000-000000000007','authenticated','authenticated','cut4-owner@example.test','',now(),'{}','{}'),
 ('54600000-0000-4000-8000-000000000008','authenticated','authenticated','cut4-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54600000-0000-4000-8000-0000000000a4','Cutover shop unknown order');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54600000-0000-4000-8000-0000000000a4','54600000-0000-4000-8000-000000000007','owner'),
 ('54600000-0000-4000-8000-0000000000a4','54600000-0000-4000-8000-000000000008','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('54600000-0000-4000-8000-0000000000a4','54630000-0000-4000-8000-000000000008','54600000-0000-4000-8000-000000000008');
set local role authenticated;
select pg_temp.act('54600000-0000-4000-8000-000000000007');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000d1','54600000-0000-4000-8000-0000000000a4')$$,'D: session 1 opens');
select ok((public.record_opening_cash_float('54600000-0000-4000-8000-0000000000a4','54610000-0000-4000-8000-0000000000d1','54620000-0000-4000-8000-0000000000d1','10000')->>'amount_cents')='10000','D: opening float');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-0000000000d1')$$,'D: session 1 activates');
select lives_ok($$select public.begin_shop_closing('54620000-0000-4000-8000-0000000000d1')$$,'D: legacy closing');
select pg_temp.act('54600000-0000-4000-8000-000000000008');
select is(public.cash_count(pg_temp.env(41,'54600000-0000-4000-8000-000000000008','54630000-0000-4000-8000-000000000008','54620000-0000-4000-8000-0000000000d1','54600000-0000-4000-8000-0000000000a4','cash.count',1,
  jsonb_build_object('countId','54640000-0000-4000-8000-0000000000d1','countedCents','7000')))->>'code','cash_counted','D: legacy count R70');
select pg_temp.act('54600000-0000-4000-8000-000000000007');
select lives_ok($$select public.close_shop_session('54620000-0000-4000-8000-0000000000d1')$$,'D: legacy close');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000d2','54600000-0000-4000-8000-0000000000a4')$$,'D: session 2 opens');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-0000000000d2')$$,'D: session 2 activates');
reset role;
-- A pre-11.4b session whose order could not be proven (backfill state). New rows cannot be created this way, so the
-- fixture bypasses the lifecycle triggers inside this rolled-back transaction only.
set local session_replication_role = replica;
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date,closed_at,closed_by,session_ordinal,session_order_basis)
  values ('54620000-0000-4000-8000-0000000000d9','54600000-0000-4000-8000-0000000000a4','closed',now()-interval '30 days','54600000-0000-4000-8000-000000000007',current_date-30,now()-interval '29 days','54600000-0000-4000-8000-000000000007',null,'unknown');
set local session_replication_role = origin;
-- D1: the unknown-order session holds NO cash facts: continuity is preserved (anchor = the known-order R70 count).
select is((select counted_cents from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a4')),7000::bigint,
  'D: an empty unknown-order session does not stop the selector from choosing the R70 count');
-- D2: give it a cash movement. Now it could sit between the anchor and the next session, so the selector refuses.
set local session_replication_role = replica;
insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
  values ('54600000-0000-4000-8000-0000000000a4','54660000-0000-4000-8000-0000000000d9','54620000-0000-4000-8000-0000000000d9','54600000-0000-4000-8000-000000000007','cash_expense',500,'out','54670000-0000-4000-8000-0000000000d9');
set local session_replication_role = origin;
select is((select count(*)::integer from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a4')),0,
  'I6 D: an unknown-order session that holds cash facts makes the selector refuse');

-- Shop E: closed sessions whose ordinal order and opened_at order DISAGREE: the order is unreliable, nothing is anchored ----------
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54600000-0000-4000-8000-000000000009','authenticated','authenticated','cut5-owner@example.test','',now(),'{}','{}'),
 ('54600000-0000-4000-8000-00000000000a','authenticated','authenticated','cut5-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54600000-0000-4000-8000-0000000000a5','Cutover shop divergent order');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54600000-0000-4000-8000-0000000000a5','54600000-0000-4000-8000-000000000009','owner'),
 ('54600000-0000-4000-8000-0000000000a5','54600000-0000-4000-8000-00000000000a','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('54600000-0000-4000-8000-0000000000a5','54630000-0000-4000-8000-00000000000a','54600000-0000-4000-8000-00000000000a');
set local role authenticated;
select pg_temp.act('54600000-0000-4000-8000-000000000009');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000e1','54600000-0000-4000-8000-0000000000a5')$$,'E: session 1 opens');
select ok((public.record_opening_cash_float('54600000-0000-4000-8000-0000000000a5','54610000-0000-4000-8000-0000000000e1','54620000-0000-4000-8000-0000000000e1','10000')->>'amount_cents')='10000','E: opening float');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-0000000000e1')$$,'E: session 1 activates');
select lives_ok($$select public.begin_shop_closing('54620000-0000-4000-8000-0000000000e1')$$,'E: legacy closing 1');
select pg_temp.act('54600000-0000-4000-8000-00000000000a');
select is(public.cash_count(pg_temp.env(51,'54600000-0000-4000-8000-00000000000a','54630000-0000-4000-8000-00000000000a','54620000-0000-4000-8000-0000000000e1','54600000-0000-4000-8000-0000000000a5','cash.count',1,
  jsonb_build_object('countId','54640000-0000-4000-8000-0000000000e1','countedCents','6000')))->>'code','cash_counted','E: legacy count R60');
select pg_temp.act('54600000-0000-4000-8000-000000000009');
select lives_ok($$select public.close_shop_session('54620000-0000-4000-8000-0000000000e1')$$,'E: legacy close 1');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000e2','54600000-0000-4000-8000-0000000000a5')$$,'E: session 2 opens');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-0000000000e2')$$,'E: session 2 activates');
select lives_ok($$select public.begin_shop_closing('54620000-0000-4000-8000-0000000000e2')$$,'E: legacy closing 2');
select pg_temp.act('54600000-0000-4000-8000-00000000000a');
select is(public.cash_count(pg_temp.env(52,'54600000-0000-4000-8000-00000000000a','54630000-0000-4000-8000-00000000000a','54620000-0000-4000-8000-0000000000e2','54600000-0000-4000-8000-0000000000a5','cash.count',1,
  jsonb_build_object('countId','54640000-0000-4000-8000-0000000000e2','countedCents','6500')))->>'code','cash_counted','E: legacy count R65');
select pg_temp.act('54600000-0000-4000-8000-000000000009');
select lives_ok($$select public.close_shop_session('54620000-0000-4000-8000-0000000000e2')$$,'E: legacy close 2');
reset role;
select is((select counted_cents from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a5')),6500::bigint,'E: with agreeing orders the selector picks the latest (R65)');
-- Make the clock order disagree with the ordinal order (maintenance-style fixture, rolled back with the test).
set local session_replication_role = replica;
update public.shop_sessions set opened_at = (select opened_at from public.shop_sessions where id = '54620000-0000-4000-8000-0000000000e1') - interval '1 day' where id = '54620000-0000-4000-8000-0000000000e2';
set local session_replication_role = origin;
select is((select count(*)::integer from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a5')),0,
  'E: when ordinal order and opened_at order disagree, the selector refuses to choose (no wrong-count risk)');
-- Tie: both closed sessions share an opened_at (ordinal order and (opened_at,id) order agree, so only the tie guard can fire).
set local session_replication_role = replica;
update public.shop_sessions set opened_at = (select opened_at from public.shop_sessions where id = '54620000-0000-4000-8000-0000000000e1')
  where id = '54620000-0000-4000-8000-0000000000e2';
set local session_replication_role = origin;
select is((select count(*)::integer from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a5')),0,
  'E: two closed sessions with the same opened_at make the legacy ranking ambiguous, so the selector refuses to choose');


-- Shop F: a closed session that does not precede the session still open at activation (clock anomaly): nothing is anchored ----
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54600000-0000-4000-8000-00000000000b','authenticated','authenticated','cut6-owner@example.test','',now(),'{}','{}'),
 ('54600000-0000-4000-8000-00000000000c','authenticated','authenticated','cut6-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54600000-0000-4000-8000-0000000000a6','Cutover shop boundary order');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54600000-0000-4000-8000-0000000000a6','54600000-0000-4000-8000-00000000000b','owner'),
 ('54600000-0000-4000-8000-0000000000a6','54600000-0000-4000-8000-00000000000c','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('54600000-0000-4000-8000-0000000000a6','54630000-0000-4000-8000-00000000000c','54600000-0000-4000-8000-00000000000c');
set local role authenticated;
select pg_temp.act('54600000-0000-4000-8000-00000000000b');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000f1','54600000-0000-4000-8000-0000000000a6')$$,'F: session 1 opens');
select ok((public.record_opening_cash_float('54600000-0000-4000-8000-0000000000a6','54610000-0000-4000-8000-0000000000f1','54620000-0000-4000-8000-0000000000f1','10000')->>'amount_cents')='10000','F: opening float');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-0000000000f1')$$,'F: session 1 activates');
select lives_ok($$select public.begin_shop_closing('54620000-0000-4000-8000-0000000000f1')$$,'F: legacy closing 1');
select pg_temp.act('54600000-0000-4000-8000-00000000000c');
select is(public.cash_count(pg_temp.env(61,'54600000-0000-4000-8000-00000000000c','54630000-0000-4000-8000-00000000000c','54620000-0000-4000-8000-0000000000f1','54600000-0000-4000-8000-0000000000a6','cash.count',1,
  jsonb_build_object('countId','54640000-0000-4000-8000-0000000000f1','countedCents','5000')))->>'code','cash_counted','F: legacy count R50');
select pg_temp.act('54600000-0000-4000-8000-00000000000b');
select lives_ok($$select public.close_shop_session('54620000-0000-4000-8000-0000000000f1')$$,'F: legacy close 1');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000f2','54600000-0000-4000-8000-0000000000a6')$$,'F: session 2 opens and stays open (the activation boundary)');
reset role;
select is((select counted_cents from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a6')),5000::bigint,'F: in healthy order the selector picks the R50 count that precedes the open session');
set local session_replication_role = replica;
update public.shop_sessions set opened_at = (select opened_at from public.shop_sessions where id = '54620000-0000-4000-8000-0000000000f1') - interval '1 day'
  where id = '54620000-0000-4000-8000-0000000000f2';
set local session_replication_role = origin;
select is((select count(*)::integer from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a6')),0,
  'F: a closed session that does not precede the boundary session makes the selector refuse to choose');
set local session_replication_role = replica;
update public.shop_sessions set opened_at = (select opened_at from public.shop_sessions where id = '54620000-0000-4000-8000-0000000000f1')
  where id = '54620000-0000-4000-8000-0000000000f2';
set local session_replication_role = origin;
select is((select count(*)::integer from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a6')),0,
  'F: an opened_at tie with the boundary session also makes the selector refuse');


-- Shop G: IDLE at activation (no session open): a future-dated closed session cannot be proven to precede the next session ----
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54600000-0000-4000-8000-00000000000d','authenticated','authenticated','cut7-owner@example.test','',now(),'{}','{}'),
 ('54600000-0000-4000-8000-00000000000e','authenticated','authenticated','cut7-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54600000-0000-4000-8000-0000000000a7','Cutover shop idle');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54600000-0000-4000-8000-0000000000a7','54600000-0000-4000-8000-00000000000d','owner'),
 ('54600000-0000-4000-8000-0000000000a7','54600000-0000-4000-8000-00000000000e','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('54600000-0000-4000-8000-0000000000a7','54630000-0000-4000-8000-00000000000e','54600000-0000-4000-8000-00000000000e');
set local role authenticated;
select pg_temp.act('54600000-0000-4000-8000-00000000000d');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-0000000000a7','54600000-0000-4000-8000-0000000000a7')$$,'G: session opens');
select ok((public.record_opening_cash_float('54600000-0000-4000-8000-0000000000a7','54610000-0000-4000-8000-0000000000a7','54620000-0000-4000-8000-0000000000a7','10000')->>'amount_cents')='10000','G: opening float');
select lives_ok($$select public.activate_shop_session('54620000-0000-4000-8000-0000000000a7')$$,'G: session activates');
select lives_ok($$select public.begin_shop_closing('54620000-0000-4000-8000-0000000000a7')$$,'G: legacy closing');
select pg_temp.act('54600000-0000-4000-8000-00000000000e');
select is(public.cash_count(pg_temp.env(71,'54600000-0000-4000-8000-00000000000e','54630000-0000-4000-8000-00000000000e','54620000-0000-4000-8000-0000000000a7','54600000-0000-4000-8000-0000000000a7','cash.count',1,
  jsonb_build_object('countId','54640000-0000-4000-8000-0000000000a7','countedCents','4000')))->>'code','cash_counted','G: legacy count R40');
select pg_temp.act('54600000-0000-4000-8000-00000000000d');
select lives_ok($$select public.close_shop_session('54620000-0000-4000-8000-0000000000a7')$$,'G: legacy close (the shop is now idle)');
reset role;
select is((select counted_cents from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a7')),4000::bigint,'G: an idle shop in healthy order selects its last count (R40)');
set local session_replication_role = replica;
update public.shop_sessions set opened_at = now() + interval '1 day', closed_at = now() + interval '2 days' where id = '54620000-0000-4000-8000-0000000000a7';
set local session_replication_role = origin;
select is((select count(*)::integer from private.select_legacy_cash_anchor_v1('54600000-0000-4000-8000-0000000000a7')),0,
  'G: an idle shop whose closed session is future-dated cannot be proven to precede the next session, so nothing is anchored');

-- ACTIVATION by the operator path ---------------------------------------------------------------------------------
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select lives_ok($$select public.enable_closing_regime_activation('cutover-test-v1','54600000-0000-4000-8000-000000000001')$$,'the operator enables the gate');
select is(public.activate_stock_count_regime('54600000-0000-4000-8000-0000000000a1','54600000-0000-4000-8000-000000000001')->>'activated','true','A: the operator activates shop A (session 3 ACTIVE)');
reset role;

select is((select row(anchor_counted_cents,evidence_class)::text from public.cash_regime_cutover_anchors where shop_id='54600000-0000-4000-8000-0000000000a1'),
  '(9500,legacy_regime_1)','A: the anchor points at the R95 count with the factual evidence class');
select is((select anchor_count_id from public.cash_regime_cutover_anchors where shop_id='54600000-0000-4000-8000-0000000000a1'),
  (select c.id from public.cash_counts c where c.shop_id='54600000-0000-4000-8000-0000000000a1' and c.counted_cents=9500),'A: it references the real legacy count row');
select is((select row(basis_cents,basis_source)::text from private.cash_session_basis('54600000-0000-4000-8000-0000000000a1','54620000-0000-4000-8000-000000000003')),
  '(9500,prior_count)','I1 CONTINUITY: the regime basis for session 3 equals the legacy basis (R95.00, not the R100.00 float)');
select is((select md5(coalesce(string_agg(row(c.*)::text,'|' order by c.id),'')) from public.cash_counts c where c.shop_id='54600000-0000-4000-8000-0000000000a1')
  ||'/'||(select md5(coalesce(string_agg(row(m.*)::text,'|' order by m.id),'')) from public.cash_movements m where m.shop_id='54600000-0000-4000-8000-0000000000a1')
  ||'/'||(select md5(coalesce(string_agg(row(f.*)::text,'|' order by f.id),'')) from public.cash_opening_floats f where f.shop_id='54600000-0000-4000-8000-0000000000a1')
  ||'/'||(select md5(coalesce(string_agg(row(s.*)::text,'|' order by s.id),'')) from public.shop_sessions s where s.shop_id='54600000-0000-4000-8000-0000000000a1'),
  current_setting('cut.hist_before'),'I2 NO HISTORY REWRITTEN: counts, movements, floats and sessions are byte-identical after activation');
select is((select count(*)::integer from public.cash_counts where shop_id='54600000-0000-4000-8000-0000000000a1' and count_regime=2),0,'I3 NO INVENTION: no count was created');
select is((select count(*)::integer from public.cash_opening_floats where shop_id='54600000-0000-4000-8000-0000000000a1'),1,'I3 NO INVENTION: no float was created');

-- Immutability, replay, forgery -------------------------------------------------------------------------------------
select throws_ok($$update public.cash_regime_cutover_anchors set anchor_counted_cents=1$$,'42501',null,'I4 the anchor cannot be updated');
select throws_ok($$delete from public.cash_regime_cutover_anchors$$,'42501',null,'I4 the anchor cannot be deleted');
select throws_ok($$truncate public.cash_regime_cutover_anchors$$,null,null,'I4 the anchor cannot be truncated');
select throws_ok($$insert into public.cash_regime_cutover_anchors(shop_id,anchor_count_id,anchor_session_id,anchor_counted_cents,selected_by)
  values('54600000-0000-4000-8000-0000000000a2',(select id from public.cash_counts limit 1),'54620000-0000-4000-8000-000000000001',1,'54600000-0000-4000-8000-000000000001')$$,
  '42501',null,'I4 a direct insert without the trusted activation context is refused');
select is(private.record_cash_cutover_anchor_v1('54600000-0000-4000-8000-0000000000a1','54600000-0000-4000-8000-000000000001')->>'replayed','true','I4 replaying the recorder writes nothing');
select is((select count(*)::integer from public.cash_regime_cutover_anchors where shop_id='54600000-0000-4000-8000-0000000000a1'),1,'I4 exactly one anchor per shop');

-- First regime-2 close, Worker-led; regime-2 count then takes precedence (I5) ----------------------------------------
set local role authenticated;
select pg_temp.act('54600000-0000-4000-8000-000000000002');
select lives_ok($$select public.begin_shop_closing_v2('54620000-0000-4000-8000-000000000003',3)$$,'A: the Worker starts closing under the regime');
create temporary table c_ctx as select public.get_cash_count_context('54600000-0000-4000-8000-0000000000a1','54620000-0000-4000-8000-000000000003') r;
create temporary table c_scope as select public.list_count_scope('54600000-0000-4000-8000-0000000000a1','54620000-0000-4000-8000-000000000003') r;
grant select on c_ctx, c_scope to authenticated;
select is((public.stock_count_submit(pg_temp.env(11,'54600000-0000-4000-8000-000000000002','54630000-0000-4000-8000-000000000002','54620000-0000-4000-8000-000000000003','54600000-0000-4000-8000-0000000000a1','stock.count_submit',1,
  jsonb_build_object('countId','54680000-0000-4000-8000-000000000001','closingAttemptSeq',((select r->'blindContext' from c_scope)->>'closingAttemptSeq')::integer,
   'blindContext',(select r->'blindContext' from c_scope),'localUnsyncedPhysicalCount',0,'lines','[]'::jsonb)))->>'code'),'stock_count_recorded','A: empty stock scope counted');
select is((public.cash_count(pg_temp.env(12,'54600000-0000-4000-8000-000000000002','54630000-0000-4000-8000-000000000002','54620000-0000-4000-8000-000000000003','54600000-0000-4000-8000-0000000000a1','cash.count',2,
  jsonb_build_object('countId','54690000-0000-4000-8000-000000000001','countedCents','9400','blindContext',(select r from c_ctx),
   'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))))->>'code'),'cash_counted','A: regime-2 blind count R94');
select lives_ok($$select public.close_shop_session_v2('54620000-0000-4000-8000-000000000003',((select r from c_ctx)->>'closingAttemptSeq')::integer,'546d0000-0000-4000-8000-000000000001',jsonb_build_object('countId','54690000-0000-4000-8000-000000000001'))$$,'A: the Worker closes normally');
select lives_ok($$select public.open_shop_session('54620000-0000-4000-8000-000000000004','54600000-0000-4000-8000-0000000000a1')$$,'A: session 4 opens');
reset role;
select is((select row(basis_cents,expected_cents,counted_cents,variance_cents,basis_source)::text from public.cash_counts where shop_id='54600000-0000-4000-8000-0000000000a1' and count_regime=2),
  '(9500,9500,9400,-100,prior_count)','the first regime count is judged against the carried R95.00: expected 9500, counted 9400, variance -100');
select is((select row(basis_cents,basis_source)::text from private.cash_session_basis('54600000-0000-4000-8000-0000000000a1','54620000-0000-4000-8000-000000000004')),
  '(9400,prior_count)','I5 PRECEDENCE: session 4 is anchored on the regime-2 count, not the cutover anchor');

-- I7 Owner provenance ---------------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('54600000-0000-4000-8000-000000000001');
create temporary table c_prov as select public.owner_cash_cutover_provenance_v1('54600000-0000-4000-8000-0000000000a1') r;
grant select on c_prov to authenticated;
select is((select r->>'anchored' from c_prov),'true','I7 the Owner reader reports an anchor');
select is((select r->>'countedCents' from c_prov),'9500','I7 it reports the exact anchored amount');
select is((select r->>'evidenceClass' from c_prov),'legacy_regime_1','I7 it reports the factual evidence class, nothing invented');
select ok((select r->>'anchorBusinessDate' from c_prov) is not null,'I7 it reports the anchor session business date');
select is((select r->>'supersededBySessionId' from c_prov),'54620000-0000-4000-8000-000000000003','I7 it names the session whose regime-2 count took over');
select ok((select r->>'supersededBySessionBusinessDate' from c_prov) is not null and (select r->>'asOf' from c_prov) is not null,'I7 it carries the successor business date and an as-of timestamp for the Owner reader contract');
select pg_temp.act('54600000-0000-4000-8000-000000000002');
select throws_ok($$select public.owner_cash_cutover_provenance_v1('54600000-0000-4000-8000-0000000000a1')$$,'42501',null,'I7 a Worker cannot read the provenance');
select pg_temp.act('54600000-0000-4000-8000-000000000003');
select throws_ok($$select public.owner_cash_cutover_provenance_v1('54600000-0000-4000-8000-0000000000a1')$$,'42501',null,'I7 the Owner of another shop cannot read it');
select is((public.owner_cash_cutover_provenance_v1('54600000-0000-4000-8000-0000000000a2')->>'anchored'),'false','I7 a shop without an anchor reports anchored=false');
reset role;

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.activate_stock_count_regime('54600000-0000-4000-8000-0000000000a2','54600000-0000-4000-8000-000000000003')->>'activated','true','B: activated');
reset role;
select is((select count(*)::integer from public.cash_regime_cutover_anchors where shop_id='54600000-0000-4000-8000-0000000000a2'),0,'B: no anchor is recorded when no legacy count exists');
select is((select row(basis_cents,basis_source)::text from private.cash_session_basis('54600000-0000-4000-8000-0000000000a2','54620000-0000-4000-8000-0000000000b1')),'(20000,opening_float)','B: the basis is unchanged after activation');

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.activate_stock_count_regime('54600000-0000-4000-8000-0000000000a3','54600000-0000-4000-8000-000000000005')->>'activated','true','C: activated while session 2 is CLOSING');
reset role;
select is((select anchor_counted_cents from public.cash_regime_cutover_anchors where shop_id='54600000-0000-4000-8000-0000000000a3'),8000::bigint,
  'C: the anchor is the latest CLOSED session count (R80), not the in-progress attempt');
select ok((select boundary_closing_attempt_seq is not null from public.closing_regime_activations where shop_id='54600000-0000-4000-8000-0000000000a3'),
  'C: the in-progress attempt is recorded as the grandfathered boundary');
select is((select counted_cents from public.cash_counts where shop_id='54600000-0000-4000-8000-0000000000a3' and counted_cents=8500),8500::bigint,'C: the in-progress legacy count is untouched');

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.activate_stock_count_regime('54600000-0000-4000-8000-0000000000a4','54600000-0000-4000-8000-000000000007')->>'activated','true','D: activated');
reset role;
select is((select count(*)::integer from public.cash_regime_cutover_anchors where shop_id='54600000-0000-4000-8000-0000000000a4'),0,'I6 UNKNOWN STAYS UNKNOWN: no anchor is recorded');
select is((select basis_source from private.cash_session_basis('54600000-0000-4000-8000-0000000000a4','54620000-0000-4000-8000-0000000000d2')),'none','I6 the existing engine reports an explicit none, not a guessed number');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.activate_stock_count_regime('54600000-0000-4000-8000-0000000000a5','54600000-0000-4000-8000-000000000009')->>'activated','true','E: activated');
reset role;
select is((select count(*)::integer from public.cash_regime_cutover_anchors where shop_id='54600000-0000-4000-8000-0000000000a5'),0,'E: no anchor is recorded when the order is unreliable');
select * from finish();
rollback;
