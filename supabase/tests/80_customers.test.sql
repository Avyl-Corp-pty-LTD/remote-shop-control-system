begin;
-- All 13-digit values in this file are synthetic checksum fixtures, not real IDs.
select plan(90);

select has_table('public','customers','customer skeleton exists');
select has_table('public','customer_profile_versions','append-only profile versions exist');
select has_table('private','customer_identity_versions','private identity versions exist');
select has_table('private','customer_identity_reservations','private historical identity reservations exist');
select has_table('private','customer_identity_reveal_audit','private reveal audit exists');
select ok(not exists(select 1 from information_schema.columns where table_schema in ('public','private') and table_name in ('customers','customer_profile_versions','customer_identity_versions','customer_identity_reservations') and column_name ilike '%plaintext%'),'no plaintext ID field is defined');
select ok(not exists(select 1 from information_schema.columns where table_schema='private' and table_name='customer_identity_versions' and column_name in ('id_number','last4','normalized_id')),'private identity table has no plaintext or last-four ID column');
select ok((select relrowsecurity from pg_class where oid='public.customers'::regclass) and (select relrowsecurity from pg_class where oid='private.customer_identity_versions'::regclass) and (select relrowsecurity from pg_class where oid='private.customer_identity_reveal_audit'::regclass),'all customer and identity facts have RLS');
select ok(not has_table_privilege('anon','public.customers','select') and not has_table_privilege('authenticated','public.customers','select') and not has_table_privilege('service_role','public.customers','select') and not has_table_privilege('authenticated','public.customer_profile_versions','select') and not has_table_privilege('service_role','private.customer_identity_versions','select'),'raw customer tables deny API access');
select ok(not has_table_privilege('authenticated','private.customer_identity_versions','select') and not has_table_privilege('authenticated','private.customer_identity_reveal_audit','select'),'private identity and audit tables are unreadable directly');
select ok(not has_function_privilege('public','public.register_customer(uuid,uuid,text,text,text,text,boolean)','execute') and not has_function_privilege('anon','public.reveal_customer_id_number(uuid,uuid,text)','execute'),'PUBLIC and anon cannot execute customer RPCs');
select ok(has_function_privilege('authenticated','public.register_customer(uuid,uuid,text,text,text,text,boolean)','execute') and has_function_privilege('authenticated','public.owner_register_customer(uuid,uuid,text,text,text,text,boolean)','execute') and has_function_privilege('authenticated','public.revise_customer(uuid,uuid,text,text,text,text,boolean)','execute'),'registration contract remains available but enforces Owner role at the server boundary');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure),'registration is SECURITY DEFINER with empty search path');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.reveal_customer_id_number(uuid,uuid,text)'::regprocedure),'reveal is SECURITY DEFINER with empty search path');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.customer_directory'::regclass) and (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.customer_identity_reveal_audit_view'::regclass),'customer projections use security-invoker views');
select ok((select array_agg(column_name::text order by column_name::text) from information_schema.columns where table_schema='public' and table_name='customer_directory')=array['customer_id','name','phone_e164','surname'],'directory schema contains only the four safe display fields');
select ok(not has_table_privilege('authenticated','public.customer_directory','select') and not has_table_privilege('service_role','public.customer_directory','select'),'direct directory access is closed in favor of shop-scoped search');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.search_worker_credit_customers(uuid,text)'::regprocedure) and has_function_privilege('authenticated','public.search_worker_credit_customers(uuid,text)','execute') and not has_function_privilege('public','public.search_worker_credit_customers(uuid,text)','execute') and not has_function_privilege('anon','public.search_worker_credit_customers(uuid,text)','execute') and not has_function_privilege('service_role','public.search_worker_credit_customers(uuid,text)','execute'),'Worker customer search is an authenticated-only pinned SECURITY DEFINER RPC');
select is(private.normalize_sa_id('8001015009087'),'8001015009087','valid synthetic SA ID passes');
select is(private.normalize_sa_id(' 8001015009087 '),'8001015009087','outer whitespace is trimmed');
select is(private.normalize_sa_id('8001015009088'),null,'invalid Luhn digit fails generically');
select is(private.normalize_sa_id('8013325009087'),null,'impossible calendar date fails');
select is(private.normalize_sa_id('8001015209281'),null,'unsupported citizenship digit fails with otherwise valid Luhn checksum');
select is(private.normalize_sa_id('2701015009088'),'2701015009088','future 20YY maps to valid non-future 19YY interpretation');
select ok((select provolatile='v' from pg_proc where oid='private.identity_encrypt(uuid,uuid,text,smallint)'::regprocedure),'randomized identity encryption is VOLATILE');
select ok((select provolatile='s' from pg_proc where oid='private.identity_blind(uuid,text,smallint)'::regprocedure),'keyed blind index is STABLE');
select ok(not exists(select 1 from (values ('private.reject_customer_mutation()'),('private.reject_customer_truncate()'),('private.guard_customer_insert()'),('private.guard_customer_profile_insert()'),('private.guard_identity_insert()')) h(signature) where has_function_privilege('public',signature,'execute') or has_function_privilege('anon',signature,'execute') or has_function_privilege('authenticated',signature,'execute')),'all five customer trigger helpers deny API EXECUTE');
select ok(exists(select 1 from pg_constraint where conrelid='private.customer_identity_versions'::regclass and confrelid='private.customer_identity_reservations'::regclass and contype='f'),'identity versions structurally reference their matching blind reservation');

select ok(exists(select 1 from pg_trigger where tgrelid='public.customers'::regclass and tgname='customers_immutable'),'customer skeleton immutable trigger is installed');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('81000000-0000-4000-8000-000000000001','authenticated','authenticated','customer-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('82000000-0000-4000-8000-000000000001','Customer test shop');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('83000000-0000-4000-8000-000000000001','82000000-0000-4000-8000-000000000001','81000000-0000-4000-8000-000000000001','owner');
select set_config('request.jwt.claim.sub','81000000-0000-4000-8000-000000000001',true);
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','Ada','Example','0821234567','8001015009087',true)->>'code','registered','owner registers customer and inspected identity atomically');
select ok(not exists(select 1 from public.customer_directory d where d.customer_id='84000000-0000-4000-8000-000000000001' and to_jsonb(d)::text like '%8001015009087%'),'directory result contains no full ID');
select ok(not exists(select 1 from public.operation_payloads p where p.payload::text like '%8001015009087%'),'registration never places raw ID in operation payloads');
select ok(not exists(select 1 from public.operations o where o.result_metadata::text like '%8001015009087%'),'registration result metadata contains no raw ID');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','Ada','Example','+27821234567','8001015009087',true)->>'replayed','true','identical registration retry is idempotent');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000002','Other','Customer','0821234568','8001015009087',true)->>'code','customer_already_registered','same-shop duplicate ID has generic duplicate result');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','Different','Content','0821234567','8001015009087',true)->>'code','customer_id_conflict','same customer ID with changed content conflicts');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000003','Invalid','Example','0821234569','8001015009088',true)->>'code','invalid_identity','invalid ID returns generic business result');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000004','Unattested','Example','0821234570','8001015009096',false)->>'code','invalid_identity','registration requires physical ID inspection attestation');
select is((public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','owner_review')->>'idNumber'),'8001015009087','explicit Owner reveal decrypts the bound envelope');
select is((select count(*)::integer from private.customer_identity_reveal_audit where shop_id='82000000-0000-4000-8000-000000000001' and outcome='allowed'),1,'allowed reveal is audited');
select ok(private.identity_encrypt('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','8001015009087',1::smallint) <> private.identity_encrypt('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','8001015009087',1::smallint),'repeated encryption uses randomized ciphertext');
select throws_ok($$select private.identity_decrypt('82000000-0000-4000-8000-000000000002','84000000-0000-4000-8000-000000000001',(select id_ciphertext from private.customer_identity_versions where customer_id='84000000-0000-4000-8000-000000000001' order by version_no desc limit 1),1::smallint)$$,'55000','identity envelope mismatch','shop transplant fails with generic internal error');
select throws_ok($$select private.identity_decrypt('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000002',(select id_ciphertext from private.customer_identity_versions where customer_id='84000000-0000-4000-8000-000000000001' order by version_no desc limit 1),1::smallint)$$,'55000','identity envelope mismatch','customer transplant fails with generic internal error');
select is(public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','owner_review')->>'code','revealed','second reveal is within rate limit');
select is(public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','owner_review')->>'code','revealed','third reveal is within per-customer rate limit');
select is(public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','owner_review')->>'code','not_authorized','repeat reveals are throttled');
select ok(not exists(select 1 from pg_attribute where attrelid='public.customers'::regclass and attname in ('id_number','phone','name','surname')),'customer skeleton contains no mutable profile or ID data');
select is((select count(*)::integer from public.customer_profile_versions where customer_id='84000000-0000-4000-8000-000000000001'),1,'registration creates exactly one profile version');
select is(public.revise_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','Ada','Revised','0821234567','8001015009095',true)->>'code','revised','Owner appends a profile and identity revision');
select is((select count(*)::integer from public.customer_profile_versions where customer_id='84000000-0000-4000-8000-000000000001'),2,'profile history retains both versions');
select is((select count(*)::integer from private.customer_identity_versions where customer_id='84000000-0000-4000-8000-000000000001'),2,'identity history retains both versions');
select is((select count(*)::integer from private.customer_identity_reservations where customer_id='84000000-0000-4000-8000-000000000001'),2,'prior identity reservation remains held');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','Ada','Revised','0821234567','8001015009087',true)->>'code','customer_id_conflict','historical identity cannot satisfy registration replay');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','Ada','Revised','+27821234567','8001015009095',true)->>'replayed','true','registration replay matches current profile and identity only');
select is(public.revise_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','Ada','Revised','0821234567','8001015009095',true)->>'replayed','true','identical revision is a no-op replay');
select is((select count(*)::integer from public.customer_profile_versions where customer_id='84000000-0000-4000-8000-000000000001'),2,'revision replay appends no profile version');
select is((select count(*)::integer from private.customer_identity_versions where customer_id='84000000-0000-4000-8000-000000000001'),2,'revision replay appends no identity version');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000005',repeat('N',101),'Too Long','0821234569','8001015009095',true)->>'code','invalid_customer_profile','overlong name returns generic profile error');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000006','Surname',repeat('S',101),'0821234569','8001015009095',true)->>'code','invalid_customer_profile','overlong surname returns generic profile error');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000007','Phone','Invalid','bad-phone','8001015009095',true)->>'code','invalid_customer_profile','invalid registration phone maps to generic profile error');
select is(public.register_customer('82000000-0000-4000-8000-000000000005','84000000-0000-4000-8000-000000000005','Good',repeat('S',101),'0821234569','8001015009095',true)->>'code','not_authorized','unauthorized profile attempt does not leak shop state');
select is(public.revise_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001',repeat('N',101),'Surname','0821234567',null,false)->>'code','invalid_customer_profile','overlong revision name maps to generic profile error');
select is(public.revise_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','Ada','Surname','invalid-phone',null,false)->>'code','invalid_customer_profile','invalid phone maps to generic profile error');
select set_config('avyl.customer_write','trusted:82000000-0000-4000-8000-000000000001:84000000-0000-4000-8000-000000000001',true);
select throws_ok($$insert into private.customer_identity_versions(shop_id,customer_id,version_no,id_ciphertext,encryption_key_version,blind_index,blind_key_version,verification_method,verified_by,verified_at,recorded_by) values('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001',99,decode('01','hex'),1,decode(repeat('00',32),'hex'),1,'physical_id_inspected','81000000-0000-4000-8000-000000000001',now(),'81000000-0000-4000-8000-000000000001')$$,'23503',null,'trusted malformed identity without matching reservation is rejected by FK');
select set_config('avyl.customer_write','trusted:82000000-0000-4000-8000-000000000001:84000000-0000-4000-8000-000000000005',true);
insert into public.customers(shop_id,id,created_by) values('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000005','81000000-0000-4000-8000-000000000001');
select set_config('avyl.customer_write','trusted:82000000-0000-4000-8000-000000000001:84000000-0000-4000-8000-000000000005',true);
select throws_ok($$insert into private.customer_identity_versions(shop_id,customer_id,version_no,id_ciphertext,encryption_key_version,blind_index,blind_key_version,verification_method,verified_by,verified_at,recorded_by) values('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000005',99,decode('01','hex'),1,(select blind_index from private.customer_identity_versions where customer_id='84000000-0000-4000-8000-000000000001' order by version_no limit 1),1,'physical_id_inspected','81000000-0000-4000-8000-000000000001',now(),'81000000-0000-4000-8000-000000000001')$$,'23503',null,'trusted identity cannot point to another customer blind reservation');
insert into public.shops(id,name) values('82000000-0000-4000-8000-000000000002','Customer FK mismatch shop');
select set_config('avyl.customer_write','trusted:82000000-0000-4000-8000-000000000002:84000000-0000-4000-8000-000000000005',true);
insert into public.customers(shop_id,id,created_by) values('82000000-0000-4000-8000-000000000002','84000000-0000-4000-8000-000000000005','81000000-0000-4000-8000-000000000001');
select set_config('avyl.customer_write','trusted:82000000-0000-4000-8000-000000000002:84000000-0000-4000-8000-000000000005',true);
select throws_ok($$insert into private.customer_identity_versions(shop_id,customer_id,version_no,id_ciphertext,encryption_key_version,blind_index,blind_key_version,verification_method,verified_by,verified_at,recorded_by) values('82000000-0000-4000-8000-000000000002','84000000-0000-4000-8000-000000000005',99,decode('01','hex'),1,(select blind_index from private.customer_identity_versions where customer_id='84000000-0000-4000-8000-000000000001' order by version_no limit 1),1,'physical_id_inspected','81000000-0000-4000-8000-000000000001',now(),'81000000-0000-4000-8000-000000000001')$$,'23503',null,'trusted identity cannot use a reservation from a different shop');
select set_config('avyl.customer_write','untrusted',true);
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('81000000-0000-4000-8000-000000000002','authenticated','authenticated','customer-worker@example.test','',now(),'{}','{}');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('83000000-0000-4000-8000-000000000002','82000000-0000-4000-8000-000000000001','81000000-0000-4000-8000-000000000002','worker');
select set_config('request.jwt.claim.sub','81000000-0000-4000-8000-000000000002',true);
create temporary table worker_customer_search as
select * from public.search_worker_credit_customers('82000000-0000-4000-8000-000000000001','Ada');
select is((select count(*)::integer from worker_customer_search),1,'Worker can search the active shop customer directory');
select ok(not exists(select 1 from worker_customer_search d where to_jsonb(d) ?| array['shop_id','identity_verified','verified_at','id_ciphertext','blind_index','id_number']),'Worker search exposes no tenancy or identity internals');
select throws_ok($$select * from public.search_worker_credit_customers('82000000-0000-4000-8000-000000000002','Ada')$$,'42501','not_authorized','Worker cannot search a different shop');
select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
values('85000000-0000-4000-8000-000000000001','82000000-0000-4000-8000-000000000001','open',clock_timestamp(),'81000000-0000-4000-8000-000000000002',(clock_timestamp() at time zone 'Africa/Johannesburg')::date);
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('85000000-0000-4000-8000-000000000001','82000000-0000-4000-8000-000000000001',1,null,'open','81000000-0000-4000-8000-000000000002','worker');
update public.shop_sessions set state='active' where id='85000000-0000-4000-8000-000000000001';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('85000000-0000-4000-8000-000000000001','82000000-0000-4000-8000-000000000001',2,'open','active','81000000-0000-4000-8000-000000000002','worker');
select set_config('request.jwt.claim.sub','81000000-0000-4000-8000-000000000001',true);
select is(public.record_legacy_credit_balance('82000000-0000-4000-8000-000000000001','86000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','100',null,current_date::text)->>'code','legacy_credit_recorded','fixture gives repayment-context reveal a current outstanding balance');
select set_config('request.jwt.claim.sub','81000000-0000-4000-8000-000000000002',true);
select is(public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','repayment')->>'code','not_authorized','Worker repayment context never returns national ID');
create temporary table worker_identity_confirmation as
select public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','identity_confirmation') as result;
select is((select result->>'code' from worker_identity_confirmation),'confirmed','Worker identity confirmation returns only a masked value');
select is((select result->>'maskedIdNumber' from worker_identity_confirmation),'*********9095','Worker confirmation is masked to the last four digits');
select is((select result->>'idNumber' from worker_identity_confirmation),null,'Worker confirmation does not include the full ID field');
select is(public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','owner_review')->>'code','not_authorized','Worker owner-review reveal is denied');
select is(public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','browse')->>'code','not_authorized','unknown reveal context is denied without remapping');
select is(public.reveal_customer_id_number(null,'84000000-0000-4000-8000-000000000001','repayment')->>'code','not_authorized','NULL reveal shop returns structured denial');
select is(public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001',null,'repayment')->>'code','not_authorized','NULL reveal customer returns structured denial');
select is(public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001',null)->>'code','not_authorized','NULL reveal context returns structured denial');
select is((select count(*)::integer from private.customer_identity_reveal_audit where outcome='denied'),3,'denied reveal audits persist after structured denial');
select is((public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000099','repayment')->>'code'),'not_authorized','foreign or nonexistent customer denial is generic');
select is((select count(*)::integer from public.customer_identity_reveal_audit_view),0,'Worker cannot read reveal audit history');
select is(public.revise_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000001','Worker','Change','0821234567',null,false)->>'code','not_authorized','Worker cannot revise a customer');
select set_config('request.jwt.claim.sub','81000000-0000-4000-8000-000000000001',true);
select is((select count(*)::integer from public.customer_identity_reveal_audit_view where shop_id='82000000-0000-4000-8000-000000000001'),8,'Owner safe audit view returns allowed and validated-context denied events');
select is(public.register_customer('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000008','Grace','Owner','0821234571','8001015009004',true)->>'code','registered','Owner creates a separate identity fixture for repayment-context authorization coverage');
create temporary table owner_repayment_identity as
select public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000008','repayment') as result;
select is((select result->>'code' from owner_repayment_identity),'not_authorized','Owner repayment context does not reveal national ID');
select is((select result->>'idNumber' from owner_repayment_identity),null,'Owner repayment denial contains no full ID field');
select is((select result->>'maskedIdNumber' from owner_repayment_identity),null,'Owner repayment denial contains no masked ID field');
create temporary table owner_identity_review as
select public.reveal_customer_id_number('82000000-0000-4000-8000-000000000001','84000000-0000-4000-8000-000000000008','owner_review') as result;
select is((select result->>'code' from owner_identity_review),'revealed','Owner owner-review context remains available');
select is((select result->>'idNumber' from owner_identity_review),'8001015009004','Owner owner-review context returns the full identity when explicitly requested');
select * from finish();
rollback;
