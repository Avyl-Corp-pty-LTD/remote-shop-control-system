begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('56400000-0000-4000-8000-000000000001','authenticated','authenticated','blind-owner@test.invalid','',now(),'{}','{}'),
 ('56400000-0000-4000-8000-000000000002','authenticated','authenticated','blind-worker@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('56410000-0000-4000-8000-000000000001','Blind snapshot fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('56420000-0000-4000-8000-000000000001','56410000-0000-4000-8000-000000000001','56400000-0000-4000-8000-000000000001','owner'),
 ('56420000-0000-4000-8000-000000000002','56410000-0000-4000-8000-000000000001','56400000-0000-4000-8000-000000000002','worker');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;

set local role authenticated;
select pg_temp.act('56400000-0000-4000-8000-000000000001');
select lives_ok($$select public.create_product('56450000-0000-4000-8000-000000000001','56410000-0000-4000-8000-000000000001','Blind item','physical','each','fixed','56460000-0000-4000-8000-000000000001',1000)$$,'Owner prepares a physical product');
select lives_ok($$select public.open_shop_session('56440000-0000-4000-8000-000000000001','56410000-0000-4000-8000-000000000001')$$,'session opens');
select lives_ok($$select public.activate_shop_session('56440000-0000-4000-8000-000000000001')$$,'session activates');
select ok((public.worker_sync_snapshot_v2('56410000-0000-4000-8000-000000000001')->'inventory'->'initialization') is not null,'Owner v2 snapshot is unchanged before closing');
select lives_ok($$select public.begin_shop_closing_v2('56440000-0000-4000-8000-000000000001',3)$$,'closing starts a blind count');
select is(jsonb_array_length(public.worker_sync_snapshot_v2('56410000-0000-4000-8000-000000000001')->'inventory'->'initialization'),1,'Owner still receives stock detail during the blind count');

select pg_temp.act('56400000-0000-4000-8000-000000000002');
select lives_ok($$select public.worker_sync_snapshot_v2('56410000-0000-4000-8000-000000000001')$$,'Worker v2 snapshot succeeds during the blind count');
select is((public.worker_sync_snapshot_v2('56410000-0000-4000-8000-000000000001')->>'snapshot_version'),'2','blind Worker snapshot keeps the version 2 contract');
select is((public.worker_sync_snapshot_v2('56410000-0000-4000-8000-000000000001')->'inventory'),jsonb_build_object('balances','[]'::jsonb,'movements','[]'::jsonb,'initialization','[]'::jsonb),'blind Worker snapshot carries no stock fields');
select ok(position('expectedQuantity' in public.worker_sync_snapshot_v2('56410000-0000-4000-8000-000000000001')::text)=0 and position('expected_quantity' in public.worker_sync_snapshot_v2('56410000-0000-4000-8000-000000000001')::text)=0,'blind Worker snapshot discloses no Expected quantity anywhere');
select ok(jsonb_array_length(public.worker_sync_snapshot_v2('56410000-0000-4000-8000-000000000001')->'catalogue')>=1,'blind Worker snapshot still carries the catalogue');
select throws_ok($$select public.worker_sync_snapshot('56410000-0000-4000-8000-000000000001')$$,'P0001','stock_hidden_during_count','legacy snapshot still fails closed');
select throws_ok($$select public.list_stock_products('56410000-0000-4000-8000-000000000001')$$,'P0001','stock_hidden_during_count','legacy stock reader still fails closed');
reset role;
select * from finish();
rollback;
