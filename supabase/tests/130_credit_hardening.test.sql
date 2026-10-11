begin;
select plan(25);

-- Sprint 9's permanent security and invariant manifest. The API contract is
-- authenticated RPC/view access only; service_role has no credit reader/writer.
select ok(not exists (
 select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname in (
  'register_customer','revise_customer','reveal_customer_id_number',
  'set_credit_policy','set_customer_credit_limit','record_legacy_credit_balance',
  'create_sale','record_credit_repayment','get_customer_credit_position',
  'list_customer_credit_obligations','list_customer_credit_repayments',
  'get_credit_repayment_detail')
 and (not p.prosecdef or not (p.proconfig @> array['search_path=""'])
  or exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')
  or has_function_privilege('anon',p.oid,'EXECUTE')
  or has_function_privilege('service_role',p.oid,'EXECUTE')
  or not has_function_privilege('authenticated',p.oid,'EXECUTE'))
),'public Sprint 9 SECURITY DEFINER RPCs are search-path pinned, non-PUBLIC and authenticated only');

select ok(not exists (
 select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='private' and p.proname in (
  'customer_key','identity_blind','identity_encrypt','identity_decrypt',
  'effective_credit_limit','credit_position_current',
  'locked_customer_credit_position','credit_delinquency_state',
  'credit_delinquency_state_now','customer_credit_state','customer_credit_state_now',
  'check_credit_allocation_commit',
  'guard_credit_fact_insert','guard_repayment_fact','assert_repayment_operation')
 and (not p.prosecdef or not (p.proconfig @> array['search_path=""'])
  or exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')
  or has_function_privilege('anon',p.oid,'EXECUTE')
  or has_function_privilege('authenticated',p.oid,'EXECUTE')
  or has_function_privilege('service_role',p.oid,'EXECUTE'))
),'Sprint 9 private SECURITY DEFINER helpers are pinned and unavailable to API roles');

select ok(not exists (
 select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname in ('public','private') and p.prosecdef
 and p.proname in ('register_customer','revise_customer','reveal_customer_id_number','set_credit_policy','set_customer_credit_limit','record_legacy_credit_balance','create_sale','record_credit_repayment','get_customer_credit_position','list_customer_credit_obligations','list_customer_credit_repayments','get_credit_repayment_detail','identity_decrypt','customer_credit_state','credit_delinquency_state')
 and lower(p.prosrc) ~ '(^|[;[:space:]])execute[[:space:]]'
),'Sprint 9 SECURITY DEFINER surface has no dynamic SQL');
select ok((select position('pg_temp' in lower(pg_get_functiondef('public.create_sale(jsonb)'::regprocedure)))=0
 and position('pg_temp' in lower(pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure)))=0),'sale and repayment SECURITY DEFINER writers do not resolve through pg_temp');

select ok(not exists (
 select 1 from unnest(array['credit_policies','customer_credit_limits','credit_obligations','credit_repayments','credit_repayment_allocations']) t(name)
 cross join unnest(array['anon','authenticated','service_role']) r(role_name)
 cross join unnest(array['select','insert','update','delete','truncate','references','trigger']) p(privilege_name)
 where has_table_privilege(r.role_name,'public.'||t.name,p.privilege_name)
),'Sprint 9 raw credit tables grant no direct API role access');

select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.credit_obligation_view'::regclass)
 and (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.credit_repayment_view'::regclass)
 and (select reloptions @> array['security_invoker=true'] from pg_class where oid='public.customer_credit_position_view'::regclass),'all Sprint 9 credit views preserve security_invoker');
