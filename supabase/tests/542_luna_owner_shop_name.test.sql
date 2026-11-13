begin;
select no_plan();

-- Owner Settings → Shop name: Owner-only, shop-scoped rename of the display name with
-- concurrent-edit detection, idempotent retries and an audit event. Nothing else changes.

select ok(has_function_privilege('authenticated','public.luna_owner_rename_shop_v1(uuid,text,text)','execute')
  and not has_function_privilege('anon','public.luna_owner_rename_shop_v1(uuid,text,text)','execute')
  and not has_function_privilege('service_role','public.luna_owner_rename_shop_v1(uuid,text,text)','execute'),
  'only signed-in accounts can call the rename (and it then checks Owner membership itself)');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
  where oid = 'public.luna_owner_rename_shop_v1(uuid,text,text)'::regprocedure),
  'the rename is SECURITY DEFINER with an empty search_path');
select ok(not has_table_privilege('authenticated','public.shops','update'),
  'signed-in accounts still cannot update shops directly');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('94200000-0000-4000-8000-000000000001','authenticated','authenticated','rename-owner@example.test','',now(),'{}','{}'),
 ('94200000-0000-4000-8000-000000000002','authenticated','authenticated','rename-worker@example.test','',now(),'{}','{}'),
 ('94200000-0000-4000-8000-000000000003','authenticated','authenticated','rename-other-owner@example.test','',now(),'{}','{}'),
 ('94200000-0000-4000-8000-000000000004','authenticated','authenticated','rename-former-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('94210000-0000-4000-8000-000000000001','Rename Shop A'),
 ('94210000-0000-4000-8000-000000000002','Rename Shop B');
insert into public.shop_memberships(id,shop_id,user_id,role,created_at,revoked_at) values
 ('94220000-0000-4000-8000-000000000001','94210000-0000-4000-8000-000000000001','94200000-0000-4000-8000-000000000001','owner',now(),null),
 ('94220000-0000-4000-8000-000000000002','94210000-0000-4000-8000-000000000001','94200000-0000-4000-8000-000000000002','worker',now(),null),
 ('94220000-0000-4000-8000-000000000003','94210000-0000-4000-8000-000000000002','94200000-0000-4000-8000-000000000003','owner',now(),null),
 ('94220000-0000-4000-8000-000000000004','94210000-0000-4000-8000-000000000001','94200000-0000-4000-8000-000000000004','owner',now() - interval '1 day',now());

-- Not signed in ---------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims','{"role":"anon","aud":"anon"}',true);
select throws_ok($$select public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','Anon Shop','Rename Shop A')$$,
  '42501', null, 'anonymous callers cannot rename a shop');
reset role;

-- Worker of the shop ------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"94200000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','Worker Shop','Rename Shop A')$$,
  '42501','not_authorized','a Worker of the shop cannot rename it');

-- Owner of another shop ---------------------------------------------------------------
select set_config('request.jwt.claims','{"sub":"94200000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','Hijacked','Rename Shop A')$$,
  '42501','not_authorized','an Owner of a different shop cannot rename this shop');
select throws_ok($$select public.luna_owner_rename_shop_v1('94219999-0000-4000-8000-000000000009','Ghost','Ghost')$$,
  '42501','not_authorized','an unknown shop looks the same as a shop you do not own');

-- Revoked Owner -------------------------------------------------------------------------
select set_config('request.jwt.claims','{"sub":"94200000-0000-4000-8000-000000000004","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','Former','Rename Shop A')$$,
  '42501','not_authorized','an Owner whose membership was revoked cannot rename the shop');

-- The Owner ---------------------------------------------------------------------------
select set_config('request.jwt.claims','{"sub":"94200000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','   ','Rename Shop A')$$,
  '22023','invalid_shop_name','a blank name is rejected by the server');
select throws_ok($$select public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001',repeat('x',121),'Rename Shop A')$$,
  '22023','invalid_shop_name','a name over 120 characters is rejected by the server');
select throws_ok($$select public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','Bad'||chr(7)||'Name','Rename Shop A')$$,
  '22023','invalid_shop_name','control characters are rejected');
select is(public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','  Thandi''s   Corner  Shop ','Rename Shop A'),
  '{"ok": true, "shopId": "94210000-0000-4000-8000-000000000001", "shopName": "Thandi''s Corner Shop", "changed": true}'::jsonb,
  'the Owner renames their shop; surrounding and repeated spaces are normalised');
select is((select name from public.shops where id = '94210000-0000-4000-8000-000000000001'),'Thandi''s Corner Shop',
  'the shop record carries the new name (members can read it through RLS)');
select is(public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','Thandi''s Corner Shop','Rename Shop A')->>'changed','false',
  'retrying a save that already succeeded is a success without a second change');
select is(public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','Another Name','Rename Shop A'),
  '{"ok": false, "reason": "stale", "shopId": "94210000-0000-4000-8000-000000000001", "shopName": "Thandi''s Corner Shop"}'::jsonb,
  'a save based on an outdated name is refused and returns the current name');
select is(public.luna_owner_rename_shop_v1('94210000-0000-4000-8000-000000000001','Another Name',null)->>'reason','stale',
  'a save without the name it was based on is refused');
select is((select name from public.shops where id = '94210000-0000-4000-8000-000000000001'),'Thandi''s Corner Shop',
  'a refused save leaves the confirmed name in place');
reset role;

select is((select count(*)::int from private.luna_shop_access_events
  where shop_id = '94210000-0000-4000-8000-000000000001' and event_code = 'shop_name_changed'),1,
  'exactly one audit event records the rename');
select is((select details from private.luna_shop_access_events
  where shop_id = '94210000-0000-4000-8000-000000000001' and event_code = 'shop_name_changed'),
  '{"newName": "Thandi''s Corner Shop", "previousName": "Rename Shop A"}'::jsonb,
  'the audit event keeps the previous and new names');
select is((select actor_user_id from private.luna_shop_access_events
  where shop_id = '94210000-0000-4000-8000-000000000001' and event_code = 'shop_name_changed'),
  '94200000-0000-4000-8000-000000000001'::uuid, 'the audit event names the Owner who renamed the shop');
select is((select name from public.shops where id = '94210000-0000-4000-8000-000000000002'),'Rename Shop B',
  'the other shop is untouched');
select is((select count(*)::int from public.shops where id::text like '94210000-%'),2,
  'renaming never creates a shop');
select is((select count(*)::int from public.shop_memberships where shop_id = '94210000-0000-4000-8000-000000000001'),3,
  'renaming leaves memberships as they were');

select * from finish();
rollback;
