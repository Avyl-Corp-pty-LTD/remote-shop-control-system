begin;

-- F-2: allow only the two newly registered evidence kinds to use their
-- canonical state predicates. All 13.1 kinds retain accepted-only behavior.
do $intent_state_gate$
declare source text; old_clause text; new_clause text; old_kind_case text; new_kind_case text;
  old_subject_identity text; new_subject_identity text;
begin
  source:=pg_catalog.pg_get_functiondef('public.create_evidence_upload_intent(uuid,text,uuid)'::regprocedure);
  old_clause:=$old$if not found or operation_row.state<>'accepted' or not (operation_row.operation_type=any(kind_row.allowed_operation_types)) then$old$;
  new_clause:=$new$if not found
    or not (case kind_row.kind_code
      when 'operation_resolution_support' then
        rcss_resolution.resolution_subject_eligible(binding.shop_id,'operation',binding.operation_id)
      when 'local_recovery_claim_support' then operation_row.state='accepted'
      else operation_row.state='accepted'
    end)
    or not (operation_row.operation_type=any(kind_row.allowed_operation_types)) then$new$;
  if pg_catalog.strpos(source,old_clause)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_clause,''))<>pg_catalog.length(old_clause) then
    raise exception 'sprint_13_3_f2_intent_state_anchor_missing_or_ambiguous' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_clause,new_clause);
  old_kind_case:=$old$    when 'supplier_receipt' then
      perform 1 from public.receipts r where r.shop_id=binding.shop_id and r.id=p_subject_id for share;
  end case;$old$;
  new_kind_case:=$new$    when 'supplier_receipt' then
      perform 1 from public.receipts r where r.shop_id=binding.shop_id and r.id=p_subject_id for share;
    when 'operation_resolution_support' then
      null;
    when 'local_recovery_claim_support' then
      perform 1 from rcss_resolution.local_recovery_claims c
        where c.shop_id=binding.shop_id and c.id=p_subject_id for share;
      if not found then raise exception 'evidence_subject_binding_changed' using errcode='23514'; end if;
  end case;$new$;
  if pg_catalog.strpos(source,old_kind_case)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_kind_case,''))<>pg_catalog.length(old_kind_case) then
    raise exception 'sprint_13_3_f2_kind_dispatch_anchor_missing_or_ambiguous' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_kind_case,new_kind_case);
  old_subject_identity:=$old$case when binding.canonical_subject_type='operation' then p_subject_id end$old$;
  new_subject_identity:=$new$case when binding.canonical_subject_type='operation' then binding.operation_id end$new$;
  if pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_subject_identity,''))
       <>2*pg_catalog.length(old_subject_identity) then
    raise exception 'sprint_13_3_f2_subject_identity_anchor_missing_or_ambiguous' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_subject_identity,new_subject_identity);
  execute source;
end
$intent_state_gate$;

do $intent_capability_repin$
declare source text; signature_text text:='public.create_evidence_upload_intent(uuid,text,uuid)'; needle text; offset_value integer;
  prior_hash text; current_hash text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_evidence_capabilities()'::regprocedure);
  needle:=quote_literal(signature_text)||'::regprocedure,';
  offset_value:=pg_catalog.strpos(source,needle);
  if offset_value=0 then raise exception 'sprint_13_3_f2_capability_pin_missing' using errcode='P0001'; end if;
  prior_hash:=pg_catalog.substr(source,offset_value+pg_catalog.length(needle)+1,64);
  current_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef(signature_text::regprocedure),'sha256'),'hex');
  if prior_hash is null or pg_catalog.length(prior_hash)<>64 then
    raise exception 'sprint_13_3_f2_capability_pin_invalid' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,prior_hash,current_hash);
  execute source;
end
$intent_capability_repin$;

