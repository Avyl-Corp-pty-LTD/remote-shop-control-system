begin;

-- Workstream 1: one Add product experience before and after costing activation.
--
-- Until now inventory.opening_balance v2 (explicit per-line cost) was refused before activation, where the
-- authoritative cost source is the revisioned, quantity-stamped declaration. v2 is now accepted in both regimes:
--   * always: the opening line, the opening movement and the opening line cost fact (inventory_opening_line_costs);
--   * before activation only: one declaration revision per stocked line, written in the SAME transaction, chained to
--     any earlier revision of the product (revision_number + 1, previous_revision_id), stamped with the declared
--     quantity and `stale` computed against the movements that now exist (false when the opening is the only stock).
-- Activation preflight is unchanged: it reads the latest non-stale revision. After activation no declaration is
-- written (declarations are closed) and the cost trigger reads the cost fact. v1 is unchanged and still carries no cost.
-- The deferred source invariant proves the declaration rows equal the payload exactly, or are absent when activated.
-- Patch-from-live with exactly-once anchors; fail closed; a re-run is a no-op.
do $ws1$
declare src text; old_text text; n integer;
begin
  ---------------------------------------------------------------- opening writer
  src:=pg_catalog.pg_get_functiondef('public.inventory_opening_balance(jsonb)'::regprocedure);
  if position('pre_act' in src)=0 then
    old_text:='v2 boolean:=false;';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws1_anchor_missing_or_ambiguous: declare (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,old_text||' pre_act boolean:=false; dl private.inventory_costing_declaration_revisions%rowtype; dq numeric;');

    old_text:=$a$ -- Before activation the declaration flow owns opening costs; a second source is never accepted.
 if v2 and not exists(select 1 from private.inventory_costing_activations a where a.shop_id=shop) then return private.inventory_result(shop,oid,'rejected','cost_input_not_supported_before_activation'); end if;$a$;
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws1_anchor_missing_or_ambiguous: guard (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,$a$ -- Before activation the cost is also recorded as the revisioned declaration (same transaction); after it, only as the cost fact.
 pre_act:=v2 and not exists(select 1 from private.inventory_costing_activations a where a.shop_id=shop);$a$);

    old_text:=$a$'opening_balance',(item->>'lineId')::uuid,oid,op.shop_session_id,actor);
   end if;$a$;
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws1_anchor_missing_or_ambiguous: movement (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,old_text||$a$
   if pre_act and (item->>'quantityThousandths')::numeric>0 then
    select r.* into dl from private.inventory_costing_declaration_revisions r where r.shop_id=shop and r.product_id=product.id order by r.revision_number desc limit 1;
    select coalesce(sum(m.quantity_delta),0)*1000 into dq from public.inventory_movements m where m.shop_id=shop and m.product_id=product.id;
    insert into private.inventory_costing_declaration_revisions(shop_id,product_id,revision_id,revision_number,previous_revision_id,declared_quantity_milli,basis,value_minor,evidence,stale,actor_user_id,operation_id,shop_session_id)
    values(shop,product.id,gen_random_uuid(),coalesce(dl.revision_number,0)+1,dl.revision_id,(item->>'quantityThousandths')::numeric,
      case when item->'cost'->>'basis'='unknown' then 'UNKNOWN' else 'KNOWN' end,
      case when item->'cost'->>'basis'='unknown' then null else (item->'cost'->>'totalCostCents')::bigint end,
      coalesce(nullif(btrim(item->'cost'->>'evidence'),''),'Cost unknown when the starting stock was recorded'),
      dq is distinct from (item->>'quantityThousandths')::numeric,actor,oid,op.shop_session_id);
   end if;$a$);
    execute src;
  end if;

  ---------------------------------------------------------------- deferred source invariant
  src:=pg_catalog.pg_get_functiondef('private.assert_inventory_source(uuid,uuid)'::regprocedure);
  if position('opening declaration row invariant failed' in src)=0 then
    old_text:='-- Emergency line costs: every known line has exactly its recorded cost row; unknown lines have none.';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws1_anchor_missing_or_ambiguous: assert (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,$a$-- Opening declarations: a version-2 opening before activation owns exactly one declaration revision per stocked
 -- line, equal to its payload and not stale; after activation it owns none.
 if op.operation_type='inventory.opening_balance' and op.state='accepted' and op.payload_version=2 then
  if exists(select 1 from private.inventory_costing_activations a where a.shop_id=target_shop) then
   if exists(select 1 from private.inventory_costing_declaration_revisions d where d.shop_id=target_shop and d.operation_id=target_operation) then
    raise exception 'opening declaration row invariant failed' using errcode='23514'; end if;
  elsif (select count(*) from private.inventory_costing_declaration_revisions d where d.shop_id=target_shop and d.operation_id=target_operation)
      <> (select count(*) from public.operation_payloads pl cross join lateral jsonb_array_elements(pl.payload->'lines') x(value)
          where pl.shop_id=target_shop and pl.operation_id=target_operation and (x.value->>'quantityThousandths')::numeric>0)
    or exists(select 1 from public.operation_payloads pl cross join lateral jsonb_array_elements(pl.payload->'lines') x(value)
        left join private.inventory_costing_declaration_revisions d on d.shop_id=pl.shop_id and d.operation_id=pl.operation_id and d.product_id=(x.value->>'productId')::uuid
        where pl.shop_id=target_shop and pl.operation_id=target_operation and (x.value->>'quantityThousandths')::numeric>0
          and (d.revision_id is null or d.stale or d.actor_user_id is distinct from op.actor_user_id
            or d.declared_quantity_milli<>(x.value->>'quantityThousandths')::numeric
            or d.basis is distinct from (case when x.value->'cost'->>'basis'='unknown' then 'UNKNOWN' else 'KNOWN' end)
            or d.value_minor is distinct from (case when x.value->'cost'->>'basis'='unknown' then null else (x.value->'cost'->>'totalCostCents')::bigint end))) then
   raise exception 'opening declaration row invariant failed' using errcode='23514'; end if;
 end if;
 $a$||old_text);
  end if;
