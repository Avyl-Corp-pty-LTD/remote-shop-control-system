begin;

-- The two canonical expense payload validators are pinned C1-C7 graph members.
-- Their exact allowlist additions are part of this feature, so repin only after
-- verifying the complete reconstructed graph and the exact approved members.
do $c1c7_expense_validator_repin$
declare
  actual_count integer;
  actual_fingerprint text;
  reconstructed_old_fingerprint text;
  cash_definition text;
  expense_definition text;
  cash_old_definition text;
  expense_old_definition text;
  cash_new_fragment text:= $cashnew$p->>'categoryCode' not in ('purchase_payment','purchase_transport','utilities','repairs_maintenance','supplies','bank_charges','other','rent','wages','security','communications')$cashnew$;
  cash_old_fragment text:= $cashold$p->>'categoryCode' not in ('purchase_payment','purchase_transport','utilities','repairs_maintenance','supplies','bank_charges','other')$cashold$;
  expense_new_fragment text:= $expnew$p->>'categoryCode' not in ('purchase_transport', 'utilities', 'repairs_maintenance', 'supplies', 'bank_charges', 'other', 'rent', 'wages', 'security', 'communications')$expnew$;
  expense_old_fragment text:= $expold$p->>'categoryCode' not in ('purchase_transport', 'utilities', 'repairs_maintenance', 'supplies', 'bank_charges', 'other')$expold$;
  owner_before oid;
  security_before boolean;
  config_before text[];
  acl_before aclitem[];
  owner_after oid;
  security_after boolean;
  config_after text[];
  acl_after aclitem[];
  saved_search_path text;
