insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('PFX00000-0000-4000-8000-000000000001','authenticated','authenticated','TAG-owner@test.invalid','',now(),'{}','{}'),
 ('PFX00000-0000-4000-8000-000000000002','authenticated','authenticated','TAG-worker@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) select ('PFX'||n||'0000-0000-4000-8000-000000000001')::uuid,'Race '||n from generate_series(1,5) n;
insert into public.shop_memberships(id,shop_id,user_id,role)
 select ('PFX'||n||'1000-0000-4000-8000-000000000001')::uuid,('PFX'||n||'0000-0000-4000-8000-000000000001')::uuid,'PFX00000-0000-4000-8000-000000000001','owner' from generate_series(1,5) n;
insert into public.shop_memberships(id,shop_id,user_id,role)
 select ('PFX'||n||'1000-0000-4000-8000-000000000002')::uuid,('PFX'||n||'0000-0000-4000-8000-000000000001')::uuid,'PFX00000-0000-4000-8000-000000000002','worker' from generate_series(1,5) n;
insert into public.devices(shop_id,id,first_seen_by)
 select ('PFX'||n||'0000-0000-4000-8000-000000000001')::uuid,('PFX'||n||'3000-0000-4000-8000-000000000001')::uuid,'PFX00000-0000-4000-8000-000000000002' from generate_series(1,5) n;
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,false);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,false);
$$;
revoke all on function pg_temp.act(uuid) from public;
grant execute on function pg_temp.act(uuid) to authenticated;
set role authenticated;
select pg_temp.act('PFX00000-0000-4000-8000-000000000001');
select public.open_shop_session(('PFX'||n||'4000-0000-4000-8000-000000000001')::uuid, ('PFX'||n||'0000-0000-4000-8000-000000000001')::uuid) from generate_series(1,5) n;
select public.activate_shop_session(('PFX'||n||'4000-0000-4000-8000-000000000001')::uuid) from generate_series(1,5) n;
reset role;
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',false);
select public.activate_stock_count_regime(('PFX'||n||'0000-0000-4000-8000-000000000001')::uuid,'PFX00000-0000-4000-8000-000000000001') from generate_series(1,5) n;
reset role;
set role authenticated;
select pg_temp.act('PFX00000-0000-4000-8000-000000000001');
select public.begin_shop_closing_v2(('PFX'||n||'4000-0000-4000-8000-000000000001')::uuid,3) from generate_series(1,5) n;
reset role;
select 'closing sessions', count(*) from public.shop_sessions where state='closing' and shop_id::text like 'PFX%';
