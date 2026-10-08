begin;
select plan(109);

select has_table('public','credit_policies','versioned shop credit policies exist');
select has_table('public','customer_credit_limits','versioned customer credit limits exist');
select has_table('public','credit_obligations','immutable obligation ledger exists');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='public.credit_policies'::regclass),'credit policy RLS is enabled and forced');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='public.customer_credit_limits'::regclass),'credit limit RLS is enabled and forced');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='public.credit_obligations'::regclass),'obligation RLS is enabled and forced');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) r(role_name) cross join unnest(array['select','insert','update','delete','truncate']) p(privilege_name) where has_table_privilege(r.role_name,'public.credit_policies',p.privilege_name)),'no API role can read or mutate raw policy facts');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) r(role_name) cross join unnest(array['select','insert','update','delete','truncate']) p(privilege_name) where has_table_privilege(r.role_name,'public.customer_credit_limits',p.privilege_name)),'no API role can read or mutate raw limit facts');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) r(role_name) cross join unnest(array['select','insert','update','delete','truncate']) p(privilege_name) where has_table_privilege(r.role_name,'public.credit_obligations',p.privilege_name)),'no API role can read or mutate raw obligation facts');
select ok(not has_function_privilege('public','private.guard_credit_fact_insert()','execute'),'trigger guard execute is revoked from PUBLIC');
select ok(not has_function_privilege('anon','private.guard_credit_fact_insert()','execute') and not has_function_privilege('authenticated','private.guard_credit_fact_insert()','execute'),'trigger guard execute is revoked from API roles');
select ok(not has_function_privilege('public','public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)','execute'),'legacy RPC is not executable by PUBLIC');
select is((select provolatile::text from pg_proc where oid='private.customer_reveal_limits()'::regprocedure),'s','reveal throttle helper volatility is STABLE configuration');
select is((select provolatile::text from pg_proc where oid='private.identity_encrypt(uuid,uuid,text,smallint)'::regprocedure),'v','randomized identity encryption is VOLATILE');
select is((select provolatile::text from pg_proc where oid='private.identity_blind(uuid,text,smallint)'::regprocedure),'s','identity blind-index calculation is STABLE');
select is((select data_type from information_schema.columns where table_schema='public' and table_name='customer_credit_position_view' and column_name='outstanding_cents'),'text','public authoritative money output is decimal text');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name in ('customer_credit_position_view','credit_obligation_view') and column_name like '%ciphertext%'),'credit read models contain no identity ciphertext');
select is((select provolatile::text from pg_proc where oid='private.locked_customer_credit_position(uuid,uuid)'::regprocedure),'v','write-side customer position snapshot is VOLATILE because it locks');
select is((select provolatile::text from pg_proc where oid='private.credit_position_current(uuid,uuid)'::regprocedure),'s','read-side current credit projection is STABLE');
select ok((select coalesce(reloptions::text,'') like '%security_invoker=true%' from pg_class where oid='public.customer_credit_position_view'::regclass),'credit position public view is security_invoker');
select ok((select coalesce(reloptions::text,'') like '%security_invoker=true%' from pg_class where oid='public.credit_obligation_view'::regclass),'credit obligation public view is security_invoker');

insert into public.shops(id,name) values('92000000-0000-4000-8000-000000000001','Credit tests');
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values
 ('91000000-0000-4000-8000-000000000001','authenticated','authenticated','credit-owner@example.test','',now(),'{}','{}'),
 ('91000000-0000-4000-8000-000000000002','authenticated','authenticated','credit-worker@example.test','',now(),'{}','{}');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('93000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000001','owner'),
 ('93000000-0000-4000-8000-000000000002','92000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000002','worker');

insert into public.shops(id,name) values('92000000-0000-4000-8000-000000000002','Credit test second shop');
insert into public.shop_memberships(id,shop_id,user_id,role) values('93000000-0000-4000-8000-000000000003','92000000-0000-4000-8000-000000000002','91000000-0000-4000-8000-000000000001','owner');

