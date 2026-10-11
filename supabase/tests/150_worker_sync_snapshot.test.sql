begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('15000000-0000-4000-8000-000000000001','authenticated','authenticated','projection-owner@test.invalid','',now(),'{}','{}'),
 ('15000000-0000-4000-8000-000000000002','authenticated','authenticated','projection-worker@test.invalid','',now(),'{}','{}'),
 ('15000000-0000-4000-8000-000000000003','authenticated','authenticated','projection-revoked@test.invalid','',now(),'{}','{}'),
 ('15000000-0000-4000-8000-000000000004','authenticated','authenticated','projection-outsider@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('25000000-0000-4000-8000-000000000001','Projection RPC Shop A'),
 ('25000000-0000-4000-8000-000000000002','Projection RPC Shop B');
insert into public.shop_memberships(id,shop_id,user_id,role,revoked_at) values
 ('35000000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000001','15000000-0000-4000-8000-000000000001','owner',null),
 ('35000000-0000-4000-8000-000000000002','25000000-0000-4000-8000-000000000001','15000000-0000-4000-8000-000000000002','worker',null),
 ('35000000-0000-4000-8000-000000000003','25000000-0000-4000-8000-000000000001','15000000-0000-4000-8000-000000000003','worker',now()),
 ('35000000-0000-4000-8000-000000000004','25000000-0000-4000-8000-000000000002','15000000-0000-4000-8000-000000000001','owner',null);

select set_config('request.jwt.claim.sub','15000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"15000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
set local role authenticated;
select public.create_product('45000000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000001','Visible physical item','physical','each','fixed','55000000-0000-4000-8000-000000000001',1000);
select public.create_product('45000000-0000-4000-8000-000000000002','25000000-0000-4000-8000-000000000001','Inactive digital item','digital_service','each','fixed','55000000-0000-4000-8000-000000000002',2000);
select public.set_product_active('45000000-0000-4000-8000-000000000002',false);
select public.create_product('45000000-0000-4000-8000-000000000003','25000000-0000-4000-8000-000000000002','Other shop item','physical','each','fixed','55000000-0000-4000-8000-000000000003',3000);
select public.open_shop_session('65000000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000002');
select public.open_shop_session('65000000-0000-4000-8000-000000000002','25000000-0000-4000-8000-000000000001');
select public.activate_shop_session('65000000-0000-4000-8000-000000000002');
reset role;

select ok(has_function_privilege('authenticated','public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[])','execute'),'authenticated has pull RPC');
select ok(not has_function_privilege('anon','public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[])','execute'),'anonymous has no pull RPC');
select ok(not has_function_privilege('service_role','public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[])','execute'),'service_role has no user-facing pull RPC');
select is((select provolatile::text from pg_proc where oid='public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[])'::regprocedure),'s','pull stays STABLE for one statement snapshot');

set local role authenticated;
select set_config('request.jwt.claim.sub','15000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"15000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is(jsonb_array_length(public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001')->'catalogue'),1,'Worker catalogue contains only active products');
select is(public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001','{}','{}',array['45000000-0000-4000-8000-000000000002','45000000-0000-4000-8000-000000000003']::uuid[])->'projection_product_references',
  '[{"product_id":"45000000-0000-4000-8000-000000000002","shop_id":"25000000-0000-4000-8000-000000000001","product_kind":"digital_service"}]'::jsonb,
  'inactive product reference is minimal and scoped to relevant same-shop ID');
select is(jsonb_array_length(public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001','{"65000000-0000-4000-8000-000000000001"}'::uuid[])->'sessions'),1,'other-shop session request is excluded while active session remains included');
select ok(public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001')->>'catalogue' !~* 'customer|national.?id|ciphertext|blind.?index|evidence','worker read model contains no customer identity fields');
select throws_ok($$select public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001',array_fill('65000000-0000-4000-8000-000000000001'::uuid,array[257]))$$,'22023',null,'session ID scope is bounded');
select throws_ok($$select public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001','{}',array_fill('75000000-0000-4000-8000-000000000001'::uuid,array[4097]))$$,'22023',null,'operation ID scope is bounded');
select throws_ok($$select public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001','{}','{}',array_fill('45000000-0000-4000-8000-000000000001'::uuid,array[513]))$$,'22023',null,'product reference scope is bounded');
reset role;
select set_config('avyl.session_lifecycle','trusted',true);
update public.shop_sessions set state='closing' where id='65000000-0000-4000-8000-000000000002';
update public.shop_sessions set state='closed',closed_at=clock_timestamp(),
  closed_by='15000000-0000-4000-8000-000000000002' where id='65000000-0000-4000-8000-000000000002';
do $test$
declare session_id uuid; opened timestamptz;
begin
  for i in 1..256 loop
    session_id := ('66000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid;
    opened := clock_timestamp();
    insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
      values(session_id,'25000000-0000-4000-8000-000000000001','open',opened,
        '15000000-0000-4000-8000-000000000002',(opened at time zone 'Africa/Johannesburg')::date);
    update public.shop_sessions set state='active' where id=session_id;
    update public.shop_sessions set state='closing' where id=session_id;
    update public.shop_sessions set state='closed',closed_at=clock_timestamp(),
      closed_by='15000000-0000-4000-8000-000000000002' where id=session_id;
  end loop;
end
$test$;
do $active$
declare opened timestamptz;
begin
  opened := clock_timestamp();
  insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
    values('65000000-0000-4000-8000-000000000003','25000000-0000-4000-8000-000000000001','open',opened,
      '15000000-0000-4000-8000-000000000002',(opened at time zone 'Africa/Johannesburg')::date);
  update public.shop_sessions set state='active' where id='65000000-0000-4000-8000-000000000003';
end
$active$;
select set_config('avyl.session_lifecycle','',true);
set local role authenticated;
select set_config('request.jwt.claim.sub','15000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"15000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is(jsonb_array_length(public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001',
  array(select id from public.shop_sessions where id::text like '66000000-0000-4000-8000-%' order by id))::jsonb->'sessions'),257,
  '256 requested historical sessions plus one active session fit response bound');
reset role;
select set_config('avyl.catalogue_write','trusted',true);
insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
select gen_random_uuid(),'25000000-0000-4000-8000-000000000001','Bound digital '||n,
  'digital_service','each','entered_at_sale','15000000-0000-4000-8000-000000000002','15000000-0000-4000-8000-000000000002'
from generate_series(1,2049) n;
select throws_ok($$select public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001')$$,'22023',null,'oversized catalogue response fails closed');
update public.products set is_active=false,updated_at=clock_timestamp(),updated_by='15000000-0000-4000-8000-000000000002'
where shop_id='25000000-0000-4000-8000-000000000001' and name like 'Bound digital %';
select set_config('avyl.catalogue_write','',true);
select throws_ok($$select public.worker_sync_snapshot('25000000-0000-4000-8000-000000000002')$$,'42501',null,'cross-shop pull is denied');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','15000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"15000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select ok(jsonb_typeof(public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001'))='object','active Owner can pull');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','15000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"15000000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001')$$,'42501',null,'revoked member is denied');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','15000000-0000-4000-8000-000000000004',true);
select set_config('request.jwt.claims','{"sub":"15000000-0000-4000-8000-000000000004","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001')$$,'42501',null,'never-member is denied');
reset role;

set local role anon;
select set_config('request.jwt.claims','{"role":"anon","aud":"anon"}',true);
select throws_ok($$select public.worker_sync_snapshot('25000000-0000-4000-8000-000000000001')$$,'42501',null,'anonymous caller is denied');
reset role;

select * from finish();
rollback;
