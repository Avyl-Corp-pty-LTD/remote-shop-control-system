begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('27000000-0000-4000-8000-000000000001','authenticated','authenticated','attest-owner@test.invalid','',now(),'{}','{}'),
 ('27000000-0000-4000-8000-000000000002','authenticated','authenticated','attest-worker@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('27100000-0000-4000-8000-000000000001','Attestation fixture');
insert into public.shops(id,name) values('28100000-0000-4000-8000-000000000001','Path B idle fixture');
insert into public.shops(id,name) values('29100000-0000-4000-8000-000000000001','Path B active fixture');
insert into public.shops(id,name) values('30100000-0000-4000-8000-000000000001','Path B closing fixture');
insert into public.shops(id,name) values('31100000-0000-4000-8000-000000000001','Path B closed-history fixture');
insert into public.shops(id,name) values('32100000-0000-4000-8000-000000000001','Path A closing-boundary fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('27200000-0000-4000-8000-000000000001','27100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001','owner'),
 ('27200000-0000-4000-8000-000000000002','27100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000002','worker'),
 ('28200000-0000-4000-8000-000000000001','28100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001','owner'),
 ('29200000-0000-4000-8000-000000000001','29100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001','owner'),
 ('30200000-0000-4000-8000-000000000001','30100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001','owner');
insert into public.shop_memberships(id,shop_id,user_id,role)
 values('31200000-0000-4000-8000-000000000001','31100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001','owner');
insert into public.shop_memberships(id,shop_id,user_id,role)
 values('32200000-0000-4000-8000-000000000001','32100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by) values('27100000-0000-4000-8000-000000000001','27300000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001');

-- Path B compatibility fixture: the old immutable row represents history that pre-dated M-A.
-- The trigger is disabled only inside this rolled-back test transaction to model that pre-M-A state.
alter table public.stock_count_regime_activations disable trigger stock_activation_choke;
alter table public.stock_count_regime_activations disable trigger stock_count_activation_immutable;
insert into public.stock_count_regime_activations(shop_id,boundary_session_id,boundary_history_seq,activated_by,activated_at)
 values
 ('28100000-0000-4000-8000-000000000001',null,null,'27000000-0000-4000-8000-000000000001','2026-10-01T08:00:00Z'),
 ('29100000-0000-4000-8000-000000000001',null,null,'27000000-0000-4000-8000-000000000001','2026-10-02T08:00:00Z');
alter table public.stock_count_regime_activations enable trigger stock_activation_choke;
alter table public.stock_count_regime_activations enable trigger stock_count_activation_immutable;

create function pg_temp.act(actor uuid) returns void language sql as $$
 select set_config('request.jwt.claim.sub',actor::text,true);
 select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
revoke all on function pg_temp.act(uuid) from public;
grant execute on function pg_temp.act(uuid) to authenticated;
create function pg_temp.cash_env(op uuid, seq bigint, payload jsonb) returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','cash.count','payloadVersion',2,
  'shopId','27100000-0000-4000-8000-000000000001','actorId','27000000-0000-4000-8000-000000000002',
  'deviceId','27300000-0000-4000-8000-000000000001','localSequence',seq,'shopSessionId','27400000-0000-4000-8000-000000000001',
  'clientCreatedAt','2026-10-13T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
revoke all on function pg_temp.cash_env(uuid,bigint,jsonb) from public;
grant execute on function pg_temp.cash_env(uuid,bigint,jsonb) to authenticated;
create function pg_temp.cash_env_at(op uuid, seq bigint, target_shop uuid, target_session uuid, actor uuid, target_device uuid, payload jsonb) returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','cash.count','payloadVersion',2,
  'shopId',target_shop,'actorId',actor,'deviceId',target_device,'localSequence',seq,'shopSessionId',target_session,
  'clientCreatedAt','2026-10-13T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
revoke all on function pg_temp.cash_env_at(uuid,bigint,uuid,uuid,uuid,uuid,jsonb) from public;
grant execute on function pg_temp.cash_env_at(uuid,bigint,uuid,uuid,uuid,uuid,jsonb) to authenticated;
create function pg_temp.sale_env(op uuid, seq bigint) returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','sale.create','payloadVersion',2,
  'shopId','27100000-0000-4000-8000-000000000001','actorId','27000000-0000-4000-8000-000000000002',
  'deviceId','27300000-0000-4000-8000-000000000001','localSequence',seq,'shopSessionId','27400000-0000-4000-8000-000000000001',
  'clientCreatedAt','2026-10-13T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb)
$$;
revoke all on function pg_temp.sale_env(uuid,bigint) from public;
grant execute on function pg_temp.sale_env(uuid,bigint) to authenticated;

set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('27400000-0000-4000-8000-000000000001','27100000-0000-4000-8000-000000000001')$$,'Owner opens the attestation session');
select lives_ok($$select public.activate_shop_session('27400000-0000-4000-8000-000000000001')$$,'Owner activates the attestation session');
select lives_ok($$select public.open_shop_session('29400000-0000-4000-8000-000000000001','29100000-0000-4000-8000-000000000001')$$,'Owner opens the Path B active session before 11.5 activation');
select lives_ok($$select public.activate_shop_session('29400000-0000-4000-8000-000000000001')$$,'Owner activates the Path B session before 11.5 activation');
select lives_ok($$select public.open_shop_session('30400000-0000-4000-8000-000000000001','30100000-0000-4000-8000-000000000001')$$,'Owner opens the Path B closing session before activation');
select lives_ok($$select public.activate_shop_session('30400000-0000-4000-8000-000000000001')$$,'Owner activates the Path B closing session before activation');
select lives_ok($$select public.begin_shop_closing('30400000-0000-4000-8000-000000000001')$$,'legacy close starts before the historical stock activation is modeled');
select lives_ok($$select public.open_shop_session('31400000-0000-4000-8000-000000000001','31100000-0000-4000-8000-000000000001')$$,'Owner opens a Path B historical-session fixture');
select lives_ok($$select public.activate_shop_session('31400000-0000-4000-8000-000000000001')$$,'Owner activates the Path B historical session');
select lives_ok($$select public.begin_shop_closing('31400000-0000-4000-8000-000000000001')$$,'legacy close starts for the Path B historical session');
select lives_ok($$select public.close_shop_session('31400000-0000-4000-8000-000000000001')$$,'legacy close creates a real historical CLOSED session before stock activation');
select lives_ok($$select public.open_shop_session('32400000-0000-4000-8000-000000000001','32100000-0000-4000-8000-000000000001')$$,'Path A opens a session without prior stock activation');
select lives_ok($$select public.activate_shop_session('32400000-0000-4000-8000-000000000001')$$,'Path A activates its session before shop-regime enablement');
select lives_ok($$select public.begin_shop_closing('32400000-0000-4000-8000-000000000001')$$,'Path A enters CLOSING before shop-regime enablement');
reset role;

-- Model a third pre-existing 11.4b activation that began while this exact session was CLOSING.
alter table public.stock_count_regime_activations disable trigger stock_activation_choke;
alter table public.stock_count_regime_activations disable trigger stock_count_activation_immutable;
insert into public.stock_count_regime_activations(shop_id,boundary_session_id,boundary_history_seq,activated_by,activated_at)
 values
 ('30100000-0000-4000-8000-000000000001','30400000-0000-4000-8000-000000000001',
   (select seq from public.shop_session_state_history where session_id='30400000-0000-4000-8000-000000000001' and to_state='closing' order by seq desc limit 1),
   '27000000-0000-4000-8000-000000000001','2026-10-03T08:00:00Z'),
 ('31100000-0000-4000-8000-000000000001',null,null,'27000000-0000-4000-8000-000000000001','2026-10-04T08:00:00Z');
alter table public.stock_count_regime_activations enable trigger stock_activation_choke;
alter table public.stock_count_regime_activations enable trigger stock_count_activation_immutable;

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select throws_ok($$select public.activate_stock_count_regime('27100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001')$$,
 'P0001','closing_regime_activation_not_enabled','Path A: canonical endpoint refuses while the deployment gate is absent');
select lives_ok($$select public.enable_closing_regime_activation('attestation-test-v1','27000000-0000-4000-8000-000000000001')$$,'trusted service enables the fully preflighted deployment gate');
select lives_ok($$select public.activate_stock_count_regime('27100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001')$$,'trusted service activates the closing regime separately from stock history');
select lives_ok($$select public.activate_stock_count_regime('28100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001')$$,'Path B activation also succeeds for a shop with an old 11.4b row and no current session');
select lives_ok($$select public.activate_stock_count_regime('29100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001')$$,'Path B activation succeeds for a shop with an old row and an ACTIVE session');
select lives_ok($$select public.activate_stock_count_regime('30100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001')$$,'Path B activation succeeds for an old-row shop whose session was already CLOSING');
select lives_ok($$select public.activate_stock_count_regime('31100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001')$$,'Path B activation succeeds when the shop has only historical CLOSED sessions');
select lives_ok($$select public.activate_stock_count_regime('32100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000001')$$,'Path A activation captures a current CLOSING attempt without fabricating old stock history');
reset role;
insert into public.shop_memberships(id,shop_id,user_id,role)
 values('32200000-0000-4000-8000-000000000002','32100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by)
 values('32100000-0000-4000-8000-000000000001','32300000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000002');
insert into public.shop_memberships(id,shop_id,user_id,role)
 values('29200000-0000-4000-8000-000000000002','29100000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by)
 values('29100000-0000-4000-8000-000000000001','29300000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000002');
select is((select coalesce(boundary_session_id::text,'')||':'||coalesce(boundary_history_seq::text,'')||':'||activated_by::text||':'||activated_at::text
 from public.stock_count_regime_activations where shop_id='28100000-0000-4000-8000-000000000001'),
 '::27000000-0000-4000-8000-000000000001:2026-10-01 08:00:00+00','Path B preserves the old stock activation row exactly');
select is((select a.boundary_session_id::text||':'||a.boundary_history_seq::text||':'||c.boundary_session_id::text||':'||c.boundary_history_seq::text
 from public.stock_count_regime_activations a join public.closing_regime_activations c using(shop_id)
 where a.shop_id='27100000-0000-4000-8000-000000000001'),
 (select c.boundary_session_id::text||':'||c.boundary_history_seq::text||':'||c.boundary_session_id::text||':'||c.boundary_history_seq::text
 from public.closing_regime_activations c where c.shop_id='27100000-0000-4000-8000-000000000001'),
 'Path A writes separate stock and closing rows from the same exact captured boundary');
select ok((select count(*)=1 from public.stock_count_regime_activations where shop_id='27100000-0000-4000-8000-000000000001')
 and (select count(*)=1 from public.closing_regime_activations where shop_id='27100000-0000-4000-8000-000000000001'),
 'Path A creates exactly one row for each distinct activation truth');
select is((select boundary_session_id::text||':'||boundary_closing_attempt_seq::text from public.closing_regime_activations where shop_id='32100000-0000-4000-8000-000000000001'),
 (select '32400000-0000-4000-8000-000000000001:'||seq::text from public.shop_session_state_history where session_id='32400000-0000-4000-8000-000000000001' and to_state='closing' order by seq desc limit 1),
 'Path A captures the exact current CLOSING attempt at its boundary');
select is((select boundary_session_id::text||':'||boundary_history_seq::text from public.stock_count_regime_activations where shop_id='32100000-0000-4000-8000-000000000001'),
 (select '32400000-0000-4000-8000-000000000001:'||seq::text from public.shop_session_state_history where session_id='32400000-0000-4000-8000-000000000001' and to_state='closing' order by seq desc limit 1),
 'Path A creates a fresh stock boundary at the same current history row; it does not fabricate older history');
select ok(private.attempt_regime_grandfathered('32100000-0000-4000-8000-000000000001','32400000-0000-4000-8000-000000000001',
 (select boundary_closing_attempt_seq from public.closing_regime_activations where shop_id='32100000-0000-4000-8000-000000000001')),
 'Path A grandfathering derives from the separate exact-attempt closing activation');
select is((select count(*)::integer from public.closing_regime_activations where shop_id='28100000-0000-4000-8000-000000000001'),1,'Path B creates a separate closing-regime activation row');
select ok((select boundary_session_id is null and boundary_closing_attempt_seq is null and boundary_history_seq is null
 from public.closing_regime_activations where shop_id='28100000-0000-4000-8000-000000000001'),'idle Path B activation captures no fabricated boundary');
select ok(not private.attempt_stock_exempt('28100000-0000-4000-8000-000000000001','27400000-0000-4000-8000-000000000001',1),'stock exemption does not derive from the new 11.5 row');
select ok((select boundary_closing_attempt_seq is null from public.closing_regime_activations where shop_id='29100000-0000-4000-8000-000000000001'),'ACTIVE Path B activation captures no grandfathered closing attempt');
select ok(not private.attempt_regime_grandfathered('29100000-0000-4000-8000-000000000001','29400000-0000-4000-8000-000000000001',1),'ACTIVE Path B session attempt is not grandfathered');
select is((select boundary_session_id::text||':'||boundary_closing_attempt_seq::text from public.closing_regime_activations where shop_id='30100000-0000-4000-8000-000000000001'),(select '30400000-0000-4000-8000-000000000001:'||seq::text from public.shop_session_state_history where session_id='30400000-0000-4000-8000-000000000001' and to_state='closing' order by seq desc limit 1),'CLOSING Path B activation captures the exact current attempt');
select is((select boundary_session_id::text||':'||boundary_history_seq::text||':'||activated_by::text||':'||activated_at::text from public.stock_count_regime_activations where shop_id='30100000-0000-4000-8000-000000000001'),
 (select '30400000-0000-4000-8000-000000000001:'||seq::text||':27000000-0000-4000-8000-000000000001:2026-10-03 08:00:00+00' from public.shop_session_state_history where session_id='30400000-0000-4000-8000-000000000001' and to_state='closing' order by seq desc limit 1),
 'CLOSING Path B preserves the exact pre-existing stock boundary, actor and timestamp');
select ok(private.attempt_stock_exempt('30100000-0000-4000-8000-000000000001','30400000-0000-4000-8000-000000000001',
 (select boundary_history_seq from public.stock_count_regime_activations where shop_id='30100000-0000-4000-8000-000000000001')),
 'Path B stock exemption derives from the unchanged old stock activation row');
select ok(private.attempt_regime_grandfathered('30100000-0000-4000-8000-000000000001','30400000-0000-4000-8000-000000000001',(select boundary_closing_attempt_seq from public.closing_regime_activations where shop_id='30100000-0000-4000-8000-000000000001')),'only the new closing-regime row grandfathers the exact CLOSING attempt');
select ok((select boundary_session_id is null and boundary_closing_attempt_seq is null and boundary_history_seq is null from public.closing_regime_activations where shop_id='31100000-0000-4000-8000-000000000001'),'historical CLOSED Path B captures no active boundary');
select ok(not private.attempt_regime_grandfathered('31100000-0000-4000-8000-000000000001','31400000-0000-4000-8000-000000000001',3),'historical CLOSED Path B grants no grandfathered attempt');
select is((select activated_at::text||':'||activated_by::text from public.stock_count_regime_activations where shop_id='31100000-0000-4000-8000-000000000001'),'2026-10-04 08:00:00+00:27000000-0000-4000-8000-000000000001','historical CLOSED Path B preserves its old stock activation provenance');
select is((select activated_at::text||':'||activated_by::text from public.stock_count_regime_activations where shop_id='29100000-0000-4000-8000-000000000001'),'2026-10-02 08:00:00+00:27000000-0000-4000-8000-000000000001','ACTIVE Path B preserves historical stock activation provenance');

-- Path B's ACTIVE boundary grants no grandfathered attempt. A later attempt
-- can accept valid cash evidence. Exception acknowledgement is recomputed from
-- that evidence, so a stale/fabricated cash-missing item is rejected.
set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000002');
select lives_ok($$select public.begin_shop_closing_v2('29400000-0000-4000-8000-000000000001',3)$$,'Path B ACTIVE boundary begins a non-grandfathered current attempt');
create temporary table path_b_context(result jsonb);
insert into path_b_context select public.get_cash_count_context('29100000-0000-4000-8000-000000000001','29400000-0000-4000-8000-000000000001');
create temporary table path_b_count(result jsonb);
insert into path_b_count select public.cash_count(pg_temp.cash_env_at('32500000-0000-4000-8000-000000000001',1,
 '29100000-0000-4000-8000-000000000001','29400000-0000-4000-8000-000000000001','27000000-0000-4000-8000-000000000002','29300000-0000-4000-8000-000000000001',
 jsonb_build_object('countId','32600000-0000-4000-8000-000000000001','countedCents','0','blindContext',(select result from path_b_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))));
select is((select result->>'code' from path_b_count),'cash_counted','Path B current attempt accepts real Worker cash evidence');
reset role;
set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000001');
select is((select (public.get_session_close_prerequisites('29100000-0000-4000-8000-000000000001','29400000-0000-4000-8000-000000000001')->>'missingItems')),'["stock_count_missing"]','close derivation recognizes the valid current cash evidence and reports only stock missing');
select throws_ok($$select public.close_shop_session_with_exception('29400000-0000-4000-8000-000000000001',3,'32700000-0000-4000-8000-000000000001','device_or_system_failure',null,array['cash_count_missing','stock_count_missing'])$$,
 'P0001','missing_items_changed','valid cash evidence cannot be forged as missing in exception acknowledgement');
reset role;
select is((select count(*)::integer from public.shop_session_closes where session_id='29400000-0000-4000-8000-000000000001'),0,'stale fabricated missing set creates no close row');

set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing_v2('27400000-0000-4000-8000-000000000001',3)$$,'Owner begins the first blind closing attempt');
reset role;
set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000002');
create temporary table count_context(result jsonb);
insert into count_context select public.get_cash_count_context('27100000-0000-4000-8000-000000000001','27400000-0000-4000-8000-000000000001');
create temporary table zero_attestation(result jsonb);
insert into zero_attestation select public.cash_count(pg_temp.cash_env('27500000-0000-4000-8000-000000000001',1,
 jsonb_build_object('countId','27600000-0000-4000-8000-000000000001','countedCents','0','blindContext',(select result from count_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))));
select is((select result->>'state' from zero_attestation),'accepted','count with an explicit zero device attestation is accepted');
reset role;
select is((select device_attested_queued_count||':'||device_attested_leased_count||':'||device_attested_awaiting_dependencies_count||':'||device_attested_needs_attention_count||':'||device_attested_rejected_count||':'||device_attested_local_recovery_count
 from public.cash_counts where shop_id='27100000-0000-4000-8000-000000000001'),'0:0:0:0:0:0','all explicitly attested zero values persist individually');
select is((select local_unresolved_physical_count from public.cash_counts where shop_id='27100000-0000-4000-8000-000000000001'),0,'compatibility summary is derived from the explicit terminal-state attestation');
set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000002');
select is((public.cash_count(pg_temp.cash_env('27500000-0000-4000-8000-000000000001',1,
 jsonb_build_object('countId','27600000-0000-4000-8000-000000000001','countedCents','0','blindContext',(select result from count_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0)))))->>'code','cash_counted','same operation ID and complete payload replay the canonical result');
select is((public.cash_count(pg_temp.cash_env('27500000-0000-4000-8000-000000000001',1,
 jsonb_build_object('countId','27600000-0000-4000-8000-000000000001','countedCents','0','blindContext',(select result from count_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',1,'rejected',0,'localRecovery',0)))))->>'code','operation_id_conflict','same operation ID with changed attestation conflicts');
select is((public.cash_count(pg_temp.cash_env('27500000-0000-4000-8000-000000000001',1,
 jsonb_build_object('countId','27600000-0000-4000-8000-000000000001','countedCents','1','blindContext',(select result from count_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0)))))->>'code','operation_id_conflict','same operation ID with changed counted amount conflicts');
select is((public.cash_count(pg_temp.cash_env('27500000-0000-4000-8000-000000000005',5,
 jsonb_build_object('countId','27600000-0000-4000-8000-000000000005','countedCents','0','blindContext',(select result from count_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0)))))->>'code','count_already_submitted','a distinct operation and count ID cannot recount the same attempt');
select is((public.cash_count(pg_temp.cash_env('27500000-0000-4000-8000-000000000003',3,
 jsonb_build_object('countId','27600000-0000-4000-8000-000000000003','countedCents','0','blindContext',(select result from count_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0,'unknownState',1)))))->>'code','invalid_payload','server rejects an unknown attestation state key');
select is((public.cash_count(pg_temp.cash_env('27500000-0000-4000-8000-000000000006',6,
 jsonb_build_object('countId','27600000-0000-4000-8000-000000000006','countedCents','0','blindContext',(select result from count_context)))))->>'code','invalid_payload','missing local attestation is rejected and is never fabricated as zero');
reset role;
select ok(private.cash_local_attestation_valid('{"queued":0,"leased":0,"awaitingDependencies":0,"needsAttention":0,"rejected":0,"localRecovery":0}'::jsonb),'strict attestation accepts explicit all-zero values');
select ok(not private.cash_local_attestation_valid('{"queued":0,"leased":0,"awaitingDependencies":0,"needsAttention":0,"rejected":0,"localRecovery":0,"other":0}'::jsonb),'unknown state keys are rejected');
select ok(not private.cash_local_attestation_valid('{"queued":-1,"leased":0,"awaitingDependencies":0,"needsAttention":0,"rejected":0,"localRecovery":0}'::jsonb),'negative state count is rejected');
select ok(not private.cash_local_attestation_valid('{"queued":1.5,"leased":0,"awaitingDependencies":0,"needsAttention":0,"rejected":0,"localRecovery":0}'::jsonb),'fractional state count is rejected');
select ok(not private.cash_local_attestation_valid('{"queued":10001,"leased":0,"awaitingDependencies":0,"needsAttention":0,"rejected":0,"localRecovery":0}'::jsonb),'excessive state count is rejected');

set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000001');
select lives_ok($$select public.resume_shop_trading('27400000-0000-4000-8000-000000000001',(select max(seq) from public.shop_session_state_history where session_id='27400000-0000-4000-8000-000000000001' and to_state='closing'))$$,'Owner resume aborts the current attempt without rewriting its evidence');
select lives_ok($$select public.begin_shop_closing_v2('27400000-0000-4000-8000-000000000001',5)$$,'Owner opens a fresh closing attempt');
reset role;
set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000002');
create temporary table next_context(result jsonb);
insert into next_context select public.get_cash_count_context('27100000-0000-4000-8000-000000000001','27400000-0000-4000-8000-000000000001');
create temporary table terminal_attestation(result jsonb);
insert into terminal_attestation select public.cash_count(pg_temp.cash_env('27500000-0000-4000-8000-000000000002',2,
 jsonb_build_object('countId','27600000-0000-4000-8000-000000000002','countedCents','0','blindContext',(select result from next_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',2,'rejected',3,'localRecovery',4))));
select is((select result->>'state' from terminal_attestation),'accepted','nonblocking local terminal evidence can be attested');
reset role;
select is((select device_attested_needs_attention_count||':'||device_attested_rejected_count||':'||device_attested_local_recovery_count
 from public.cash_counts where shop_id='27100000-0000-4000-8000-000000000001' and closing_attempt_seq=(select (result->>'closingAttemptSeq')::integer from next_context)),'2:3:4','terminal and recovery states persist separately without raw outbox data');
select is((select device_attested_needs_attention_count||':'||device_attested_rejected_count||':'||device_attested_local_recovery_count
 from public.cash_counts where shop_id='27100000-0000-4000-8000-000000000001' and id='27600000-0000-4000-8000-000000000001'),'0:0:0','Owner resume leaves the old count attestation immutable');
set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000001');
select lives_ok($$select public.resume_shop_trading('27400000-0000-4000-8000-000000000001',(select max(seq) from public.shop_session_state_history where session_id='27400000-0000-4000-8000-000000000001' and to_state='closing'))$$,'Owner can resume the second closing attempt');
select lives_ok($$select public.begin_shop_closing_v2('27400000-0000-4000-8000-000000000001',7)$$,'Owner creates a third attempt for independent server blocker coverage');
reset role;
set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000002');
create temporary table blocker_context(result jsonb);
insert into blocker_context select public.get_cash_count_context('27100000-0000-4000-8000-000000000001','27400000-0000-4000-8000-000000000001');
reset role;
select private.begin_operation(pg_temp.sale_env('27700000-0000-4000-8000-000000000001',50),'sale.create')->>'kind';
set local role authenticated;
select pg_temp.act('27000000-0000-4000-8000-000000000002');
create temporary table blocked_count(result jsonb);
insert into blocked_count select public.cash_count(pg_temp.cash_env('27500000-0000-4000-8000-000000000004',40,
 jsonb_build_object('countId','27600000-0000-4000-8000-000000000004','countedCents','0','blindContext',(select result from blocker_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))));
select is((select result->>'code' from blocked_count),'cash_operations_pending','server-known pending cash operation blocks even with an all-zero device attestation');
reset role;
select is((select count(*)::integer from public.cash_counts where shop_id='27100000-0000-4000-8000-000000000001'),2,'server blocker creates no count effect');
select * from finish();
rollback;
