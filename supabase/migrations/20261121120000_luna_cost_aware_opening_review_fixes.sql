begin;

-- Review fixes for cost-aware opening stock (independent review of 20261121100000).
-- The deferred source invariant now also proves lineage: every cost row belongs to the opening named in the
-- payload, to the same opening line, and to the operation's actor. A row from another opening, or recorded by a
-- different actor, can no longer pass. Anchors are exactly-once and fail closed; a re-run is a no-op.
do $cost_aware_opening_review$
declare src text; old_text text; n integer;
begin
  src := pg_catalog.pg_get_functiondef('private.assert_inventory_source(uuid,uuid)'::regprocedure);
  if position('c.opening_id is distinct from' in src) = 0 then
    old_text := ' or c.operation_id<>target_operation';
    n := (length(src) - length(replace(src, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_review_anchor_missing_or_ambiguous (found %)', n using errcode='P0001'; end if;
    execute replace(src, old_text, old_text ||
      $a$ or c.opening_id is distinct from (pl.payload->>'openingId')::uuid
             or c.actor_user_id is distinct from op.actor_user_id
             or not exists(select 1 from public.inventory_opening_lines l where l.shop_id=c.shop_id and l.id=c.opening_line_id and l.opening_id=c.opening_id)$a$);
  end if;
end
$cost_aware_opening_review$;

-- Re-pin the C1-C7 boundary fingerprint: assert_inventory_source is a pinned pipeline function.
do $cost_aware_opening_review_manifest_repin$
declare source text; old_hash constant text:='109b002da918f41715799efa24e422d12af2fa4f2e29a4e9bcd496984335bf37';
  expected_hash constant text:='fefbb215f83b011d2621497c58b86aeab1c70fa9d3467582cebd3f0ee9457f48';
  actual_count bigint; actual_hash text; saved_owner oid; saved_secdef boolean; saved_config text[]; saved_acl aclitem[];
  after_owner oid; after_secdef boolean; after_config text[]; after_acl aclitem[];
begin
  if current_setting('server_version_num')::integer / 10000<>17
     or (select max(version) from supabase_migrations.schema_migrations)<>'20261121110000'
     or exists(select 1 from supabase_migrations.schema_migrations where version>'20261121110000')
     or not exists(select 1 from supabase_migrations.schema_migrations where version='20261121110000' and name='luna_cost_aware_opening_c1c7_manifest_repin')
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'cost_aware_opening_review_manifest_repin_precondition_failed' using errcode='P0001';
  end if;
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into saved_owner,saved_secdef,saved_config,saved_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('rcss_resolution.resolution_boundary_manifest()'::regprocedure);
  if saved_owner is distinct from 'postgres'::regrole::oid or saved_secdef is distinct from true
     or saved_config is distinct from array['search_path=""']::text[]
     or saved_acl is distinct from '{postgres=X/postgres}'::aclitem[]
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_hash,''))<>64 then
    raise exception 'cost_aware_opening_review_manifest_definition_precondition_failed' using errcode='P0001';
  end if;
  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with pinned_functions as (
    select unnest(array[
      'public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,
      'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure,
      'rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'::regprocedure,'rcss_resolution.resolution_begin(jsonb,text)'::regprocedure,
      'rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb)'::regprocedure,'rcss_resolution.resolution_lock_context(uuid,uuid)'::regprocedure,
      'rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[])'::regprocedure,'rcss_resolution.resolution_snapshot(uuid,text,uuid)'::regprocedure,
      'rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)'::regprocedure,'rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'::regprocedure,
      'rcss_resolution.resolution_residue_present(uuid,uuid)'::regprocedure,'rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb)'::regprocedure,
      'rcss_resolution.assert_resolution_record(uuid,uuid)'::regprocedure,'rcss_resolution.resolution_boundary_intact()'::regprocedure,
      'rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8)'::regprocedure,'rcss_resolution.resolution_subject_eligible(uuid,text,uuid)'::regprocedure
    ]) oid
    union
    select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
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
    select n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' signature,
      encode(extensions.digest(pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
    from pinned_functions f join pg_proc p on p.oid=f.oid join pg_namespace n on n.oid=p.pronamespace
  )
  select count(*),encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex')
    into actual_count,actual_hash from graph_rows;
  perform pg_catalog.set_config('search_path','',true);
  if actual_count<>69 or actual_hash is distinct from expected_hash then
    raise exception 'cost_aware_opening_review_c1c7_graph_mismatch' using errcode='P0001',detail=actual_count::text||':'||coalesce(actual_hash,'NULL');
  end if;
  execute pg_catalog.replace(source,old_hash,expected_hash);
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into after_owner,after_secdef,after_config,after_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  if after_owner is distinct from saved_owner or after_secdef is distinct from saved_secdef
     or after_config is distinct from saved_config or after_acl is distinct from saved_acl
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'cost_aware_opening_review_c1c7_manifest_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_3_capabilities();
end
$cost_aware_opening_review_manifest_repin$;


commit;