select ok(not has_table_privilege('public','public.credit_obligation_view','select') and not has_table_privilege('anon','public.credit_obligation_view','select') and has_table_privilege('authenticated','public.credit_obligation_view','select') and not has_table_privilege('service_role','public.credit_obligation_view','select') and not has_table_privilege('service_role','public.credit_obligation_view','truncate') and not has_table_privilege('service_role','public.credit_obligation_view','references') and not has_table_privilege('service_role','public.credit_obligation_view','trigger'),'obligation view ACL is authenticated SELECT only, including service_role');
select ok(not has_table_privilege('public','public.credit_repayment_view','select') and not has_table_privilege('anon','public.credit_repayment_view','select') and has_table_privilege('authenticated','public.credit_repayment_view','select') and not has_table_privilege('service_role','public.credit_repayment_view','select'),'repayment view ACL is authenticated SELECT only');
select ok(not has_table_privilege('public','public.customer_credit_position_view','select') and not has_table_privilege('anon','public.customer_credit_position_view','select') and has_table_privilege('authenticated','public.customer_credit_position_view','select') and not has_table_privilege('service_role','public.customer_credit_position_view','select'),'position view ACL is authenticated SELECT only');

select ok(not has_function_privilege('service_role','public.record_credit_repayment(jsonb)','execute') and not has_function_privilege('service_role','public.set_credit_policy(uuid,uuid,text)','execute') and not has_function_privilege('service_role','public.create_sale(jsonb)','execute') and not has_function_privilege('service_role','public.get_customer_credit_position(uuid,uuid)','execute') and not has_function_privilege('service_role','public.list_customer_credit_obligations(uuid,uuid,text,integer,text)','execute') and not has_function_privilege('service_role','public.list_customer_credit_repayments(uuid,uuid,integer,text)','execute') and not has_function_privilege('service_role','public.get_credit_repayment_detail(uuid,uuid)','execute'),'service_role has no Sprint 9 application-credit RPC access');
select ok(not has_table_privilege('service_role','public.customer_credit_position_view','select') and not has_table_privilege('service_role','public.credit_repayment_view','select'),'service_role has no credit position or repayment view access');

select ok(not exists (
 select 1 from unnest(array['credit_policies','customer_credit_limits','credit_obligations','credit_repayments','credit_repayment_allocations']) t(name)
 cross join unnest(array['anon','authenticated','service_role']) r(role_name)
 cross join unnest(array['insert','update','delete','truncate']) p(privilege_name)
 where has_table_privilege(r.role_name,'public.'||t.name,p.privilege_name)
),'raw Sprint 9 facts cannot be directly mutated by API roles');
select ok((select count(*)>=5 from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace join pg_proc p on p.oid=t.tgfoid where n.nspname='public' and c.relname in ('credit_obligations','credit_repayments','credit_repayment_allocations') and not t.tgisinternal and (p.proname like '%guard%' or p.proname like '%check_credit%')),'credit facts retain structural guard triggers');

select ok((select p.prosrc like '%private.credit_delinquency_state(shop,customer_id,private.johannesburg_date(operation_instant))%' and p.prosrc like '%issue_date:=private.johannesburg_date(operation_instant)%' and (length(p.prosrc)-length(replace(p.prosrc,'operation_instant:=clock_timestamp()',''))) / length('operation_instant:=clock_timestamp()')=1 and position('johannesburg_date(clock_timestamp())' in lower(p.prosrc))=0 from pg_proc p where p.oid='public.create_sale(jsonb)'::regprocedure),'credit sale eligibility and obligation issuance share one captured instant');
select is(private.johannesburg_date('2026-10-08 21:59:59.999999+00'::timestamptz),date '2026-10-08','Johannesburg date immediately before midnight is D');
select is(private.johannesburg_date('2026-10-08 22:00:00+00'::timestamptz),date '2026-10-09','Johannesburg date at midnight is D+1');

