begin;
select no_plan();

select lives_ok($$select rcss_resolution.assert_writer_privilege_graph()$$,
  'PRIV-1: the exact C-1 through C-7 capability graph starts valid');
select lives_ok($$select private.assert_closing_regime_capabilities()$$,
  'RV-04: the clean cumulative activation path starts valid');
grant maintain on public.products to public;
select is(rcss_resolution.resolution_boundary_intact(),false,
  'N-0: an unreviewed PostgreSQL 17 MAINTAIN grant on a business table fails C-2');
revoke maintain on public.products from public;
select is(rcss_resolution.resolution_boundary_intact(),true,
  'N-0: removing the unreviewed business-table MAINTAIN grant restores C-1 through C-7');
select is((select count(*) from private.refund_consumer_registry
  where consumer_signature in ('private.assert_closing_regime_capabilities_pre_sprint133()',
    'private.assert_sprint13_3_capabilities()') and classification='canonical_writer'),2::bigint,
  'N-3: both activation capability signatures have the exact canonical_writer classification');
update private.refund_consumer_registry set classification='financial_reader'
where consumer_signature='private.assert_sprint13_3_capabilities()';
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001',
  'sprint13_3_capabilities_incomplete',
  'N-3: incorrect registry classification blocks the actual cumulative activation assertion');
update private.refund_consumer_registry set classification='canonical_writer'
where consumer_signature='private.assert_sprint13_3_capabilities()';
select lives_ok($$select private.assert_closing_regime_capabilities()$$,
  'N-3 rollback-only classification mutation restores clean activation');
select lives_ok($$select private.assert_sprint13_3_1_finite_timeout_contract()$$,
  'N-4: clean Owner/Worker execution-role timeout contract is finite and bounded');
alter role authenticator set statement_timeout='0';
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001',
  'sprint13_3_finite_timeout_contract_incomplete',
  'N-4: an unbounded PostgREST login statement timeout blocks activation');
alter role authenticator set statement_timeout='8s';
alter role authenticator set lock_timeout='0';
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001',
  'sprint13_3_finite_timeout_contract_incomplete',
  'N-4: an unbounded PostgREST login lock timeout blocks activation');
alter role authenticator set lock_timeout='8s';
alter role service_role set statement_timeout='0';
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001',
  'sprint13_3_finite_timeout_contract_incomplete',
  'N-4: an unbounded service API statement timeout blocks activation');
alter role service_role set statement_timeout='8s';
select lives_ok($$select private.assert_closing_regime_capabilities()$$,
  'N-4: restoring the reviewed timeout values restores activation');
alter role service_role reset statement_timeout;
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001',
  'sprint13_3_finite_timeout_contract_incomplete',
  'N-4: a missing service_role statement timeout blocks the actual cumulative activation assertion');
alter role service_role set statement_timeout='8s';
select lives_ok($$select private.assert_closing_regime_capabilities()$$,
  'N-4: restoring the missing service_role timeout restores activation');
select ok(position('order by p.id for update;' in lower(pg_catalog.pg_get_functiondef(
    'public.stock_reconciliation_decide(jsonb)'::regprocedure)))>0
  and position('order by p.id for no key update;' in lower(pg_catalog.pg_get_functiondef(
    'public.stock_reconciliation_decide(jsonb)'::regprocedure)))=0,
  'Sprint 13.3 preserves the Sprint 11 reconciliation product FOR UPDATE lock');
select ok((select bool_and(has_table_privilege('rcss_resolution_writer',format('rcss_resolution.%I',table_name),'INSERT'))
  from unnest(array['resolution_records','resolution_dispositions','resolution_links',
    'local_recovery_claims','local_recovery_claim_payloads']) as t(table_name)),
  'M-01: legitimate table-level INSERT grants remain effective for all five resolution tables');
grant select(shop_id) on rcss_resolution.resolution_records to rcss_resolution_writer;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'R7: an explicit column ACL on a resolution table invalidates the runtime boundary');
select throws_ok($$select public.resolution_verify(null)$$,'P0001','resolution_boundary_changed',
  'R7: the actual resolution command fails closed before parsing when a column ACL is added');
select throws_ok($$select private.assert_sprint13_3_capabilities()$$,'P0001',
  'sprint13_3_capabilities_incomplete',
  'M-01: an unexpected column-level SELECT ACL is rejected while table-level INSERT remains permitted');
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001',
  'sprint13_3_capabilities_incomplete',
  'activation fails closed while the unexpected resolution column ACL exists');
