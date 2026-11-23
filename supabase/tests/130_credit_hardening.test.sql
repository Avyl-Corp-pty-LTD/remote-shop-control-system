begin;
select plan(32);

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
  'check_credit_settlement_conservation',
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

select ok((select p.prosrc like '%private.customer_credit_state(shop,customer_id,private.johannesburg_date(operation_instant))%' and p.prosrc like '%issue_date:=private.johannesburg_date(operation_instant)%' and (length(p.prosrc)-length(replace(p.prosrc,'operation_instant:=clock_timestamp()',''))) / length('operation_instant:=clock_timestamp()')=1 and position('johannesburg_date(clock_timestamp())' in lower(p.prosrc))=0 from pg_proc p where p.oid='public.create_sale(jsonb)'::regprocedure),'credit sale eligibility and obligation issuance share one captured instant');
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

select ok((select p.prosecdef and p.proconfig @> array['search_path=""']
  and has_function_privilege('authenticated',p.oid,'EXECUTE')
  and not has_function_privilege('anon',p.oid,'EXECUTE')
  and not has_function_privilege('service_role',p.oid,'EXECUTE')
  and not exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where a.grantee=0 and a.privilege_type='EXECUTE')
  from pg_proc p where p.oid='public.owner_report_profitability_v1(uuid,text,date)'::regprocedure),
  'Owner profitability reader is pinned, authenticated only, and has no PUBLIC execution');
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

select ok(not exists (
 select 1 from unnest(array['anon','authenticated','service_role']) r(role_name)
 where has_table_privilege(role_name,'private.credit_consumer_test_registry','SELECT')
    or has_table_privilege(role_name,'private.credit_consumer_test_registry','INSERT')
    or has_table_privilege(role_name,'private.credit_consumer_test_registry','UPDATE')
    or has_table_privilege(role_name,'private.credit_consumer_test_registry','DELETE')
    or has_table_privilege(role_name,'private.credit_consumer_test_registry','TRUNCATE')
) and not exists(select 1 from private.credit_consumer_test_registry),
'local consumer registry is empty after reset and inaccessible to API roles');