begin
  if current_setting('server_version_num')::integer/10000<>17
    or (select count(*) from supabase_migrations.schema_migrations)<>170
    or (select max(version) from supabase_migrations.schema_migrations)<>'20261106070000'
    or exists(select 1 from supabase_migrations.schema_migrations where version>'20261106070000')
    or exists (
      select 1 from (values
        ('20261106010000','phase_2_sprint_2_profitability'),
        ('20261106015000','phase_2_c1c7_manifest_repin_after_sprint_1c'),
        ('20261106020000','phase_2_sprint_3a_financial_readers'),
        ('20261106030000','phase_2_sprint_3a_ck19_capability_alignment'),
        ('20261106040000','phase_2_refund_consumer_registry_completion'),
        ('20261106050000','phase_2_sprint_3b_cash_quality_precedence'),
        ('20261106060000','phase_2_sprint_3b_owner_operating_expenses'),
        ('20261106070000','phase_2_sprint_3b_owner_expense_payload_categories')
      ) required(version,name)
      left join supabase_migrations.schema_migrations applied using(version)
      where applied.version is null or applied.name is distinct from required.name
    )
    or rcss_resolution.resolution_boundary_manifest()<>
      'ac8b07ecdfe2bef174022e66a6ec45b02a87701e7b260c0290a97ada0c322a6c'
    or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
    or rcss_resolution.resolution_boundary_intact() then
    raise exception 'sprint_3b_c1c7_repin_precondition_failed' using errcode='P0001';
  end if;

  if (select encode(extensions.digest(pg_catalog.pg_get_functiondef(
        'private.cash_payload_valid(jsonb,text)'::regprocedure),'sha256'),'hex'))
        is distinct from 'e1720ac1c3aa296959331ccc2b1734daced715bd2a71e423338290cdaa331e9f'
    or (select encode(extensions.digest(pg_catalog.pg_get_functiondef(
        'private.expense_payload_v2_valid(jsonb)'::regprocedure),'sha256'),'hex'))
        is distinct from '4e8588b02b3077ebc210398972dea6cdab537e0008f9b1ecc12b2aaae4a7943a' then
    raise exception 'sprint_3b_c1c7_expense_member_fingerprint_mismatch' using errcode='P0001';
  end if;

  cash_definition:=pg_catalog.pg_get_functiondef('private.cash_payload_valid(jsonb,text)'::regprocedure);
  expense_definition:=pg_catalog.pg_get_functiondef('private.expense_payload_v2_valid(jsonb)'::regprocedure);
  if pg_catalog.length(cash_definition)-pg_catalog.length(pg_catalog.replace(cash_definition,cash_new_fragment,''))
       <>pg_catalog.length(cash_new_fragment)
     or pg_catalog.length(expense_definition)-pg_catalog.length(pg_catalog.replace(expense_definition,expense_new_fragment,''))
       <>pg_catalog.length(expense_new_fragment) then
    raise exception 'sprint_3b_c1c7_old_graph_reconstruction_anchor_failed' using errcode='P0001';
  end if;
  cash_old_definition:=pg_catalog.replace(cash_definition,cash_new_fragment,cash_old_fragment);
  expense_old_definition:=pg_catalog.replace(expense_definition,expense_new_fragment,expense_old_fragment);

  saved_search_path:=current_setting('search_path');
  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with pinned_functions as (
    select unnest(array[
      'public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,
      'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure,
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
      'assert_sale_correction_integrity']))
      or (n.nspname='rcss_resolution' and p.proname in
        ('guard_resolution_insert','reject_resolution_mutation','check_claim_payload_pair','check_resolution_record_commit'))
  ), graph_rows as (
    select n.nspname||'.'||p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')' signature,
      encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint,
      encode(extensions.digest(case
        when p.oid='private.cash_payload_valid(jsonb,text)'::regprocedure then cash_old_definition
        when p.oid='private.expense_payload_v2_valid(jsonb)'::regprocedure then expense_old_definition
        else pg_catalog.pg_get_functiondef(p.oid)
      end,'sha256'),'hex') old_fingerprint
    from pinned_functions f join pg_catalog.pg_proc p on p.oid=f.oid
      join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  )
  select count(*),
    encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex'),
    encode(extensions.digest(convert_to(string_agg(signature||':'||old_fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex')
    into actual_count,actual_fingerprint,reconstructed_old_fingerprint from graph_rows;
  perform pg_catalog.set_config('search_path',saved_search_path,true);
  if actual_count<>69 or actual_fingerprint<>
    '536b8f761af4c091ace7f05252ff6c5fc7a3b53364ccb116cb0c4b55ea02deab'
    or reconstructed_old_fingerprint<>'ac8b07ecdfe2bef174022e66a6ec45b02a87701e7b260c0290a97ada0c322a6c' then
    raise exception 'sprint_3b_c1c7_reconstructed_graph_mismatch' using errcode='P0001',
      detail=actual_count::text||':'||coalesce(reconstructed_old_fingerprint,'NULL')||':'||coalesce(actual_fingerprint,'NULL');
  end if;

  select p.proowner,p.prosecdef,p.proconfig,p.proacl
    into owner_before,security_before,config_before,acl_before
  from pg_catalog.pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  if not found or owner_before is distinct from 'postgres'::regrole::oid or not security_before
    or config_before is distinct from array['search_path=""']::text[]
    or acl_before is distinct from '{postgres=X/postgres}'::aclitem[]
    or pg_catalog.pg_get_functiondef('rcss_resolution.resolution_boundary_manifest()'::regprocedure)
      not like '%ac8b07ecdfe2bef174022e66a6ec45b02a87701e7b260c0290a97ada0c322a6c%' then
    raise exception 'sprint_3b_c1c7_manifest_definition_mismatch' using errcode='P0001';
  end if;

  execute $replace$
    create or replace function rcss_resolution.resolution_boundary_manifest()
    returns text language sql immutable security definer set search_path=''
    as $body$ select '536b8f761af4c091ace7f05252ff6c5fc7a3b53364ccb116cb0c4b55ea02deab' $body$
  $replace$;

  select p.proowner,p.prosecdef,p.proconfig,p.proacl
    into owner_after,security_after,config_after,acl_after
  from pg_catalog.pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  if owner_after is distinct from owner_before or security_after is distinct from security_before
    or config_after is distinct from config_before or acl_after is distinct from acl_before
    or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
    or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'sprint_3b_c1c7_repin_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_3_capabilities();
end
$c1c7_expense_validator_repin$;

commit;