select is((select default_limit_cents::text from public.credit_policies where shop_id='92000000-0000-4000-8000-000000000001' order by version_no limit 1),'20000','new shop receives an attributed R200 initial policy');
select is((select recorded_by::text from public.credit_policies where shop_id='92000000-0000-4000-8000-000000000001' order by version_no limit 1),'91000000-0000-4000-8000-000000000001','initial R200 policy attributes its live Owner');
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
select is(public.set_credit_policy('92000000-0000-4000-8000-000000000001','94000000-0000-4000-8000-000000000001','30000')->>'code','credit_policy_set','Owner appends a shop default policy');
select is(public.set_credit_policy('92000000-0000-4000-8000-000000000001','94000000-0000-4000-8000-000000000001','30000')->>'replayed','true','same shop policy request replays');
select is(public.set_credit_policy('92000000-0000-4000-8000-000000000001','94000000-0000-4000-8000-000000000001','31000')->>'code','credit_policy_conflict','same policy request with different value conflicts');
select is(public.set_credit_policy('92000000-0000-4000-8000-000000000001','94000000-0000-4000-8000-000000000002','0')->>'defaultLimitCents','0','zero shop limit is valid');
select is(public.set_credit_policy('92000000-0000-4000-8000-000000000001','94000000-0000-4000-8000-000000000003','9223372036854775808')->>'code','amount_out_of_range','above-bigint policy value is rejected');

select set_config('avyl.customer_write','trusted:92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000001',true);
insert into public.customers(shop_id,id,created_by) values('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000001');
select set_config('avyl.customer_write','trusted:92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000002',true);
insert into public.customers(shop_id,id,created_by) values('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000002','91000000-0000-4000-8000-000000000001');
select set_config('avyl.customer_write','trusted:92000000-0000-4000-8000-000000000002:95000000-0000-4000-8000-000000000003',true);
insert into public.customers(shop_id,id,created_by) values('92000000-0000-4000-8000-000000000002','95000000-0000-4000-8000-000000000003','91000000-0000-4000-8000-000000000001');
select set_config('avyl.customer_write','untrusted',true);
select is((select effective_limit_cents from public.customer_credit_position_view where shop_id='92000000-0000-4000-8000-000000000002' and customer_id='95000000-0000-4000-8000-000000000003'),'20000','customer without override uses the explicit R200 policy');

select is(public.set_customer_credit_limit('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','96000000-0000-4000-8000-000000000001','9007199254740993')->>'limitCents','9007199254740993','decimal TEXT preserves values beyond JavaScript safe integer');
select is(public.set_customer_credit_limit('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','96000000-0000-4000-8000-000000000001','9007199254740993')->>'replayed','true','same customer limit request replays');
select is(public.set_customer_credit_limit('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','96000000-0000-4000-8000-000000000001','1')->>'code','customer_credit_limit_conflict','changed value under same request conflicts');
select is((select effective_limit_cents from public.customer_credit_position_view where customer_id='95000000-0000-4000-8000-000000000001'),'9007199254740993','effective limit uses latest customer override');
select is((select effective_limit_cents from public.customer_credit_position_view where customer_id='95000000-0000-4000-8000-000000000002'),'0','no override falls back to latest shop policy');
select is(public.set_customer_credit_limit('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','96000000-0000-4000-8000-000000000002','0')->>'limitCents','0','R0 override is supported');
select is(public.set_customer_credit_limit('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','96000000-0000-4000-8000-000000000003','15000')->>'version','3','later limit is a new append-only version');

