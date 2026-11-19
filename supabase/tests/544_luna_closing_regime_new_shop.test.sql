begin;
select no_plan();

-- A genuinely new shop is created ready for blind-count closing, and existing shops are left untouched.

-- First-Owner bootstrap needs a deployment without shops. Everything below runs in a rolled-back
-- transaction, so emptying the tables here (replica role, as a trusted maintenance session would) leaves the
-- database exactly as it was once the file finishes.
set local session_replication_role = replica;
truncate public.shops cascade;
delete from auth.users;
insert into private.luna_first_owner_bootstrap(singleton, status) values (true, 'uninitialized') on conflict do nothing;
update private.luna_first_owner_bootstrap
  set status = 'uninitialized', owner_email = null, owner_user_id = null, invitation_expires_at = null
  where singleton;
delete from private.luna_shop_access_events where event_code like 'first_owner_registration_%';
set local session_replication_role = origin;

select ok(not exists(select 1 from public.closing_regime_activations), 'precondition: no shop is activated yet');
select ok(not exists(select 1 from public.closing_regime_activation_gate), 'precondition: the deployment gate is not recorded yet');

-- Privilege surface ------------------------------------------------------------------
select ok(not has_function_privilege('anon','private.activate_closing_regime_for_new_shop_v1(uuid,uuid)','execute')
  and not has_function_privilege('authenticated','private.activate_closing_regime_for_new_shop_v1(uuid,uuid)','execute')
  and not has_function_privilege('service_role','private.activate_closing_regime_for_new_shop_v1(uuid,uuid)','execute'),
  'no API role can call the new-shop activation helper');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
  where oid='private.activate_closing_regime_for_new_shop_v1(uuid,uuid)'::regprocedure),
  'the helper is SECURITY DEFINER with an empty search_path');
select ok(not has_function_privilege('authenticated','public.activate_stock_count_regime(uuid,uuid)','execute')
  and not has_function_privilege('authenticated','public.enable_closing_regime_activation(text,uuid)','execute'),
  'the operator activation endpoints stay service-role only');

-- Identities ---------------------------------------------------------------------------
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54400000-0000-4000-8000-000000000001','authenticated','authenticated','closing-first-owner@example.test','',now(),'{}','{}'),
 ('54400000-0000-4000-8000-000000000002','authenticated','authenticated','closing-new-worker@example.test','',now(),'{}','{}'),
 ('54400000-0000-4000-8000-000000000003','authenticated','authenticated','closing-legacy-owner@example.test','',now(),'{}','{}'),
 ('54400000-0000-4000-8000-000000000004','authenticated','authenticated','closing-legacy-worker@example.test','',now(),'{}','{}');

-- Normal onboarding creates the first shop -------------------------------------------
select private.luna_authorize_first_owner_v1('closing-first-owner@example.test', interval '2 days');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select public.luna_begin_first_owner_registration_v1('closing-first-owner@example.test');
select public.luna_bind_first_owner_auth_user_v1('54400000-0000-4000-8000-000000000001');
reset role;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"54400000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select set_config('closing.new_shop',(public.luna_create_first_owner_shop_v1('Closing Ready Shop','54400000-0000-4000-8000-000000000101')->>'shopId'),true);
select ok(current_setting('closing.new_shop')::uuid is not null, 'normal onboarding created the first shop');
reset role;

select is((select count(*)::integer from public.closing_regime_activations where shop_id=current_setting('closing.new_shop')::uuid),1,
  'the new shop has its closing activation');
select is((select count(*)::integer from public.stock_count_regime_activations where shop_id=current_setting('closing.new_shop')::uuid),1,
  'the new shop has its stock-count activation');
select ok((select boundary_session_id is null and boundary_closing_attempt_seq is null and boundary_history_seq is null
    and activated_by='54400000-0000-4000-8000-000000000001'::uuid
  from public.closing_regime_activations where shop_id=current_setting('closing.new_shop')::uuid),
  'a new shop has no boundary: there is no history to grandfather, and the Owner is recorded');
select is((select count(*)::integer from public.closing_regime_activation_gate),0,
  'CROSS-SHOP ISOLATION: preparing a new shop does not record the deployment-wide gate (that is an operator decision)');
