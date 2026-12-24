begin;

-- Safely undo the out-of-scope 13.3h lock-mode rewrite on an installation
-- where that historical migration has already run. A fresh source replay
-- already has Sprint 11's original FOR UPDATE and is an idempotent no-op.
do $restore_stock_writer$
declare definition text;
begin
  definition:=pg_catalog.pg_get_functiondef('public.stock_reconciliation_decide(jsonb)'::regprocedure);
  if pg_catalog.strpos(definition,'order by p.id for no key update;')>0 then
    if pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,
        'order by p.id for no key update;',''))<>pg_catalog.length('order by p.id for no key update;') then
      raise exception 'sprint_13_3i_stock_decision_lock_ambiguous' using errcode='P0001';
    end if;
    execute pg_catalog.replace(definition,'order by p.id for no key update;','order by p.id for update;');
  elsif pg_catalog.strpos(definition,'order by p.id for update;')=0 then
    raise exception 'sprint_13_3i_stock_decision_lock_unreviewed' using errcode='P0001';
  end if;
  definition:=pg_catalog.pg_get_functiondef('public.stock_reconciliation_decide(jsonb)'::regprocedure);
  if pg_catalog.strpos(definition,'order by p.id for update;')=0
     or pg_catalog.strpos(definition,'order by p.id for no key update;')>0 then
    raise exception 'sprint_13_3i_stock_decision_lock_restore_failed' using errcode='P0001';
  end if;
end
$restore_stock_writer$;

CREATE OR REPLACE FUNCTION rcss_resolution.resolution_goods_count_disposition(p_shop uuid, p_operation uuid, p_product uuid)
 RETURNS TABLE(code text, detail text, proof_count_id uuid, proof_decision_line_id uuid, proof_decision_operation_id uuid, proof_movement_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with subject as (
    select o.shop_session_id,s.session_ordinal as operation_session_ordinal
      from public.operations o left join public.shop_sessions s
        on s.shop_id=o.shop_id and s.id=o.shop_session_id
     where o.shop_id=p_shop and o.operation_id=p_operation and o.operation_type='sale.create'
  ), candidates as (
    select c.id as count_id,c.shop_count_ordinal,cs.session_ordinal,
      l.difference,private.stock_count_line_decision_state(p_shop,c.id,p_product) as decision_state,
      dl.id as decision_line_id,decision_op.operation_id as decision_operation_id,dl.approved_delta,
      decision_op.state as decision_operation_state,
      m.id as movement_id,
      case
        when (s.operation_session_ordinal is null or cs.session_ordinal is null) then 'session_order_unknown'
        when l.difference=0 then 'zero_difference_no_inference'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='pending' then 'count_decision_pending'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='rejected' then 'no_valid_approved_count_decision'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='superseded_undecided' then 'no_valid_approved_count_decision'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='approved'
          and dl.decision='approve' and dl.approved_delta is not null and dl.approved_delta<>0
          and decision_op.state='accepted' and m.id is not null then 'represented_by_count_adjustment'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='approved' then 'count_evidence_incomplete'
        else 'count_decision_pending'
      end as outcome,
      case when private.stock_count_line_decision_state(p_shop,c.id,p_product)='no_valid_approved_count_decision'
        then private.stock_count_line_decision_state(p_shop,c.id,p_product)
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='rejected' then 'rejected'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='superseded_undecided' then 'superseded_undecided'
        else null end as detail_value
    from subject s
    join public.stock_counts c on c.shop_id=p_shop and c.validity='valid'
    join public.shop_sessions cs on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
    join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id and l.product_id=p_product
    left join public.stock_reconciliation_decision_lines dl
      on dl.shop_id=l.shop_id and dl.count_id=l.count_id and dl.product_id=l.product_id
    left join public.stock_reconciliation_decisions d
      on d.shop_id=dl.shop_id and d.id=dl.decision_id
    left join public.operations decision_op
      on decision_op.shop_id=d.shop_id and decision_op.operation_id=d.operation_id and decision_op.operation_type='stock.reconciliation_decide'
    left join public.inventory_movements m
      on m.shop_id=dl.shop_id and m.reconciliation_line_id=dl.id and m.product_id=dl.product_id
        and m.movement_type='count_adjustment'
    where s.operation_session_ordinal is null or cs.session_ordinal is null
       or s.operation_session_ordinal<=cs.session_ordinal
  ), ranked as (
    select c.*,case outcome
      when 'represented_by_count_adjustment' then 1
      when 'session_order_unknown' then 2
      when 'count_decision_pending' then 3
      when 'count_evidence_incomplete' then 4
      when 'no_valid_approved_count_decision' then 5
      when 'zero_difference_no_inference' then 6
      else 7 end as precedence
    from candidates c
  )
  select r.outcome,r.detail_value,
    case when r.outcome='represented_by_count_adjustment' then r.count_id end,
    case when r.outcome='represented_by_count_adjustment' then r.decision_line_id end,
    case when r.outcome='represented_by_count_adjustment' then r.decision_operation_id end,
    case when r.outcome='represented_by_count_adjustment' then r.movement_id end
  from (select * from ranked order by precedence,shop_count_ordinal limit 1) r
  union all
  select 'no_later_count',null,null,null,null,null
   where exists(select 1 from subject) and not exists(select 1 from candidates)
$function$;
revoke all on function rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid) to rcss_resolution_writer;