select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','9007199254740993','2020-01-01',null)->>'dueOn','2020-03-31','known date due date is exactly 90 calendar days later');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000002','95000000-0000-4000-8000-000000000001','1000',null,(current_date + 1)::text)->>'dueOn',to_char(current_date + 1,'YYYY-MM-DD'),'unknown date uses explicit cutover due date');
select is((select issued_on::text from public.credit_obligations where id='97000000-0000-4000-8000-000000000002'),null,'unknown historical issue date remains NULL');
select is((select ageing_basis from public.credit_obligation_view where obligation_id='97000000-0000-4000-8000-000000000002'),'legacy_cutover_due_date','read model identifies unknown-date legacy basis');
select is((select display_kind from public.credit_obligation_view where obligation_id='97000000-0000-4000-8000-000000000002'),'legacy_opening_balance','unknown-date obligation is labeled legacy opening balance');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','9007199254740993','2020-01-01',null)->>'replayed','true','known historical fact replays beyond the insertion window');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','9007199254740994','2020-01-01',null)->>'code','legacy_credit_conflict','same legacy ID with changed amount conflicts');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','9007199254740993','2020-01-02',null)->>'code','legacy_credit_conflict','same legacy ID with changed date conflicts');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000002','9007199254740993','2020-01-01',null)->>'code','legacy_credit_conflict','same shop legacy ID cannot be reassigned to a different customer');
select is((select outstanding_cents from public.customer_credit_position_view where customer_id='95000000-0000-4000-8000-000000000001'),'9007199254741993','outstanding sums with numeric intermediates');
select is((select available_headroom_cents from public.customer_credit_position_view where customer_id='95000000-0000-4000-8000-000000000001'),'0','limit below debt produces zero headroom without erasing debt');
select is((select count(*)::integer from public.customer_credit_limits where shop_id='92000000-0000-4000-8000-000000000001' and customer_id='95000000-0000-4000-8000-000000000001'),3,'limit changes append three versions');
select is((select count(*)::integer from public.credit_obligations where customer_id='95000000-0000-4000-8000-000000000001'),2,'two legacy obligations remain immutable facts');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='customers' and column_name in ('balance','outstanding_balance','remaining_balance','available_credit')),'customer skeleton has no mutable balance columns');

select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000003','95000000-0000-4000-8000-000000000002','9223372036854775807',null,current_date::text)->>'amountCents','9223372036854775807','bigint maximum is accepted as one obligation');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000004','95000000-0000-4000-8000-000000000002','1',null,current_date::text)->>'code','credit_balance_out_of_range','aggregate above bigint maximum is rejected safely');
select is((select count(*)::integer from public.credit_obligations where id='97000000-0000-4000-8000-000000000004'),0,'overflow rejection leaves no obligation');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000004','95000000-0000-4000-8000-000000000002','1',null,current_date::text)->>'code','credit_balance_out_of_range','rejected overflow replay remains rejected');

select set_config('avyl.customer_credit_limit_write','92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000003:96000000-0000-4000-8000-000000000099',true);
select throws_ok($$insert into public.customer_credit_limits(shop_id,customer_id,version_no,request_id,limit_cents,recorded_by,recorded_membership_id) values('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000003',99,'96000000-0000-4000-8000-000000000099',1,'91000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001')$$,'23503',null,'customer limit composite FK rejects a foreign-shop customer');
select set_config('avyl.credit_policy_write','92000000-0000-4000-8000-000000000001:94000000-0000-4000-8000-000000000099',true);
select throws_ok($$insert into public.credit_policies(shop_id,version_no,request_id,default_limit_cents,recorded_by,recorded_membership_id) values('92000000-0000-4000-8000-000000000001',99,'94000000-0000-4000-8000-000000000099',1,'91000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000003')$$,'23503',null,'policy composite actor FK rejects foreign-shop membership provenance');
select set_config('avyl.legacy_credit_write','92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000003:97000000-0000-4000-8000-000000000099',true);
select throws_ok($$insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id) values('97000000-0000-4000-8000-000000000099','92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000003',99,'legacy','legacy_cutover_due_date',1,null,'2026-01-01','97000000-0000-4000-8000-000000000099','91000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001')$$,'23503',null,'obligation composite FK rejects a foreign-shop customer');

