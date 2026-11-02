begin;
select plan(37);

select has_table('private','customer_credit_access_decisions','credit access decisions are stored in a private audit table');
select ok(not has_table_privilege('authenticated','private.customer_credit_access_decisions','select')
  and not has_table_privilege('authenticated','private.customer_credit_access_decisions','insert'),
  'authenticated clients cannot read or write decision history directly');
select ok(has_function_privilege('authenticated','public.register_customer(uuid,uuid,text,text,text,text,boolean)','execute')
  and has_function_privilege('authenticated','public.owner_register_customer(uuid,uuid,text,text,text,text,boolean)','execute'),
  'customer registration is available only through the Owner boundary');
select ok(has_function_privilege('authenticated','public.set_customer_credit_access(uuid,uuid,uuid,boolean,text,integer)','execute')
  and has_function_privilege('authenticated','public.owner_customer_management(uuid)','execute'),
  'Owner customer and credit commands are exposed through narrow RPCs');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.owner_register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure)
  and (select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.set_customer_credit_access(uuid,uuid,uuid,boolean,text,integer)'::regprocedure),
  'Owner RPCs are SECURITY DEFINER with pinned empty search paths');
select ok(position('private.customer_credit_access_decisions' in pg_get_functiondef('private.effective_credit_limit(uuid,uuid)'::regprocedure))>0,
  'the canonical credit limit helper enforces explicit access decisions for sales');