select ok(not exists (
 select 1 from pg_constraint c
 where c.contype='f' and c.conrelid in ('public.credit_obligations'::regclass,'public.credit_repayments'::regclass,'public.credit_repayment_allocations'::regclass)
 and c.confrelid in ('public.customers'::regclass,'public.shops'::regclass)
 and c.confdeltype<>'r'
),'customer/shop references in credit history use RESTRICT delete actions');
select ok(not exists (
 select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname in ('record_credit_repayment','create_sale')
 and (p.prosrc ilike '%id_number%' or p.prosrc ilike '%ciphertext%' or p.prosrc ilike '%blind_index%' or p.prosrc ilike '%vault%')
),'sale and repayment durable result writers do not include sensitive identity material');
select ok((select position('payload->''terminalApproved'' is distinct from ''true''::jsonb' in pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure))>0 and position('payload->>''terminalApproved''' in pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure))=0),'repayment card approval checks JSON boolean identity without text coercion');
select ok(not exists (
 select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where p.prosecdef and ((n.nspname='public' and (p.proname like '%credit%' or p.proname like '%customer%' or p.proname='create_sale'))
  or (n.nspname='private' and (p.proname like '%credit%' or p.proname like '%customer%' or p.proname like 'identity%')))
 and (not (p.proconfig @> array['search_path=""'])
  or exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')
  or has_function_privilege('service_role',p.oid,'EXECUTE')
  or (n.nspname='public' and has_function_privilege('anon',p.oid,'EXECUTE')))
),'Sprint 9 SECURITY DEFINER inventory has pinned search paths, no PUBLIC grants, and no service_role grants');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.proname like '%local_fault%'),'no local fault helper is installed by production migrations');
select ok(not exists (
 select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('r','p','v','m')
  and c.relname in ('credit_policies','customer_credit_limits','credit_obligations','credit_repayments','credit_repayment_allocations','credit_obligation_view','credit_repayment_view','customer_credit_position_view')
  and (has_table_privilege('service_role',c.oid,'select') or has_table_privilege('service_role',c.oid,'insert')
   or has_table_privilege('service_role',c.oid,'update') or has_table_privilege('service_role',c.oid,'delete')
   or has_table_privilege('service_role',c.oid,'truncate') or has_table_privilege('service_role',c.oid,'references')
   or has_table_privilege('service_role',c.oid,'trigger'))
),'service_role has no direct privilege on any Sprint 9 credit table or view');