-- Explicit Sprint 9 SECURITY DEFINER manifest. The discovered set is compared
-- with this allowlist so a newly added customer/credit definer cannot pass by
-- merely inheriting the broad hardening predicate above.
with expected(oid) as (select unnest(array[
 'private.check_credit_settlement_conservation()'::regprocedure,
 'private.scan_unclassified_credit_balance()'::regprocedure,
 'private.credit_catalog_consumer_signatures()'::regprocedure,
 'private.credit_catalog_consumer_discovery()'::regprocedure,
 'private.credit_obligation_ledger(uuid,uuid)'::regprocedure,
 'private.checked_credit_obligation_ledger(uuid,uuid)'::regprocedure,
 'private.assert_credit_ledger_row(boolean)'::regprocedure,
 'private.assert_customer_credit_ledger(uuid,uuid)'::regprocedure,
 'private.credit_decrement_events(uuid,uuid)'::regprocedure,
 'private.guard_credit_obligation_reduction()'::regprocedure,
 'private.reject_credit_reduction_truncate()'::regprocedure,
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
 'private.guard_customer_credit_access_decision()'::regprocedure,
 'private.seed_customer_credit_access_denied()'::regprocedure,
 'private.register_customer_core(uuid,uuid,text,text,text,text,boolean,uuid)'::regprocedure,
 'public.create_sale(jsonb)'::regprocedure,
 'public.worker_register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.get_credit_repayment_detail(uuid,uuid)'::regprocedure,
 'public.owner_customer_management(uuid)'::regprocedure,
 'public.owner_register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.set_customer_credit_access(uuid,uuid,uuid,boolean,text,integer)'::regprocedure,
 'public.get_customer_credit_position(uuid,uuid)'::regprocedure,
 'public.list_customer_credit_obligations(uuid,uuid,text,integer,text)'::regprocedure,
 'public.list_customer_credit_repayments(uuid,uuid,integer,text)'::regprocedure,
 'public.record_credit_repayment(jsonb)'::regprocedure,
 'public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)'::regprocedure,
 'public.resolve_credit_sale(uuid,uuid)'::regprocedure,
 'public.register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.reveal_customer_id_number(uuid,uuid,text)'::regprocedure,
 'public.revise_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.set_credit_policy(uuid,uuid,text)'::regprocedure,
 'public.set_customer_credit_limit(uuid,uuid,uuid,text)'::regprocedure,
 'public.reserve_credit_sale_operation(uuid,uuid,text,integer)'::regprocedure,
 'public.search_worker_credit_customers(uuid,text)'::regprocedure,
 'private.owner_recent_credit_sales(uuid)'::regprocedure
 ,'public.owner_credit_summary(uuid)'::regprocedure
 ,'public.owner_report_credit_v1(uuid,text,date)'::regprocedure
	 ,'public.owner_credit_customers_page_v1(uuid,integer,text)'::regprocedure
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
-- The complete application-schema set must be this baseline UNION Sprint 9,
-- Sprint 10 authority RPCs, the Sprint 11 Worker recovery/search RPCs, and the Sprint 11.3 expense reader.
with baseline(signature) as (values
 ('private.assert_cash_operation(uuid, uuid)'),
 ('private.assert_inventory_source(uuid, uuid)'),
 ('private.assert_opening_earliest(uuid, uuid)'),
 ('private.assert_operation_commit(uuid, uuid)'),
 ('private.assert_operation_sale_commit(uuid, uuid)'),
 ('private.assert_product_pricing(uuid)'),
 ('private.assert_count_adjustment_link(uuid, uuid)'),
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
 ('private.check_count_adjustment_link()'),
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
 ('private.guard_shop_session_order()'),
 ('private.guard_closing_attempt_context()'),
 ('private.advance_session_visibility_generation()'),
 ('private.create_shop_session_counter()'),
 ('private.stock_count_blind_window(uuid)'),
 ('private.stock_count_is_blind(uuid)'),
 ('private.list_stock_products_unmasked(uuid)'),
 ('private.list_receiving_lines_unmasked(uuid)'),
 ('private.worker_sync_snapshot_unmasked(uuid, uuid[], uuid[], uuid[])'),
 ('private.guard_stock_count_evidence()'),
 ('private.reject_stock_count_truncate()'),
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
 ('public.begin_shop_closing_v2(uuid, integer)'),
 ('public.list_count_scope(uuid, uuid)'),
 ('public.worker_sync_snapshot_v3(uuid, uuid[], uuid[], uuid[])'),
 ('public.cash_count(jsonb)'),
 ('public.close_shop_session(uuid)'),
 ('public.create_product(uuid, uuid, text, product_kind, text, pricing_mode, uuid, bigint)'),
 ('public.create_sale(jsonb)'),
 ('public.create_supplier(uuid, uuid, text)'),
 ('public.expense_record(jsonb)'),
 ('public.inventory_convert(jsonb)'),
 ('public.inventory_opening_balance(jsonb)'),
 ('public.inventory_stock_receive(jsonb)'),
 ('public.inventory_write_off(jsonb)'),
 ('public.open_shop_session(uuid, uuid)'),
 ('public.purchase_receive(jsonb)'),
 ('public.purchase_record(jsonb)'),
 ('public.purchase_record_emergency(jsonb)'),
 ('public.record_opening_cash_float(uuid, uuid, uuid, text)'),
 ('public.rename_product(uuid, text)'),
 ('public.rename_supplier(uuid, text)'),
 ('public.resume_shop_trading(uuid, integer)'),
 ('public.owner_closing_context(uuid, uuid)'),
 ('public.owner_cash_variance_subject(uuid, uuid)'),
 ('public.set_cash_policy(uuid, uuid, text, smallint[])'),
 ('public.set_product_active(uuid, boolean)'),
 ('public.set_product_price(uuid, uuid, bigint)'),
 ('public.set_supplier_active(uuid, boolean)')
), sprint9(oid) as (select unnest(array[
 'private.check_credit_settlement_conservation()'::regprocedure,
 'private.scan_unclassified_credit_balance()'::regprocedure,
 'private.credit_catalog_consumer_signatures()'::regprocedure,
 'private.credit_catalog_consumer_discovery()'::regprocedure,
 'private.credit_obligation_ledger(uuid,uuid)'::regprocedure,
 'private.checked_credit_obligation_ledger(uuid,uuid)'::regprocedure,
 'private.assert_credit_ledger_row(boolean)'::regprocedure,
 'private.assert_customer_credit_ledger(uuid,uuid)'::regprocedure,
 'private.credit_decrement_events(uuid,uuid)'::regprocedure,
 'private.guard_credit_obligation_reduction()'::regprocedure,
 'private.reject_credit_reduction_truncate()'::regprocedure,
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
]::oid[])), sprint11(oid) as (select unnest(array[
 'public.reserve_credit_sale_operation(uuid,uuid,text,integer)'::regprocedure,
 'public.resolve_credit_sale(uuid,uuid)'::regprocedure,
 'public.search_worker_credit_customers(uuid,text)'::regprocedure
]::oid[])), sprint11_3(oid) as (select unnest(array[
 -- Sprint 11.3: expense origin-membership derivation and the Owner attention reader.
 'private.operation_origin_membership(uuid,uuid,timestamptz)'::regprocedure,
 'private.owner_expense_attention_rows(uuid)'::regprocedure,
 'public.list_owner_expense_attention(uuid,integer,timestamptz,uuid)'::regprocedure
]::oid[])), sprint11_4(oid) as (select unnest(array[
 -- Sprint 11.4: canonical opening-only initialization predicate (uninitialized physical products).
 'private.physical_products_uninitialized(uuid,uuid[])'::regprocedure,
 'private.purchase_record_emergency_v1(jsonb)'::regprocedure,
 'private.purchase_record_emergency_v2(jsonb)'::regprocedure,
 'private.emergency_membership_refusal(jsonb,text)'::regprocedure,
 -- Sprint 11.4 Migration C: threshold command/guard, stock/receiving/attention readers, v2 snapshot.
 'private.guard_threshold_history()'::regprocedure,
 'private.require_stock_reader(uuid)'::regprocedure,
 'private.guard_excess_attention()'::regprocedure,
 'public.set_product_low_stock_threshold(uuid,uuid,text)'::regprocedure,
 'public.list_stock_products(uuid)'::regprocedure,
 'public.list_receiving_lines(uuid)'::regprocedure,
 'public.list_excess_delivery_attention(uuid,integer,jsonb)'::regprocedure,
 'public.list_emergency_cost_attention(uuid)'::regprocedure,
 'public.worker_sync_snapshot_v2(uuid,uuid[],uuid[],uuid[])'::regprocedure
 , 'private.stock_count_blind_window(uuid)'::regprocedure
 , 'private.stock_count_is_blind(uuid)'::regprocedure
 , 'private.list_stock_products_unmasked(uuid)'::regprocedure
 , 'private.list_receiving_lines_unmasked(uuid)'::regprocedure
 , 'private.worker_sync_snapshot_unmasked(uuid,uuid[],uuid[],uuid[])'::regprocedure
 , 'public.list_count_scope(uuid,uuid)'::regprocedure
 , 'public.worker_sync_snapshot_v3(uuid,uuid[],uuid[],uuid[])'::regprocedure
 , 'public.stock_count_submit(jsonb)'::regprocedure
 , 'private.assert_stock_count_scope_total(uuid,uuid)'::regprocedure
 , 'private.check_stock_count_scope_total()'::regprocedure
 , 'private.capture_stock_count_unresolved_ops()'::regprocedure
 , 'private.append_shop_session_visibility_signal()'::regprocedure
 , 'private.guard_shop_session_visibility_signal()'::regprocedure
 , 'public.stock_reconciliation_decide(jsonb)'::regprocedure
 , 'public.get_stock_count_result(uuid,uuid)'::regprocedure
 , 'public.get_stock_count_submit_status(uuid,uuid)'::regprocedure
 , 'public.activate_stock_count_regime(uuid,uuid)'::regprocedure
 , 'public.list_stock_reconciliation(uuid)'::regprocedure
 , 'public.get_stock_reconciliation_status(uuid,uuid)'::regprocedure
]::oid[])), sprint11_5(oid) as (select unnest(array[
 -- Sprint 11.5: activation choke/preflight, cash visibility/custody, immutable count and close.
 'private.reject_closing_regime_activation_write()'::regprocedure,
 'private.reject_closing_regime_mutation()'::regprocedure,
 'public.activate_stock_count_regime(uuid,uuid)'::regprocedure,
 'private.attempt_stock_exempt(uuid,uuid,integer)'::regprocedure,
 'private.attempt_regime_grandfathered(uuid,uuid,integer)'::regprocedure,
 'private.closing_attempt_status(uuid,uuid,integer)'::regprocedure,
 'private.close_derived_prerequisites(uuid,uuid,integer)'::regprocedure,
 'private.cash_session_basis(uuid,uuid)'::regprocedure,
 'private.shop_session_close_blockers(uuid)'::regprocedure,
 'private.cash_visibility_state(uuid,uuid)'::regprocedure,
 'private.cash_reader_visible(uuid,uuid)'::regprocedure,
 'private.read_cash_movement_view()'::regprocedure,
 'private.read_cash_count_view()'::regprocedure,
 'private.read_expense_view()'::regprocedure,
 'private.read_bank_deposit_view()'::regprocedure,
 'private.read_sale_tender_view()'::regprocedure,
 'private.read_sale_payment_view()'::regprocedure,
 'private.read_cash_opening_float_view()'::regprocedure,
 'private.read_cash_position_view(uuid)'::regprocedure,
 'private.read_cash_session_reconciliation_view(uuid)'::regprocedure,
 'private.assert_custody_open()'::regprocedure,
 'private.assert_exact_attempt_bindings()'::regprocedure,
 'private.assert_required_check_semantics()'::regprocedure,
 'private.assert_closing_regime_capabilities()'::regprocedure,
 'public.enable_closing_regime_activation(text,uuid)'::regprocedure,
 'public.get_cash_count_context(uuid,uuid)'::regprocedure,
 'public.get_cash_visibility_state(uuid,uuid)'::regprocedure,
 'public.cash_count(jsonb)'::regprocedure,
 'private.cash_count_legacy_execute(jsonb,jsonb,jsonb,public.operations,uuid,uuid,uuid,uuid,uuid,bigint)'::regprocedure,
 'public.get_cash_count_submit_status(uuid,uuid)'::regprocedure,
 'public.get_cash_count_result(uuid,uuid)'::regprocedure,
 'private.assert_close_integrity(uuid,uuid,integer)'::regprocedure,
 'private.check_close_integrity_trigger()'::regprocedure,
 'private.guard_close_evidence()'::regprocedure,
 'public.close_shop_session_v2(uuid,integer,uuid,jsonb)'::regprocedure,
 'public.close_shop_session_with_exception(uuid,integer,uuid,text,text,text[])'::regprocedure,
 'public.get_session_close_result(uuid,uuid)'::regprocedure,
 'public.get_session_close_prerequisites(uuid,uuid)'::regprocedure,
 'public.close_shop_session(uuid)'::regprocedure,
 'private.transition_shop_session(uuid,uuid,shop_session_state,shop_session_state,uuid,shop_role)'::regprocedure,
 'public.get_cash_variance_review_state(uuid,uuid)'::regprocedure,
 'public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)'::regprocedure,
 'public.worker_sync_check_in(uuid,uuid,bigint,uuid,text,integer,text)'::regprocedure,
 'public.owner_session_windows(uuid)'::regprocedure,
 'public.owner_sales_summary(uuid,text)'::regprocedure,
 'public.owner_cash_summary(uuid)'::regprocedure,
 'public.owner_stock_summary(uuid)'::regprocedure,
 'public.owner_credit_summary(uuid)'::regprocedure,
 'public.owner_freshness_summary(uuid)'::regprocedure,
 'public.owner_home_summary(uuid)'::regprocedure,
 'public.owner_attention_page(uuid,integer,jsonb)'::regprocedure,
 'public.owner_activity_page(uuid,integer,jsonb)'::regprocedure
 ,'private.require_owner_dashboard(uuid)'::regprocedure
 ,'private.owner_possible_unsynced(uuid)'::regprocedure
]::oid[])), sprint12_1(oid) as (select unnest(array[
 'private.owner_recent_credit_sales(uuid)'::regprocedure,
 'private.stock_reconciliation_counts(uuid,uuid[])'::regprocedure,
 'private.owner_current_stock_reconciliation(uuid)'::regprocedure,
 'private.owner_operation_effect_risk(uuid,uuid,text)'::regprocedure,
 'private.owner_stock_level_opened_at(uuid,uuid,text,numeric,numeric,timestamp with time zone,timestamp with time zone)'::regprocedure
]::oid[])), sprint13_0a(oid) as (select unnest(array[
 'private.assert_required_check_semantics()'::regprocedure,
 'private.assert_required_check_semantics_sprint12()'::regprocedure,
 'private.assert_closing_regime_capabilities_sprint12()'::regprocedure,
 'private.assign_inventory_movement_ledger_seq()'::regprocedure,
 'private.capture_stock_count_inventory_watermark()'::regprocedure
]::oid[])), sprint13_0b(oid) as (select unnest(array[
 'private.guard_sale_amendment_write()'::regprocedure,
 'private.guard_sale_amendment_child_write()'::regprocedure,
 'private.sale_amendment_revision(uuid,uuid)'::regprocedure,
 'private.effective_sale_tenders(uuid,uuid)'::regprocedure,
 'private.effective_sale_lines(uuid,uuid)'::regprocedure,
 'private.assert_amendment_event(uuid,uuid)'::regprocedure,
 'private.check_amendment_event_commit()'::regprocedure,
 'private.assert_amendment_ledger_semantics()'::regprocedure,
 'private.assert_closing_regime_capabilities_sprint13a()'::regprocedure
]::oid[])), sprint13_0c(oid) as (select unnest(array[
 'private.assert_closing_regime_capabilities()'::regprocedure,
 'private.assert_closing_regime_capabilities_sprint13pre()'::regprocedure,
 'private.assert_closing_regime_capabilities_sprint13b()'::regprocedure,
 'private.sale_correction_cash_custody(uuid,uuid,uuid)'::regprocedure,
 'private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure,
 'private.guard_sale_amendment_overlap_claim()'::regprocedure,
 'private.guard_sale_amendment_effect_movement()'::regprocedure,
 'public.correct_sale(jsonb)'::regprocedure,
 'private.assert_sale_correction_integrity(uuid,uuid)'::regprocedure,
 'private.check_sale_correction_integrity()'::regprocedure,
 'public.sale_effective_line_rows()'::regprocedure,
 'private.read_sale_tender_view()'::regprocedure,
 'private.assert_sprint13c_capabilities()'::regprocedure,
 'private.assert_amendment_event_13c(uuid,uuid)'::regprocedure
 ,'public.owner_sales_summary_sprint12(uuid,text)'::regprocedure
 ,'public.owner_cash_summary_sprint12(uuid)'::regprocedure
]::oid[])), sprint13_1(oid) as (select unnest(array[
 'private.append_evidence_state_transition()'::regprocedure,
 'private.assert_closing_regime_capabilities_sprint13pre_evidence()'::regprocedure,
 'private.assert_evidence_capabilities()'::regprocedure,
 'private.eligible_evidence_for_operation(uuid,uuid,text,integer)'::regprocedure,
 'private.evidence_binding_valid(uuid)'::regprocedure,
 'private.evidence_object_identity_valid(uuid)'::regprocedure,
 'private.evidence_read_allowed(text,text)'::regprocedure,
 'private.evidence_upload_allowed(text,text)'::regprocedure,
 'private.guard_evidence_access_audit_write()'::regprocedure,
 'private.guard_evidence_record_write()'::regprocedure,
 'private.guard_evidence_review_write()'::regprocedure,
 'private.lock_evidence_source(uuid)'::regprocedure,
 'private.reject_evidence_immutable_mutation()'::regprocedure,
 'private.resolve_evidence_subject(text,uuid)'::regprocedure,
 'public.create_evidence_upload_intent(uuid,text,uuid)'::regprocedure,
 'public.evidence_cleanup_candidates(integer)'::regprocedure,
 'public.evidence_finalize_context(uuid,uuid)'::regprocedure,
 'public.evidence_retrieval_handle(uuid)'::regprocedure,
 'public.finalize_evidence(uuid,uuid,uuid,uuid,text,text,text,bigint,text,text,bytea,text)'::regprocedure,
 'public.review_evidence(uuid,text,text)'::regprocedure,
 'public.revoke_evidence(uuid,text)'::regprocedure
]::oid[])), sprint13_2a(oid) as (select unnest(array[
 'private.assert_closing_regime_capabilities_sprint132a_pre()'::regprocedure,
 'private.assert_sprint13_2a_capabilities()'::regprocedure
]::oid[])), sprint13_2b(oid) as (select unnest(array[
 'private.assert_sprint13_2b_capabilities()'::regprocedure,
 'private.assert_refund_consumer_registry()'::regprocedure,
 'private.refund_catalog_consumer_discovery()'::regprocedure,
 'private.assert_refund_plan(uuid,uuid)'::regprocedure,
 'private.assert_sale_refund_integrity(uuid,uuid,text)'::regprocedure,
 'private.check_sale_refund_commit()'::regprocedure,
 'private.guard_refund_financial_child()'::regprocedure,
 'private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure,
 'public.refund_execution_tasks(uuid)'::regprocedure,
 'public.sale_refund_finalize(jsonb)'::regprocedure,
 'private.guard_refund_cash_session_close()'::regprocedure,
 'public.sale_refund_authorize(jsonb)'::regprocedure,
 'private.sale_refund_transition(uuid,uuid,uuid,text,text)'::regprocedure,
 'public.sale_refund_cancel(jsonb)'::regprocedure,
 'private.guard_refund_authorization_state()'::regprocedure,
 'private.guard_refund_plan_child()'::regprocedure,
 'private.guard_refund_attempt_write()'::regprocedure,
 'public.sale_refund_attempt_start(jsonb)'::regprocedure,
 'private.refund_phase_open(uuid,uuid,uuid)'::regprocedure,
 'private.guard_refund_authorization_insert()'::regprocedure,
 'public.sale_refund_attempt_report(jsonb)'::regprocedure,
 'private.guard_cash_refund_movement()'::regprocedure,
 'private.stock_count_line_decision_state(uuid,uuid,uuid)'::regprocedure,
 'private.guard_refund_transition_insert()'::regprocedure,
 'private.guard_refund_phase_write()'::regprocedure,
 'private.guard_refund_attempt_report_write()'::regprocedure,
 'private.reject_refund_phase_truncate()'::regprocedure
]::oid[])), sprint13_3(oid) as (select unnest(array[
 'private.assert_sprint13_3_capabilities()'::regprocedure,
 'private.assert_sprint13_3_1_finite_timeout_contract()'::regprocedure,
 'private.assert_closing_regime_capabilities_pre_sprint133()'::regprocedure,
 'public.resolution_verify(jsonb)'::regprocedure,
 'public.resolution_acknowledge(jsonb)'::regprocedure,
 'public.resolution_withdraw(jsonb)'::regprocedure,
 'public.recovery_claim_submit(jsonb)'::regprocedure,
 'public.owner_resolution_subject(uuid,text,uuid)'::regprocedure,
 'public.owner_local_recovery_claims_page(uuid,integer,jsonb)'::regprocedure,
 'public.worker_resolution_observations(uuid,uuid,uuid[])'::regprocedure
]::oid[])), sprint13_5(oid) as (select unnest(array[
 'public.owner_report_sales_v1(uuid,text,date)'::regprocedure,
 'public.owner_report_cash_v1(uuid,text,date)'::regprocedure,
 'public.owner_report_procurement_v1(uuid,text,date)'::regprocedure,
 'public.owner_report_stock_v1(uuid,text,date)'::regprocedure,
 'public.owner_report_credit_v1(uuid,text,date)'::regprocedure,
 'public.owner_report_refund_settlement_v1(uuid,text,date)'::regprocedure,
 'private.owner_report_period_v1(uuid,text,date)'::regprocedure,
 'public.owner_sale_detail_v1(uuid,uuid)'::regprocedure,
 'public.owner_sale_detail_v2(uuid,uuid)'::regprocedure,
 'public.owner_attention_quality_totals(uuid)'::regprocedure,
 'public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamp with time zone,timestamp with time zone)'::regprocedure,
 'private.owner_activity_event_class_v1(text,text,text,text)'::regprocedure
]::oid[])), sprint14(oid) as (select unnest(array[
 'private.guard_customer_credit_access_decision()'::regprocedure,
 'private.seed_customer_credit_access_denied()'::regprocedure,
 'public.owner_customer_management(uuid)'::regprocedure,
 'public.owner_register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.set_customer_credit_access(uuid,uuid,uuid,boolean,text,integer)'::regprocedure,
 'private.guard_digital_sale_policy_event()'::regprocedure,
 'private.digital_sale_rejection(uuid,uuid,numeric,jsonb)'::regprocedure,
 'public.digital_sale_policy(uuid)'::regprocedure,
 'public.set_digital_sale_policy(uuid,boolean,text,integer)'::regprocedure,
 'public.record_digital_sale(jsonb)'::regprocedure,
 'private.register_customer_core(uuid,uuid,text,text,text,text,boolean,uuid)'::regprocedure,
 'public.worker_register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure
]::oid[])), phase2_s1(oid) as (select unnest(array[
 'private.validate_inventory_cost_entry_provenance()'::regprocedure,
 'private.cost_capture_commit_check()'::regprocedure
]::oid[])), phase2_s1d(oid) as (select unnest(array[
 'public.owner_inventory_valuation_v1(uuid)'::regprocedure
]::oid[])), phase2_s2(oid) as (select unnest(array[
 'public.owner_report_profitability_v1(uuid,text,date)'::regprocedure,
 'private.profitability_period_facts(uuid,text,date)'::regprocedure
]::oid[])), phase2_s1c(oid) as (select unnest(array[
 'public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure,
 'public.inventory_costing_declarations_v1(uuid)'::regprocedure,
 'public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure,
 'public.inventory_costing_status_v1(uuid)'::regprocedure,
 'public.inventory_costing_activate(jsonb)'::regprocedure,
 'private.issue_inventory_costing_shop_authorization(uuid,text,text,text,timestamp with time zone,timestamp with time zone)'::regprocedure
]::oid[])), phase2_s3a(oid) as (select unnest(array[
 'public.owner_expense_register_v1(uuid,date,date,text,text,integer,jsonb)'::regprocedure,
 'public.owner_session_history_v1(uuid,integer,jsonb)'::regprocedure,
 'public.owner_last_verified_cash_v1(uuid)'::regprocedure,
 'public.owner_credit_customers_page_v1(uuid,integer,text)'::regprocedure,
 'public.owner_report_cash_v2(uuid,text,date)'::regprocedure
]::oid[])), phase2_s3b(oid) as (select unnest(array[
 'public.owner_record_operating_expense_v1(jsonb)'::regprocedure
]::oid[])), phase2_s3c(oid) as (select unnest(array[
 'public.owner_record_off_session_expense_v1(jsonb)'::regprocedure,
 'public.owner_report_cash_v3(uuid,text,date)'::regprocedure,
 'public.owner_expense_register_v2(uuid,date,date,text,text,integer,jsonb)'::regprocedure
]::oid[])), phase2_s3d(oid) as (select unnest(array[
 'private.guard_owner_expense_correction_insert()'::regprocedure,
 'public.owner_correct_expense_v1(jsonb)'::regprocedure,
 'public.owner_expense_register_v3(uuid,date,date,text,text,integer,jsonb)'::regprocedure,
 'public.owner_report_cash_v4(uuid,text,date)'::regprocedure
]::oid[])), phase2_s3e(oid) as (select unnest(array[
 'private.assert_custody_open()'::regprocedure,
 'private.cash_deposit_append_event(uuid,uuid,uuid,text,uuid,public.shop_role,bigint,uuid,uuid,text,text,text,text)'::regprocedure,
 'private.cash_deposit_current_state(uuid,uuid)'::regprocedure,
 'private.guard_cash_deposit_event()'::regprocedure,
 'private.guard_cash_deposit_request()'::regprocedure,
 'private.guard_cash_custody_deposit()'::regprocedure,
 'private.assert_cash_deposit_operation(uuid,uuid)'::regprocedure,
 'private.check_cash_deposit_operation()'::regprocedure,
 'public.cash_deposit_command(jsonb)'::regprocedure,
 'public.bank_deposit_record(jsonb)'::regprocedure,
 'public.cash_deposit_custody_v1(uuid)'::regprocedure,
 'public.cash_deposit_eligible_custodians_v1(uuid)'::regprocedure,
 'public.owner_report_cash_v5(uuid,text,date)'::regprocedure,
 'public.owner_cash_summary_v2(uuid)'::regprocedure
]::oid[])), phase2_s3f(oid) as (select unnest(array[
 'public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure
]::oid[])), phase2_s4b(oid) as (select unnest(array[
 'public.owner_financial_performance_v1(uuid,date,date)'::regprocedure,
 'public.owner_financial_performance_v2(uuid,date,date)'::regprocedure,
 'private.fp_covered_sales_v1(uuid,date,date,jsonb)'::regprocedure,
 'public.inventory_cost_resolve(jsonb)'::regprocedure,
 'public.owner_unknown_cost_stock_v1(uuid)'::regprocedure,
 'private.assert_cost_resolution(uuid,uuid)'::regprocedure,
 'private.check_cost_resolution()'::regprocedure
]::oid[])), phase2_s4c(oid) as (select unnest(array[
 'public.owner_financial_position_v1(uuid,date)'::regprocedure
]::oid[])), luna_s5_analytics(oid) as (select unnest(array[
 -- Sprint 5 Owner analytics reader: authenticated-only, search_path pinned, STABLE.
 'public.owner_shop_analytics_v1(uuid,date,date,text)'::regprocedure
]::oid[])), luna_s6_workforce(oid) as (select unnest(array[
 -- Sprint 6 Owner operations workforce reader: authenticated-only, search_path pinned, STABLE.
 'public.owner_operations_workforce_v1(uuid)'::regprocedure
]::oid[])), luna_refund_policy(oid) as (select unnest(array[
 -- Policy-based cash refunds (migrations 20261107140000 through 20261108105000). Every entry is
 -- postgres-owned SECURITY DEFINER with search_path pinned and no PUBLIC, anon or service_role
 -- execute. The four private helpers are not callable by authenticated; the nine public
 -- Owner/Worker RPCs are authenticated-only.
 'public.owner_refund_policy_v1(uuid)'::regprocedure,
 'public.owner_set_refund_policy_v1(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer)'::regprocedure,
 'public.owner_set_refund_policy_v2(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer,boolean)'::regprocedure,
 'public.owner_set_refund_worker_authority_v1(uuid,uuid,text,text,boolean)'::regprocedure,
 'public.owner_refund_approval_queue_v1(uuid)'::regprocedure,
 'public.owner_decide_refund_approval_v1(uuid,uuid,text,text)'::regprocedure,
 'public.worker_refund_policy_v1(uuid)'::regprocedure,
 'public.worker_refund_return_window_v1(uuid,uuid)'::regprocedure,
 'public.worker_closing_status_v1(uuid)'::regprocedure,
 'public.worker_undo_closing_v1(uuid,integer)'::regprocedure,
 'private.closing_undo_refusal(uuid,uuid,integer)'::regprocedure,
 'public.worker_refund_request_status_v1(uuid)'::regprocedure,
 'public.worker_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure,
 'private.check_owner_refund_cash_capacity(uuid,uuid,numeric)'::regprocedure,
 'private.check_owner_refund_policy_and_cash(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)'::regprocedure,
 'private.check_worker_refund_policy(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)'::regprocedure,
 'private.expire_refund_approval_requests(uuid)'::regprocedure
]::oid[])), luna_onboarding(oid) as (select unnest(array[
 -- First-run onboarding, Worker administration, first-Owner registration and shop rename
 -- (migrations 20261112100000, 20261113100000, 20261113120000). Every entry is postgres-owned
 -- SECURITY DEFINER with search_path pinned and no PUBLIC or anon execute. The ten Owner/Worker
 -- RPCs are authenticated-only; the seven Edge Function helpers are service_role-only; the audit
 -- trigger function is not directly callable.
 'public.luna_create_first_owner_shop_v1(text,uuid)'::regprocedure,
 'public.luna_first_owner_setup_state_v1()'::regprocedure,
 'public.luna_owner_cancel_worker_invitation_v1(uuid)'::regprocedure,
 'public.luna_owner_create_worker_invitation_v1(uuid,text)'::regprocedure,
 'public.luna_owner_rename_shop_v1(uuid,text,text)'::regprocedure,
 'public.luna_owner_revoke_worker_v1(uuid,uuid)'::regprocedure,
 'public.luna_owner_setup_readiness_v1(uuid)'::regprocedure,
 'public.luna_owner_worker_directory_v1(uuid)'::regprocedure,
 'public.luna_worker_pending_invitations_v1()'::regprocedure,
 'public.luna_worker_redeem_invitation_v1(uuid)'::regprocedure,
 'public.luna_begin_first_owner_registration_v1(text)'::regprocedure,
 'public.luna_bind_first_owner_auth_user_v1(uuid)'::regprocedure,
 'public.luna_find_auth_user_v1(text)'::regprocedure,
 'public.luna_first_owner_status_v1()'::regprocedure,
 -- Prepares a brand-new shop for blind-count closing; private, callable only by the first-Owner shop creation (migration 20261117110000).
 'private.activate_closing_regime_for_new_shop_v1(uuid,uuid)'::regprocedure,
 -- Legacy cash carry-forward cutover (migration 20261117120000): private recorder, selector and immutability trigger; Owner provenance reader.
 'private.guard_cash_cutover_anchor()'::regprocedure,
 'private.select_legacy_cash_anchor_v1(uuid)'::regprocedure,
 'private.record_cash_cutover_anchor_v1(uuid,uuid)'::regprocedure,
 'public.owner_cash_cutover_provenance_v1(uuid)'::regprocedure,
 -- Deployment readiness (migration 20261117140000): service_role-only reader and its private implementation.
 'private.luna_closing_readiness_v1()'::regprocedure,
 'public.luna_deployment_readiness_v1()'::regprocedure,
 -- Per-shop costing activation hold (migration 20261119100000): maintenance-only placement, release and append-only guard.
 'private.place_inventory_costing_shop_hold(uuid,text,text,text)'::regprocedure,
 'private.release_inventory_costing_shop_hold(uuid,text,text)'::regprocedure,
 'private.guard_inventory_costing_shop_hold()'::regprocedure,
 'public.luna_record_first_owner_attempt_v1(text)'::regprocedure,
 'public.luna_worker_invitation_delivery_context_v1(uuid,uuid)'::regprocedure,
 'public.luna_worker_invitation_delivery_result_v1(uuid,uuid,uuid,text)'::regprocedure,
 'private.reject_luna_access_event_mutation()'::regprocedure,
 -- Worker Past Sales (migration 20261119120000): authenticated-only, read-only shop sales history for an active Worker.
 'public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)'::regprocedure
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
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint11 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint11_3 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint11_4 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint11_5 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint12_1 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint13_0a s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint13_0b s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint13_0c s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint13_1 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint13_2a s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint13_2b s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint13_3 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint13_5 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from sprint14 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s1 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s1c s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s1d s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s2 s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s3a s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s3b s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s3c s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s3d s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s3e s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s3f s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s4b s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from phase2_s4c s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from luna_s5_analytics s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from luna_s6_workforce s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from luna_refund_policy s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
 union select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from luna_onboarding s join pg_proc p on p.oid=s.oid join pg_namespace n on n.oid=p.pronamespace
), actual(signature) as (
 select format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where p.prosecdef and n.nspname in ('public','private')
  and p.oid is distinct from to_regprocedure('public.submit_system_probe(jsonb)')
)
select ok(not exists(select signature from expected except select signature from actual)
 and not exists(select signature from actual except select signature from expected),
 'all public/private SECURITY DEFINER signatures equal frozen baseline UNION explicit Sprint 9 through Sprint 13.5, Sprint 3A through Sprint 4C, Sprint 5, Sprint 6, policy-based refund and LUNA onboarding manifests; missing='||
 coalesce((select string_agg(signature,',') from (select signature from actual except select signature from expected) d),'none')||
 '; stale='||coalesce((select string_agg(signature,',') from (select signature from expected except select signature from actual) d),'none'));

select ok((select count(*)=3 and bool_and(p.proowner='postgres'::regrole::oid and p.prosecdef
    and p.proconfig @> array['search_path=""']::text[]
    and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
  from pg_proc p where p.oid in (
    'public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure,
    'public.owner_financial_performance_v1(uuid,date,date)'::regprocedure,
    'public.owner_financial_position_v1(uuid,date)'::regprocedure)),
  'Sprint 3F/4B/4C financial read RPCs are fixed-search-path postgres-owned SECURITY DEFINER functions with authenticated-only EXECUTE');

select ok((select count(*)=14 and bool_and(p.proowner='postgres'::regrole::oid and p.prosecdef
    and p.proconfig @> array['search_path=""']::text[]
    and case when n.nspname='private'
      then p.proacl='{postgres=X/postgres}'::aclitem[]
      else p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[] end)
  from unnest(array[
    'private.assert_custody_open()'::regprocedure,
    'private.cash_deposit_append_event(uuid,uuid,uuid,text,uuid,public.shop_role,bigint,uuid,uuid,text,text,text,text)'::regprocedure,
    'private.cash_deposit_current_state(uuid,uuid)'::regprocedure,
    'private.guard_cash_deposit_event()'::regprocedure,
    'private.guard_cash_deposit_request()'::regprocedure,
    'private.guard_cash_custody_deposit()'::regprocedure,
    'private.assert_cash_deposit_operation(uuid,uuid)'::regprocedure,
    'private.check_cash_deposit_operation()'::regprocedure,
    'public.cash_deposit_command(jsonb)'::regprocedure,
    'public.bank_deposit_record(jsonb)'::regprocedure,
    'public.cash_deposit_custody_v1(uuid)'::regprocedure,
    'public.cash_deposit_eligible_custodians_v1(uuid)'::regprocedure,
    'public.owner_report_cash_v5(uuid,text,date)'::regprocedure,
    'public.owner_cash_summary_v2(uuid)'::regprocedure
  ]::oid[]) x(oid) join pg_proc p on p.oid=x.oid join pg_namespace n on n.oid=p.pronamespace),
  'Sprint 3E SECURITY DEFINER functions are postgres-owned, search-path pinned and have exact private-only or authenticated-only ACLs');

with expected(oid,authenticated_exec) as (select x.oid,
 (n.nspname='public' and p.proname not in ('owner_sales_summary_sprint12','owner_cash_summary_sprint12'))
 or (n.nspname='private' and p.proname like 'read_%' and p.proname<>'read_customer_directory')
 from unnest(array[
 'private.check_credit_settlement_conservation()'::regprocedure,
 'private.scan_unclassified_credit_balance()'::regprocedure,
 'private.credit_catalog_consumer_signatures()'::regprocedure,
 'private.credit_catalog_consumer_discovery()'::regprocedure,
 'private.credit_obligation_ledger(uuid,uuid)'::regprocedure,
 'private.checked_credit_obligation_ledger(uuid,uuid)'::regprocedure,
 'private.assert_credit_ledger_row(boolean)'::regprocedure,
 'private.assert_customer_credit_ledger(uuid,uuid)'::regprocedure,
 'private.credit_decrement_events(uuid,uuid)'::regprocedure,
 'private.guard_credit_obligation_reduction()'::regprocedure,
 'private.reject_credit_reduction_truncate()'::regprocedure,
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
 'public.stock_count_submit(jsonb)'::regprocedure,
 'public.stock_reconciliation_decide(jsonb)'::regprocedure,
 'public.get_stock_count_result(uuid,uuid)'::regprocedure,
 'public.get_stock_count_submit_status(uuid,uuid)'::regprocedure,
 'public.list_stock_reconciliation(uuid)'::regprocedure,
 'public.get_stock_reconciliation_status(uuid,uuid)'::regprocedure,
 'public.get_customer_credit_position(uuid,uuid)'::regprocedure,
 'public.list_customer_credit_obligations(uuid,uuid,text,integer,text)'::regprocedure,
 'public.list_customer_credit_repayments(uuid,uuid,integer,text)'::regprocedure,
 'public.record_credit_repayment(jsonb)'::regprocedure,
 'public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)'::regprocedure,
 'public.reserve_credit_sale_operation(uuid,uuid,text,integer)'::regprocedure,
 'public.resolve_credit_sale(uuid,uuid)'::regprocedure,
 'public.register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.reveal_customer_id_number(uuid,uuid,text)'::regprocedure,
 'public.revise_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure,
 'public.set_credit_policy(uuid,uuid,text)'::regprocedure,
 'public.set_customer_credit_limit(uuid,uuid,uuid,text)'::regprocedure,
 'public.search_worker_credit_customers(uuid,text)'::regprocedure,
 'public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[])'::regprocedure
 ,'public.authorize_revoked_local_recovery(uuid,uuid,uuid,uuid)'::regprocedure
 ,'public.owner_session_windows(uuid)'::regprocedure
 ,'private.guard_customer_credit_access_decision()'::regprocedure
 ,'private.seed_customer_credit_access_denied()'::regprocedure
 ,'public.owner_customer_management(uuid)'::regprocedure
 ,'public.owner_register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure
 ,'public.set_customer_credit_access(uuid,uuid,uuid,boolean,text,integer)'::regprocedure
 ,'private.guard_digital_sale_policy_event()'::regprocedure
 ,'private.digital_sale_rejection(uuid,uuid,numeric,jsonb)'::regprocedure
 ,'public.digital_sale_policy(uuid)'::regprocedure
 ,'public.set_digital_sale_policy(uuid,boolean,text,integer)'::regprocedure
 ,'public.record_digital_sale(jsonb)'::regprocedure
 ,'private.register_customer_core(uuid,uuid,text,text,text,text,boolean,uuid)'::regprocedure
 ,'public.worker_register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure
 ,'public.owner_sales_summary(uuid,text)'::regprocedure
 ,'public.owner_cash_summary(uuid)'::regprocedure
 ,'public.owner_stock_summary(uuid)'::regprocedure
 ,'public.owner_credit_summary(uuid)'::regprocedure
 ,'public.owner_freshness_summary(uuid)'::regprocedure
 ,'public.owner_home_summary(uuid)'::regprocedure
 ,'public.owner_attention_page(uuid,integer,jsonb)'::regprocedure
 ,'public.owner_activity_page(uuid,integer,jsonb)'::regprocedure
 ,'private.require_owner_dashboard(uuid)'::regprocedure
 ,'private.owner_recent_credit_sales(uuid)'::regprocedure
 ,'private.stock_reconciliation_counts(uuid,uuid[])'::regprocedure
 ,'private.owner_current_stock_reconciliation(uuid)'::regprocedure
 ,'private.owner_operation_effect_risk(uuid,uuid,text)'::regprocedure
 ,'private.owner_stock_level_opened_at(uuid,uuid,text,numeric,numeric,timestamp with time zone,timestamp with time zone)'::regprocedure
 ,'private.guard_sale_amendment_write()'::regprocedure
 ,'private.guard_sale_amendment_child_write()'::regprocedure
 ,'private.sale_amendment_revision(uuid,uuid)'::regprocedure
 ,'private.effective_sale_tenders(uuid,uuid)'::regprocedure
 ,'private.effective_sale_lines(uuid,uuid)'::regprocedure
 ,'private.assert_amendment_event(uuid,uuid)'::regprocedure
 ,'private.check_amendment_event_commit()'::regprocedure
 ,'private.assert_amendment_ledger_semantics()'::regprocedure
 ,'private.assert_closing_regime_capabilities_sprint13a()'::regprocedure
 ,'private.assert_closing_regime_capabilities()'::regprocedure
 ,'private.assert_closing_regime_capabilities_sprint132a_pre()'::regprocedure
 ,'private.assert_sprint13_2a_capabilities()'::regprocedure
 ,'private.assert_closing_regime_capabilities_sprint13pre()'::regprocedure
 ,'private.assert_closing_regime_capabilities_sprint13b()'::regprocedure
 ,'private.sale_correction_cash_custody(uuid,uuid,uuid)'::regprocedure
 ,'private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure
 ,'private.guard_sale_amendment_overlap_claim()'::regprocedure
 ,'private.guard_sale_amendment_effect_movement()'::regprocedure
 ,'public.correct_sale(jsonb)'::regprocedure
 ,'private.assert_sale_correction_integrity(uuid,uuid)'::regprocedure
 ,'private.check_sale_correction_integrity()'::regprocedure
 ,'public.sale_effective_line_rows()'::regprocedure
 ,'private.read_sale_tender_view()'::regprocedure
 ,'private.assert_sprint13c_capabilities()'::regprocedure
 ,'public.owner_sales_summary_sprint12(uuid,text)'::regprocedure
 ,'public.owner_cash_summary_sprint12(uuid)'::regprocedure
 ,'private.validate_inventory_cost_entry_provenance()'::regprocedure
 ,'private.cost_capture_commit_check()'::regprocedure
 ,'public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure
 ,'public.inventory_costing_declarations_v1(uuid)'::regprocedure
 ,'public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure
 ,'public.inventory_costing_status_v1(uuid)'::regprocedure
 ,'public.inventory_costing_activate(jsonb)'::regprocedure
 ,'public.owner_inventory_valuation_v1(uuid)'::regprocedure
 ,'public.owner_report_profitability_v1(uuid,text,date)'::regprocedure
 ,'private.profitability_period_facts(uuid,text,date)'::regprocedure
 ,'private.issue_inventory_costing_shop_authorization(uuid,text,text,text,timestamp with time zone,timestamp with time zone)'::regprocedure
 ,'public.owner_record_operating_expense_v1(jsonb)'::regprocedure
 ]::oid[]) x(oid) join pg_proc p on p.oid=x.oid join pg_namespace n on n.oid=p.pronamespace)
select ok(not exists(select 1 from expected e join pg_proc p on p.oid=e.oid
 where not p.prosecdef or not (p.proconfig @> array['search_path=""'])
  or has_function_privilege('anon',p.oid,'EXECUTE')
  or has_function_privilege('service_role',p.oid,'EXECUTE') <>
    (p.oid=any(array['private.read_sale_tender_view()'::regprocedure,
      'public.sale_effective_line_rows()'::regprocedure,
      'private.assert_closing_regime_capabilities()'::regprocedure]::oid[]))
  or has_function_privilege('authenticated',p.oid,'EXECUTE')<>e.authenticated_exec
  or exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')),
 'explicit SECURITY DEFINER manifest pins search_path, PUBLIC, anon, authenticated and service_role ACLs; violations='||
 coalesce((select string_agg(p.proname||'('||oidvectortypes(p.proargtypes)||')',',') from expected e join pg_proc p on p.oid=e.oid
  where not p.prosecdef or not (p.proconfig @> array['search_path=""'])
   or has_function_privilege('anon',p.oid,'EXECUTE')
   or has_function_privilege('service_role',p.oid,'EXECUTE') <>
      (p.oid=any(array['private.read_sale_tender_view()'::regprocedure,'public.sale_effective_line_rows()'::regprocedure,
        'private.assert_closing_regime_capabilities()'::regprocedure]::oid[]))
   or has_function_privilege('authenticated',p.oid,'EXECUTE')<>e.authenticated_exec
   or exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')),'none'));

select ok((select p.prosecdef
  and p.proconfig @> array['search_path=""']::text[]
  and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
  and not has_function_privilege('public',p.oid,'EXECUTE')
  and not has_function_privilege('anon',p.oid,'EXECUTE')
  and has_function_privilege('authenticated',p.oid,'EXECUTE')
  and not has_function_privilege('service_role',p.oid,'EXECUTE')
 from pg_proc p where p.oid='public.owner_record_operating_expense_v1(jsonb)'::regprocedure),
 'Sprint 3B Owner expense wrapper is SECURITY DEFINER with exact authenticated-only EXECUTE ACL');

with required(signature,volatility) as (values
 ('public.owner_record_off_session_expense_v1(jsonb)','v'),
 ('public.owner_report_cash_v3(uuid,text,date)','s'),
 ('public.owner_expense_register_v2(uuid,date,date,text,text,integer,jsonb)','s')
), actual as (
 select r.signature,r.volatility,p.proowner,p.prosecdef,p.provolatile,p.proconfig,p.proacl,p.oid
 from required r join pg_proc p on p.oid=to_regprocedure(r.signature)
)
select ok((select count(*)=3 from actual)
 and not exists(select 1 from actual a where a.proowner<>'postgres'::regrole::oid
   or not a.prosecdef or a.provolatile<>a.volatility
   or not (a.proconfig @> array['search_path=""']::text[])
   or a.proacl<>'{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
   or has_function_privilege('public',a.oid,'EXECUTE')
   or has_function_privilege('anon',a.oid,'EXECUTE')
   or not has_function_privilege('authenticated',a.oid,'EXECUTE')
   or has_function_privilege('service_role',a.oid,'EXECUTE')),
 'Sprint 3C expense writer, V2 register and cash report are postgres-owned SECURITY DEFINER functions with exact authenticated-only ACLs');

select ok((select prosecdef and proconfig @> array['search_path=""']
  and not has_function_privilege('anon',oid,'EXECUTE')
  and not has_function_privilege('authenticated',oid,'EXECUTE')
  and has_function_privilege('service_role',oid,'EXECUTE')
  from pg_proc where oid='public.activate_stock_count_regime(uuid,uuid)'::regprocedure),
  'stock-count activation is SECURITY DEFINER and service-role-only');

select * from finish();
rollback;