revoke select(shop_id) on rcss_resolution.resolution_records from rcss_resolution_writer;
grant select(shop_id) on rcss_resolution.resolution_dispositions to rcss_resolution_writer;
select ok(not rcss_resolution.resolution_boundary_intact(),'R7: column ACL on resolution_dispositions is rejected');
revoke select(shop_id) on rcss_resolution.resolution_dispositions from rcss_resolution_writer;
grant select(shop_id) on rcss_resolution.resolution_links to rcss_resolution_writer;
select ok(not rcss_resolution.resolution_boundary_intact(),'R7: column ACL on resolution_links is rejected');
revoke select(shop_id) on rcss_resolution.resolution_links from rcss_resolution_writer;
grant select(shop_id) on rcss_resolution.local_recovery_claims to rcss_resolution_writer;
select ok(not rcss_resolution.resolution_boundary_intact(),'R7: column ACL on local_recovery_claims is rejected');
revoke select(shop_id) on rcss_resolution.local_recovery_claims from rcss_resolution_writer;
grant select(shop_id) on rcss_resolution.local_recovery_claim_payloads to rcss_resolution_writer;
select ok(not rcss_resolution.resolution_boundary_intact(),'R7: column ACL on local_recovery_claim_payloads is rejected');
revoke select(shop_id) on rcss_resolution.local_recovery_claim_payloads from rcss_resolution_writer;
select lives_ok($$select private.assert_closing_regime_capabilities()$$,
  'rollback-only column ACL removal restores the clean activation path');
create temporary table sprint133_13_3_assertion_original(source text) on commit drop;
insert into sprint133_13_3_assertion_original
  select pg_catalog.pg_get_functiondef('private.assert_sprint13_3_capabilities()'::regprocedure);
create or replace function private.assert_sprint13_3_capabilities()
returns void language plpgsql stable security definer set search_path=''
as $mutant$ begin raise exception 'sprint13_3_capabilities_incomplete' using errcode='P0001'; end $mutant$;
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001',
  'sprint13_3_capabilities_incomplete',
  'RV-04: mutated Sprint 13.3 capability assertion blocks the actual cumulative activation entry point');
do $restore_13_3_assertion$
declare original text;
begin select source into original from pg_temp.sprint133_13_3_assertion_original; execute original; end
$restore_13_3_assertion$;
select lives_ok($$select private.assert_closing_regime_capabilities()$$,
  'restoring the Sprint 13.3 capability assertion restores cumulative activation');
select ok(not exists(select 1 from pg_proc where oid>=16384 and pronamespace in ('public'::regnamespace,'rcss_resolution'::regnamespace)
    and proacl is null)
  and not exists(select 1 from pg_proc where oid in (
    'public.resolution_verify(jsonb)'::regprocedure,
    'public.resolution_acknowledge(jsonb)'::regprocedure,
    'public.resolution_withdraw(jsonb)'::regprocedure,
    'public.recovery_claim_submit(jsonb)'::regprocedure,
    'rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'::regprocedure)
    and proconfig is distinct from array['search_path=""']::text[]),
  'PRIV-2 and ZM-15: every resolution function has an explicit ACL and pinned search path');
select ok(not exists(select 1 from pg_default_acl where defaclrole='rcss_resolution_writer'::regrole),
  'PRIV-C1: the approved design does not depend on altered function defaults');

create function private.zz_sprint133_default_probe() returns integer language sql as $$select 1$$;
select lives_ok($$select rcss_resolution.assert_writer_privilege_graph()$$,
  'PRIV-C2 / ZM-8: a private default-PUBLIC function remains unreachable without private schema USAGE');
drop function private.zz_sprint133_default_probe();

create function public.zz_sprint133_default_probe() returns integer language sql as $$select 1$$;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'PRIV-C3: a new default-PUBLIC function in public violates C-1');
drop function public.zz_sprint133_default_probe();
create function rcss_resolution.zz_sprint133_default_probe() returns integer language sql as $$select 1$$;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'PRIV-C4 / ZM-11: a default-PUBLIC function in the writer schema violates C-1');
drop function rcss_resolution.zz_sprint133_default_probe();
select is(rcss_resolution.resolution_boundary_intact(),true,'probe functions leave the baseline intact');

grant create on schema rcss_resolution to rcss_resolution_writer;
set local role rcss_resolution_writer;
create function rcss_resolution.zz_sprint133_null_acl_probe() returns integer language sql as $$select 1$$;
reset role;
revoke create on schema rcss_resolution from rcss_resolution_writer;
select ok((select proacl is null and has_function_privilege('rcss_resolution_writer',oid,'EXECUTE')
    from pg_proc where oid='rcss_resolution.zz_sprint133_null_acl_probe()'::regprocedure)
  and not rcss_resolution.resolution_boundary_intact(),
  'ZM-15: a newly writer-owned function with null ACL and default PUBLIC EXECUTE fails closed');
set local role rcss_resolution_writer;
drop function rcss_resolution.zz_sprint133_null_acl_probe();
reset role;
select is(rcss_resolution.resolution_boundary_intact(),true,'removing the null-ACL mutant restores the baseline');

grant execute on function private.sale_refund_complete(uuid,uuid,uuid,text) to rcss_resolution_writer;
select ok(rcss_resolution.resolution_boundary_intact(),
  'a private helper EXECUTE grant remains unreachable because C-3 denies private schema USAGE');