-- Explicit Sprint 9 SECURITY DEFINER manifest. The discovered set is compared
-- with this allowlist so a newly added customer/credit definer cannot pass by
-- merely inheriting the broad hardening predicate above.
with expected(oid) as (select unnest(array[
 'private.check_credit_allocation_commit()'::regprocedure,
 'private.credit_delinquency_state(uuid,uuid,date)'::regprocedure,
 'private.credit_delinquency_state_now(uuid,uuid)'::regprocedure,
 'private.credit_position_current(uuid,uuid)'::regprocedure,
 'private.customer_credit_state(uuid,uuid,date)'::regprocedure,
 'private.customer_credit_state_now(uuid,uuid)'::regprocedure,
 'private.customer_key(text)'::regprocedure,
 'private.effective_credit_limit(uuid,uuid)'::regprocedure,
  'private.guard_credit_fact_insert()'::regprocedure,
 'private.guard_repayment_fact()'::regprocedure,
 'private.guard_customer_insert()'::regprocedure,
 'private.guard_customer_profile_insert()'::regprocedure,
 'private.guard_identity_insert()'::regprocedure,
 'private.identity_blind(uuid,text,smallint)'::regprocedure,
 'private.identity_decrypt(uuid,uuid,bytea,smallint)'::regprocedure,
 'private.identity_encrypt(uuid,uuid,text,smallint)'::regprocedure,
 'private.locked_customer_credit_position(uuid,uuid)'::regprocedure,
 'private.read_credit_obligations(uuid)'::regprocedure,
 'private.read_credit_repayments(uuid)'::regprocedure,
 'private.read_customer_credit_position(uuid)'::regprocedure,
 'private.read_customer_directory(uuid)'::regprocedure,
 'private.read_customer_identity_reveal_audit(uuid)'::regprocedure,
 'private.reject_customer_mutation()'::regprocedure,
 'private.reject_customer_truncate()'::regprocedure,
 'private.reject_repayment_truncate()'::regprocedure,
 'private.seed_default_credit_policy()'::regprocedure,
 'private.guard_legacy_after_repayment()'::regprocedure,
 'private.assert_repayment_operation(uuid,uuid)'::regprocedure,
 'private.check_repayment_operation_commit()'::regprocedure,
 'public.create_sale(jsonb)'::regprocedure,
 'public.get_credit_repayment_detail(uuid,uuid)'::regprocedure,
 'public.get_customer_credit_position(uuid,uuid)'::regprocedure,
 'public.list_customer_credit_obligations(uuid,uuid,text,integer,text)'::regprocedure,
 'public.list_customer_credit_repayments(uuid,uuid,integer,text)'::regprocedure,
 'public.record_credit_repayment(jsonb)'::regprocedure,
 'public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)'::regprocedure,
 'public.register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.reveal_customer_id_number(uuid,uuid,text)'::regprocedure,
 'public.revise_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.set_credit_policy(uuid,uuid,text)'::regprocedure,
 'public.set_customer_credit_limit(uuid,uuid,uuid,text)'::regprocedure
 ]::oid[])), actual(oid) as (
 select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where p.prosecdef and ((n.nspname='public' and (p.proname ilike '%credit%' or p.proname ilike '%customer%' or p.proname='create_sale'))
  or (n.nspname='private' and (p.proname ilike '%credit%' or p.proname ilike '%customer%' or p.proname like 'identity%'
   or p.proname in ('guard_repayment_fact','reject_repayment_truncate','guard_legacy_after_repayment','assert_repayment_operation','check_repayment_operation_commit','guard_identity_insert'))))
)
select ok(not exists(select oid from expected except select oid from actual)
 and not exists(select oid from actual except select oid from expected),
 'discovered Sprint 9 SECURITY DEFINER functions equal the explicit signature manifest');

