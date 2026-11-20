begin;
select plan(46);

select has_table('private','credit_obligation_reductions','private reduction foundation exists');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='private.credit_obligation_reductions'::regclass),'reductions force RLS');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) r(role_name)
 cross join unnest(array['select','insert','update','delete','truncate']) p(privilege_name)
 where has_table_privilege(r.role_name,'private.credit_obligation_reductions',p.privilege_name)),'API roles have no reduction table access');
select ok((select bool_and(attnotnull) from pg_attribute where attrelid='private.credit_obligation_reductions'::regclass
 and attname in ('shop_id','customer_id','obligation_id','sale_id','sale_amendment_id','amount_cents','recorded_at')),'all reduction provenance columns are NOT NULL');
select ok(exists(select 1 from pg_constraint c where c.conrelid='private.credit_obligation_reductions'::regclass
 and c.contype='c' and c.convalidated and pg_get_constraintdef(c.oid) like '%amount_cents > 0%'),'reduction amount is structurally positive');
select ok((select count(*) from pg_constraint c where c.conrelid='private.credit_obligation_reductions'::regclass
 and c.contype='f' and c.convalidated and pg_get_constraintdef(c.oid) like '%credit_obligations%')=1
 and (select count(*) from pg_constraint c where c.conrelid='private.credit_obligation_reductions'::regclass
 and c.contype='f' and c.convalidated and pg_get_constraintdef(c.oid) like '%sale_amendments%')=1,'reduction binds obligation and amendment');
select ok(exists(select 1 from pg_trigger where tgrelid='private.credit_obligation_reductions'::regclass
 and tgname='credit_obligation_reductions_guard' and tgenabled='O')
 and exists(select 1 from pg_trigger where tgrelid='private.credit_obligation_reductions'::regclass
 and tgname='credit_obligation_reductions_no_truncate' and tgenabled='O'),'reduction immutability triggers enabled');
select ok((select prosrc like '%private.customer_credit_lock(new.shop_id,new.customer_id)%'
 and position('private.customer_credit_lock' in prosrc)<position('new.recorded_at := clock_timestamp()' in prosrc)
 and prosrc like '%amendment_kind not in (''correction'',''refund'')%'
 from pg_proc where oid='private.guard_credit_obligation_reduction()'::regprocedure),'reduction guard locks before its clock and checks amendment kind');
select ok((select prosrc like '%private.customer_credit_lock(new.shop_id,new.customer_id)%'
 from pg_proc where oid='private.guard_repayment_fact()'::regprocedure),'allocation guard uses the canonical customer lock');
select ok((select provolatile='v' from pg_proc where oid='private.check_credit_settlement_conservation()'::regprocedure)
 and (select count(*) from pg_trigger where tgname='credit_settlement_conservation_guard' and tgdeferrable and tginitdeferred)=3
 and not exists(select 1 from pg_trigger where tgname='credit_allocation_deferred_guard')
 and to_regprocedure('private.check_credit_allocation_commit()') is null,'one volatile deferred settlement checker supersedes allocation-only guard');
select ok((select prosrc like '%left join paid%' and prosrc like '%left join reduced%'
 and prosrc not like '%greatest(%' from pg_proc where oid='private.credit_obligation_ledger(uuid,uuid)'::regprocedure),'ledger independently aggregates and does not clamp');
select ok((select prosrc like '%x.recorded_at,m.event_session_id%' from pg_proc
 where oid='private.credit_decrement_events(uuid,uuid)'::regprocedure),'reduction event uses its own clock and amendment reporting session');
select is((select ordinal_position::integer from information_schema.columns where table_schema='public'
 and table_name='sale_tender_view' and column_name='credit_amount_cents'),11,'credit tender public column position restored');
select ok((select prosrc like '%tender_type=''credit''%' from pg_proc
 where oid='public.owner_sales_summary(uuid,text)'::regprocedure)
 and (select prosrc like '%effective_sale_tenders%' from pg_proc
 where oid='private.owner_recent_credit_sales(uuid)'::regprocedure),'session and sale projections use their distinct sources');
select is((select count(*)::integer from private.scan_unclassified_credit_balance()),0,'M6 source scan has no unclassified balance formulas');

