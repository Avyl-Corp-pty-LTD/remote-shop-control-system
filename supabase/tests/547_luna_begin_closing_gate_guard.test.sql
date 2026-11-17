begin;
select no_plan();
-- Gate-conditional refusal to enter CLOSING (migration 20261117130000): v2 and the legacy v1 RPC, both callable by a Worker.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54710000-0000-4000-8000-000000000001','authenticated','authenticated','g-owner@example.test','',now(),'{}','{}'),
 ('54710000-0000-4000-8000-000000000002','authenticated','authenticated','g-worker@example.test','',now(),'{}','{}'),
 ('54710000-0000-4000-8000-000000000003','authenticated','authenticated','g-other@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54710000-0000-4000-8000-0000000000a1','Guard shop A'),('54710000-0000-4000-8000-0000000000a2','Guard shop B');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54710000-0000-4000-8000-0000000000a1','54710000-0000-4000-8000-000000000001','owner'),
 ('54710000-0000-4000-8000-0000000000a1','54710000-0000-4000-8000-000000000002','worker'),
 ('54710000-0000-4000-8000-0000000000a2','54710000-0000-4000-8000-000000000003','owner');
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
revoke all on function pg_temp.act(uuid) from public; grant execute on function pg_temp.act(uuid) to authenticated;
select ok(not exists(select 1 from public.closing_regime_activation_gate),'precondition: the deployment gate is not enabled');
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('54720000-0000-4000-8000-0000000000a1','54710000-0000-4000-8000-0000000000a1')$$,'A opens a session');
select lives_ok($$select public.activate_shop_session('54720000-0000-4000-8000-0000000000a1')$$,'A activates it');
select pg_temp.act('54710000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('54720000-0000-4000-8000-0000000000a2','54710000-0000-4000-8000-0000000000a2')$$,'B opens a session');
select lives_ok($$select public.activate_shop_session('54720000-0000-4000-8000-0000000000a2')$$,'B activates it');
-- 1. gate absent: legacy and dormant-regime flows are unchanged
select pg_temp.act('54710000-0000-4000-8000-000000000002');
select lives_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'GATE ABSENT: an unactivated shop can still enter CLOSING (dormant-regime and legacy fixtures)');
reset role;
select set_config('g.attempt',(select max(h.seq)::text from public.shop_session_state_history h where h.session_id='54720000-0000-4000-8000-0000000000a1' and h.to_state='closing'),true);
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000001');
select lives_ok($$select public.resume_shop_trading('54720000-0000-4000-8000-0000000000a1',current_setting('g.attempt')::integer)$$,'RECOVERY resume_shop_trading is unaffected');
reset role;
-- 2. gate enabled, shop A not activated: refused before any change
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select lives_ok($$select public.enable_closing_regime_activation('guard-test-v1','54710000-0000-4000-8000-000000000001')$$,'the operator enables the gate');
reset role;
select set_config('g.hist',(select count(*)::text from public.shop_session_state_history where shop_id='54710000-0000-4000-8000-0000000000a1'),true);
select set_config('g.ctx',(select count(*)::text from public.closing_attempt_contexts where shop_id='54710000-0000-4000-8000-0000000000a1'),true);
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000002');
select throws_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'P0001','closing_not_activated','GATE ENABLED: an unactivated shop cannot enter CLOSING (stable code closing_not_activated)');
select pg_temp.act('54710000-0000-4000-8000-000000000001');
select throws_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'P0001','closing_not_activated','and neither can its Owner');
reset role;
select is((select state::text from public.shop_sessions where id='54720000-0000-4000-8000-0000000000a1'),'active','NO PARTIAL TRANSITION: the session is still ACTIVE');
select is((select count(*)::text from public.shop_session_state_history where shop_id='54710000-0000-4000-8000-0000000000a1'),current_setting('g.hist'),'NO PARTIAL TRANSITION: no state-history row');
select is((select count(*)::text from public.closing_attempt_contexts where shop_id='54710000-0000-4000-8000-0000000000a1'),current_setting('g.ctx'),'NO PARTIAL TRANSITION: no closing-attempt context');
-- 3. authorization first: a stranger learns nothing about activation
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000003');
select throws_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'42501','not_authorized','AUTHORIZATION FIRST: a member of another shop gets not_authorized, not closing_not_activated');
reset role;
-- 4. activated shop (operator path) is unaffected
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select lives_ok($$select public.activate_stock_count_regime('54710000-0000-4000-8000-0000000000a1','54710000-0000-4000-8000-000000000001')$$,'the operator activates shop A');
reset role;
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000002');
select lives_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'ACTIVATED: the Worker enters CLOSING normally');
select ok((public.get_cash_count_context('54710000-0000-4000-8000-0000000000a1','54720000-0000-4000-8000-0000000000a1')->>'contextId') is not null,'ACTIVATED: the blind-count context loads');
reset role;
-- 5. the old contract check is unchanged
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000003');
select throws_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a2',2)$$,'P0001','stock_count_client_required','the blind-count contract is still required (check precedes the guard)');
reset role;
-- LEGACY v1 (public.begin_shop_closing) is a second, directly callable entry point and must obey the same rule ----------
select ok(has_function_privilege('authenticated','public.begin_shop_closing(uuid)','execute') and not has_function_privilege('anon','public.begin_shop_closing(uuid)','execute'),
  'v1 is granted to authenticated (so a Worker can call it directly), not to anon');