-- L-04: preserve a distinct integrity disposition when a claim links to an
-- accepted operation with canonical residue. Unknown claim exposure remains
-- classified as unknown even when its canonical operation also has residue.
do $claim_residue_dispositions$
declare source text; needle text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('rcss_resolution.resolution_snapshot(uuid,text,uuid)'::regprocedure);
  needle:=$needle$'derivationStatus',e.derivation_status,'tier',case
          when claim_code='claim_matches_accepted_operation' and e.domain not in ('unknown','integrity') then 'verified'
          else 'unresolved' end,
        'code',case when claim_code='claim_matches_accepted_operation' and e.domain in ('unknown','integrity')
          then case e.domain when 'integrity' then 'canonical_residue_present' else 'exposure_unknown' end
          else claim_code end,
        'classificationCode',case when claim_code='claim_matches_accepted_operation' and e.domain in ('unknown','integrity')
          then case e.domain when 'integrity' then 'canonical_residue_present' else 'exposure_unknown' end
          else claim_code end,$needle$;
  replacement:=$replacement$'derivationStatus',e.derivation_status,'tier',case
          when claim_code='claim_matches_accepted_operation' and e.domain not in ('unknown','integrity') then 'verified'
          else 'unresolved' end,
        'code',case when e.domain in ('unknown','integrity')
          then case e.domain when 'integrity' then 'canonical_residue_present' else 'exposure_unknown' end
          else claim_code end,
        'classificationCode',case when e.domain in ('unknown','integrity')
          then case e.domain when 'integrity' then 'canonical_residue_present' else 'exposure_unknown' end
          else claim_code end,$replacement$;
  if pg_catalog.strpos(source,needle)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,needle,''))<>pg_catalog.length(needle) then
    raise exception 'sprint_13_3_claim_exposure_precedence_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);

  needle:=$needle$    fp:=sha256(convert_to(private.canonical_json_text(rows_value),'UTF8'));
    return jsonb_build_object('found',true,'eligible',true,'state','local_claim',$needle$;
  replacement:=$replacement$    if claim_code='canonical_residue_present' and canonical.operation_id is not null then
      rows_value:=rows_value||jsonb_build_array(jsonb_build_object('lineNo',jsonb_array_length(rows_value)+1,
        'domain','integrity','productId',null,'derivationStatus','canonical_residue_present',
        'tier','unresolved','code','canonical_residue_present','classificationCode','canonical_residue_present',
        'detail',null,'proofCountId',null,'proofDecisionLineId',null,'proofDecisionOperationId',null,
        'proofMovementId',null,'proofOperationId',canonical.operation_id));
    end if;
    fp:=sha256(convert_to(private.canonical_json_text(rows_value),'UTF8'));
    return jsonb_build_object('found',true,'eligible',true,'state','local_claim',$replacement$;
  if pg_catalog.strpos(source,needle)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,needle,''))<>pg_catalog.length(needle) then
    raise exception 'sprint_13_3_claim_residue_row_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;
  execute $manifest$create or replace function rcss_resolution.resolution_boundary_manifest()
    returns text language sql immutable security definer set search_path=''
    as $function$ select '94e3eb8468c3cf6345b38f6fabbe7a59b1ce2d0a7d9ae6b82620895f27ad1fd6' $function$
    $manifest$;
  revoke all on function rcss_resolution.resolution_boundary_manifest() from public,anon,authenticated,service_role;
end
$claim_residue_dispositions$;

-- Preserve proof_operation_id on an unknown exposure when a canonical match
-- supplied the identity. Other disposition/proof code relationships stay exact.
alter table rcss_resolution.resolution_dispositions
  drop constraint resolution_dispositions_check7,
  add constraint resolution_dispositions_check7 check (
    ((code in ('claim_matches_accepted_operation','claim_tracked_by_operation','canonical_operation_not_terminal',
      'operation_id_held_by_different_operation','device_sequence_held_by_different_operation'))
      = (proof_operation_id is not null))
    or code='canonical_residue_present'
    or (code='exposure_unknown' and proof_operation_id is not null));

-- F-10: return independently keyed latest observations. Seq is scoped to
-- (shop_id, subject_kind, subject_id), so ordering and merging preserve that identity.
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
    select o.operation_id,'operation'::text subject_kind,o.operation_id subject_id,
      r.id record_id,r.seq,r.classifier_version,
      case when r.closes_subject then 'verified' when r.ack_active then 'acknowledged' else 'unresolved' end tier,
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
    select c.original_operation_id,'local_claim'::text,c.id,r.id,r.seq,r.classifier_version,
      case when r.closes_subject then 'verified' when r.ack_active then 'acknowledged' else 'unresolved' end,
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
  select coalesce(jsonb_agg(jsonb_build_object('operationId',operation_id,'subjectKind',subject_kind,
      'subjectId',subject_id,'recordId',record_id,'resolutionSeq',seq,'tier',tier,
      'classifierVersion',classifier_version,'verifiedDomains',verified_domains,
      'verifiedProducts',verified_products) order by operation_id,subject_kind,subject_id,seq),'[]'::jsonb)
    into result from observations;
  return result;
end
$function$;
revoke all on function public.worker_resolution_observations(uuid,uuid,uuid[]) from public,anon,service_role;
grant execute on function public.worker_resolution_observations(uuid,uuid,uuid[]) to authenticated;

select private.assert_evidence_capabilities();
select private.assert_sprint13_3_capabilities();
commit;