create or replace function rcss_resolution.resolution_snapshot(p_shop uuid,p_kind text,p_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare op public.operations; claim_row rcss_resolution.local_recovery_claims;
  latest rcss_resolution.resolution_records; rows_value jsonb; fp bytea; claim_payload jsonb;
  canonical public.operations; sequence_op public.operations; claim_code text; proof_op uuid;
begin
  if p_kind='local_claim' then
    select c.* into claim_row from rcss_resolution.local_recovery_claims c where c.shop_id=p_shop and c.id=p_id;
    if not found then return jsonb_build_object('found',false); end if;
    select r.* into latest from rcss_resolution.resolution_records r where r.shop_id=p_shop
      and r.subject_kind='local_claim' and r.subject_claim_id=p_id order by r.seq desc limit 1;
    if claim_row.parse_status='unparseable' then
      rows_value:=jsonb_build_array(jsonb_build_object('lineNo',1,'domain','unknown','productId',null,
        'derivationStatus','claim_unparseable','tier','unresolved','code','claim_unparseable',
        'classificationCode','claim_unparseable','detail',null,'proofCountId',null,'proofDecisionLineId',null,
        'proofDecisionOperationId',null,'proofMovementId',null,'proofOperationId',null));
    else
      select p.payload into claim_payload from rcss_resolution.local_recovery_claim_payloads p
        where p.shop_id=p_shop and p.claim_id=p_id;
      select o.* into canonical from public.operations o where o.shop_id=p_shop and o.operation_id=claim_row.original_operation_id;
      select o.* into sequence_op from public.operations o where o.shop_id=p_shop and o.device_id=claim_row.device_id
        and o.local_sequence=claim_row.original_local_sequence and o.operation_id<>claim_row.original_operation_id;
      if found then claim_code:='device_sequence_held_by_different_operation'; proof_op:=sequence_op.operation_id;
      elsif canonical.operation_id is not null and (canonical.semantic_hash<>claim_row.semantic_hash
          or canonical.actor_user_id<>claim_row.claimed_actor_user_id or canonical.operation_type<>claim_row.operation_type
          or canonical.payload_version<>claim_row.payload_version) then
        claim_code:='operation_id_held_by_different_operation'; proof_op:=canonical.operation_id;
      elsif canonical.operation_id is not null and canonical.state='accepted' then
        claim_code:='claim_matches_accepted_operation'; proof_op:=canonical.operation_id;
      elsif canonical.operation_id is not null and canonical.state in ('needs_attention','rejected') then
        claim_code:='claim_tracked_by_operation'; proof_op:=canonical.operation_id;
      elsif canonical.operation_id is not null then claim_code:='canonical_operation_not_terminal'; proof_op:=canonical.operation_id;
      else claim_code:='no_canonical_operation'; end if;
      select coalesce(jsonb_agg(jsonb_build_object('lineNo',e.line_no,'domain',e.domain,'productId',e.product_id,
        'claimedAmountCents',e.claimed_amount_cents,'claimedQuantity',e.claimed_quantity,
        'derivationStatus',e.derivation_status,'tier',case when claim_code='claim_matches_accepted_operation' then 'verified' else 'unresolved' end,
        'code',claim_code,'classificationCode',claim_code,'proofCountId',null,'proofDecisionLineId',null,
        'proofDecisionOperationId',null,'proofMovementId',null,'proofOperationId',proof_op,'detail',null)
        order by e.line_no),'[]'::jsonb) into rows_value
        from rcss_resolution.resolution_exposure_v1(p_shop,claim_row.operation_type,claim_row.payload_version,claim_payload) e;
    end if;
    fp:=sha256(convert_to(private.canonical_json_text(rows_value),'UTF8'));
    return jsonb_build_object('found',true,'eligible',true,'state','local_claim',
      'latestSeq',coalesce(latest.seq,0),'latestRecordId',latest.id,'latestKind',latest.record_kind,
      'latestAckActive',coalesce(latest.ack_active,false),'latestCloses',coalesce(latest.closes_subject,false),
      'latestFingerprint',case when latest.id is null then null else encode(latest.exposure_fingerprint,'hex') end,
      'fingerprint',encode(fp,'hex'),'rows',rows_value,'latestAckReason',latest.ack_reason_code,
      'latestAckSetBy',latest.ack_set_by_record_id,
      'latestLinks',coalesce((select jsonb_agg(l.linked_operation_id order by l.linked_operation_id)
        from rcss_resolution.resolution_links l where l.shop_id=p_shop and l.record_id=latest.id),'[]'::jsonb));
  end if;
  if p_kind<>'operation' then return jsonb_build_object('found',false); end if;
  select o.* into op from public.operations o where o.shop_id=p_shop and o.operation_id=p_id;
  if not found then return jsonb_build_object('found',false); end if;
  select r.* into latest from rcss_resolution.resolution_records r
    where r.shop_id=p_shop and r.subject_kind='operation' and r.subject_operation_id=p_id
    order by r.seq desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object(
      'lineNo',e.line_no,'domain',e.domain,'productId',e.product_id,
      'claimedAmountCents',e.claimed_amount_cents,'claimedQuantity',e.claimed_quantity,
      'derivationStatus',e.derivation_status,'tier',x.tier,'code',x.code,
      'classificationCode',x.code,'proofCountId',x.proof_count_id,
      'proofDecisionLineId',x.proof_decision_line_id,
      'proofDecisionOperationId',x.proof_decision_operation_id,
      'proofMovementId',x.proof_movement_id,'proofOperationId',null,'detail',x.detail)
      order by e.line_no),'[]'::jsonb) into rows_value
  from rcss_resolution.resolution_exposure_v1(p_shop,op.operation_type,op.payload_version,
       (select p.payload from public.operation_payloads p where p.shop_id=p_shop and p.operation_id=p_id)) e
  cross join lateral (
    select case
      when e.domain='none' and op.state in ('needs_attention','rejected')
        and not rcss_resolution.resolution_residue_present(p_shop,p_id) then 'verified'
      when e.domain='goods' and op.operation_type='sale.create'
        and g.code='represented_by_count_adjustment'
        and not rcss_resolution.resolution_residue_present(p_shop,p_id) then 'verified'
      else 'unresolved' end as tier,
      case
        when e.domain='none' and op.state in ('needs_attention','rejected')
          and not rcss_resolution.resolution_residue_present(p_shop,p_id) then 'no_external_effect_by_type'
        when e.domain='none' or rcss_resolution.resolution_residue_present(p_shop,p_id) then 'canonical_residue_present'
        when e.domain='goods' and op.operation_type='sale.create' then coalesce(g.code,'no_later_count')
        else 'no_canonical_proof_available' end as code,
      g.proof_count_id,g.proof_decision_line_id,g.proof_decision_operation_id,g.proof_movement_id,
      g.detail
    from (select 1) q
    left join lateral rcss_resolution.resolution_goods_count_disposition(p_shop,p_id,e.product_id) g
      on e.domain='goods' and op.operation_type='sale.create'
  ) x;
  if rcss_resolution.resolution_residue_present(p_shop,p_id) then
    rows_value:=rows_value||jsonb_build_array(jsonb_build_object('lineNo',jsonb_array_length(rows_value)+1,
      'domain','integrity','productId',null,'derivationStatus','canonical_residue_present',
      'tier','unresolved','code','canonical_residue_present','classificationCode','canonical_residue_present',
      'detail',null,'proofCountId',null,'proofDecisionLineId',null,'proofDecisionOperationId',null,
      'proofMovementId',null,'proofOperationId',null));
  end if;
  fp:=sha256(convert_to(private.canonical_json_text(rows_value),'UTF8'));
  return jsonb_build_object('found',true,'eligible',rcss_resolution.resolution_subject_eligible(p_shop,p_kind,p_id),
    'state',op.state,'operationType',op.operation_type,'payloadVersion',op.payload_version,
    'latestSeq',coalesce(latest.seq,0),'latestRecordId',latest.id,'latestKind',latest.record_kind,
    'latestAckActive',coalesce(latest.ack_active,false),'latestCloses',coalesce(latest.closes_subject,false),
    'latestFingerprint',case when latest.id is null then null else encode(latest.exposure_fingerprint,'hex') end,
    'fingerprint',encode(fp,'hex'),'rows',rows_value,
    'latestAckReason',latest.ack_reason_code,'latestAckSetBy',latest.ack_set_by_record_id,
    'latestLinks',coalesce((select jsonb_agg(l.linked_operation_id order by l.linked_operation_id)
      from rcss_resolution.resolution_links l where l.shop_id=p_shop and l.record_id=latest.id),'[]'::jsonb));
