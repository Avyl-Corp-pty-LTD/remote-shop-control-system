begin;
select no_plan();

select ok((select count(*)=5 from public.operation_types where code in (
  'sale.refund.authorize','sale.refund.attempt_start','sale.refund.attempt_report','sale.refund.finalize','sale.refund.cancel')
  and min_payload_version=1 and max_payload_version=1),'all five v1 refund operation types are registered');
select ok(to_regprocedure('public.sale_refund_authorize(jsonb)') is not null
  and to_regprocedure('public.sale_refund_attempt_start(jsonb)') is not null
  and to_regprocedure('public.sale_refund_attempt_report(jsonb)') is not null
  and to_regprocedure('public.sale_refund_finalize(jsonb)') is not null
  and to_regprocedure('public.sale_refund_cancel(jsonb)') is not null,'all five public operation RPCs exist');
select ok(to_regprocedure('private.sale_refund_complete(uuid,uuid,uuid,text)') is not null
  and to_regprocedure('private.assert_refund_plan(uuid,uuid)') is not null
  and to_regprocedure('private.assert_sale_refund_integrity(uuid,uuid,text)') is not null,
  'finalization and explicit financial assertions exist');

select ok((select count(*)=11 from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='private' and c.relname in ('sale_refund_authorizations','sale_refund_authorization_credit',
    'sale_refund_authorization_legs','sale_refund_authorization_lines','sale_refund_authorization_transitions',
    'sale_refund_attempts','sale_refund_attempt_reports','sale_refund_finalization_phases','sale_refund_completions',
    'sale_refund_payouts','sale_refund_payout_reimbursements') and c.relrowsecurity and c.relforcerowsecurity),
  'every refund relation forces row level security');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) role_name
  cross join unnest(array['select','insert','update','delete','truncate']) privilege_name
  cross join unnest(array['sale_refund_authorizations','sale_refund_authorization_credit',
    'sale_refund_authorization_legs','sale_refund_authorization_lines','sale_refund_authorization_transitions',
    'sale_refund_attempts','sale_refund_attempt_reports','sale_refund_finalization_phases',
    'sale_refund_completions','sale_refund_payouts','sale_refund_payout_reimbursements']) relation_name
  where has_table_privilege(role_name,'private.'||relation_name,privilege_name)),
  'API roles have no direct privilege on any refund lifecycle relation');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) role_name
  cross join unnest(array['private.sale_refund_complete(uuid,uuid,uuid,text)',
    'private.sale_refund_transition(uuid,uuid,uuid,text,text)',
    'private.refund_phase_open(uuid,uuid,uuid)',
    'private.assert_refund_plan(uuid,uuid)',
    'private.assert_sale_refund_integrity(uuid,uuid,text)']) function_name
  where has_function_privilege(role_name,function_name,'execute')),
  'API roles cannot invoke refund finalization, transition, phase or conservation helpers directly');

select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
  where oid='public.sale_refund_authorize(jsonb)'::regprocedure)
  and (select prosecdef and proconfig @> array['search_path=""'] from pg_proc
  where oid='public.sale_refund_finalize(jsonb)'::regprocedure),
  'authorize and finalize are restricted SECURITY DEFINER RPCs with empty search paths');
select ok(has_function_privilege('authenticated','public.sale_refund_authorize(jsonb)','execute')
  and has_function_privilege('authenticated','public.sale_refund_finalize(jsonb)','execute')
  and not has_function_privilege('anon','public.sale_refund_authorize(jsonb)','execute')
  and not has_function_privilege('service_role','public.sale_refund_finalize(jsonb)','execute'),
  'refund RPC grants exclude anon and service role');

select ok((select prosrc like '%private.assert_refund_plan(shop,authid)%'
    and prosrc like '%private.sale_refund_complete(shop,authid,opid,''immediate'')%'
  from pg_proc where oid='public.sale_refund_authorize(jsonb)'::regprocedure),
  'authorization seals a verified plan and completes zero-leg refunds in the same operation');
select ok((select prosrc like '%private.sale_refund_complete(shop,authid,opid,''finalize'')%'
    and prosrc like '%refund_execution_incomplete%'
  from pg_proc where oid='public.sale_refund_finalize(jsonb)'::regprocedure),
  'finalization refuses incomplete external execution and delegates to atomic writer');
select ok((select prosrc like '%outcome=''unresolved''%' and prosrc like '%outcome=''executed''%'
  from pg_proc where oid='private.check_sale_refund_commit()'::regprocedure),
  'deferred lifecycle assertion binds unresolved/executed attempts to state');
select ok((select prosrc like '%planned_reduction_cents%' and prosrc like '%refund_credit_reimbursement_conservation_failed%'
    and prosrc like '%refund_cash_movement_cardinality_mismatch%'
  from pg_proc where oid='private.assert_sale_refund_integrity(uuid,uuid,text)'::regprocedure),
  'refund integrity checker enforces D1–D4 conservation and cash payout cardinality');
select ok(exists(select 1 from pg_trigger where tgname='sale_refund_authorizations_commit_assertion'
  and tgdeferrable and tginitdeferred and tgenabled='O'),
  'refund state and conservation assertions are deferred to commit');
select ok(exists(select 1 from pg_trigger where tgname='sale_refund_completions_write_guard' and tgenabled='O')
  and exists(select 1 from pg_trigger where tgname='sale_refund_payouts_write_guard' and tgenabled='O')
  and exists(select 1 from pg_trigger where tgname='sale_refund_reimbursements_write_guard' and tgenabled='O'),
  'financial children require an open canonical phase');
select ok(exists(select 1 from pg_trigger where tgname='shop_sessions_refund_cash_close_guard' and tgenabled='O'),
  'session transitions block outstanding cash refund attempts');
