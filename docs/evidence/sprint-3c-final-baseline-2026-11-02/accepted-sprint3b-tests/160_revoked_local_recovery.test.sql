begin;
select plan(21);

create function pg_temp.recovery_uid(prefix text, n integer) returns uuid language sql immutable as
$$ select (prefix || '-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.recovery_act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
select pg_temp.recovery_uid('a1100000',n),'authenticated','authenticated','recovery-'||n||'@example.test','',now(),'{}','{}'
from generate_series(1,6) n;
insert into public.shops(id,name) values
 ('a1200000-0000-4000-8000-000000000001','Recovery shop'),
 ('a1200000-0000-4000-8000-000000000002','Other recovery shop');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('a1200000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',1),'owner'),
 ('a1200000-0000-4000-8000-000000000002',pg_temp.recovery_uid('a1100000',2),'owner'),
 ('a1200000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',3),'worker'),
 ('a1200000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',4),'worker'),
 ('a1200000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',5),'worker'),
 ('a1200000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',6),'worker');

set local role authenticated;
select pg_temp.recovery_act(pg_temp.recovery_uid('a1100000',4));
select lives_ok($$select public.register_device_actor('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001')$$,'target worker enrolls on the shared device before revocation');
select pg_temp.recovery_act(pg_temp.recovery_uid('a1100000',5));
select lives_ok($$select public.register_device_actor('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001')$$,'active target fixture has device proof');
reset role;

update public.shop_memberships set revoked_at=clock_timestamp()
where user_id in (pg_temp.recovery_uid('a1100000',4),pg_temp.recovery_uid('a1100000',6));

set local role authenticated;
select pg_temp.recovery_act(pg_temp.recovery_uid('a1100000',1));
select is((public.authorize_revoked_local_recovery(
  'a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001',
  pg_temp.recovery_uid('a1100000',4),(select id from public.shop_memberships where user_id=pg_temp.recovery_uid('a1100000',4))
)->>'authorized'),'true','active Owner of the same shop may authorize exact revoked local classification');
select is((public.authorize_revoked_local_recovery(
  'a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001',
  pg_temp.recovery_uid('a1100000',6),(select id from public.shop_memberships where user_id=pg_temp.recovery_uid('a1100000',6))
)->>'authorized'),'true','Owner may classify a revoked row without historical enrollment when no enrollment contradicts the exact membership provenance');
select throws_ok($$select public.authorize_revoked_local_recovery('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',6),null)$$,'42501','not_authorized','legacy null membership provenance is denied without enrollment proof');
select throws_ok($$select public.authorize_revoked_local_recovery('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',5),(select id from public.shop_memberships where user_id=pg_temp.recovery_uid('a1100000',5)))$$,'42501','not_authorized','target with active membership is denied');
select throws_ok($$select public.authorize_revoked_local_recovery('a1200000-0000-4000-8000-000000000002','a1300000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',4),(select id from public.shop_memberships where user_id=pg_temp.recovery_uid('a1100000',4)))$$,'42501','not_authorized','wrong shop is denied');
select throws_ok($$select public.authorize_revoked_local_recovery('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000099',pg_temp.recovery_uid('a1100000',4),(select id from public.shop_memberships where user_id=pg_temp.recovery_uid('a1100000',4)))$$,'42501','not_authorized','wrong device enrollment proof is denied');
select throws_ok($$select public.authorize_revoked_local_recovery('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',4),gen_random_uuid())$$,'42501','not_authorized','wrong target membership is denied');
select throws_ok($$select public.authorize_revoked_local_recovery('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',1),(select id from public.shop_memberships where user_id=pg_temp.recovery_uid('a1100000',1)))$$,'42501','not_authorized','target cannot be the Owner caller');
select is(has_function_privilege('anon','public.authorize_revoked_local_recovery(uuid,uuid,uuid,uuid)','execute'),false,'anonymous cannot execute recovery authorization');
select is(has_function_privilege('service_role','public.authorize_revoked_local_recovery(uuid,uuid,uuid,uuid)','execute'),false,'service role has no public recovery execute grant');
select pg_temp.recovery_act(pg_temp.recovery_uid('a1100000',3));
select throws_ok($$select public.authorize_revoked_local_recovery('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',4),(select id from public.shop_memberships where user_id=pg_temp.recovery_uid('a1100000',4)))$$,'42501','not_authorized','Worker caller is denied');
reset role;

update public.shop_memberships set revoked_at=clock_timestamp()
where user_id=pg_temp.recovery_uid('a1100000',5);
set local role authenticated;
select pg_temp.recovery_act(pg_temp.recovery_uid('a1100000',1));
select lives_ok($$select public.authorize_revoked_local_recovery('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',5),null)$$,'legacy row is authorized only when unique server enrollment proves its revoked membership');
reset role;
insert into public.shop_memberships(shop_id,user_id,role) values
 ('a1200000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',4),'worker');
select ok((select count(*)=2 from public.shop_memberships where user_id=pg_temp.recovery_uid('a1100000',4)),'re-add creates a distinct historical membership');
select pg_temp.recovery_act(pg_temp.recovery_uid('a1100000',1));
select throws_ok($$select public.authorize_revoked_local_recovery('a1200000-0000-4000-8000-000000000001','a1300000-0000-4000-8000-000000000001',pg_temp.recovery_uid('a1100000',4),(select id from public.shop_memberships where user_id=pg_temp.recovery_uid('a1100000',4) and revoked_at is not null))$$,'42501','not_authorized','re-added currently active target is denied even for an older revoked membership');
reset role;

select is((select count(*)::integer from public.operations),0,'recovery authorization creates no operation result or operation');
select is((select count(*)::integer from public.sales),0,'recovery authorization creates no sale');
select is((select count(*)::integer from public.expenses),0,'recovery authorization creates no expense');
select is((select count(*)::integer from public.inventory_movements),0,'recovery authorization creates no inventory movement');
select is((select count(*)::integer from public.cash_movements),0,'recovery authorization creates no cash movement');

select * from finish();
rollback;
