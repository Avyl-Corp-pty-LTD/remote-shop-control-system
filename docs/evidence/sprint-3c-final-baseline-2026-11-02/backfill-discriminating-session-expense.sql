begin;
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('cc200000-0000-4000-8000-000000000001','authenticated','authenticated','s3c-backfill@example.test','',clock_timestamp(),'{}','{}');
insert into public.shops(id,name) values ('cc100000-0000-4000-8000-000000000001','Sprint 3C backfill proof');
insert into public.shop_memberships(id,shop_id,user_id,role)
values ('cc300000-0000-4000-8000-000000000001','cc100000-0000-4000-8000-000000000001','cc200000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by)
values ('cc100000-0000-4000-8000-000000000001','cc400000-0000-4000-8000-000000000001','cc200000-0000-4000-8000-000000000001');
select set_config('avyl.session_lifecycle','trusted',true);
select set_config('avyl.session_order_write','trusted',true);
with historical as (
 select (((clock_timestamp() at time zone 'Africa/Johannesburg')::date - 1)::timestamp + time '12:00')
   at time zone 'Africa/Johannesburg' as opened_at
)
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date,session_ordinal,session_order_basis)
select 'cc500000-0000-4000-8000-000000000001','cc100000-0000-4000-8000-000000000001','open',opened_at,
 'cc200000-0000-4000-8000-000000000001',(opened_at at time zone 'Africa/Johannesburg')::date,1,'allocated'
from historical;
update public.shop_session_counters set last_session_ordinal=1 where shop_id='cc100000-0000-4000-8000-000000000001';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
select 'cc500000-0000-4000-8000-000000000001','cc100000-0000-4000-8000-000000000001',1,null,'open',
 'cc200000-0000-4000-8000-000000000001','owner',opened_at
from public.shop_sessions where id='cc500000-0000-4000-8000-000000000001';
select set_config('avyl.session_lifecycle','untrusted',true);
select set_config('avyl.session_order_write','untrusted',true);
select set_config('request.jwt.claim.sub','cc200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claims','{"sub":"cc200000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
set local role authenticated;
select public.activate_shop_session('cc500000-0000-4000-8000-000000000001');
select public.owner_record_operating_expense_v1(jsonb_build_object(
 'envelopeVersion',1,'operationId','cc600000-0000-4000-8000-000000000001','operationType','expense.record','payloadVersion',1,
 'shopId','cc100000-0000-4000-8000-000000000001','actorId','cc200000-0000-4000-8000-000000000001',
 'actorMembershipId','cc300000-0000-4000-8000-000000000001','deviceId','cc400000-0000-4000-8000-000000000001',
 'localSequence',1,'shopSessionId','cc500000-0000-4000-8000-000000000001','clientCreatedAt',clock_timestamp(),
 'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
 'payload',jsonb_build_object('expenseId','cc700000-0000-4000-8000-000000000001','categoryCode','utilities',
   'description','Historical backfill proof','amountCents','1234','paymentSource','non_till')));
reset role;
commit;
