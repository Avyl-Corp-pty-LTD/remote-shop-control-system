begin;
select plan(57);

select has_type('public', 'shop_role', 'shop_role enum exists');
select has_table('public', 'shops', 'shops table exists');
select has_table('public', 'shop_memberships', 'shop_memberships table exists');
select throws_ok($$insert into public.shops (name) values ('   ')$$, '23514', null, 'shop name cannot be empty or whitespace');
select col_type_is('public', 'shops', 'name', 'text', 'shop name is text');
select col_not_null('public', 'shops', 'name', 'shop name is required');
select col_not_null('public', 'shop_memberships', 'role', 'membership role is required');
select ok(exists (select 1 from information_schema.columns where table_schema='public' and table_name='shop_memberships' and column_name='revoked_at' and is_nullable='YES'), 'revocation timestamp is nullable');
select ok(not exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'shop_memberships' and column_name = 'status'
), 'membership status is derived from revoked_at');
select ok((select relrowsecurity from pg_class where oid = 'public.shops'::regclass), 'shops has RLS enabled');
select ok((select relrowsecurity from pg_class where oid = 'public.shop_memberships'::regclass), 'memberships has RLS enabled');
select ok(exists (
  select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
  where i.indrelid = 'public.shop_memberships'::regclass
    and i.indisunique and i.indpred is not null and pg_get_indexdef(i.indexrelid) like '%shop_id, user_id%'
), 'one-active-membership partial unique index exists');
select is((select count(*)::integer from pg_enum e join pg_type t on t.oid=e.enumtypid join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' and t.typname='shop_role'), 2, 'shop_role has exactly two values');
select is((select string_agg(e.enumlabel, ',' order by e.enumsortorder) from pg_enum e join pg_type t on t.oid=e.enumtypid join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' and t.typname='shop_role'), 'owner,worker', 'shop_role values are owner and worker');
select is((select case confdeltype when 'r' then 'RESTRICT' when 'a' then 'NO ACTION' when 'c' then 'CASCADE' when 'n' then 'SET NULL' when 'd' then 'SET DEFAULT' end from pg_constraint where conrelid='public.shop_memberships'::regclass and confrelid='public.shops'::regclass), 'RESTRICT', 'membership-to-shop delete preserves history');
select is((select case confdeltype when 'r' then 'RESTRICT' when 'a' then 'NO ACTION' when 'c' then 'CASCADE' when 'n' then 'SET NULL' when 'd' then 'SET DEFAULT' end from pg_constraint where conrelid='public.shop_memberships'::regclass and confrelid='auth.users'::regclass), 'RESTRICT', 'membership-to-user delete preserves history');

select ok(not has_table_privilege('anon', 'public.shops', 'select'), 'anon cannot select shops');
select ok(not has_table_privilege('anon', 'public.shop_memberships', 'select'), 'anon cannot select memberships');
select ok(has_table_privilege('authenticated', 'public.shops', 'select'), 'authenticated can select shops');
select ok(has_table_privilege('authenticated', 'public.shop_memberships', 'select'), 'authenticated can select memberships');
select ok(not has_table_privilege('authenticated', 'public.shops', 'insert'), 'authenticated cannot insert shops');
select ok(not has_table_privilege('authenticated', 'public.shops', 'update'), 'authenticated cannot update shops');
select ok(not has_table_privilege('authenticated', 'public.shops', 'delete'), 'authenticated cannot delete shops');
select ok(not has_table_privilege('authenticated', 'public.shop_memberships', 'insert'), 'authenticated cannot insert memberships');
select ok(not has_table_privilege('authenticated', 'public.shop_memberships', 'update'), 'authenticated cannot update memberships');
select ok(not has_table_privilege('authenticated', 'public.shop_memberships', 'delete'), 'authenticated cannot delete memberships');
select ok(not has_function_privilege('anon', 'public.prevent_shop_membership_history_mutation()', 'execute'), 'anon cannot execute the public trigger guard');
select ok(has_table_privilege('service_role', 'public.shops', 'select') and has_table_privilege('service_role', 'public.shops', 'insert'), 'administrative role can provision shops');
select ok(has_table_privilege('service_role', 'public.shop_memberships', 'select') and has_table_privilege('service_role', 'public.shop_memberships', 'insert'), 'administrative role can provision memberships');
select ok(not has_function_privilege('anon', 'private.is_active_shop_member(uuid)', 'execute'), 'anon cannot execute member helper');
select ok(not has_function_privilege('anon', 'private.is_active_shop_owner(uuid)', 'execute'), 'anon cannot execute owner helper');
select ok(has_function_privilege('authenticated', 'private.is_active_shop_member(uuid)', 'execute'), 'authenticated can use member helper through policies');
select ok(has_function_privilege('authenticated', 'private.is_active_shop_owner(uuid)', 'execute'), 'authenticated can use owner helper through policies');
select ok((select prosecdef from pg_proc where oid='private.is_active_shop_member(uuid)'::regprocedure), 'member helper is SECURITY DEFINER to avoid recursive RLS');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='private.is_active_shop_owner(uuid)'::regprocedure), 'owner helper pins an empty search_path');
select ok(not exists (select 1 from pg_namespace where nspname='private' and has_schema_privilege('anon', oid, 'usage')), 'private schema is not available to anon');
select ok(not exists (select 1 from pg_namespace where nspname='private' and has_schema_privilege('authenticated', oid, 'create')), 'authenticated cannot create private objects');

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
values
  ('10000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner-rls@example.test', '', now(), '{"provider":"email","providers":["email"]}', '{}'),
  ('10000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'worker-rls@example.test', '', now(), '{"provider":"email","providers":["email"]}', '{}'),
  ('10000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'other-rls@example.test', '', now(), '{"provider":"email","providers":["email"]}', '{}'),
  ('10000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'coworker-rls@example.test', '', now(), '{"provider":"email","providers":["email"]}', '{}');
insert into public.shops (id, name) values
  ('20000000-0000-4000-8000-000000000001', 'Identity Test Shop'),
  ('20000000-0000-4000-8000-000000000002', 'Unrelated Test Shop');
insert into public.shop_memberships (id, shop_id, user_id, role) values
  ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'owner'),
  ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'worker'),
  ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004', 'worker');

select throws_ok($$insert into public.shop_memberships (shop_id,user_id,role) values ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','worker')$$, '23505', null, 'duplicate active membership is rejected');
select throws_ok($$update public.shop_memberships set role='worker' where id='30000000-0000-4000-8000-000000000001'$$, '23514', null, 'role change is rejected');
select throws_ok($$update public.shop_memberships set shop_id='20000000-0000-4000-8000-000000000002' where id='30000000-0000-4000-8000-000000000001'$$, '23514', null, 'shop change is rejected');
select throws_ok($$update public.shop_memberships set user_id='10000000-0000-4000-8000-000000000003' where id='30000000-0000-4000-8000-000000000001'$$, '23514', null, 'user change is rejected');
select throws_ok($$update public.shop_memberships set created_at=created_at + interval '1 minute' where id='30000000-0000-4000-8000-000000000001'$$, '23514', null, 'membership creation time is immutable');
select lives_ok($$update public.shop_memberships set revoked_at=now() where id='30000000-0000-4000-8000-000000000001'$$, 'active membership can be revoked');
select throws_ok($$update public.shop_memberships set revoked_at=null where id='30000000-0000-4000-8000-000000000001'$$, '23514', null, 'revocation cannot be undone');
select throws_ok($$delete from public.shop_memberships where id='30000000-0000-4000-8000-000000000001'$$, '23514', null, 'membership history cannot be deleted');
select lives_ok($$insert into public.shop_memberships (shop_id,user_id,role) values ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','owner')$$, 'a new row can reactivate access after revocation');

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}', true);
select is((select count(*)::integer from public.shops), 1, 'worker sees only active member shop');
select is((select count(*)::integer from public.shop_memberships), 1, 'worker sees own membership only');
select is((select count(*)::integer from public.shop_memberships where role='owner'), 0, 'worker cannot read owner membership row');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000004', true);
select set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000004","role":"authenticated","aud":"authenticated"}', true);
select is((select count(*)::integer from public.shop_memberships), 1, 'worker cannot read co-worker membership rows');
select is((select count(*)::integer from public.shop_memberships where user_id='10000000-0000-4000-8000-000000000004' and role='worker'), 1, 'co-worker sees their own role only');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}', true);
select is((select count(*)::integer from public.shops), 1, 'owner sees their active shop only');
select is((select count(*)::integer from public.shop_memberships), 4, 'owner sees team membership history and own rows');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000003', true);
select set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}', true);
select is((select count(*)::integer from public.shops), 0, 'authenticated user without membership sees no shops');
select is((select count(*)::integer from public.shop_memberships), 0, 'authenticated user without membership sees no team rows');
reset role;

update public.shop_memberships set revoked_at=now() where user_id='10000000-0000-4000-8000-000000000001' and revoked_at is null;
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}', true);
select is((select count(*)::integer from public.shops), 0, 'revoked owner immediately loses shop access');
select is((select count(*)::integer from public.shop_memberships), 2, 'revoked owner retains own history but loses team view');
reset role;

select * from finish();
rollback;
