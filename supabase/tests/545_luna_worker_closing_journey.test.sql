begin;
select no_plan();

-- Complete Worker closing journey for an ordinarily onboarded NEW shop, then for an existing shop
-- brought onto the same regime through the supported recovery path. Each operation is asserted
-- separately and names the backend contract it exercises.

set local session_replication_role = replica;
truncate public.shops cascade;
delete from auth.users;
insert into private.luna_first_owner_bootstrap(singleton, status) values (true, 'uninitialized') on conflict do nothing;
update private.luna_first_owner_bootstrap
  set status = 'uninitialized', owner_email = null, owner_user_id = null, invitation_expires_at = null where singleton;
delete from private.luna_shop_access_events where event_code like 'first_owner_registration_%';
set local session_replication_role = origin;

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54500000-0000-4000-8000-000000000001','authenticated','authenticated','journey-owner@example.test','',now(),'{}','{}'),
 ('54500000-0000-4000-8000-000000000002','authenticated','authenticated','journey-worker@example.test','',now(),'{}','{}'),
 ('54500000-0000-4000-8000-000000000003','authenticated','authenticated','legacy-owner@example.test','',now(),'{}','{}'),
 ('54500000-0000-4000-8000-000000000004','authenticated','authenticated','legacy-worker@example.test','',now(),'{}','{}');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
revoke all on function pg_temp.act(uuid) from public;
grant execute on function pg_temp.act(uuid) to authenticated;
create function pg_temp.env(n integer, actor uuid, device uuid, session_id uuid, shop uuid, op_type text, version integer, payload jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',('545c0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
    'operationType',op_type,'payloadVersion',version,'shopId',shop,'actorId',actor,'deviceId',device,'localSequence',n,
    'shopSessionId',session_id,'clientCreatedAt','2026-11-17T10:00:00+02:00','timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',payload);
$$;
-- The capability assertion run by shop creation fails closed on any PUBLIC-executable temp function.
revoke all on function pg_temp.env(integer,uuid,uuid,uuid,uuid,text,integer,jsonb) from public;
grant execute on function pg_temp.env(integer,uuid,uuid,uuid,uuid,text,integer,jsonb) to authenticated;

-- ONBOARDING (Owner, once) -------------------------------------------------------------------------
select private.luna_authorize_first_owner_v1('journey-owner@example.test', interval '2 days');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select public.luna_begin_first_owner_registration_v1('journey-owner@example.test');
select public.luna_bind_first_owner_auth_user_v1('54500000-0000-4000-8000-000000000001');
reset role;
set local role authenticated;
select pg_temp.act('54500000-0000-4000-8000-000000000001');
select set_config('journey.shop',(public.luna_create_first_owner_shop_v1('Journey Shop','54500000-0000-4000-8000-000000000101')->>'shopId'),true);
select set_config('journey.invite',(public.luna_owner_create_worker_invitation_v1(current_setting('journey.shop')::uuid,'journey-worker@example.test')->>'invitationId'),true);
select pg_temp.act('54500000-0000-4000-8000-000000000002');
select ok((public.luna_worker_redeem_invitation_v1(current_setting('journey.invite')::uuid)->>'ok')::boolean,
  'ONBOARDING worker redeems the Owner invitation (luna_worker_redeem_invitation_v1)');
reset role;
insert into public.devices(shop_id,id,first_seen_by) values
 (current_setting('journey.shop')::uuid,'54530000-0000-4000-8000-000000000001','54500000-0000-4000-8000-000000000001'),
 (current_setting('journey.shop')::uuid,'54530000-0000-4000-8000-000000000002','54500000-0000-4000-8000-000000000002');