create function private.m6_allocation_mutant() returns numeric language sql as $$
 select o.original_cents::numeric-coalesce(sum(a.amount_cents::numeric),0)
 from public.credit_obligations o left join public.credit_repayment_allocations a
 on a.shop_id=o.shop_id and a.customer_id=o.customer_id and a.obligation_id=o.id group by o.original_cents $$;
create function private.m6_header_mutant() returns numeric language sql as $$
 select coalesce(sum(o.original_cents::numeric),0)-coalesce(sum(r.amount_cents::numeric),0)
 from public.credit_obligations o left join public.credit_repayments r
 on r.shop_id=o.shop_id and r.customer_id=o.customer_id $$;
create function private.m6_joined_mutant() returns numeric language sql as $$
 select o.original_cents::numeric-a.amount_cents::numeric
 from public.credit_obligations o join public.credit_repayment_allocations a
 on a.shop_id=o.shop_id and a.customer_id=o.customer_id and a.obligation_id=o.id limit 1 $$;
create function private.m6_lateral_mutant() returns numeric language sql as $$
 select o.original_cents::numeric-coalesce(a.amount_cents::numeric,0)
 from public.credit_obligations o left join lateral
 (select x.amount_cents from public.credit_repayment_allocations x
  where x.shop_id=o.shop_id and x.customer_id=o.customer_id and x.obligation_id=o.id limit 1) a on true $$;
create function private.m6_split_mutant() returns numeric language plpgsql as $$
declare balance_total numeric; child_amount numeric;
begin
 select o.original_cents::numeric into balance_total from public.credit_obligations o limit 1;
 select coalesce(sum(a.amount_cents::numeric),0) into child_amount
 from public.credit_repayment_allocations a;
 return balance_total-child_amount;
end $$;
create function private.m6_named_mutant() returns numeric language plpgsql as $$
declare total numeric; allocated numeric;
begin
 select coalesce(sum(o.original_cents::numeric),0) into total from public.credit_obligations o;
 select coalesce(sum(a.amount_cents::numeric),0) into allocated from public.credit_repayment_allocations a;
 return total-allocated;
end $$;
create function private.m6_view_only_mutant() returns numeric language sql as $$
 select coalesce(sum(v.original_cents::numeric-v.allocated_cents::numeric),0)
 from public.credit_obligation_view v $$;
create function private.m6_both_mutant() returns numeric language sql as $$
 select o.original_cents::numeric-coalesce(sum(a.amount_cents::numeric),0)-coalesce(sum(x.amount_cents::numeric),0)
 from public.credit_obligations o left join public.credit_repayment_allocations a
 on a.shop_id=o.shop_id and a.obligation_id=o.id left join private.credit_obligation_reductions x
 on x.shop_id=o.shop_id and x.obligation_id=o.id group by o.original_cents $$;
create function private.m6_history_reader() returns numeric language sql as $$
 select coalesce(sum(r.amount_cents::numeric),0) from public.credit_repayments r $$;
create function private.m6_original_sale_history() returns numeric language sql as $$
 select coalesce(sum(o.original_cents::numeric),0) from public.credit_obligations o $$;
