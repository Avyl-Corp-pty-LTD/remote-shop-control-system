begin;
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('98000000-0000-4000-8000-000000000001','authenticated','authenticated','backfill-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('98100000-0000-4000-8000-000000000001','Backfill test shop');
insert into public.shop_memberships(id,shop_id,user_id,role)
values ('98200000-0000-4000-8000-000000000001','98100000-0000-4000-8000-000000000001','98000000-0000-4000-8000-000000000001','owner');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select public.open_shop_session('98400000-0000-4000-8000-000000000001','98100000-0000-4000-8000-000000000001');
select public.record_opening_cash_float('98100000-0000-4000-8000-000000000001','98500000-0000-4000-8000-000000000001','98400000-0000-4000-8000-000000000001','10000');
select public.activate_shop_session('98400000-0000-4000-8000-000000000001');
select public.expense_record(jsonb_build_object(
  'envelopeVersion',1,'operationId','98710000-0000-4000-8000-000000000001','operationType','expense.record','payloadVersion',1,
  'shopId','98100000-0000-4000-8000-000000000001','actorId','98000000-0000-4000-8000-000000000001',
  'actorMembershipId','98200000-0000-4000-8000-000000000001','deviceId','98300000-0000-4000-8000-000000000001','localSequence',1,
  'shopSessionId','98400000-0000-4000-8000-000000000001','clientCreatedAt',now(),'timezone','Africa/Johannesburg',
  'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('expenseId','98810000-0000-4000-8000-000000000001',
  'categoryCode','rent','description','Synthetic legacy backfill rent','amountCents','15000','paymentSource','non_till')));
reset role;
commit;