-- Frozen committed Sprint 8 SECURITY DEFINER baseline. This exact set was
-- captured by applying the 23 migrations at HEAD b2f7951 in a disposable DB.
-- The complete application-schema set must be this baseline UNION Sprint 9.
with baseline(signature) as (values
 ('private.assert_cash_operation(uuid, uuid)'),
 ('private.assert_inventory_source(uuid, uuid)'),
 ('private.assert_opening_earliest(uuid, uuid)'),
 ('private.assert_operation_commit(uuid, uuid)'),
 ('private.assert_operation_sale_commit(uuid, uuid)'),
 ('private.assert_product_pricing(uuid)'),
 ('private.assert_sale_commit(uuid, uuid)'),
 ('private.assert_shop_session_history_consistent(uuid)'),
 ('private.authorized_session_actor(uuid)'),
 ('private.begin_operation(jsonb, text)'),
 ('private.cash_control_enabled(uuid)'),
 ('private.cash_session_basis(uuid, uuid)'),
 ('private.cash_session_close_blockers(uuid)'),
 ('private.check_cash_operation_commit()'),
 ('private.check_inventory_source()'),
 ('private.check_opening_earliest()'),
 ('private.check_operation_commit()'),
 ('private.check_operation_sale_commit()'),
 ('private.check_product_pricing_constraint()'),
 ('private.check_sale_commit()'),
 ('private.check_shop_session_history_consistency()'),
 ('private.evaluate_operation_dependencies(uuid, jsonb)'),
 ('private.finish_operation(uuid, uuid, text, text, jsonb)'),
 ('private.guard_cash_configuration_insert()'),
 ('private.guard_cash_fact_insert()'),
 ('private.guard_device_identity()'),
 ('private.guard_inventory_fact()'),
 ('private.guard_inventory_movement()'),
 ('private.guard_inventory_quantity_precision()'),
 ('private.guard_operation_conflict()'),
 ('private.guard_operation_dependency()'),
 ('private.guard_operation_payload()'),
 ('private.guard_operation_type_registry()'),
 ('private.guard_operation_write()'),
 ('private.guard_product_mutation()'),
 ('private.guard_product_price_mutation()'),
 ('private.guard_sale_line_mutation()'),
 ('private.guard_sale_mutation()'),
 ('private.guard_shop_session_history()'),
 ('private.guard_shop_session_mutation()'),
 ('private.guard_supplier_mutation()'),
 ('private.inventory_lock_products(uuid, uuid[], text)'),
 ('private.inventory_result(uuid, uuid, text, text, text, uuid)'),
 ('private.inventory_session_status(uuid, uuid, text)'),
 ('private.is_active_shop_member(uuid)'),
 ('private.is_active_shop_owner(uuid)'),
 ('private.operation_dependency_cycle(uuid, uuid)'),
 ('private.operation_result_json(uuid, uuid, boolean)'),
 ('private.read_bank_deposit_view()'),
 ('private.read_cash_count_view()'),
 ('private.read_cash_movement_view()'),
 ('private.read_cash_opening_float_view()'),
 ('private.read_cash_policy_view()'),
 ('private.read_cash_position_view(uuid)'),
 ('private.read_cash_session_reconciliation_view(uuid)'),
 ('private.read_expense_view()'),
 ('private.read_sale_payment_view()'),
 ('private.read_sale_tender_view()'),
 ('private.reject_cash_configuration_mutation()'),
 ('private.reject_cash_fact_mutation()'),
 ('private.reject_cash_truncate()'),
 ('private.reject_catalogue_truncate()'),
 ('private.reject_inventory_truncate()'),
 ('private.reject_operation_truncate()'),
 ('private.reject_sales_truncate()'),
 ('private.reject_session_truncate()'),
 ('private.require_cash_owner(uuid)'),
 ('private.require_catalogue_owner(uuid)'),
 ('private.require_existing_product_owner(uuid)'),
 ('private.sale_result(uuid, uuid, text, text, jsonb)'),
 ('private.shop_session_close_blockers(uuid)'),
 ('private.transition_session_for_actor(uuid, shop_session_state, shop_session_state)'),
 ('private.transition_shop_session(uuid, uuid, shop_session_state, shop_session_state, uuid, shop_role)'),
 ('public.activate_shop_session(uuid)'),
 ('public.bank_deposit_record(jsonb)'),
 ('public.begin_shop_closing(uuid)'),
 ('public.cash_count(jsonb)'),
 ('public.close_shop_session(uuid)'),
 ('public.create_product(uuid, uuid, text, product_kind, text, pricing_mode, uuid, bigint)'),
 ('public.create_sale(jsonb)'),
 ('public.create_supplier(uuid, uuid, text)'),
 ('public.expense_record(jsonb)'),
 ('public.inventory_convert(jsonb)'),
 ('public.inventory_opening_balance(jsonb)'),
 ('public.inventory_write_off(jsonb)'),
 ('public.open_shop_session(uuid, uuid)'),
 ('public.purchase_receive(jsonb)'),
 ('public.purchase_record(jsonb)'),
 ('public.purchase_record_emergency(jsonb)'),
 ('public.record_opening_cash_float(uuid, uuid, uuid, text)'),
 ('public.rename_product(uuid, text)'),
 ('public.rename_supplier(uuid, text)'),
 ('public.resume_shop_trading(uuid)'),
 ('public.set_cash_policy(uuid, uuid, text, smallint[])'),
 ('public.set_product_active(uuid, boolean)'),
 ('public.set_product_price(uuid, uuid, bigint)'),
 ('public.set_supplier_active(uuid, boolean)')
), sprint9(oid) as (select unnest(array[
 'private.check_credit_allocation_commit()'::regprocedure,
 'private.credit_delinquency_state(uuid,uuid,date)'::regprocedure,
 'private.credit_delinquency_state_now(uuid,uuid)'::regprocedure,
 'private.credit_position_current(uuid,uuid)'::regprocedure,
 'private.customer_credit_state(uuid,uuid,date)'::regprocedure,
 'private.customer_credit_state_now(uuid,uuid)'::regprocedure,
 'private.customer_key(text)'::regprocedure,
 'private.effective_credit_limit(uuid,uuid)'::regprocedure,
 'private.guard_credit_fact_insert()'::regprocedure,
 'private.guard_repayment_fact()'::regprocedure,
 'private.guard_customer_insert()'::regprocedure,
 'private.guard_customer_profile_insert()'::regprocedure,
 'private.guard_identity_insert()'::regprocedure,
 'private.guard_legacy_after_repayment()'::regprocedure,
 'private.assert_repayment_operation(uuid,uuid)'::regprocedure,
 'private.check_repayment_operation_commit()'::regprocedure,
 'private.reject_repayment_truncate()'::regprocedure,
 'private.identity_blind(uuid,text,smallint)'::regprocedure,
 'private.identity_decrypt(uuid,uuid,bytea,smallint)'::regprocedure,
 'private.identity_encrypt(uuid,uuid,text,smallint)'::regprocedure,
 'private.locked_customer_credit_position(uuid,uuid)'::regprocedure,
 'private.read_credit_obligations(uuid)'::regprocedure,
 'private.read_credit_repayments(uuid)'::regprocedure,
 'private.read_customer_credit_position(uuid)'::regprocedure,
 'private.read_customer_directory(uuid)'::regprocedure,
 'private.read_customer_identity_reveal_audit(uuid)'::regprocedure,
 'private.reject_customer_mutation()'::regprocedure,
 'private.reject_customer_truncate()'::regprocedure,
 'private.seed_default_credit_policy()'::regprocedure,
 'public.create_sale(jsonb)'::regprocedure,
 'public.get_credit_repayment_detail(uuid,uuid)'::regprocedure,
 'public.get_customer_credit_position(uuid,uuid)'::regprocedure,
 'public.list_customer_credit_obligations(uuid,uuid,text,integer,text)'::regprocedure,
 'public.list_customer_credit_repayments(uuid,uuid,integer,text)'::regprocedure,
 'public.record_credit_repayment(jsonb)'::regprocedure,
 'public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)'::regprocedure,
 'public.register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.reveal_customer_id_number(uuid,uuid,text)'::regprocedure,
 'public.revise_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.set_credit_policy(uuid,uuid,text)'::regprocedure,
 'public.set_customer_credit_limit(uuid,uuid,uuid,text)'::regprocedure
]::oid[])), sprint10_1(oid) as (select unnest(array[
 -- Sprint 10.1 adds exactly one definer: the authenticated device enrollment RPC.
 -- Its ACL is pinned in 140_offline_ingestion.test.sql.
 'public.register_device_actor(uuid,uuid)'::regprocedure
]::oid[])), sprint10_4(oid) as (select unnest(array[
 -- Sprint 10.4 adds one shop-authorized statement-snapshot pull RPC.
 'public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[])'::regprocedure
]::oid[])), sprint10_5(oid) as (select unnest(array[
 -- Sprint 10.5 adds one authenticated Owner authorization-only local recovery RPC.
 'public.authorize_revoked_local_recovery(uuid,uuid,uuid,uuid)'::regprocedure
]::oid[])), expected(signature) as (
 select signature from baseline
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint9 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint10_1 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint10_4 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint10_5 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
), actual(signature) as (
 select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where p.prosecdef and n.nspname in ('public','private')
  and p.oid is distinct from to_regprocedure('public.submit_system_probe(jsonb)')
)
select ok(not exists(select signature from expected except select signature from actual)
 and not exists(select signature from actual except select signature from expected),
 'all public/private SECURITY DEFINER signatures equal frozen Sprint 8 baseline UNION explicit Sprint 9, Sprint 10.1, Sprint 10.4, and Sprint 10.5 manifests');