end
$function$;

create or replace function public.worker_resolution_observations(p_shop_id uuid,p_device_id uuid,p_operation_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb; actor uuid:=auth.uid(); v_actor_role public.shop_role;
begin
  if actor is null or coalesce(cardinality(p_operation_ids),0)>200 then raise exception 'not_authorized' using errcode='42501'; end if;
  if exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor
      and m.role='owner' and m.revoked_at is null) then
    v_actor_role:='owner';
  elsif exists(select 1 from public.device_actors da join public.shop_memberships m
      on m.shop_id=da.shop_id and m.id=da.membership_id
      where da.shop_id=p_shop_id and da.device_id=p_device_id and da.actor_user_id=actor
        and m.user_id=actor and m.role='worker' and m.revoked_at is null) then
    v_actor_role:='worker';
  else
    raise exception 'not_authorized' using errcode='42501';
  end if;
  with observations as (
    select o.operation_id,r.id record_id,r.seq,r.classifier_version,
      coalesce((select jsonb_agg(distinct case d.domain when 'goods' then 'inventory' else 'cash' end
          order by case d.domain when 'goods' then 'inventory' else 'cash' end)
        from rcss_resolution.resolution_dispositions d where d.shop_id=r.shop_id and d.record_id=r.id
          and d.tier='verified' and d.domain in ('cash','goods')),'[]'::jsonb) verified_domains,
      coalesce((select jsonb_agg(distinct d.product_id order by d.product_id)
        from rcss_resolution.resolution_dispositions d where d.shop_id=r.shop_id and d.record_id=r.id
          and d.tier='verified' and d.domain='goods'),'[]'::jsonb) verified_products
    from public.operations o
    join lateral (select rr.* from rcss_resolution.resolution_records rr where rr.shop_id=o.shop_id
        and rr.subject_kind='operation' and rr.subject_operation_id=o.operation_id
        order by rr.seq desc limit 1) r on true
    where o.shop_id=p_shop_id and o.operation_id=any(coalesce(p_operation_ids,'{}'::uuid[]))
      and (v_actor_role='owner' or (o.device_id=p_device_id and o.actor_user_id=actor))
    union all
    select c.original_operation_id,r.id,r.seq,r.classifier_version,
      coalesce((select jsonb_agg(distinct case d.domain when 'goods' then 'inventory' else 'cash' end
          order by case d.domain when 'goods' then 'inventory' else 'cash' end)
        from rcss_resolution.resolution_dispositions d where d.shop_id=r.shop_id and d.record_id=r.id
          and d.tier='verified' and d.domain in ('cash','goods')),'[]'::jsonb),
      coalesce((select jsonb_agg(distinct d.product_id order by d.product_id)
        from rcss_resolution.resolution_dispositions d where d.shop_id=r.shop_id and d.record_id=r.id
          and d.tier='verified' and d.domain='goods'),'[]'::jsonb)
    from rcss_resolution.local_recovery_claims c
    join lateral (select rr.* from rcss_resolution.resolution_records rr where rr.shop_id=c.shop_id
        and rr.subject_kind='local_claim' and rr.subject_id=c.id order by rr.seq desc limit 1) r on true
    where c.shop_id=p_shop_id and c.original_operation_id=any(coalesce(p_operation_ids,'{}'::uuid[]))
      and (v_actor_role='owner' or (c.device_id=p_device_id and c.submitted_by=actor))
  )
  select coalesce(jsonb_agg(jsonb_build_object('operationId',operation_id,'recordId',record_id,
      'resolutionSeq',seq,'classifierVersion',classifier_version,
      'verifiedDomains',verified_domains,'verifiedProducts',verified_products) order by operation_id,seq),'[]'::jsonb)
    into result from observations;
  return result;