select is((select capability_version from public.closing_regime_activations where shop_id=current_setting('closing.new_shop')::uuid),'automatic-new-shop-v1',
  'the new shop row names its own automatic provenance');

-- Repeating onboarding is idempotent ---------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"54400000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((public.luna_create_first_owner_shop_v1('Closing Ready Shop','54400000-0000-4000-8000-000000000101')->>'replayed')::boolean,true,
  'repeating onboarding replays the same shop');
reset role;
select is((select count(*)::integer from public.closing_regime_activations),1,'replayed onboarding adds no second activation');
select is((select count(*)::integer from public.stock_count_regime_activations),1,'replayed onboarding adds no second stock-count activation');
select is(private.activate_closing_regime_for_new_shop_v1(current_setting('closing.new_shop')::uuid,'54400000-0000-4000-8000-000000000001')->>'replayed','true',
  'calling the helper again is a replay');
select is((select count(*)::integer from public.closing_regime_activations),1,'the replayed helper writes nothing');
select throws_ok($$select private.activate_closing_regime_for_new_shop_v1(current_setting('closing.new_shop')::uuid,'54400000-0000-4000-8000-000000000002')$$,
  '42501',null,'the helper refuses a user who is not an Owner of the shop');

-- An existing, unactivated shop is untouched --------------------------------------------
insert into public.shops(id,name) values ('54400000-0000-4000-8000-0000000000a1','Existing unactivated shop');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54400000-0000-4000-8000-0000000000a1','54400000-0000-4000-8000-000000000003','owner'),
 ('54400000-0000-4000-8000-0000000000a1','54400000-0000-4000-8000-000000000004','worker');
insert into public.shop_memberships(shop_id,user_id,role) values
 (current_setting('closing.new_shop')::uuid,'54400000-0000-4000-8000-000000000002','worker');
select ok(not exists(select 1 from public.closing_regime_activations where shop_id='54400000-0000-4000-8000-0000000000a1')
  and not exists(select 1 from public.stock_count_regime_activations where shop_id='54400000-0000-4000-8000-0000000000a1'),
  'an existing shop is not activated by the new-shop path or by the recorded gate');
select is((select count(*)::integer from public.closing_regime_activations),1,'only the new shop is activated');

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"54400000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('54420000-0000-4000-8000-0000000000a1','54400000-0000-4000-8000-0000000000a1')$$,
  'the existing shop Owner opens a session');
select lives_ok($$select public.activate_shop_session('54420000-0000-4000-8000-0000000000a1')$$,'and activates it');
reset role;
select throws_ok($$select private.activate_closing_regime_for_new_shop_v1('54400000-0000-4000-8000-0000000000a1','54400000-0000-4000-8000-000000000003')$$,
  'P0001','shop_has_history','the helper refuses a shop that already has history');
select ok(not exists(select 1 from public.closing_regime_activations where shop_id='54400000-0000-4000-8000-0000000000a1'),
  'the refused helper left the existing shop unactivated');

-- The automatic rows are the same rows the operator path writes for a shop with no history ----------
insert into public.shops(id,name) values ('54400000-0000-4000-8000-0000000000c1','Operator-activated empty shop');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54400000-0000-4000-8000-0000000000c1','54400000-0000-4000-8000-000000000003','owner');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select throws_ok($$select public.activate_stock_count_regime('54400000-0000-4000-8000-0000000000c1','54400000-0000-4000-8000-000000000003')$$,
  'P0001','closing_regime_activation_not_enabled','the operator path still needs the operator-enabled gate (it is no longer implied by onboarding)');
select is(public.enable_closing_regime_activation('544-test-v1','54400000-0000-4000-8000-000000000003')->>'enabled','true','the operator enables the gate explicitly');
select is(public.activate_stock_count_regime('54400000-0000-4000-8000-0000000000c1','54400000-0000-4000-8000-000000000003')->>'activated','true',
  'the operator path activates an empty shop');