select throws_ok($$set local role rcss_resolution_writer; select private.sale_refund_complete(null,null,null,'finalize')$$,'42501',
  'permission denied for schema private','ZM-1: W5 cannot reach the private refund financial writer');
select throws_ok($$set local role rcss_resolution_writer; select public.create_sale('{}'::jsonb)$$,'42501',
  'permission denied for function create_sale','ZM-3: W5 cannot invoke the canonical sale writer');
select throws_ok($$set local role rcss_resolution_writer; select private.purchase_record_emergency_v2('{}'::jsonb)$$,'42501',
  'permission denied for schema private','ZM-3: W5 cannot invoke the emergency procurement writer');
select throws_ok($$set local role rcss_resolution_writer; insert into public.cash_movements default values$$,'42501',
  'permission denied for table cash_movements','ZM-4: W5 cannot directly insert canonical cash facts');
create function pg_temp.sprint133_dynamic_inventory_mutation() returns void
language plpgsql as $$ begin execute 'insert into public.inventory_movements default values'; end $$;
select throws_ok($$set local role rcss_resolution_writer; select pg_temp.sprint133_dynamic_inventory_mutation()$$,'42501',
  'permission denied for table inventory_movements','ZM-5: dynamic SQL still runs under W and cannot insert inventory facts');
drop function pg_temp.sprint133_dynamic_inventory_mutation();
revoke execute on function private.sale_refund_complete(uuid,uuid,uuid,text) from rcss_resolution_writer;
select is(rcss_resolution.resolution_boundary_intact(),true,
  'dynamic SQL denial fixture is removed before testing the independent C-7 fingerprint mutation');
create temporary table sprint133_zm6_original(source text) on commit drop;
insert into sprint133_zm6_original
select pg_catalog.pg_get_functiondef('rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'::regprocedure);
create or replace function rcss_resolution.resolution_goods_count_disposition(p_shop uuid,p_operation uuid,p_product uuid)
returns table(code text,detail text,proof_count_id uuid,proof_decision_line_id uuid,
  proof_decision_operation_id uuid,proof_movement_id uuid)
language plpgsql stable security definer set search_path=''
as $body$ begin perform private.finish_operation(null,null,null,null,'{}'::jsonb); return; end $body$;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'ZM-6: a read-layer body changed to reach a volatile kernel writer fails the transitive fingerprint');
do $restore$
declare original text;
begin select source into original from pg_temp.sprint133_zm6_original; execute original; end
$restore$;
select ok(rcss_resolution.resolution_boundary_intact(),
  'restoring the original read-layer definition restores the exact pinned graph');
grant execute on function private.sale_refund_complete(uuid,uuid,uuid,text) to rcss_resolution_writer;
set local role rcss_resolution_writer;
alter function rcss_resolution.resolution_append(jsonb,jsonb,uuid[]) set search_path=public;
reset role;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'ZM-2: changing the writer function to reach the granted financial helper fails C-6/C-7');
set local role rcss_resolution_writer;
alter function rcss_resolution.resolution_append(jsonb,jsonb,uuid[]) set search_path='';
reset role;
revoke execute on function private.sale_refund_complete(uuid,uuid,uuid,text) from rcss_resolution_writer;
grant usage on schema private to rcss_resolution_writer;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'ZM-12: granting private schema access fails C-1 and C-3');
revoke usage on schema private from rcss_resolution_writer;
grant select on public.operations to rcss_resolution_writer;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'ZM-10: granting canonical operation reads fails C-2');
revoke select on public.operations from rcss_resolution_writer;
grant create on schema public to rcss_resolution_writer;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'ZM-14: leaving transient public schema CREATE fails C-3');
revoke create on schema public from rcss_resolution_writer;

create role zz_sprint133_inherited nologin;
grant execute on function private.sale_refund_complete(uuid,uuid,uuid,text) to zz_sprint133_inherited;
grant zz_sprint133_inherited to rcss_resolution_writer with inherit true, set false;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'ZM-13 / PRIV-C5c: inherited role authority fails C-4 and the effective callable set');
revoke zz_sprint133_inherited from rcss_resolution_writer;
revoke execute on function private.sale_refund_complete(uuid,uuid,uuid,text) from zz_sprint133_inherited;
drop role zz_sprint133_inherited;

set local role rcss_resolution_writer;
alter function public.resolution_verify(jsonb) security invoker;
reset role;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'ZM-9: changing the public writer context fails C-6');
set local role rcss_resolution_writer;
alter function public.resolution_verify(jsonb) security definer;
reset role;
alter function rcss_resolution.resolution_begin(jsonb,text) set search_path=public;
select ok(not rcss_resolution.resolution_boundary_intact(),
  'ZM-7: an unpinned trusted kernel context fails C-6 and C-7');
alter function rcss_resolution.resolution_begin(jsonb,text) set search_path='';
select ok(rcss_resolution.resolution_boundary_intact(),
  'the rollback-only function and privilege mutations restore the exact boundary');

select * from finish();
rollback;