insert into public.shops(id,name) values ('54710000-0000-4000-8000-0000000000a3','Guard shop C');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54710000-0000-4000-8000-0000000000a3','54710000-0000-4000-8000-000000000001','owner'),
 ('54710000-0000-4000-8000-0000000000a3','54710000-0000-4000-8000-000000000002','worker');
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('54720000-0000-4000-8000-0000000000a3','54710000-0000-4000-8000-0000000000a3')$$,'C opens a session');
select lives_ok($$select public.activate_shop_session('54720000-0000-4000-8000-0000000000a3')$$,'C activates it');
reset role;
select set_config('g.histc',(select count(*)::text from public.shop_session_state_history where shop_id='54710000-0000-4000-8000-0000000000a3'),true);
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000002');
select throws_ok($$select public.begin_shop_closing('54720000-0000-4000-8000-0000000000a3')$$,'P0001','closing_not_activated','V1 BYPASS CLOSED: a Worker calling begin_shop_closing directly is refused (gate enabled, shop unactivated)');
select pg_temp.act('54710000-0000-4000-8000-000000000001');
select throws_ok($$select public.begin_shop_closing('54720000-0000-4000-8000-0000000000a3')$$,'P0001','closing_not_activated','V1: and so is the Owner');
reset role;
select is((select state::text from public.shop_sessions where id='54720000-0000-4000-8000-0000000000a3'),'active','V1 NO PARTIAL TRANSITION: the session is still ACTIVE');
select is((select count(*)::text from public.shop_session_state_history where shop_id='54710000-0000-4000-8000-0000000000a3'),current_setting('g.histc'),'V1 NO PARTIAL TRANSITION: no history row');
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000003');
select throws_ok($$select public.begin_shop_closing('54720000-0000-4000-8000-0000000000a3')$$,'P0002','session_not_found','V1 AUTHORIZATION FIRST: a member of another shop gets the same session_not_found as an unknown session, never closing_not_activated');
reset role;
select throws_ok($$select public.begin_shop_closing('54720000-0000-4000-8000-0000000000ff')$$,null,null,'V1: an unknown session still fails as before (no activation information leaks)');
-- v1 on an ACTIVATED shop still works as the legacy client path always did when no stock regime row blocks it
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select lives_ok($$select public.activate_stock_count_regime('54710000-0000-4000-8000-0000000000a3','54710000-0000-4000-8000-000000000001')$$,'the operator activates shop C');
reset role;
set local role authenticated;
select pg_temp.act('54710000-0000-4000-8000-000000000002');
select throws_ok($$select public.begin_shop_closing('54720000-0000-4000-8000-0000000000a3')$$,'P0001','stock_count_client_required','V1 on an activated shop keeps its original refusal (the new regime must use v2)');
reset role;
select * from finish();
rollback;

