begin;
select no_plan();

select ok((select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='public.owner_operations_workforce_v1(uuid)'::regprocedure),
  'workforce reader is SECURITY DEFINER with an empty search_path');
select ok(has_function_privilege('authenticated','public.owner_operations_workforce_v1(uuid)','execute')
  and not has_function_privilege('anon','public.owner_operations_workforce_v1(uuid)','execute')
  and not has_function_privilege('service_role','public.owner_operations_workforce_v1(uuid)','execute'),
  'workforce reader is callable only by authenticated clients');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,last_sign_in_at,raw_app_meta_data,raw_user_meta_data) values
 ('93100000-0000-4000-8000-000000000001','authenticated','authenticated','owner-operations@example.test','',now(),null,'{}','{}'),
 ('93100000-0000-4000-8000-000000000002','authenticated','authenticated','worker-operations@example.test','',now(),'2026-11-10 08:00:00+00','{}','{"display_name":"Demo Worker"}'),
 ('93100000-0000-4000-8000-000000000003','authenticated','authenticated','other-worker@example.test','',now(),'2026-11-10 08:30:00+00','{}','{"display_name":"Other Worker"}');
insert into public.shops(id,name) values
 ('93200000-0000-4000-8000-000000000001','Operations Shop A'),
 ('93200000-0000-4000-8000-000000000002','Operations Shop B');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('93300000-0000-4000-8000-000000000001','93200000-0000-4000-8000-000000000001','93100000-0000-4000-8000-000000000001','owner'),
 ('93300000-0000-4000-8000-000000000002','93200000-0000-4000-8000-000000000001','93100000-0000-4000-8000-000000000002','worker'),
 ('93300000-0000-4000-8000-000000000003','93200000-0000-4000-8000-000000000002','93100000-0000-4000-8000-000000000003','worker');

set local role authenticated;
select set_config('request.jwt.claim.sub','93100000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"93100000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_operations_workforce_v1('93200000-0000-4000-8000-000000000001')->'workers'->0->>'displayName','Demo Worker',
  'Owner sees the active shop Worker identity');
select is(public.owner_operations_workforce_v1('93200000-0000-4000-8000-000000000001')->'workers'->0->>'lastSignedInAt','2026-11-10T08:00:00+00:00',
  'last sign-in is the Auth timestamp');
select is(public.owner_operations_workforce_v1('93200000-0000-4000-8000-000000000001')->'workers'->0->>'lastActivityAt',null,
  'no recorded operations produces unavailable activity rather than an invented timestamp');
select ok(not (public.owner_operations_workforce_v1('93200000-0000-4000-8000-000000000001')->'workers'->0 ? 'email'),
  'workforce response does not expose Auth email');
select is(jsonb_array_length(public.owner_operations_workforce_v1('93200000-0000-4000-8000-000000000001')->'workers'),1,
  'workforce response includes only active workers assigned to the requested shop');
select throws_ok($$select public.owner_operations_workforce_v1('93200000-0000-4000-8000-000000000002')$$,'42501','not_authorized',
  'Owner cannot query another shop');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','93100000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"93100000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_operations_workforce_v1('93200000-0000-4000-8000-000000000001')$$,'42501','not_authorized',
  'Worker cannot read Owner workforce details');
reset role;

update public.shop_memberships set revoked_at=now() where id='93300000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub','93100000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"93100000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_operations_workforce_v1('93200000-0000-4000-8000-000000000001')$$,'42501','not_authorized',
  'revoked Owner cannot read workforce data');
reset role;

select * from finish();
rollback;