end
$ws1$;

-- Re-pin the C1-C7 boundary fingerprint (pinned pipeline functions were patched above).
do $cost_aware_declaration_manifest_repin$
declare source text; old_hash constant text:='7dbc30c21728b0629ca33c7d3489fb230da3a8e631587c3328bfe7cb8171a4ec';
  expected_hash constant text:='94297867cffada7d501c99641302b9c31bd78e3d72777f80938c3d86bf675d1a';
  actual_count bigint; actual_hash text; saved_owner oid; saved_secdef boolean; saved_config text[]; saved_acl aclitem[];
  after_owner oid; after_secdef boolean; after_config text[]; after_acl aclitem[];
begin
  if current_setting('server_version_num')::integer / 10000<>17
     or (select max(version) from supabase_migrations.schema_migrations)<>'20261121140000'
     or exists(select 1 from supabase_migrations.schema_migrations where version>'20261121140000')
     or not exists(select 1 from supabase_migrations.schema_migrations where version='20261121140000' and name='luna_covered_sales_gross_profit_review_fixes')
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'cost_aware_declaration_manifest_repin_precondition_failed' using errcode='P0001';
  end if;
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into saved_owner,saved_secdef,saved_config,saved_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('rcss_resolution.resolution_boundary_manifest()'::regprocedure);
  if saved_owner is distinct from 'postgres'::regrole::oid or saved_secdef is distinct from true
     or saved_config is distinct from array['search_path=""']::text[]
     or saved_acl is distinct from '{postgres=X/postgres}'::aclitem[]
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_hash,''))<>64 then
    raise exception 'cost_aware_declaration_manifest_definition_precondition_failed' using errcode='P0001';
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
    raise exception 'cost_aware_declaration_c1c7_graph_mismatch' using errcode='P0001',detail=actual_count::text||':'||coalesce(actual_hash,'NULL');
  end if;
  execute pg_catalog.replace(source,old_hash,expected_hash);
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into after_owner,after_secdef,after_config,after_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  if after_owner is distinct from saved_owner or after_secdef is distinct from saved_secdef
     or after_config is distinct from saved_config or after_acl is distinct from saved_acl
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'cost_aware_declaration_c1c7_manifest_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_3_capabilities();
end
$cost_aware_declaration_manifest_repin$;



commit;