select ok(position('private.customer_credit_lock' in pg_get_functiondef('public.set_customer_credit_access(uuid,uuid,uuid,boolean,text,integer)'::regprocedure))>0
  and position('p_expected_version' in pg_get_functiondef('public.set_customer_credit_access(uuid,uuid,uuid,boolean,text,integer)'::regprocedure))>0,
  'credit changes serialize with sales and reject stale concurrent edits');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values
  ('81000000-0000-4000-8000-000000000101','authenticated','authenticated','s14-owner@example.test','',now(),'{}','{}'),
  ('81000000-0000-4000-8000-000000000102','authenticated','authenticated','s14-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('82000000-0000-4000-8000-000000000101','Sprint 14 owner shop');
insert into public.shop_memberships(id,shop_id,user_id,role) values
  ('83000000-0000-4000-8000-000000000101','82000000-0000-4000-8000-000000000101','81000000-0000-4000-8000-000000000101','owner'),
  ('83000000-0000-4000-8000-000000000102','82000000-0000-4000-8000-000000000101','81000000-0000-4000-8000-000000000102','worker');
select set_config('request.jwt.claim.sub','81000000-0000-4000-8000-000000000101',true);

select is(public.owner_register_customer('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','Ada','New','0821234567','8001015009087',true)->>'code','registered','Owner registration succeeds through the canonical customer function');
select is(private.effective_credit_limit('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101'),null::bigint,'registration gets no shop-default credit authority');
select is((select count(*)::integer from private.customer_credit_access_decisions where shop_id='82000000-0000-4000-8000-000000000101' and customer_id='84000000-0000-4000-8000-000000000101'),1,'registration records its initial credit-denied decision');
select is(public.set_customer_credit_limit('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','85000000-0000-4000-8000-000000000108','90000')->>'code','credit_access_managed_by_owner_workflow','legacy limit RPC cannot bypass explicit credit eligibility');
select is(private.effective_credit_limit('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101'),null::bigint,'legacy limit RPC rejection leaves new registration without credit');
select is(public.record_legacy_credit_balance('82000000-0000-4000-8000-000000000101','86000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','5000',current_date::text,null::text)->>'code','legacy_credit_recorded','test fixture creates an existing debt obligation through the canonical ledger');

select is(public.set_customer_credit_access('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','85000000-0000-4000-8000-000000000101',true,'12500',1)->>'code','credit_access_recorded','Owner can explicitly grant a limit');
select is(private.effective_credit_limit('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101'),12500::bigint,'credit enforcement reads the explicit Owner limit');
select is(public.set_customer_credit_access('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','85000000-0000-4000-8000-000000000102',true,'0',2)->>'code','credit_access_recorded','zero is a valid explicit limit');
select is(private.effective_credit_limit('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101'),0::bigint,'zero limit is distinct from no Owner decision');
select is((select coalesce(sum(original_cents),0)::text from public.credit_obligations where shop_id='82000000-0000-4000-8000-000000000101' and customer_id='84000000-0000-4000-8000-000000000101'),'5000','reducing the limit below outstanding debt does not change the debt ledger');
select is(public.set_customer_credit_access('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','85000000-0000-4000-8000-000000000103',false,null,3)->>'code','credit_access_recorded','Owner can suspend future credit');
select is(private.effective_credit_limit('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101'),null::bigint,'suspension blocks future credit without deleting prior decisions');
select is((select coalesce(sum(original_cents),0)::text from public.credit_obligations where shop_id='82000000-0000-4000-8000-000000000101' and customer_id='84000000-0000-4000-8000-000000000101'),'5000','suspending credit preserves all outstanding debt');
select is((public.set_customer_credit_access('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','85000000-0000-4000-8000-000000000103',false,null,3)->>'replayed'),'true','same request retry is idempotent');
select is((select count(*)::integer from private.customer_credit_access_decisions where shop_id='82000000-0000-4000-8000-000000000101' and customer_id='84000000-0000-4000-8000-000000000101'),4,'registration, grant, zero limit and suspension remain auditable');
select throws_ok($$update private.customer_credit_access_decisions set credit_enabled=true where shop_id='82000000-0000-4000-8000-000000000101' and customer_id='84000000-0000-4000-8000-000000000101'$$,'42501',null,'credit decision history rejects updates');
select throws_ok($$delete from private.customer_credit_access_decisions where shop_id='82000000-0000-4000-8000-000000000101' and customer_id='84000000-0000-4000-8000-000000000101'$$,'42501',null,'credit decision history rejects deletes');
select throws_ok($$truncate private.customer_credit_access_decisions$$,'0A000',null,'credit decision history rejects truncation');
select is(public.set_customer_credit_access('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','85000000-0000-4000-8000-000000000105',true,'1.00',1)->>'code','amount_out_of_range','credit limits accept integer cents only');
select is(public.set_customer_credit_access('82000000-0000-4000-8000-000000000199','84000000-0000-4000-8000-000000000101','85000000-0000-4000-8000-000000000106',true,'100',0)->>'code','not_authorized','cross-shop credit access updates are denied');

select set_config('request.jwt.claim.sub','81000000-0000-4000-8000-000000000102',true);
select is(public.register_customer('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000102','Worker','Blocked','0821234568','8001015009095',true)->>'code','not_authorized','Worker cannot register a customer through the legacy RPC');
select is(public.set_customer_credit_access('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','85000000-0000-4000-8000-000000000104',true,'99999',4)->>'code','not_authorized','Worker cannot grant or alter credit access');
select is(public.owner_customer_management('82000000-0000-4000-8000-000000000101')->>'code','not_authorized','Worker cannot read Owner customer management data');

select set_config('request.jwt.claim.sub','81000000-0000-4000-8000-000000000101',true);
select is(public.set_customer_credit_access('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000101','85000000-0000-4000-8000-000000000107',true,'100',3)->>'code','credit_access_conflict','a concurrent stale credit update must refresh rather than overwrite a newer decision');
select is(private.effective_credit_limit('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000199'),20000::bigint,'customers without a decision retain the pre-existing shop-default behavior');
select set_config('avyl.customer_write','trusted:82000000-0000-4000-8000-000000000101:84000000-0000-4000-8000-000000000199',true);
insert into public.customers(shop_id,id,created_by) values('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000199','81000000-0000-4000-8000-000000000101');
select set_config('avyl.customer_write','untrusted',true);
select is((select count(*)::integer from private.customer_credit_access_decisions where shop_id='82000000-0000-4000-8000-000000000101' and customer_id='84000000-0000-4000-8000-000000000199'),0,'pre-existing and non-registration customer records are not backfilled or inferred');
select is(private.effective_credit_limit('82000000-0000-4000-8000-000000000101','84000000-0000-4000-8000-000000000199'),20000::bigint,'the existing customer keeps the prior shop default until an explicit Owner decision');
select ok(jsonb_path_exists(public.owner_activity_feed_v2('82000000-0000-4000-8000-000000000101',50,null,null,null,null,null), '$.items[*] ? (@.eventType == "customer.credit_limit_changed")'),'Owner Activity contains real credit access decisions');
select ok(jsonb_path_exists(public.owner_activity_feed_v2('82000000-0000-4000-8000-000000000101',50,null,null,null,null,null), '$.items[*] ? (@.eventType == "customer.registered" && @.actorRole == "owner")'),'Owner Activity attributes registrations to the Owner');

select * from finish();
rollback;