select is((select formula_class from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_allocation_mutant%'),'allocation_only','M6 catches allocation reconstruction');
select is((select formula_class from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_header_mutant%'),'repayment_header_only','M6 catches repayment-header-only reconstruction');
select ok(exists(select 1 from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_joined_mutant%'),'M6 catches non-aggregate joined subtraction');
select ok(exists(select 1 from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_lateral_mutant%'),'M6 catches LATERAL non-aggregate reconstruction');
select ok(exists(select 1 from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_split_mutant%'),'M6 catches arithmetic split across PL/pgSQL statements');
select ok(exists(select 1 from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_named_mutant%'),'M6 catches named total-minus-allocated reconstruction');
select ok(exists(select 1 from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_view_only_mutant%'),'M6 catches reconstruction from credit_obligation_view alone');
select is((select formula_class from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_both_mutant%'),'allocation_and_reduction','M6 catches combined-source reconstruction');
select ok(not exists(select 1 from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_history_reader%'),'M6 accepts repayment history aggregation');
select ok(not exists(select 1 from private.scan_unclassified_credit_balance()
 where function_signature like '%m6_original_sale_history%'),'M6 accepts original sale history reads');
select ok(not exists(select 1 from private.scan_unclassified_credit_balance()
 where function_signature='public.record_credit_repayment(jsonb)'),
 'M6 accepts the explicitly approved repayment writer arithmetic exception');
select ok(exists(select 1 from private.credit_catalog_consumer_discovery()
 where consumer_signature='private.credit_position_current(uuid,uuid)' and discovery_kind='canonical_helper_consumer'),
 'catalog discovery identifies a canonical helper consumer');
select ok(exists(select 1 from private.credit_catalog_consumer_discovery()
 where consumer_signature='public.credit_obligation_view' and discovery_kind='view_dependency'),
 'catalog discovery identifies a credit view consumer');
select is((select classification from private.credit_consumer_registry
 where consumer_signature='private.read_credit_repayments(uuid)'),'repayment_history',
 'approved history reader has an explicit registry classification');
select ok((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname in ('public','private') and p.prosrc like '%set_config(''avyl.credit_reduction_write''%')=1
 and (select prosrc like '%set_config(''avyl.credit_reduction_write''%'
   from pg_proc where oid='private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure),
 'only the canonical refund completion writer sets the reduction token');

select ok((select classification from private.credit_consumer_registry where consumer_signature='public.get_credit_repayment_detail(uuid,uuid)')='repayment_history'
 and (select classification from private.credit_consumer_registry where consumer_signature='public.list_customer_credit_repayments(uuid,uuid,integer,text)')='repayment_history'
 and (select classification from private.credit_consumer_registry where consumer_signature='private.read_credit_repayments(uuid)')='repayment_history'
 and (select classification from private.credit_consumer_registry where consumer_signature='public.credit_obligation_view')='ledger_consumer'
 and (select classification from private.credit_consumer_registry where consumer_signature='private.guard_credit_fact_insert()')='trusted_guard'
 and (select classification from private.credit_consumer_registry where consumer_signature='private.assert_cash_operation(uuid,uuid)')='trusted_guard',
 'reported readers, view, and guards have evidence-based classifications');
drop function private.m6_allocation_mutant();
drop function private.m6_both_mutant();
drop function private.m6_header_mutant();
drop function private.m6_joined_mutant();
drop function private.m6_lateral_mutant();
drop function private.m6_split_mutant();
drop function private.m6_named_mutant();
drop function private.m6_view_only_mutant();
drop function private.m6_history_reader();
drop function private.m6_original_sale_history();
select ok(not exists(select 1 from private.credit_catalog_consumer_signatures() c
 left join private.credit_consumer_registry r using(consumer_signature) where r.consumer_signature is null),
 'mechanical catalog scan finds no unclassified direct credit-table consumer');
select is((select array_agg(consumer_signature||'='||classification order by consumer_signature)
 from private.credit_consumer_registry),array[
  'private.assert_cash_operation(uuid,uuid)=trusted_guard',
  'private.assert_customer_credit_ledger(uuid,uuid)=canonical_helper',
  'private.assert_operation_commit(uuid,uuid)=trusted_guard',
  'private.assert_refund_consumer_registry()=trusted_guard',
  'private.assert_refund_plan(uuid,uuid)=canonical_helper',
  'private.assert_repayment_operation(uuid,uuid)=history_integrity',
  'private.assert_sale_refund_integrity(uuid,uuid,text)=trusted_guard',
  'private.assert_sprint13_2b_capabilities()=trusted_guard',
  'private.check_cash_operation_commit()=trusted_guard',
  'private.check_credit_settlement_conservation()=independent_conservation',
  'private.check_operation_commit()=trusted_guard',
  'private.check_repayment_operation_commit()=trusted_guard',
  'private.check_sale_refund_commit()=trusted_guard',
  'private.checked_credit_obligation_ledger(uuid,uuid)=canonical_helper',
  'private.credit_decrement_events(uuid,uuid)=canonical_event',
  'private.credit_delinquency_state_now(uuid,uuid)=ledger_consumer',
  'private.credit_delinquency_state(uuid,uuid,date)=ledger_consumer',
  'private.credit_obligation_ledger(uuid,uuid)=canonical_ledger',
  'private.credit_position_current(uuid,uuid)=ledger_consumer',
  'private.customer_credit_state_now(uuid,uuid)=ledger_consumer',
  'private.customer_credit_state(uuid,uuid,date)=ledger_consumer',
  'private.fp_covered_sales_v1(uuid,date,date,jsonb)=ledger_consumer',
  'private.guard_credit_fact_insert()=trusted_guard',
  'private.guard_credit_obligation_reduction()=trusted_guard',
  'private.guard_legacy_after_repayment()=history_integrity',
  'private.guard_repayment_fact()=trusted_guard',
  'private.locked_customer_credit_position(uuid,uuid)=ledger_consumer',
  'private.owner_recent_credit_sales(uuid)=effective_sale',
  'private.profitability_period_facts(uuid,text,date)=ledger_consumer',
  'private.read_credit_obligations(uuid)=ledger_consumer',
  'private.read_credit_repayments(uuid)=repayment_history',
  'private.read_customer_credit_position(uuid)=ledger_consumer',
  'private.read_sale_tender_view()=effective_sale',
  'private.refund_catalog_consumer_discovery()=canonical_helper',
  'private.sale_refund_complete(uuid,uuid,uuid,text)=trusted_guard',
  'public.create_sale(jsonb)=ledger_consumer',
  'public.credit_obligation_view=ledger_consumer',
  'public.credit_repayment_view=repayment_history',
  'public.customer_credit_position_view=ledger_consumer',
  'public.get_credit_repayment_detail(uuid,uuid)=repayment_history',
  'public.get_customer_credit_position(uuid,uuid)=ledger_consumer',
  'public.list_customer_credit_obligations(uuid,uuid,text,integer,text)=ledger_consumer',
  'public.list_customer_credit_repayments(uuid,uuid,integer,text)=repayment_history',
  'public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamp with time zone,timestamp with time zone)=session_activity',
  'public.owner_activity_page(uuid,integer,jsonb)=session_activity',
  'public.owner_attention_page(uuid,integer,jsonb)=ledger_consumer',
  'public.owner_attention_quality_totals(uuid)=session_activity',
  'public.owner_credit_customers_page_v1(uuid,integer,text)=ledger_consumer',
  'public.owner_credit_summary(uuid)=ledger_consumer',
  'public.owner_customer_management(uuid)=ledger_consumer',
  'public.owner_financial_performance_v1(uuid,date,date)=ledger_consumer',
  'public.owner_financial_performance_v2(uuid,date,date)=ledger_consumer',
  'public.owner_financial_position_v1(uuid,date)=approved_direct_source_exception',
  'public.owner_home_summary(uuid)=ledger_consumer',
  'public.owner_report_credit_v1(uuid,text,date)=independent_conservation',
  'public.owner_report_profitability_v1(uuid,text,date)=ledger_consumer',
  'public.owner_report_refund_settlement_v1(uuid,text,date)=ledger_consumer',
  'public.owner_report_sales_v1(uuid,text,date)=ledger_consumer',
  'public.owner_sale_detail_v2(uuid,uuid)=ledger_consumer',
  'public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)=approved_direct_source_exception',
  'public.owner_sales_summary(uuid,text)=session_activity',
  'public.owner_shop_analytics_v1(uuid,date,date,text)=approved_direct_source_exception',
  'public.record_credit_repayment(jsonb)=approved_direct_source_exception',
  'public.record_digital_sale(jsonb)=ledger_consumer',
  'public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)=history_integrity',
  'public.reserve_credit_sale_operation(uuid,uuid,text,integer)=history_integrity',
  'public.resolve_credit_sale(uuid,uuid)=history_integrity',
  'public.sale_refund_authorize(jsonb)=approved_direct_source_exception',
  'public.sale_refund_finalize(jsonb)=ledger_consumer',
  'public.worker_sale_refund_preview_v1(uuid,uuid,jsonb)=approved_direct_source_exception'
 ]::text[],
 'the exact 70-entry credit consumer registry, including Sprint 3A and Sprint 2 readers and the 3D, 4B, 4C, 3F, Sprint 5 and worker refund-preview consumers, matches the approved set');
delete from private.credit_consumer_registry where consumer_signature='public.get_credit_repayment_detail(uuid,uuid)';
select is((select count(*)::integer from private.credit_catalog_consumer_signatures() c
 left join private.credit_consumer_registry r using(consumer_signature)
 where c.consumer_signature='public.get_credit_repayment_detail(uuid,uuid)' and r.consumer_signature is null),1,
 'catalog coverage exposes a missing registered reader');
insert into private.credit_consumer_registry values('public.get_credit_repayment_detail(uuid,uuid)','repayment_history');
update private.credit_consumer_registry set classification='history_integrity'
 where consumer_signature='private.credit_obligation_ledger(uuid,uuid)';
select is((select count(*)::integer from private.credit_consumer_registry),70,
 'registry mutation preserves the expanded catalog set size');
select throws_ok($$select private.assert_sprint13_2a_capabilities()$$,'P0001',
 'sprint13_2a_capabilities_incomplete','capability assertion rejects a required consumer misclassification');
update private.credit_consumer_registry set classification='canonical_ledger'
 where consumer_signature='private.credit_obligation_ledger(uuid,uuid)';
delete from private.credit_consumer_registry where consumer_signature='public.get_credit_repayment_detail(uuid,uuid)';
insert into private.credit_consumer_registry values('private.scan_unclassified_credit_balance()','repayment_history');
select throws_ok($$select private.assert_sprint13_2a_capabilities()$$,'P0001',
 'sprint13_2a_capabilities_incomplete','same-count missing and unexpected registry identities fail');
delete from private.credit_consumer_registry where consumer_signature='private.scan_unclassified_credit_balance()';
insert into private.credit_consumer_registry values('public.get_credit_repayment_detail(uuid,uuid)','repayment_history');
create function private.m6_new_catalog_consumer() returns numeric language sql as $$
 select coalesce(sum(o.original_cents::numeric-r.amount_cents::numeric),0)
 from public.credit_obligations o join public.credit_repayments r
 on r.shop_id=o.shop_id and r.customer_id=o.customer_id $$;
select is((select count(*)::integer from private.credit_catalog_consumer_signatures() c
 left join private.credit_consumer_registry r using(consumer_signature)
 where c.consumer_signature='private.m6_new_catalog_consumer()' and r.consumer_signature is null),1,
 'newly introduced catalog consumer is mechanically found without classification');
select throws_ok($$select private.assert_sprint13_2a_capabilities()$$,'P0001',
 'sprint13_2a_capabilities_incomplete','new catalog consumer without a classification fails coverage');
drop function private.m6_new_catalog_consumer();
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,
 'restored exact registry passes the capability assertion');
create function private.m6_new_helper_consumer() returns numeric language sql as $$
 select coalesce(sum(l.remaining_cents),0) from private.checked_credit_obligation_ledger(null,null) l $$;
select ok(exists(select 1 from private.credit_catalog_consumer_signatures() c
 where c.consumer_signature='private.m6_new_helper_consumer()'),
 'helper-only consumer is discovered without a raw table reference');
select throws_ok($$select private.assert_sprint13_2a_capabilities()$$,'P0001',
 'sprint13_2a_capabilities_incomplete','unregistered helper-only consumer fails capability enforcement');
drop function private.m6_new_helper_consumer();
create view private.m6_new_view_consumer as select * from public.credit_obligation_view;
select ok(exists(select 1 from private.credit_catalog_consumer_signatures() c
 where c.consumer_signature='private.m6_new_view_consumer'),
 'view-only consumer of the canonical view is discovered');
select throws_ok($$select private.assert_sprint13_2a_capabilities()$$,'P0001',
 'sprint13_2a_capabilities_incomplete','unregistered view-only consumer fails capability enforcement');
drop view private.m6_new_view_consumer;
create function private.m6_overloaded_consumer(uuid) returns numeric language sql as $$
 select coalesce(sum(l.remaining_cents),0) from private.checked_credit_obligation_ledger($1,null) l $$;
create function private.m6_overloaded_consumer(text) returns numeric language sql as $$ select 0::numeric $$;
select ok(exists(select 1 from private.credit_catalog_consumer_signatures() c
 where c.consumer_signature='private.m6_overloaded_consumer(uuid)'),
 'overloaded helper consumer is discovered by exact signature');
drop function private.m6_overloaded_consumer(uuid);
drop function private.m6_overloaded_consumer(text);
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,
 'canonical registry and catalog checks pass after fixture rollback');

select * from finish();
rollback;