select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000002',true);
select is(public.set_credit_policy('92000000-0000-4000-8000-000000000001','94000000-0000-4000-8000-000000000004','1')->>'code','not_authorized','Worker cannot change shop policy');
select is(public.set_customer_credit_limit('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','96000000-0000-4000-8000-000000000004','1')->>'code','not_authorized','Worker cannot change customer limit');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000005','95000000-0000-4000-8000-000000000001','1',null,'2026-01-01')->>'code','not_authorized','Worker cannot record legacy debt');
select is((select count(*)::integer from public.credit_obligation_view where shop_id='92000000-0000-4000-8000-000000000001'),3,'Worker can read operational obligations');
select is((public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000099','97000000-0000-4000-8000-000000000006','95000000-0000-4000-8000-000000000001','1',null,'2026-01-01')->>'code'),'not_authorized','foreign shop write is indistinguishable and denied');

select throws_ok($$update public.credit_obligations set original_cents=2 where id='97000000-0000-4000-8000-000000000001'$$,'23514',null,'obligations reject update');
select throws_ok($$delete from public.credit_obligations where id='97000000-0000-4000-8000-000000000001'$$,'23514',null,'obligations reject delete');
select lives_ok($$set constraints all immediate$$,'deferred provenance guards validate before truncate probe');
select throws_ok($$truncate public.credit_obligations$$,'0A000',null,'obligations reject truncate through immutable allocation foreign-key protection');
select set_config('avyl.credit_policy_write','92000000-0000-4000-8000-000000000001:94000000-0000-4000-8000-000000000001',true);
select throws_ok($$update public.credit_policies set default_limit_cents=4 where shop_id='92000000-0000-4000-8000-000000000001'$$,'23514',null,'policy rejects update even with trusted-write context');
select throws_ok($$delete from public.credit_policies where shop_id='92000000-0000-4000-8000-000000000001'$$,'23514',null,'policy rejects delete');
select set_config('avyl.customer_credit_limit_write','92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000001:96000000-0000-4000-8000-000000000003',true);
select throws_ok($$update public.customer_credit_limits set limit_cents=4 where customer_id='95000000-0000-4000-8000-000000000001'$$,'23514',null,'customer limits reject update even with trusted-write context');
select throws_ok($$delete from public.customer_credit_limits where customer_id='95000000-0000-4000-8000-000000000001'$$,'23514',null,'customer limits reject delete');

-- Current-date validation is performed by the trusted writer. Every rejected
-- date returns one generic result and persists no obligation.
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
select set_config('avyl.customer_write','trusted:92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000004',true);
insert into public.customers(shop_id,id,created_by) values('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000004','91000000-0000-4000-8000-000000000001');
select set_config('avyl.customer_write','untrusted',true);
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000011','95000000-0000-4000-8000-000000000004','10',current_date::text,null)->>'dueOn',to_char(current_date+90,'YYYY-MM-DD'),'known issue date today is accepted and due exactly 90 days later');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000012','95000000-0000-4000-8000-000000000004','10',(current_date-1)::text,null)->>'dueOn',to_char(current_date+89,'YYYY-MM-DD'),'known issue date yesterday is accepted');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000013','95000000-0000-4000-8000-000000000004','10',(current_date+1)::text,null)->>'code','invalid_legacy_balance','future known issue date is rejected generically');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000014','95000000-0000-4000-8000-000000000004','10','infinity',null)->>'code','invalid_legacy_balance','infinite known issue date is rejected');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000015','95000000-0000-4000-8000-000000000004','10','-infinity',null)->>'code','invalid_legacy_balance','negative-infinite known issue date is rejected');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000024','95000000-0000-4000-8000-000000000004','10','2026-02-30',null)->>'code','invalid_legacy_balance','impossible calendar input is contained inside the TEXT RPC boundary');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000016','95000000-0000-4000-8000-000000000004','10',null,current_date::text)->>'dueOn',to_char(current_date,'YYYY-MM-DD'),'cutover date today is accepted');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000017','95000000-0000-4000-8000-000000000004','10',null,(current_date+90)::text)->>'dueOn',to_char(current_date+90,'YYYY-MM-DD'),'cutover date at 90-day boundary is accepted');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000018','95000000-0000-4000-8000-000000000004','10',null,(current_date+91)::text)->>'code','invalid_legacy_balance','cutover date beyond 90 days is rejected');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000019','95000000-0000-4000-8000-000000000004','10',null,(current_date-1)::text)->>'code','invalid_legacy_balance','cutover date before today is rejected');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000004','95000000-0000-4000-8000-000000000004','10',null,'1900-01-01')->>'code','invalid_legacy_balance','historically old unknown-date cutover is rejected');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000020','95000000-0000-4000-8000-000000000004','10',null,'2999-01-01')->>'code','invalid_legacy_balance','far-future unknown-date cutover is rejected');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000021','95000000-0000-4000-8000-000000000004','10',null,'infinity')->>'code','invalid_legacy_balance','infinite cutover date is rejected');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000022','95000000-0000-4000-8000-000000000004','10',null,'-infinity')->>'code','invalid_legacy_balance','negative-infinite cutover date is rejected');
select is((select count(*)::integer from public.credit_obligations where shop_id='92000000-0000-4000-8000-000000000001' and legacy_balance_id in ('97000000-0000-4000-8000-000000000013','97000000-0000-4000-8000-000000000014','97000000-0000-4000-8000-000000000015','97000000-0000-4000-8000-000000000018','97000000-0000-4000-8000-000000000019','97000000-0000-4000-8000-000000000020','97000000-0000-4000-8000-000000000021','97000000-0000-4000-8000-000000000022','97000000-0000-4000-8000-000000000024')),0,'invalid legacy dates persist no obligations');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000023','95000000-0000-4000-8000-000000000004','10',null,'2999-01-01')->>'code','invalid_legacy_balance','invalid request returns generic date result');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000023','95000000-0000-4000-8000-000000000004','10',null,(current_date+2)::text)->>'code','legacy_credit_recorded','invalid request does not reserve the idempotency key');
select is((select count(*)::integer from public.credit_obligations where shop_id='92000000-0000-4000-8000-000000000001' and legacy_balance_id='97000000-0000-4000-8000-000000000019'),0,'brand-new past cutover rejection leaves no obligation or idempotency fact');