-- ONE-TIME SHOP SETUP by the Owner: a trading session, one product and its opening stock ------------
set local role authenticated;
select pg_temp.act('54500000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('54520000-0000-4000-8000-000000000001',current_setting('journey.shop')::uuid)$$,'SETUP Owner opens the first session');
select ok((public.record_opening_cash_float(current_setting('journey.shop')::uuid,'54510000-0000-4000-8000-000000000001',
  '54520000-0000-4000-8000-000000000001','15000')->>'amount_cents')='15000',
  'SETUP Owner records the one-time opening float of R150.00 (record_opening_cash_float); without it a cash variance cannot be computed');
select lives_ok($$select public.activate_shop_session('54520000-0000-4000-8000-000000000001')$$,'SETUP Owner activates it');
select lives_ok($$select public.create_product('54540000-0000-4000-8000-000000000001',current_setting('journey.shop')::uuid,
  'Journey product','physical','each','fixed','54550000-0000-4000-8000-000000000001',1000)$$,'SETUP Owner creates one physical product');
select is(public.inventory_opening_balance(pg_temp.env(1,'54500000-0000-4000-8000-000000000001','54530000-0000-4000-8000-000000000001',
  '54520000-0000-4000-8000-000000000001',current_setting('journey.shop')::uuid,'inventory.opening_balance',1,
  jsonb_build_object('openingId','54560000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','54570000-0000-4000-8000-000000000001','productId','54540000-0000-4000-8000-000000000001','quantityThousandths','3000')))))->>'code',
  'opening_recorded','SETUP Owner records opening stock of 3 (inventory_opening_balance)');
reset role;
select set_config('journey.inv_before',(select count(*)::text from public.inventory_movements where shop_id=current_setting('journey.shop')::uuid),true);
select set_config('journey.cash_before',(select count(*)::text from public.cash_movements where shop_id=current_setting('journey.shop')::uuid),true);

-- WORKER JOURNEY: no Owner action from here to the end -----------------------------------------------
set local role authenticated;
select pg_temp.act('54500000-0000-4000-8000-000000000002');

-- 1. Start closing
select lives_ok($$select public.begin_shop_closing_v2('54520000-0000-4000-8000-000000000001',3)$$,
  'STEP 1 START CLOSING: Worker calls begin_shop_closing_v2(session, blind_contract=3)');
select is((select state::text from public.shop_sessions where id='54520000-0000-4000-8000-000000000001'),'closing','STEP 1 session is CLOSING');

-- 2. Load the authoritative blind cash-count context
create temporary table j_cash_ctx(result jsonb);
insert into j_cash_ctx select public.get_cash_count_context(current_setting('journey.shop')::uuid,'54520000-0000-4000-8000-000000000001');
select ok((select result ?& array['sessionId','closingAttemptSeq','visibilityGeneration','contextId'] from j_cash_ctx),
  'STEP 2 LOAD CONTEXT: get_cash_count_context returns the four-field blind context');
select ok((select not (result ?| array['expectedCents','expected','varianceCents','basisCents']) from j_cash_ctx),
  'STEP 2 the context does not reveal expected cash');

-- 3. Supported stock-count workflow
create temporary table j_scope(result jsonb);
insert into j_scope select public.list_count_scope(current_setting('journey.shop')::uuid,'54520000-0000-4000-8000-000000000001');
select is(jsonb_array_length((select result->'products' from j_scope)),1,'STEP 3 SCOPE: list_count_scope lists the one initialized physical product');
select ok((select not (result->'products'->0 ?| array['expectedQuantityThousandths','quantity','balance']) from j_scope),
  'STEP 3 the scope does not reveal expected quantities (blind)');
create temporary table j_stock(result jsonb);
insert into j_stock select public.stock_count_submit(pg_temp.env(11,'54500000-0000-4000-8000-000000000002','54530000-0000-4000-8000-000000000002',
  '54520000-0000-4000-8000-000000000001',current_setting('journey.shop')::uuid,'stock.count_submit',1,
  jsonb_build_object('countId','54580000-0000-4000-8000-000000000001',
    'closingAttemptSeq',((select result->'blindContext' from j_scope)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from j_scope),'localUnsyncedPhysicalCount',0,
    'lines',jsonb_build_array(jsonb_build_object('productId','54540000-0000-4000-8000-000000000001','unitCode','each',
      'entryMarker','entered','countedQuantityThousandths','2000')))));
select is((select result->>'code' from j_stock),'stock_count_recorded','STEP 3 SUBMIT: stock_count_submit (stock.count_submit v1) records the full count');