reset role;
select is((select row(a.boundary_session_id,a.boundary_closing_attempt_seq,a.boundary_history_seq)::text
    from public.closing_regime_activations a where a.shop_id='54400000-0000-4000-8000-0000000000c1'),
  (select row(a.boundary_session_id,a.boundary_closing_attempt_seq,a.boundary_history_seq)::text
    from public.closing_regime_activations a where a.shop_id=current_setting('closing.new_shop')::uuid),
  'the closing activation written for a new shop has the same shape as the operator path writes for an empty shop');
select is((select capability_version from public.closing_regime_activations where shop_id='54400000-0000-4000-8000-0000000000c1'),'544-test-v1',
  'the operator row carries the operator gate version, the automatic row its own');
select is((select row(a.boundary_session_id,a.boundary_history_seq)::text from public.stock_count_regime_activations a
    where a.shop_id='54400000-0000-4000-8000-0000000000c1'),
  (select row(a.boundary_session_id,a.boundary_history_seq)::text from public.stock_count_regime_activations a
    where a.shop_id=current_setting('closing.new_shop')::uuid),
  'and so does the stock-count activation');
select is((select outstanding_action from public.closing_regime_rollout_status where shop_id='54400000-0000-4000-8000-0000000000a1'),
  'activate_shop','the rollout view now reports the existing shop as awaiting activation (it was awaiting deployment enablement)');
select is((select outstanding_action from public.closing_regime_rollout_status where shop_id=current_setting('closing.new_shop')::uuid),
  'no_action','the new shop has no outstanding rollout action');

-- An existing shop's session and closing behaviour is unchanged by this migration ------------------
select is((select state::text from public.shop_sessions where id='54420000-0000-4000-8000-0000000000a1'),'active',
  'the existing shop session is untouched');
select ok(not exists(select 1 from public.closing_regime_activations where shop_id='54400000-0000-4000-8000-0000000000a1'),
  'and its shop is still unactivated after its session ran');

-- The new, activated shop can close and load the blind-count context ------------------------
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"54400000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('54420000-0000-4000-8000-0000000000b1',current_setting('closing.new_shop')::uuid)$$,
  'the new shop Owner opens a session');
select lives_ok($$select public.activate_shop_session('54420000-0000-4000-8000-0000000000b1')$$,'and activates it');
select set_config('request.jwt.claims','{"sub":"54400000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.begin_shop_closing_v2('54420000-0000-4000-8000-0000000000b1',2)$$,
  'P0001','stock_count_client_required','the blind-count contract is still required');
select is((select state::text from public.shop_sessions where id='54420000-0000-4000-8000-0000000000b1'),'active',
  'the rejected old-contract attempt did not change the session');
select lives_ok($$select public.begin_shop_closing_v2('54420000-0000-4000-8000-0000000000b1',3)$$,
  'the Worker of the new shop starts closing');
select is((select state::text from public.shop_sessions where id='54420000-0000-4000-8000-0000000000b1'),'closing',
  'the session is CLOSING');
select ok((public.get_cash_count_context(current_setting('closing.new_shop')::uuid,'54420000-0000-4000-8000-0000000000b1')->>'contextId') is not null,
  'the Worker loads the blind-count context');
select ok(not (public.get_cash_count_context(current_setting('closing.new_shop')::uuid,'54420000-0000-4000-8000-0000000000b1') ? 'expectedCents'),
  'the blind-count context does not reveal expected cash');
select set_config('request.jwt.claims','{"sub":"54400000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.get_cash_count_context(current_setting('closing.new_shop')::uuid,'54420000-0000-4000-8000-0000000000b1')$$,
  '42501','not_authorized','the Owner still cannot read the Worker blind-count context');
select set_config('request.jwt.claims','{"sub":"54400000-0000-4000-8000-000000000004","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.get_cash_count_context(current_setting('closing.new_shop')::uuid,'54420000-0000-4000-8000-0000000000b1')$$,
  '42501','not_authorized','a Worker of another shop cannot read it either');
reset role;

-- Closing guards still apply to the activated shop -------------------------------------------
select throws_ok($$select public.close_shop_session('54420000-0000-4000-8000-0000000000b1')$$,
  'P0001','close_client_required','the legacy close path stays refused once a shop is activated');

select * from finish();
rollback;