-- Establish a historically accepted immutable cutover fact to prove its
-- identical replay and conflicts are independent of the moving insertion window.
select set_config('avyl.legacy_credit_write','92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000004:97000000-0000-4000-8000-000000000025',true);
insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id)
values('97000000-0000-4000-8000-000000000025','92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000004',99,'legacy','legacy_cutover_due_date',77,null,current_date-1,'97000000-0000-4000-8000-000000000025','91000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001');
select set_config('avyl.legacy_credit_write','untrusted',true);
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000025','95000000-0000-4000-8000-000000000004','77',null,(current_date-1)::text)->>'replayed','true','historical cutover due yesterday replays identically');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000025','95000000-0000-4000-8000-000000000004','0',null,(current_date-1)::text)->>'code','legacy_credit_conflict','historical cutover changed amount conflicts before insertion validation');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000025','95000000-0000-4000-8000-000000000001','77',null,(current_date-1)::text)->>'code','legacy_credit_conflict','historical cutover changed customer conflicts');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000025','95000000-0000-4000-8000-000000000004','77',null,(current_date-2)::text)->>'code','legacy_credit_conflict','historical cutover changed date conflicts before date-window validation');
select is(public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001','97000000-0000-4000-8000-000000000025','95000000-0000-4000-8000-000000000004','77',(current_date-91)::text,null)->>'code','legacy_credit_conflict','historical cutover changed ageing mode conflicts');

with bad_date(value) as (select unnest(array[
  'today','tomorrow','yesterday','01/02/2025','02/01/2025','2025/01/01','2025-1-1',
  '2025-01-01 23:59:59','2025-01-01T00:00:00','Jan 1 2025','2025-02-30','2026-13-01',
  '2026-00-10','2026-01-00','infinity','-infinity'
]::text[])), results(code) as (
  select public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001',gen_random_uuid(),'95000000-0000-4000-8000-000000000004','10',b.value,null)->>'code' from bad_date b
  union all
  select public.record_legacy_credit_balance('92000000-0000-4000-8000-000000000001',gen_random_uuid(),'95000000-0000-4000-8000-000000000004','10',null,b.value)->>'code' from bad_date b
)
select is((select count(*)::integer from results where code='invalid_legacy_balance'),32,'strict ISO lexical and real-calendar validation rejects all malformed known and cutover date text');

select set_config('avyl.legacy_credit_write','92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000004:97000000-0000-4000-8000-000000000099',true);
select throws_ok($$insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id) values('97000000-0000-4000-8000-000000000099','92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000004',99,'legacy','legacy_known_date',1,'infinity'::date,'infinity'::date+90,'97000000-0000-4000-8000-000000000099','91000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001')$$,'23514',null,'trusted malformed insert cannot persist a non-finite chronology');
select set_config('avyl.legacy_credit_write','92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000004:97000000-0000-4000-8000-000000000098',true);
select throws_ok($$insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id) values('97000000-0000-4000-8000-000000000098','92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000004',98,'legacy','legacy_cutover_due_date',1,null,'infinity'::date,'97000000-0000-4000-8000-000000000098','91000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001')$$,'23514',null,'trusted malformed cutover cannot persist infinite due date');
select set_config('avyl.legacy_credit_write','92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000004:97000000-0000-4000-8000-000000000097',true);
select throws_ok($$insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id) values('97000000-0000-4000-8000-000000000097','92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000004',97,'legacy','legacy_known_date',1,current_date-2,current_date+90,'97000000-0000-4000-8000-000000000097','91000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001')$$,'23514',null,'trusted malformed known-date chronology must be exactly issue date plus 90');
select set_config('avyl.legacy_credit_write','92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000004:97000000-0000-4000-8000-000000000027',true);
select throws_ok($$insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id) values('97000000-0000-4000-8000-000000000027','92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000004',97,'legacy','legacy_known_date',1,null,current_date,'97000000-0000-4000-8000-000000000027','91000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001')$$,'23514',null,'trusted known-date insert cannot omit issued_on');
select set_config('avyl.legacy_credit_write','92000000-0000-4000-8000-000000000001:95000000-0000-4000-8000-000000000004:97000000-0000-4000-8000-000000000028',true);
select throws_ok($$insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id) values('97000000-0000-4000-8000-000000000028','92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000004',98,'legacy','legacy_cutover_due_date',1,current_date,current_date,'97000000-0000-4000-8000-000000000028','91000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001')$$,'23514',null,'trusted cutover insert cannot invent an issued_on date');