-- 4. Submit the physical cash count
create temporary table j_cash(result jsonb);
insert into j_cash select public.cash_count(pg_temp.env(12,'54500000-0000-4000-8000-000000000002','54530000-0000-4000-8000-000000000002',
  '54520000-0000-4000-8000-000000000001',current_setting('journey.shop')::uuid,'cash.count',2,
  jsonb_build_object('countId','54590000-0000-4000-8000-000000000001','countedCents','10000',
    'blindContext',(select result from j_cash_ctx),
    'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))));
select is((select result->>'code' from j_cash),'cash_counted','STEP 4 COUNT CASH: cash_count (cash.count v2) records the physical count');

-- 5. Close prerequisites, then complete the close
select throws_ok($$select public.get_session_close_prerequisites(current_setting('journey.shop')::uuid,'54520000-0000-4000-8000-000000000001')$$,
  '42501','not_authorized','STEP 5a the prerequisite reader is an Owner oversight reader; the Worker does not need it to close');
select lives_ok($$select public.close_shop_session_v2('54520000-0000-4000-8000-000000000001',
  ((select result from j_cash_ctx)->>'closingAttemptSeq')::integer,'545d0000-0000-4000-8000-000000000001',
  jsonb_build_object('countId','54590000-0000-4000-8000-000000000001'))$$,
  'STEP 5 COMPLETE CLOSING: Worker calls close_shop_session_v2(session, attempt, closeId, {countId})');
reset role;

select is((select state::text from public.shop_sessions where id='54520000-0000-4000-8000-000000000001'),'closed','STEP 5 session is CLOSED');
select is((select row(mode,cash_status,stock_status)::text from public.shop_session_closes where session_id='54520000-0000-4000-8000-000000000001'),
  '(normal,satisfied,satisfied)','STEP 5 the close is a NORMAL close: no Owner exception was used');
select is((select count(*)::integer from public.shop_session_close_exceptions e join public.shop_session_closes c using(shop_id,close_id)
  where c.session_id='54520000-0000-4000-8000-000000000001'),0,'STEP 5 no close exception exists');

-- No Owner action in the journey
select is((select array_agg(distinct h.actor_role::text order by h.actor_role::text) from public.shop_session_state_history h
  where h.session_id='54520000-0000-4000-8000-000000000001' and h.to_state in ('closing','closed')),array['worker'],
  'NO OWNER ACTION: both the CLOSING and CLOSED transitions were made by the Worker');
select is((select array_agg(distinct o.actor_role::text) from public.operations o
  where o.shop_id=current_setting('journey.shop')::uuid and o.operation_type in ('stock.count_submit','cash.count')),array['worker'],
  'NO OWNER ACTION: the stock and cash counts are Worker operations');

-- Discrepancies stay visible and change no financial or inventory record -----------------------------
select is((select row(l.counted_quantity::text)::text from public.stock_count_lines l
  where l.shop_id=current_setting('journey.shop')::uuid and l.product_id='54540000-0000-4000-8000-000000000001'),'(2.000)',
  'DISCREPANCY stock: the counted quantity 2 is stored against an expected 3');
select is((select (l.counted_quantity - l.expected_quantity)::text from public.stock_count_lines l
  where l.shop_id=current_setting('journey.shop')::uuid and l.product_id='54540000-0000-4000-8000-000000000001'),'-1.000',
  'DISCREPANCY stock: the variance of -1 is retained as evidence');
select is((select count(*)::text from public.inventory_movements where shop_id=current_setting('journey.shop')::uuid),current_setting('journey.inv_before'),
  'DISCREPANCY stock: the count created no inventory movement (no automatic adjustment)');
select is((select count(*)::integer from public.stock_reconciliation_decision_lines where shop_id=current_setting('journey.shop')::uuid),0,
  'DISCREPANCY stock: no Owner decision exists yet; it is left for later review');
select is((select row(c.counted_cents,c.expected_cents,c.variance_cents)::text from public.cash_counts c where c.shop_id=current_setting('journey.shop')::uuid),
  '(10000,15000,-5000)','DISCREPANCY cash: counted R100.00 against expected R150.00 keeps a variance of -R50.00 as evidence');
select is((select count(*)::text from public.cash_movements where shop_id=current_setting('journey.shop')::uuid),current_setting('journey.cash_before'),
  'DISCREPANCY cash: the count created no cash movement (no automatic adjustment)');

-- The Owner sees the stock variance later, as oversight, and nothing has been changed for them.
set local role authenticated;
select pg_temp.act('54500000-0000-4000-8000-000000000001');
select ok((public.list_stock_reconciliation(current_setting('journey.shop')::uuid))::text like '%54540000-0000-4000-8000-000000000001%',
  'OVERSIGHT the Owner reconciliation reader (list_stock_reconciliation) shows the counted product for later review');
reset role;

-- Immutable count evidence ---------------------------------------------------------------------------------
select set_config('journey.cash_row_before',(select row(c.*)::text from public.cash_counts c where c.shop_id=current_setting('journey.shop')::uuid),true);
select set_config('journey.stock_row_before',(select string_agg(row(l.*)::text,'|' order by l.product_id) from public.stock_count_lines l where l.shop_id=current_setting('journey.shop')::uuid),true);
select throws_ok($$update public.cash_counts set counted_cents=1 where shop_id=current_setting('journey.shop')::uuid$$,'23514','cash facts are immutable',
  'IMMUTABLE cash count evidence cannot be rewritten (exact immutability error)');
select throws_ok($$delete from public.stock_counts where shop_id=current_setting('journey.shop')::uuid$$,'42501',null,
  'IMMUTABLE stock count evidence cannot be deleted (insufficient privilege, not just any error)');
select is((select row(c.*)::text from public.cash_counts c where c.shop_id=current_setting('journey.shop')::uuid),current_setting('journey.cash_row_before'),
  'IMMUTABLE the cash evidence row is byte-for-byte unchanged after the attempts');
select is((select string_agg(row(l.*)::text,'|' order by l.product_id) from public.stock_count_lines l where l.shop_id=current_setting('journey.shop')::uuid),
  current_setting('journey.stock_row_before'),'IMMUTABLE the stock evidence rows are unchanged after the attempts');

-- The shop is not stuck: the Worker can open the next session ---------------------------------------------
set local role authenticated;
select pg_temp.act('54500000-0000-4000-8000-000000000002');
select lives_ok($$select public.open_shop_session('54520000-0000-4000-8000-000000000002',current_setting('journey.shop')::uuid)$$,
  'NEXT DAY: the Worker can open the next session after a normal close');
reset role;

-- EXISTING SHOP: stuck state, supported recovery, then the same journey ----------------------------------
insert into public.shops(id,name) values ('54500000-0000-4000-8000-0000000000a1','Existing shop');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54500000-0000-4000-8000-0000000000a1','54500000-0000-4000-8000-000000000003','owner'),
 ('54500000-0000-4000-8000-0000000000a1','54500000-0000-4000-8000-000000000004','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('54500000-0000-4000-8000-0000000000a1','54530000-0000-4000-8000-0000000000a3','54500000-0000-4000-8000-000000000003'),
 ('54500000-0000-4000-8000-0000000000a1','54530000-0000-4000-8000-0000000000a4','54500000-0000-4000-8000-000000000004');
set local role authenticated;
select pg_temp.act('54500000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('54520000-0000-4000-8000-0000000000a1','54500000-0000-4000-8000-0000000000a1')$$,'LEGACY existing shop session opens');
select lives_ok($$select public.activate_shop_session('54520000-0000-4000-8000-0000000000a1')$$,'LEGACY session activates');
select lives_ok($$select public.create_product('54540000-0000-4000-8000-0000000000a1','54500000-0000-4000-8000-0000000000a1',
  'Legacy product','physical','each','fixed','54550000-0000-4000-8000-0000000000a1',1000)$$,'LEGACY the existing shop has a stocked product');
select is(public.inventory_opening_balance(pg_temp.env(20,'54500000-0000-4000-8000-000000000003','54530000-0000-4000-8000-0000000000a3',
  '54520000-0000-4000-8000-0000000000a1','54500000-0000-4000-8000-0000000000a1','inventory.opening_balance',1,
  jsonb_build_object('openingId','54560000-0000-4000-8000-0000000000a1','lines',jsonb_build_array(jsonb_build_object(
    'lineId','54570000-0000-4000-8000-0000000000a1','productId','54540000-0000-4000-8000-0000000000a1','quantityThousandths','5000')))))->>'code',
  'opening_recorded','LEGACY opening stock of 5 is recorded');
reset role;
-- The operator, not onboarding, switches the refusal on for the deployment.
select ok(not exists(select 1 from public.closing_regime_activation_gate),'LEGACY onboarding the first shop left the deployment gate unrecorded');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.enable_closing_regime_activation('545-test-v1','54500000-0000-4000-8000-000000000003')->>'enabled','true','LEGACY the operator enables the deployment gate');
reset role;
set local role authenticated;
select pg_temp.act('54500000-0000-4000-8000-000000000004');
select throws_ok($$select public.begin_shop_closing_v2('54520000-0000-4000-8000-0000000000a1',3)$$,
  'P0001','closing_not_activated','LEGACY the Worker is refused with closing_not_activated (v2): the dead end can no longer be entered');
select throws_ok($$select public.begin_shop_closing('54520000-0000-4000-8000-0000000000a1')$$,
  'P0001','closing_not_activated','LEGACY the same refusal applies to the legacy v1 RPC a Worker can call directly');
reset role;
select is((select state::text from public.shop_sessions where id='54520000-0000-4000-8000-0000000000a1'),'active','LEGACY the refused attempts left the session ACTIVE: trading continues, nothing to resume');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.activate_stock_count_regime('54500000-0000-4000-8000-0000000000a1','54500000-0000-4000-8000-000000000003')->>'activated','true',
  'ACTIVATION operator path activate_stock_count_regime(shop, owner) while the session is ACTIVE');
reset role;
select ok((select boundary_session_id='54520000-0000-4000-8000-0000000000a1'::uuid and boundary_closing_attempt_seq is null
  from public.closing_regime_activations where shop_id='54500000-0000-4000-8000-0000000000a1'),
  'ACTIVATION the boundary is the current ACTIVE session, with no grandfathered closing attempt');
set local role authenticated;
select pg_temp.act('54500000-0000-4000-8000-000000000004');
select lives_ok($$select public.begin_shop_closing_v2('54520000-0000-4000-8000-0000000000a1',3)$$,'EXISTING-SHOP STEP 1 Worker starts closing');
create temporary table l_ctx(result jsonb);
insert into l_ctx select public.get_cash_count_context('54500000-0000-4000-8000-0000000000a1','54520000-0000-4000-8000-0000000000a1');
select ok((select result ? 'contextId' from l_ctx),'EXISTING-SHOP STEP 2 the blind-count context loads');
create temporary table l_scope(result jsonb);
insert into l_scope select public.list_count_scope('54500000-0000-4000-8000-0000000000a1','54520000-0000-4000-8000-0000000000a1');
select is((public.stock_count_submit(pg_temp.env(21,'54500000-0000-4000-8000-000000000004','54530000-0000-4000-8000-0000000000a4',
  '54520000-0000-4000-8000-0000000000a1','54500000-0000-4000-8000-0000000000a1','stock.count_submit',1,
  jsonb_build_object('countId','54580000-0000-4000-8000-0000000000a1','closingAttemptSeq',((select result->'blindContext' from l_scope)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from l_scope),'localUnsyncedPhysicalCount',0,
    'lines',jsonb_build_array(jsonb_build_object('productId','54540000-0000-4000-8000-0000000000a1','unitCode','each',
      'entryMarker','entered','countedQuantityThousandths','5000')))))->>'code'),
  'stock_count_recorded','EXISTING-SHOP STEP 3 the non-empty stock count (1 product) is recorded');
select is((public.cash_count(pg_temp.env(22,'54500000-0000-4000-8000-000000000004','54530000-0000-4000-8000-0000000000a4',
  '54520000-0000-4000-8000-0000000000a1','54500000-0000-4000-8000-0000000000a1','cash.count',2,
  jsonb_build_object('countId','54590000-0000-4000-8000-0000000000a1','countedCents','0','blindContext',(select result from l_ctx),
    'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))))->>'code'),
  'cash_counted','EXISTING-SHOP STEP 4 the cash count is recorded');
select lives_ok($$select public.close_shop_session_v2('54520000-0000-4000-8000-0000000000a1',((select result from l_ctx)->>'closingAttemptSeq')::integer,
  '545d0000-0000-4000-8000-0000000000a1',jsonb_build_object('countId','54590000-0000-4000-8000-0000000000a1'))$$,
  'EXISTING-SHOP STEP 5 the Worker completes a normal close');
reset role;
select is((select state::text from public.shop_sessions where id='54520000-0000-4000-8000-0000000000a1'),'closed','EXISTING-SHOP the session is CLOSED');


select * from finish();
rollback;