select ok((select prosrc like '%attempt_row.execution_session_id%'
    and prosrc like '%s.id=execution_session_id%'
  from pg_proc where oid='public.sale_refund_attempt_report(jsonb)'::regprocedure),
  'cash reports lock and compare the attempt execution session against report provenance');
select ok((select prosrc like '%sale_correction_stock_overlap%'
    and prosrc like '%refund_restore%'
  from pg_proc where oid='private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure),
  'refund restoration uses the shared count-overlap classifier');
select ok((select prosrc like '%private.assert_amendment_event_13c(target_shop,target_amendment)%'
  from pg_proc where oid='private.assert_amendment_event(uuid,uuid)'::regprocedure)
  and to_regprocedure('private.assert_amendment_event_13c(uuid,uuid)') is not null,
  'refund amendment assertion preserves the independently pinned correction assertion');
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,'credit consumer registry and conservation capability pass');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'correction, overlap, and inventory capability pass');
select lives_ok($$select private.assert_closing_regime_capabilities()$$,'inherited closing and amendment capabilities pass');
select lives_ok($$select private.assert_sprint13_2b_capabilities()$$,'refund-specific fingerprints and authority capability pass');
grant insert on private.sale_refund_authorization_credit to authenticated;
select throws_ok($$select private.assert_sprint13_2b_capabilities()$$,'P0001',
  'sprint13_2b_capabilities_incomplete',
  'refund capability manifest rejects direct DML on a plan relation');
revoke insert on private.sale_refund_authorization_credit from authenticated;
grant execute on function private.sale_refund_complete(uuid,uuid,uuid,text) to authenticated;
select throws_ok($$select private.assert_sprint13_2b_capabilities()$$,'P0001',
  'sprint13_2b_rpc_authority_invalid',
  'refund capability manifest rejects direct finalization helper execution');
revoke execute on function private.sale_refund_complete(uuid,uuid,uuid,text) from authenticated;
select lives_ok($$select private.assert_sprint13_2b_capabilities()$$,
  'restoring direct DML and helper ACLs restores the full refund capability manifest');
select ok(to_regprocedure('public.refund_execution_tasks(uuid)') is not null
  and (select prosecdef and proconfig @> array['search_path=""'] from pg_proc
    where oid='public.refund_execution_tasks(uuid)'::regprocedure)
  and has_function_privilege('authenticated','public.refund_execution_tasks(uuid)','execute')
  and not has_function_privilege('anon','public.refund_execution_tasks(uuid)','execute'),
  'refund execution task reader is an authenticated scoped definer RPC');
select is((select count(*)::integer from private.refund_consumer_registry
  where consumer_signature in (
    'private.profitability_period_facts(uuid,text,date)',
    'public.owner_report_profitability_v1(uuid,text,date)')
    and classification='financial_reader'),2,
  'profitability refund consumers are classified as financial readers');
select lives_ok($$select private.assert_refund_consumer_registry()$$,'catalog-discovered refund consumers are classified');
select ok((select prosrc like '%refund_items%' and prosrc like '%refund_attempt_unresolved%'
    and prosrc like '%refund_financial_finalization_pending%' from pg_proc
    where oid='public.owner_attention_page(uuid,integer,jsonb)'::regprocedure)
  and exists(select 1 from private.refund_consumer_registry where consumer_signature='public.owner_attention_page(uuid,integer,jsonb)'
    and classification='lifecycle_reader'),
  'owner attention includes unresolved, executed, and revoked-authoriser refunds and is registered as a lifecycle consumer');

create function public.temporary_unclassified_refund_reader()
returns bigint language sql stable security definer set search_path=''
as $mutation$ select count(*) from private.sale_refund_attempts $mutation$;
select throws_ok($$select private.assert_refund_consumer_registry()$$,'P0001','unclassified_refund_consumer',
  'refund consumer registry rejects a discovered but unclassified reader');
drop function public.temporary_unclassified_refund_reader();

create temporary table refund_finalize_capability_backup(definition text);
insert into refund_finalize_capability_backup select pg_get_functiondef('public.sale_refund_finalize(jsonb)'::regprocedure);
create or replace function public.sale_refund_finalize(p_envelope jsonb)
returns jsonb language sql security definer set search_path='' as $mutation$ select '{}'::jsonb $mutation$;
select throws_ok($$select private.assert_sprint13_2b_capabilities()$$,'P0001',
  'sprint13_2b_function_drift:public.sale_refund_finalize(jsonb)',
  'refund capability manifest rejects a weakened finalization RPC');
do $restore_refund_finalize$
begin execute (select definition from refund_finalize_capability_backup); end
$restore_refund_finalize$;
select lives_ok($$select private.assert_sprint13_2b_capabilities()$$,'restoring the frozen finalizer restores refund capability activation');

create temporary table refund_cash_close_capability_backup(definition text);
insert into refund_cash_close_capability_backup select pg_get_functiondef('private.guard_refund_cash_session_close()'::regprocedure);
create or replace function private.guard_refund_cash_session_close()
returns trigger language plpgsql security definer set search_path='' as $mutation$ begin return new; end $mutation$;
select throws_ok($$select private.assert_sprint13_2b_capabilities()$$,'P0001',
  'sprint13_2b_function_drift:private.guard_refund_cash_session_close()',
  'refund capability manifest rejects a removed cash close blocker');
do $restore_refund_cash_close$
begin execute (select definition from refund_cash_close_capability_backup); end
$restore_refund_cash_close$;
select lives_ok($$select private.assert_sprint13_2b_capabilities()$$,'restoring the cash close blocker restores refund capability activation');

select * from finish();
rollback;