select is((select overdue_outstanding::text from private.credit_delinquency_state('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','2020-03-31')),'0','an obligation remains due through its due_on date');
select is((select overdue_outstanding::text from private.credit_delinquency_state('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','2020-04-01')),'9007199254740993','overdue starts on due_on plus one and aggregates exact cents');
select is((select ban_start_on::text from private.credit_delinquency_state('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','2020-04-01')),'2020-04-01','first overdue date starts the episode even when evaluated historically');
select is((select ban_active from private.credit_delinquency_state('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','2020-06-29')),true,'ban is active on first overdue date plus 89');
select is((select ban_active from private.credit_delinquency_state('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','2020-06-30')),false,'ban expires at the beginning of first overdue date plus 90');
select is((select ban_start_on::text||','||ban_until_exclusive::text||','||ban_active from private.credit_delinquency_state('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','2020-05-01')),'2020-04-01,2020-06-30,true','first evaluation 30 days after overdue reconstructs the original date rather than evaluation day');
select is((select overdue_outstanding::text||','||has_unpaid_overdue||','||ban_active||','||ban_start_on::text from private.credit_delinquency_state('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','2020-09-28')),'9007199254740993,true,false,2020-04-01','180-day inactivity returns expired ban plus still-unpaid overdue debt');
select is((select overdue_outstanding::text||','||has_unpaid_overdue||','||ban_active||','||ban_start_on::text from private.credit_delinquency_state('92000000-0000-4000-8000-000000000001','95000000-0000-4000-8000-000000000001','2021-04-01')),'9007199254740993,true,false,2020-04-01','same debt unpaid 365 days does not roll a new ban');
select is(private.johannesburg_date('2026-10-08 21:59:59+00'::timestamptz)::text,'2026-10-08','Johannesburg date remains prior to local midnight');
select is(private.johannesburg_date('2026-10-08 22:00:00+00'::timestamptz)::text,'2026-10-09','Johannesburg date changes at local midnight, not UTC midnight');

select * from finish();
rollback;