end
$function$;
revoke all on function public.worker_resolution_observations(uuid,uuid,uuid[]) from public,anon,service_role;
grant execute on function public.worker_resolution_observations(uuid,uuid,uuid[]) to authenticated;

create or replace function rcss_resolution.resolution_boundary_manifest()
returns text language sql immutable security definer set search_path=''
as $function$
  select '7deb1902dc7ef0f985e4c7d721864a074cf08f663a1fbc19aeaa59b4e96c9980'
$function$;
revoke all on function rcss_resolution.resolution_boundary_manifest() from public,anon,authenticated,service_role;

create or replace function rcss_resolution.resolution_boundary_intact()
returns boolean language plpgsql stable security definer set search_path=''
as $function$
declare w oid:='rcss_resolution_writer'::regrole::oid; expected_functions oid[]; expected_count integer;
  actual_count integer; actual_functions oid[]; expected_callable_functions oid[]; hosted_pg_net_functions oid[]; hosted_callable_functions oid[];
  actual_fingerprint text; expected_fingerprint text; saved_search_path text;
begin
  expected_functions:=array[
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
    to_regprocedure('rcss_resolution.resolution_subject_eligible(uuid,text,uuid)'),
    to_regprocedure('net.check_worker_is_up()'),
    to_regprocedure('net._await_response(bigint)'),
    to_regprocedure('net._urlencode_string(character varying)'),
    to_regprocedure('net._encode_url_with_params_array(text,text[])'),
    to_regprocedure('net.worker_restart()'),
    to_regprocedure('net.wait_until_running()'),
    to_regprocedure('net.wake()'),
    to_regprocedure('net.http_delete(text,jsonb,jsonb,integer,jsonb)'),
    to_regprocedure('net._http_collect_response(bigint,boolean)'),
    to_regprocedure('net.http_collect_response(bigint,boolean)')
  ];
  expected_count:=cardinality(expected_functions);
  expected_fingerprint:=rcss_resolution.resolution_boundary_manifest();
  hosted_pg_net_functions:=array[
    to_regprocedure('net.http_get(text,jsonb,jsonb,integer)'),
    to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)')
  ];
  if expected_count<>28 or array_position(expected_functions,null) is not null
     or array_position(hosted_pg_net_functions,null) is not null then return false; end if;
  expected_callable_functions:=coalesce((select array_agg(distinct u.function_oid order by u.function_oid)
    from unnest(expected_functions) u(function_oid)),'{}'::oid[]);
  actual_functions:=coalesce((select array_agg(p.oid order by p.oid) from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid=p.pronamespace
       where p.oid>=16384 and has_function_privilege(w,p.oid,'EXECUTE')
         and has_schema_privilege(w,n.oid,'USAGE')),'{}'::oid[]);
  if actual_functions is distinct from expected_callable_functions then
    hosted_callable_functions:=coalesce((select array_agg(distinct u.function_oid order by u.function_oid)
      from unnest(expected_functions||hosted_pg_net_functions) u(function_oid)),'{}'::oid[]);
    if actual_functions is distinct from hosted_callable_functions
       or not exists(select 1 from pg_catalog.pg_extension e
          join pg_catalog.pg_namespace en on en.oid=e.extnamespace
         where e.extname='pg_net' and e.extversion='0.20.4' and en.nspname in ('extensions','net'))
       or exists(select 1 from unnest(hosted_pg_net_functions) h(function_oid)
          join pg_catalog.pg_proc p on p.oid=h.function_oid
         where p.proowner<>'supabase_admin'::regrole
           or not exists(select 1 from pg_catalog.pg_depend d
                join pg_catalog.pg_extension e on e.oid=d.refobjid
               where d.classid='pg_catalog.pg_proc'::regclass and d.objid=p.oid
                 and d.deptype='e' and e.extname='pg_net')
           or exists(select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
               where a.grantee=0 and a.privilege_type='EXECUTE'
                 and (a.grantor<>'supabase_admin'::regrole or a.is_grantable))
           or (p.oid=hosted_pg_net_functions[1] and
               encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') not in (
                 'a314aa28b0562dc66cc6816ef80ac8572f0f8dad52a2384436aead7f5773e391',
                 '7012c5582cd0ab8d38f546af6633ea3c531950fb009f07127b99f8a1640eac1a'))
           or (p.oid=hosted_pg_net_functions[2] and
               encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') not in (
                 '0f55d7f307a02151f2ced9329d5b5ac8274a7099254fed625aaaa2722764a39b',
                 'ee3ec5bc54158b60b6c4e3a966a07a33dc009788fad8f6b7480ad1c45acdfe78'))) then return false; end if;
  end if;
  expected_fingerprint:=rcss_resolution.resolution_boundary_manifest();

  -- pg_temp is a per-backend namespace created by TEMP-capable sessions (the
  -- reviewed PUBLIC TEMP baseline); it is not persistent schema USAGE/CREATE.
  -- C-1 still enumerates every callable function in it, so an unreviewed temp
  -- function fails closed. Permanent schemas remain exact under C-3.
  if exists(select 1 from pg_catalog.pg_namespace n where left(n.nspname,8)<>'pg_temp_'
      and left(n.nspname,14)<>'pg_toast_temp_'
      and has_schema_privilege(w,n.oid,'USAGE') is distinct from
        (n.nspname in ('public','pg_catalog','information_schema','net','rcss_resolution')))
     or exists(select 1 from pg_catalog.pg_namespace n where left(n.nspname,8)<>'pg_temp_'
      and left(n.nspname,14)<>'pg_toast_temp_' and has_schema_privilege(w,n.oid,'CREATE'))
     or has_database_privilege(w,current_database(),'CREATE') then return false; end if;


  -- PostgreSQL 17 adds MAINTAIN as a separate relation capability. The
  -- managed pg_net queue/response tables are the only reviewed ambient target.
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid>=16384 and c.relkind in ('r','p') and has_schema_privilege(w,n.oid,'USAGE')
        and has_table_privilege(w,c.oid,'MAINTAIN')
        and left(n.nspname,8)<>'pg_temp_' and left(n.nspname,14)<>'pg_toast_temp_'
        and not (n.nspname='net' and c.relname in ('http_request_queue','_http_response')))
    then return false; end if;

  if not rcss_resolution.writer_membership_shape(w) then return false; end if;
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
       where c.oid>=16384 and left(n.nspname,8)<>'pg_temp_' and left(n.nspname,14)<>'pg_toast_temp_'
         and has_schema_privilege(w,n.oid,'USAGE') and c.relkind in ('r','p','v','m','f')
       and (case when n.nspname='net' and c.relname in ('http_request_queue','_http_response') then
           not (
             (has_table_privilege(w,c.oid,'SELECT') and has_table_privilege(w,c.oid,'INSERT')
               and has_table_privilege(w,c.oid,'UPDATE') and has_table_privilege(w,c.oid,'DELETE')
               and not has_table_privilege(w,c.oid,'TRUNCATE') and not has_table_privilege(w,c.oid,'REFERENCES')
               and not has_table_privilege(w,c.oid,'TRIGGER'))
             or (has_table_privilege(w,c.oid,'SELECT') and has_table_privilege(w,c.oid,'INSERT')
               and has_table_privilege(w,c.oid,'UPDATE') and has_table_privilege(w,c.oid,'DELETE')
               and has_table_privilege(w,c.oid,'TRUNCATE') and has_table_privilege(w,c.oid,'REFERENCES')
               and has_table_privilege(w,c.oid,'TRIGGER'))
           )
         when n.nspname='rcss_resolution' and c.relname in ('local_recovery_claims','local_recovery_claim_payloads',
             'resolution_records','resolution_dispositions','resolution_links') then
           not (has_table_privilege(w,c.oid,'INSERT') and not has_table_privilege(w,c.oid,'SELECT')
             and not has_table_privilege(w,c.oid,'UPDATE') and not has_table_privilege(w,c.oid,'DELETE')
             and not has_table_privilege(w,c.oid,'TRUNCATE') and not has_table_privilege(w,c.oid,'REFERENCES')
             and not has_table_privilege(w,c.oid,'TRIGGER'))
         else has_table_privilege(w,c.oid,'SELECT') or has_table_privilege(w,c.oid,'INSERT')
           or has_table_privilege(w,c.oid,'UPDATE') or has_table_privilege(w,c.oid,'DELETE')
           or has_table_privilege(w,c.oid,'TRUNCATE') or has_table_privilege(w,c.oid,'REFERENCES')
           or has_table_privilege(w,c.oid,'TRIGGER') end)) then return false; end if;
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid>=16384 and n.nspname='net' and c.relname='http_request_queue_id_seq'
        and not (has_sequence_privilege(w,c.oid,'USAGE') and has_sequence_privilege(w,c.oid,'SELECT')
          and has_sequence_privilege(w,c.oid,'UPDATE')))
     or exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid>=16384 and c.relkind='S' and left(n.nspname,8)<>'pg_temp_'
        and left(n.nspname,14)<>'pg_toast_temp_' and has_schema_privilege(w,n.oid,'USAGE')
        and not (n.nspname='net' and c.relname='http_request_queue_id_seq')
        and (has_sequence_privilege(w,c.oid,'USAGE') or has_sequence_privilege(w,c.oid,'SELECT')
          or has_sequence_privilege(w,c.oid,'UPDATE'))) then return false; end if;
  if (select count(*) from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='rcss_resolution' and c.relkind in ('r','p'))<>5
     or (select count(*) from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='net' and c.relname in ('http_request_queue','_http_response') and c.relkind in ('r','p'))<>2
     or not exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='net' and c.relname='http_request_queue_id_seq' and c.relkind='S') then return false; end if;
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      where c.oid>=16384 and left(n.nspname,8)<>'pg_temp_' and left(n.nspname,14)<>'pg_toast_temp_'
        and has_schema_privilege(w,n.oid,'USAGE')
        and not ((n.nspname='net' and c.relname in ('http_request_queue','_http_response','http_request_queue_id_seq'))
          or (n.nspname='rcss_resolution' and c.relname in ('local_recovery_claims','local_recovery_claim_payloads',
            'resolution_records','resolution_dispositions','resolution_links')))
        and (has_column_privilege(w,c.oid,a.attnum,'SELECT') or has_column_privilege(w,c.oid,a.attnum,'INSERT')
          or has_column_privilege(w,c.oid,a.attnum,'UPDATE') or has_column_privilege(w,c.oid,a.attnum,'REFERENCES'))) then return false; end if;

  -- Column ACLs are explicit per-column grants in pg_attribute.attacl. Check
  -- the five resolution tables directly: table-level INSERT grants do not
  -- populate attacl and remain valid, while any explicit column grant fails.
  if exists(select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      where n.nspname='rcss_resolution'
        and c.relname in ('local_recovery_claims','local_recovery_claim_payloads',
          'resolution_records','resolution_dispositions','resolution_links')
        and a.attacl is not null) then return false; end if;

  if (select count(*) from pg_catalog.pg_proc p where p.proowner=w)<>5
     or exists(select 1 from pg_catalog.pg_class c where c.relowner=w)
     or exists(select 1 from pg_catalog.pg_type t where t.typowner=w and t.typrelid=0)
     or exists(select 1 from pg_catalog.pg_namespace n where n.nspowner=w)
     or exists(select 1 from pg_catalog.pg_class c where c.relowner=w and c.relkind='S')
     or exists(select 1 from pg_catalog.pg_largeobject_metadata l where l.lomowner=w) then return false; end if;

  if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where (n.nspname='rcss_resolution' or (n.nspname='public' and p.proname in
          ('resolution_verify','resolution_acknowledge','resolution_withdraw','recovery_claim_submit',
           'owner_resolution_subject','owner_local_recovery_claims_page','worker_resolution_observations')))
        and (p.proacl is null or p.proconfig is distinct from array['search_path=""']::text[]
          or (p.oid=any(expected_functions[1:18]) and not p.prosecdef)
          or (p.proname='guard_resolution_insert' and p.prosecdef)
          or (p.proowner not in ('postgres'::regrole,'rcss_resolution_writer'::regrole)))) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname='rcss_resolution' and p.oid>=16384 and
       ((p.proowner='rcss_resolution_writer'::regrole and p.proacl::text not in
          ('{rcss_resolution_writer=X/rcss_resolution_writer}','{rcss_resolution_writer=X/rcss_resolution_writer,authenticated=X/rcss_resolution_writer}'))
        or (p.proowner='postgres'::regrole and p.proacl::text not in
          ('{postgres=X/postgres}','{postgres=X/postgres,rcss_resolution_writer=X/postgres}')))) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname='rcss_resolution' and p.proowner=w
        and ((p.proname='resolution_append' and p.proacl::text<>'{rcss_resolution_writer=X/rcss_resolution_writer}')
          or (p.proname<>'resolution_append' and p.proacl::text<>'{rcss_resolution_writer=X/rcss_resolution_writer,authenticated=X/rcss_resolution_writer}'))) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p where p.oid in
      ('public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,
       'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure)
      and (p.proowner<>'rcss_resolution_writer'::regrole
        or p.proacl::text<>'{rcss_resolution_writer=X/rcss_resolution_writer,authenticated=X/rcss_resolution_writer}')) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p where p.oid in
      ('public.owner_resolution_subject(uuid,text,uuid)'::regprocedure,
       'public.owner_local_recovery_claims_page(uuid,integer,jsonb)'::regprocedure,
       'public.worker_resolution_observations(uuid,uuid,uuid[])'::regprocedure)
      and (p.proowner<>'postgres'::regrole or p.proacl::text<>'{postgres=X/postgres,authenticated=X/postgres}')) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p where p.oid=any(expected_functions[1:18])
      and p.proowner not in ('postgres'::regrole,'rcss_resolution_writer'::regrole)) then return false; end if;

  -- pg_get_functiondef and identity-argument rendering depend on the caller's
  -- search_path. Use pg_catalog only while producing the catalog fingerprint,
  -- then restore this function's pinned empty path before returning.
  saved_search_path:=current_setting('search_path');
  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with pinned_functions as (
    select unnest(expected_functions[1:18]) oid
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
      encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
    from pinned_functions f join pg_catalog.pg_proc p on p.oid=f.oid
      join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  )
  select count(*),encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex')
    into actual_count,actual_fingerprint from graph_rows;
  perform pg_catalog.set_config('search_path',saved_search_path,true);
  if actual_count<>69 or actual_fingerprint is distinct from expected_fingerprint then return false; end if;

  return true;
end
$function$;
revoke all on function rcss_resolution.resolution_boundary_intact() from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_boundary_intact() to rcss_resolution_writer;

-- Never overwrite a pre-existing approved classification. The following
-- assertion makes a conflicting row fail closed after DO NOTHING.
insert into private.refund_consumer_registry(consumer_signature,classification) values
  ('private.assert_closing_regime_capabilities_pre_sprint133()','canonical_writer'),
  ('private.assert_sprint13_3_capabilities()','canonical_writer')
on conflict(consumer_signature) do nothing;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_3_capabilities();
select private.assert_closing_regime_capabilities();
commit;