with expected(oid,authenticated_exec) as (select x.oid,
 n.nspname='public' or (n.nspname='private' and p.proname like 'read_%')
 from unnest(array[
 'private.check_credit_allocation_commit()'::regprocedure,
 'private.credit_delinquency_state(uuid,uuid,date)'::regprocedure,
 'private.credit_delinquency_state_now(uuid,uuid)'::regprocedure,
 'private.credit_position_current(uuid,uuid)'::regprocedure,
 'private.customer_credit_state(uuid,uuid,date)'::regprocedure,
 'private.customer_credit_state_now(uuid,uuid)'::regprocedure,
 'private.customer_key(text)'::regprocedure,
 'private.effective_credit_limit(uuid,uuid)'::regprocedure,
 'private.guard_credit_fact_insert()'::regprocedure,
 'private.guard_repayment_fact()'::regprocedure,
 'private.guard_customer_insert()'::regprocedure,
 'private.guard_customer_profile_insert()'::regprocedure,
 'private.guard_identity_insert()'::regprocedure,
 'private.identity_blind(uuid,text,smallint)'::regprocedure,
 'private.identity_decrypt(uuid,uuid,bytea,smallint)'::regprocedure,
 'private.identity_encrypt(uuid,uuid,text,smallint)'::regprocedure,
 'private.locked_customer_credit_position(uuid,uuid)'::regprocedure,
 'private.read_credit_obligations(uuid)'::regprocedure,
 'private.read_credit_repayments(uuid)'::regprocedure,
 'private.read_customer_credit_position(uuid)'::regprocedure,
 'private.read_customer_directory(uuid)'::regprocedure,
 'private.read_customer_identity_reveal_audit(uuid)'::regprocedure,
 'private.reject_customer_mutation()'::regprocedure,
 'private.reject_customer_truncate()'::regprocedure,
 'private.reject_repayment_truncate()'::regprocedure,
 'private.seed_default_credit_policy()'::regprocedure,
 'private.guard_legacy_after_repayment()'::regprocedure,
 'private.assert_repayment_operation(uuid,uuid)'::regprocedure,
 'private.check_repayment_operation_commit()'::regprocedure,
 'public.create_sale(jsonb)'::regprocedure,
 'public.get_credit_repayment_detail(uuid,uuid)'::regprocedure,
 'public.get_customer_credit_position(uuid,uuid)'::regprocedure,
 'public.list_customer_credit_obligations(uuid,uuid,text,integer,text)'::regprocedure,
 'public.list_customer_credit_repayments(uuid,uuid,integer,text)'::regprocedure,
 'public.record_credit_repayment(jsonb)'::regprocedure,
 'public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)'::regprocedure,
 'public.register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.reveal_customer_id_number(uuid,uuid,text)'::regprocedure,
 'public.revise_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.set_credit_policy(uuid,uuid,text)'::regprocedure,
 'public.set_customer_credit_limit(uuid,uuid,uuid,text)'::regprocedure,
 'public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[])'::regprocedure
 ,'public.authorize_revoked_local_recovery(uuid,uuid,uuid,uuid)'::regprocedure
 ]::oid[]) x(oid) join pg_proc p on p.oid=x.oid join pg_namespace n on n.oid=p.pronamespace)
select ok(not exists(select 1 from expected e join pg_proc p on p.oid=e.oid
 where not p.prosecdef or not (p.proconfig @> array['search_path=""'])
  or has_function_privilege('anon',p.oid,'EXECUTE')
  or has_function_privilege('service_role',p.oid,'EXECUTE')
  or has_function_privilege('authenticated',p.oid,'EXECUTE')<>e.authenticated_exec
  or exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')),
 'explicit SECURITY DEFINER manifest pins search_path, PUBLIC, anon, authenticated and service_role ACLs');

select * from finish();
rollback;
