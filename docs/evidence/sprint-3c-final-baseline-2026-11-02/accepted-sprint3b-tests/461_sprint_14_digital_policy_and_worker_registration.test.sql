begin;
select plan(23);

-- Keep identity validation self-contained on an isolated target; the surrounding
-- test transaction rolls these ephemeral keys back with every fixture row.
do $identity_test_keys$
begin
  if not exists(select 1 from vault.secrets where name='identity_enc_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_enc_v1','Batch 3 transactional test key');
  end if;
  if not exists(select 1 from vault.secrets where name='identity_blind_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_blind_v1','Batch 3 transactional test key');
  end if;
end
$identity_test_keys$;

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values
  ('91000000-0000-4000-8000-000000000101','authenticated','authenticated','batch3-owner@example.test','',now(),'{}','{}'),
  ('91000000-0000-4000-8000-000000000102','authenticated','authenticated','batch3-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
  ('92000000-0000-4000-8000-000000000101','Batch 3 shop'),
  ('92000000-0000-4000-8000-000000000102','Batch 3 other shop');
insert into public.shop_memberships(id,shop_id,user_id,role) values
  ('93000000-0000-4000-8000-000000000101','92000000-0000-4000-8000-000000000101','91000000-0000-4000-8000-000000000101','owner'),
  ('93000000-0000-4000-8000-000000000102','92000000-0000-4000-8000-000000000101','91000000-0000-4000-8000-000000000102','worker');

select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000102',true);
select is(public.digital_sale_policy('92000000-0000-4000-8000-000000000101')->>'enabled','false','digital sales start disabled until an Owner configures them');
select is(public.set_digital_sale_policy('92000000-0000-4000-8000-000000000101',true,'10000',0)->>'code','not_authorized','Worker cannot configure digital policy');
select is(public.digital_sale_policy('92000000-0000-4000-8000-000000000102')->>'code','not_authorized','policy reads are shop scoped');
select ok(not has_table_privilege('authenticated','public.digital_sale_policies','select')
  and not has_table_privilege('authenticated','public.digital_sale_policies','update'),'clients cannot bypass the policy RPC');
select ok(has_function_privilege('authenticated','public.record_digital_sale(jsonb)','execute')
  and has_function_privilege('authenticated','public.worker_register_customer(uuid,uuid,text,text,text,text,boolean)','execute'),
  'Worker capabilities are exposed through narrow RPCs');
select ok(not has_function_privilege('authenticated','private.register_customer_core(uuid,uuid,text,text,text,text,boolean,uuid)','execute'),
  'the shared registration primitive is not directly executable');

select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000101',true);
select is(public.set_digital_sale_policy('92000000-0000-4000-8000-000000000101',true,'10000',0)->>'code','policy_recorded','Owner can explicitly enable a ceiling');
select is(public.digital_sale_policy('92000000-0000-4000-8000-000000000101')->>'ceilingCents','10000','the configured policy is immediately readable');
select is(public.set_digital_sale_policy('92000000-0000-4000-8000-000000000101',true,'10001',0)->>'code','policy_conflict','stale policy writes cannot overwrite a newer version');
select is(public.set_digital_sale_policy('92000000-0000-4000-8000-000000000102',true,'10000',0)->>'code','not_authorized','Owner cannot configure a shop they do not belong to');
select is(public.set_digital_sale_policy('92000000-0000-4000-8000-000000000101',true,null,1)->>'code','invalid_ceiling','null ceiling is rejected cleanly');
select is((select count(*)::integer from private.digital_sale_policy_events where shop_id='92000000-0000-4000-8000-000000000101'),1,'policy changes have append-only audit events');
select is(public.set_digital_sale_policy('92000000-0000-4000-8000-000000000101',false,'10000',1)->>'code','policy_recorded','Owner can disable digital sale recording');
select is(public.digital_sale_policy('92000000-0000-4000-8000-000000000101')->>'enabled','false','Owner disable takes effect immediately');

select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000102',true);
select is(public.worker_register_customer('92000000-0000-4000-8000-000000000101','94000000-0000-4000-8000-000000000101','Casey','Worker','0821234567','8001015009087',true)->>'code','registered','Worker registers through the scoped registration RPC');
select is((select created_by::text from public.customers where shop_id='92000000-0000-4000-8000-000000000101' and id='94000000-0000-4000-8000-000000000101'),'91000000-0000-4000-8000-000000000102','customer creation preserves Worker audit attribution');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000101',true);
select ok(jsonb_path_exists(public.owner_activity_feed_v2('92000000-0000-4000-8000-000000000101',50,null,null,null,null,null), '$.items[*] ? (@.eventType == "customer.registered" && @.actorRole == "worker")'),
  'Owner Activity attributes the registration to the Worker actor');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000102',true);
select is((select credit_enabled from private.customer_credit_access_decisions where shop_id='92000000-0000-4000-8000-000000000101' and customer_id='94000000-0000-4000-8000-000000000101'),false,'Worker registration starts with an explicit credit denial');
select is(private.effective_credit_limit('92000000-0000-4000-8000-000000000101','94000000-0000-4000-8000-000000000101'),null::bigint,'shop defaults cannot grant spendable credit to new registrations');
select is(public.set_customer_credit_access('92000000-0000-4000-8000-000000000101','94000000-0000-4000-8000-000000000101','95000000-0000-4000-8000-000000000101',true,'10000',1)->>'code','not_authorized','Worker cannot enable credit or set a limit');
select is(public.worker_register_customer('92000000-0000-4000-8000-000000000101','94000000-0000-4000-8000-000000000103','Invalid','Identity','0821234569','8001015009087',false)->>'code','invalid_identity','Worker registration retains identity inspection validation');
select is((public.worker_register_customer('92000000-0000-4000-8000-000000000101','94000000-0000-4000-8000-000000000101','Casey','Worker','0821234567','8001015009087',true)->>'replayed'),'true','same customer registration retry is idempotent');
select is(public.worker_register_customer('92000000-0000-4000-8000-000000000101','94000000-0000-4000-8000-000000000102','Other','Person','0821234568','8001015009087',true)->>'code','customer_already_registered','duplicate identity is rejected');

select * from finish();
rollback;
