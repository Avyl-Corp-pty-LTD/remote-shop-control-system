begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('24000000-0000-4000-8000-000000000001','authenticated','authenticated','count-owner@test.invalid','',now(),'{}','{}'),
 ('24000000-0000-4000-8000-000000000002','authenticated','authenticated','count-worker@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('24100000-0000-4000-8000-000000000001','Count submission fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('24200000-0000-4000-8000-000000000001','24100000-0000-4000-8000-000000000001','24000000-0000-4000-8000-000000000001','owner'),
 ('24200000-0000-4000-8000-000000000002','24100000-0000-4000-8000-000000000001','24000000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('24100000-0000-4000-8000-000000000001','24300000-0000-4000-8000-000000000001','24000000-0000-4000-8000-000000000001');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.count_envelope(op uuid, payload jsonb) returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','stock.count_submit','payloadVersion',1,
  'shopId','24100000-0000-4000-8000-000000000001','actorId','24000000-0000-4000-8000-000000000002',
  'deviceId','24300000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','24400000-0000-4000-8000-000000000001',
  'clientCreatedAt','2026-10-13T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;

set local role authenticated;
select pg_temp.act('24000000-0000-4000-8000-000000000001');
select lives_ok($$select public.create_product('24500000-0000-4000-8000-000000000001','24100000-0000-4000-8000-000000000001','Uninitialized item','physical','each','fixed','24600000-0000-4000-8000-000000000001',1000)$$,'Owner prepares a physical product');
select lives_ok($$select public.open_shop_session('24400000-0000-4000-8000-000000000001','24100000-0000-4000-8000-000000000001')$$,'session opens with canonical ordinal');
select lives_ok($$select public.activate_shop_session('24400000-0000-4000-8000-000000000001')$$,'session activates');
select lives_ok($$select public.begin_shop_closing_v2('24400000-0000-4000-8000-000000000001',3)$$,'capability-aware closing creates a blind context');
reset role;

set local role authenticated;
select pg_temp.act('24000000-0000-4000-8000-000000000002');
create temporary table scope_data(result jsonb);
insert into scope_data select public.list_count_scope('24100000-0000-4000-8000-000000000001','24400000-0000-4000-8000-000000000001');
select ok((select result ? 'blindContext' from scope_data),'Worker receives canonical blind context');
select is(jsonb_array_length((select result->'products' from scope_data)),0,'uninitialized product is not a required count line');
select throws_ok($$select public.worker_sync_snapshot('24100000-0000-4000-8000-000000000001')$$,'P0001','stock_hidden_during_count','legacy snapshot fails closed during blind count');
select throws_ok($$select public.list_stock_products('24100000-0000-4000-8000-000000000001')$$,'P0001','stock_hidden_during_count','legacy stock reader fails closed during blind count');
select ok(not (public.worker_sync_snapshot_v3('24100000-0000-4000-8000-000000000001')->'inventory' ? 'balances'),'v3 omits balances structurally during blind count');
select ok(not (public.worker_sync_snapshot_v3('24100000-0000-4000-8000-000000000001')->'inventory' ? 'initialization'),'v3 omits Expected-derived initialization block structurally');

create temporary table count_result(result jsonb);
insert into count_result select public.stock_count_submit(pg_temp.count_envelope(
 '24700000-0000-4000-8000-000000000001',
 jsonb_build_object('countId','24800000-0000-4000-8000-000000000001','closingAttemptSeq',((select result->'blindContext' from scope_data)->>'closingAttemptSeq')::integer,
   'blindContext',(select result->'blindContext' from scope_data),'localUnsyncedPhysicalCount',0,'lines','[]'::jsonb)));
select is((select result->>'state' from count_result),'accepted','valid complete count commits');
select is((select result->>'code' from count_result),'stock_count_recorded','count records canonical accepted outcome');
reset role;
select is((select count(*)::integer from public.stock_counts where shop_id='24100000-0000-4000-8000-000000000001'),1,'one count header is persisted');
select is((select local_unsynced_physical_count from public.stock_counts where shop_id='24100000-0000-4000-8000-000000000001'),0,'count stores local pending physical operation provenance');
select is((select count(*)::integer from public.stock_count_scope_exclusions where shop_id='24100000-0000-4000-8000-000000000001' and exclusion_reason='not_initialized'),1,'uninitialized physical product receives explicit exclusion');
select is((select count(*)::integer from public.inventory_movements where shop_id='24100000-0000-4000-8000-000000000001'),0,'count creates zero inventory movements');
set local role authenticated;
select pg_temp.act('24000000-0000-4000-8000-000000000002');
select is((public.worker_sync_snapshot_v3('24100000-0000-4000-8000-000000000001')->'inventory'->'visibility'->>'state'),'closing','post-count snapshot is authorized without an ACTIVE grant');
select ok((public.stock_count_submit(pg_temp.count_envelope(
 '24700000-0000-4000-8000-000000000001',
 jsonb_build_object('countId','24800000-0000-4000-8000-000000000001','closingAttemptSeq',((select result->'blindContext' from scope_data)->>'closingAttemptSeq')::integer,
   'blindContext',(select result->'blindContext' from scope_data),'localUnsyncedPhysicalCount',0,'lines','[]'::jsonb)))->>'replayed')::boolean,'same ID and payload return the stored replay');
reset role;
select is((select count(*)::integer from public.stock_counts where shop_id='24100000-0000-4000-8000-000000000001'),1,'same operation replay does not create a second count');

reset role;
set local role authenticated;
select pg_temp.act('24000000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session('24400000-0000-4000-8000-000000000001')$$,'counted session closes');
select lives_ok($$select public.open_shop_session('24400000-0000-4000-8000-000000000002','24100000-0000-4000-8000-000000000001')$$,'new session opens for CLOSED visibility proof');
select lives_ok($$select public.activate_shop_session('24400000-0000-4000-8000-000000000002')$$,'new session activates');
select lives_ok($$select public.begin_shop_closing_v2('24400000-0000-4000-8000-000000000002',3)$$,'new session enters blind CLOSING without a submitted count');
select lives_ok($$select public.close_shop_session('24400000-0000-4000-8000-000000000002')$$,'dormant regime permits operational close without a count');
reset role;
set local role authenticated;
select pg_temp.act('24000000-0000-4000-8000-000000000002');
create temporary table closed_snapshot(result jsonb);
insert into closed_snapshot select public.worker_sync_snapshot_v3('24100000-0000-4000-8000-000000000001');
select is((select result->'inventory'->'visibility'->>'state' from closed_snapshot),'closed','confirmed CLOSED remains the current canonical state');
select is((select result->'inventory'->'visibility'->'postCount' from closed_snapshot),'null'::jsonb,'CLOSED with no latest count has no count reveal token');
select ok((select result->'inventory' ? 'balances' from closed_snapshot),'R-8 permits Expected-derived inventory rendering after confirmed CLOSED without ACTIVE grant or count');
reset role;

reset role;
select * from finish();
rollback;
