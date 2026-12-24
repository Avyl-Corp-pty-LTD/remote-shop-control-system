begin;

-- Forward-only correction for the single approved Sprint 1C change in the
-- frozen 69-function C1-C7 body graph. This migration only replaces the
-- static manifest literal. All capability and role predicates remain intact.
do $c1c7_manifest_repin$
declare
  server_major integer;
  migration_count bigint;
  latest_migration text;
  required_predecessors text[] := array['20261102230000','20261105000000','20261106010000'];
  predecessor_count bigint;
  later_migration_count bigint;
  manifest_source text;
  manifest_replacement text;
  member_hash text;
  actual_count bigint;
  actual_hash text;
  reconstructed_old_hash text;
  saved_owner oid;
  saved_prosecdef boolean;
  saved_proconfig text[];
  saved_proacl aclitem[];
  updated_owner oid;
  updated_prosecdef boolean;
  updated_proconfig text[];
  updated_proacl aclitem[];
begin
  select current_setting('server_version_num')::integer / 10000 into server_major;
  if server_major <> 17 then
    raise exception 'c1c7_repin_requires_postgresql_17' using errcode='P0001';
  end if;

  -- This migration is valid only on a clean certified Sprint 2 replay. Never
  -- backfill it into a ledger that already contains later Sprint 3A entries.
  select count(*), max(version::text) into migration_count, latest_migration
  from supabase_migrations.schema_migrations;
  if migration_count <> 163 or latest_migration <> '20261106010000' then
    raise exception 'c1c7_repin_requires_clean_163_migration_predecessor' using
      errcode='P0001', detail=coalesce(migration_count::text,'null')||':'||coalesce(latest_migration,'null');
  end if;
  select count(distinct version::text) into predecessor_count
  from supabase_migrations.schema_migrations
  where version::text=any(required_predecessors);
  select count(*) into later_migration_count
  from supabase_migrations.schema_migrations
  where version::text>'20261106010000';
  if predecessor_count <> cardinality(required_predecessors) or later_migration_count <> 0 then
    raise exception 'c1c7_repin_predecessor_chain_invalid' using
      errcode='P0001', detail=coalesce(predecessor_count::text,'null')||':'||coalesce(later_migration_count::text,'null');
  end if;

  select p.proowner, p.prosecdef, p.proconfig, p.proacl
    into saved_owner, saved_prosecdef, saved_proconfig, saved_proacl
  from pg_catalog.pg_proc p
  where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  if not found or saved_owner <> 'postgres'::regrole or not saved_prosecdef
     or saved_proconfig is distinct from array['search_path=""']::text[] then
    raise exception 'c1c7_manifest_metadata_precondition_failed' using errcode='P0001';
  end if;

  select encode(extensions.digest(pg_catalog.pg_get_functiondef(
      'private.assert_inventory_source(uuid,uuid)'::regprocedure),'sha256'),'hex')
    into member_hash;
  if member_hash <> 'facb0625c1bb6cba0f63cfb89d1525834979e9d489c6e94fe3e5f0cd0027a75c' then
    raise exception 'c1c7_approved_sprint_1c_member_mismatch' using errcode='P0001', detail=member_hash;
  end if;

  select pg_catalog.pg_get_functiondef('rcss_resolution.resolution_boundary_manifest()'::regprocedure)
    into manifest_source;
  if pg_catalog.strpos(manifest_source,
      '94e3eb8468c3cf6345b38f6fabbe7a59b1ce2d0a7d9ae6b82620895f27ad1fd6')=0
     or pg_catalog.length(manifest_source)-pg_catalog.length(pg_catalog.replace(manifest_source,
      '94e3eb8468c3cf6345b38f6fabbe7a59b1ce2d0a7d9ae6b82620895f27ad1fd6',''))<>64 then
    raise exception 'c1c7_expected_old_manifest_literal_missing_or_ambiguous' using errcode='P0001';
  end if;

  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with expected_functions as (
    select array[
      to_regprocedure('public.resolution_verify(jsonb)'),
      to_regprocedure('public.resolution_acknowledge(jsonb)'),
      to_regprocedure('public.resolution_withdraw(jsonb)'),
      to_regprocedure('public.recovery_claim_submit(jsonb)'),
      to_regprocedure('rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'),
      to_regprocedure('rcss_resolution.resolution_begin(jsonb,text)'),
      to_regprocedure('rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb)'),
      to_regprocedure('rcss_resolution.resolution_lock_context(uuid,uuid)'),
      to_regprocedure('rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[])'),
      to_regprocedure('rcss_resolution.resolution_snapshot(uuid,text,uuid)'),
      to_regprocedure('rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)'),
      to_regprocedure('rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'),
      to_regprocedure('rcss_resolution.resolution_residue_present(uuid,uuid)'),
      to_regprocedure('rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb)'),
      to_regprocedure('rcss_resolution.assert_resolution_record(uuid,uuid)'),
      to_regprocedure('rcss_resolution.resolution_boundary_intact()'),
      to_regprocedure('rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8)'),
      to_regprocedure('rcss_resolution.resolution_subject_eligible(uuid,text,uuid)')
    ]::oid[] funcs
  ), pinned_functions as (
    select unnest(funcs[1:18]) oid from expected_functions
    union
    select p.oid from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' and p.proname=any(array[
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
      'assert_sale_correction_integrity']::text[])
    union
    select p.oid from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='rcss_resolution' and p.proname=any(array[
      'guard_resolution_insert','reject_resolution_mutation','check_claim_payload_pair','check_resolution_record_commit']::text[])
  ), graph_rows as (
    select n.nspname||'.'||p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')' signature,
      encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
    from pinned_functions f join pg_catalog.pg_proc p on p.oid=f.oid
      join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  )
  select count(*),
    encode(extensions.digest(convert_to(pg_catalog.string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex'),
    encode(extensions.digest(convert_to(pg_catalog.string_agg(signature||':'||
      case when signature='private.assert_inventory_source(target_shop uuid, target_operation uuid)'
        then '1b1e22f6c656bf07a5b296f0e9e0228cf8916e4b48f227cb520bda087b776bbf'
        else fingerprint end,E'\n' order by signature),'UTF8'),'sha256'),'hex')
  into actual_count, actual_hash, reconstructed_old_hash from graph_rows;

  perform pg_catalog.set_config('search_path','',true);
  if actual_count <> 69
     or actual_hash <> 'ac8b07ecdfe2bef174022e66a6ec45b02a87701e7b260c0290a97ada0c322a6c'
     or reconstructed_old_hash <> '94e3eb8468c3cf6345b38f6fabbe7a59b1ce2d0a7d9ae6b82620895f27ad1fd6' then
    raise exception 'c1c7_graph_hash_precondition_failed' using errcode='P0001',
      detail=coalesce(actual_count::text,'null')||':'||coalesce(actual_hash,'null')||':'||coalesce(reconstructed_old_hash,'null');
  end if;

  manifest_replacement:=pg_catalog.replace(manifest_source,
    '94e3eb8468c3cf6345b38f6fabbe7a59b1ce2d0a7d9ae6b82620895f27ad1fd6',
    'ac8b07ecdfe2bef174022e66a6ec45b02a87701e7b260c0290a97ada0c322a6c');
  execute manifest_replacement;

  select p.proowner, p.prosecdef, p.proconfig, p.proacl
    into updated_owner, updated_prosecdef, updated_proconfig, updated_proacl
  from pg_catalog.pg_proc p
  where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  if updated_owner is distinct from saved_owner or updated_prosecdef is distinct from saved_prosecdef
     or updated_proconfig is distinct from saved_proconfig or updated_proacl is distinct from saved_proacl then
    raise exception 'c1c7_manifest_metadata_changed' using errcode='P0001';
  end if;

  if rcss_resolution.resolution_boundary_manifest() <>
       'ac8b07ecdfe2bef174022e66a6ec45b02a87701e7b260c0290a97ada0c322a6c'
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'c1c7_resolution_boundary_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_3_capabilities();
end
$c1c7_manifest_repin$;

commit;
