-- Independent catalog reconstruction of the reviewed 69-function C1-C7 graph.
set search_path=pg_catalog;
with pinned_functions as (
 select unnest(array[
  'public.resolution_verify(jsonb)'::regprocedure,
  'public.resolution_acknowledge(jsonb)'::regprocedure,
  'public.resolution_withdraw(jsonb)'::regprocedure,
  'public.recovery_claim_submit(jsonb)'::regprocedure,
  'rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'::regprocedure,
  'rcss_resolution.resolution_begin(jsonb,text)'::regprocedure,
  'rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb)'::regprocedure,
  'rcss_resolution.resolution_lock_context(uuid,uuid)'::regprocedure,
  'rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[])'::regprocedure,
  'rcss_resolution.resolution_snapshot(uuid,text,uuid)'::regprocedure,
  'rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)'::regprocedure,
  'rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'::regprocedure,
  'rcss_resolution.resolution_residue_present(uuid,uuid)'::regprocedure,
  'rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb)'::regprocedure,
  'rcss_resolution.assert_resolution_record(uuid,uuid)'::regprocedure,
  'rcss_resolution.resolution_boundary_intact()'::regprocedure,
  'rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8)'::regprocedure,
  'rcss_resolution.resolution_subject_eligible(uuid,text,uuid)'::regprocedure
 ]) oid
 union
 select p.oid from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
 where (n.nspname='private' and p.proname=any(array[
  'begin_operation','finish_operation','enroll_device_actor','preserve_revoked_operation','operation_result_json',
  'evaluate_operation_dependencies','operation_dependency_cycle','operation_origin_membership','operation_execution_policy',
  'operation_minimum_gate','run_operation_gate','offline_operation_eligible','parse_operation_envelope','operation_semantic_hash',
  'canonical_json_text','validate_canonical_keys','validate_operation_result_metadata','revoked_preservation_limit',
  'cash_payload_valid','expense_payload_v2_valid','parse_sale_payload_v1','parse_sale_payload_v2','parse_sale_payload_v3',
  'owner_operation_effect_risk','stock_count_line_decision_state','stock_operation_quantity_provenance',
  'contains_control_or_format','contains_id_like_digits','guard_operation_write','guard_operation_payload',
  'guard_operation_conflict','guard_operation_dependency','guard_device_identity','guard_device_actor',
  'reject_operation_truncate','check_operation_commit','assert_operation_commit','check_operation_sale_commit',
  'assert_operation_sale_commit','check_inventory_source','assert_inventory_source','check_cash_operation_commit',
  'assert_cash_operation','check_repayment_operation_commit','assert_repayment_operation','check_sale_correction_integrity',
  'assert_sale_correction_integrity'
 ]::text[])) or (n.nspname='rcss_resolution' and p.proname=any(array[
  'guard_resolution_insert','reject_resolution_mutation','check_claim_payload_pair','check_resolution_record_commit'
 ]::text[]))
), graph_rows as (
 select n.nspname||'.'||p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')' signature,
  encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
 from pinned_functions f join pg_catalog.pg_proc p on p.oid=f.oid join pg_catalog.pg_namespace n on n.oid=p.pronamespace
)
select current_database() database,count(*) function_count,
 encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex') graph_sha256,
 rcss_resolution.resolution_boundary_intact() manifest_intact
from graph_rows;
select encode(extensions.digest(pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),'sha256'),'hex') operation_policy_sha256,
 private.assert_sprint13_3_capabilities() is null as sprint13_3_capabilities_ok,
 private.assert_sprint13_2a_capabilities() is null as ck19_capabilities_ok;
