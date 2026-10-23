begin;

do $preflight$
begin
  if to_regprocedure('rcss_resolution.resolution_guard_context(uuid,uuid,text,xid8)') is null
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_13_3e_precondition_failed';
  end if;
end
$preflight$;

-- Insert guards are invoker functions. These definer readers keep dependent-row
-- lookups out of the restricted writer's direct SELECT privilege surface.
create function rcss_resolution.record_write_context(p_shop uuid,p_record uuid,p_xid xid8)
returns boolean language sql stable security definer set search_path=''
as $function$
  select exists(select 1 from rcss_resolution.resolution_records r where r.shop_id=p_shop and r.id=p_record
    and r.creation_xid=p_xid and rcss_resolution.resolution_guard_context(p_shop,r.operation_id,
      case r.record_kind when 'verify' then 'resolution.verify' when 'acknowledge' then 'resolution.acknowledge' else 'resolution.withdraw' end,p_xid))
$function$;
revoke all on function rcss_resolution.record_write_context(uuid,uuid,xid8) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.record_write_context(uuid,uuid,xid8) to rcss_resolution_writer;

create function rcss_resolution.claim_payload_write_context(p_shop uuid,p_claim uuid,p_xid xid8)
returns boolean language sql stable security definer set search_path=''
as $function$
  select exists(select 1 from rcss_resolution.local_recovery_claims c where c.shop_id=p_shop and c.id=p_claim
    and c.creation_xid=p_xid and rcss_resolution.resolution_guard_context(p_shop,c.submit_operation_id,'recovery.claim_submit',p_xid))
$function$;
revoke all on function rcss_resolution.claim_payload_write_context(uuid,uuid,xid8) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.claim_payload_write_context(uuid,uuid,xid8) to rcss_resolution_writer;

create or replace function rcss_resolution.guard_resolution_insert()
returns trigger language plpgsql security invoker set search_path=''
as $function$
declare shop uuid; operation uuid; xid_value xid8; expected_type text; allowed boolean:=false;
begin
  if current_user<>'rcss_resolution_writer' then raise exception 'resolution_writer_role_required' using errcode='42501'; end if;
  if tg_table_name='resolution_records' then
    shop:=new.shop_id; operation:=new.operation_id; xid_value:=new.creation_xid;
    expected_type:=case new.record_kind when 'verify' then 'resolution.verify' when 'acknowledge' then 'resolution.acknowledge' else 'resolution.withdraw' end;
    allowed:=rcss_resolution.resolution_guard_context(shop,operation,expected_type,xid_value);
  elsif tg_table_name='local_recovery_claims' then
    shop:=new.shop_id; operation:=new.submit_operation_id; xid_value:=new.creation_xid; expected_type:='recovery.claim_submit';
    allowed:=rcss_resolution.resolution_guard_context(shop,operation,expected_type,xid_value);
  elsif tg_table_name='local_recovery_claim_payloads' then
    allowed:=rcss_resolution.claim_payload_write_context(new.shop_id,new.claim_id,new.creation_xid);
  else
    allowed:=rcss_resolution.record_write_context(new.shop_id,new.record_id,new.creation_xid);
  end if;
  if not allowed then raise exception 'resolution_transaction_authority_invalid' using errcode='42501'; end if;
  return new;
end
$function$;
revoke all on function rcss_resolution.guard_resolution_insert() from public,anon,authenticated,service_role;

create function rcss_resolution.resolution_subject_eligible(p_shop uuid,p_kind text,p_id uuid)
returns boolean language sql stable security definer set search_path=''
as $function$
  select case p_kind
    when 'operation' then exists(select 1 from public.operations o where o.shop_id=p_shop and o.operation_id=p_id
      and o.state in ('needs_attention','rejected')
      and not (o.state='rejected' and private.owner_operation_effect_risk(o.shop_id,o.operation_id,o.operation_type)='NO_EXTERNAL_EFFECT'))
    when 'local_claim' then exists(select 1 from rcss_resolution.local_recovery_claims c where c.shop_id=p_shop and c.id=p_id)
    else false end
$function$;
revoke all on function rcss_resolution.resolution_subject_eligible(uuid,text,uuid) from public,anon,authenticated,service_role;

create function public.owner_resolution_subject(p_shop_id uuid,p_subject_kind text,p_subject_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare latest rcss_resolution.resolution_records; rows_json jsonb; subject jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_subject_kind not in ('operation','local_claim') or not rcss_resolution.resolution_subject_eligible(p_shop_id,p_subject_kind,p_subject_id) then
    return null;
  end if;
  select r.* into latest from rcss_resolution.resolution_records r
   where r.shop_id=p_shop_id and r.subject_kind=p_subject_kind and r.subject_id=p_subject_id order by r.seq desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('lineNo',d.line_no,'domain',d.domain,'productId',d.product_id,
    'tier',d.tier,'code',d.code,'classificationCode',d.classification_code,'detail',d.detail,
    'proofCountId',d.proof_count_id,'proofDecisionLineId',d.proof_decision_line_id) order by d.line_no),'[]'::jsonb)
    into rows_json from rcss_resolution.resolution_dispositions d where d.shop_id=p_shop_id and d.record_id=latest.id;
  subject:=jsonb_build_object('subjectKind',p_subject_kind,'subjectId',p_subject_id,'resolutionSeq',coalesce(latest.seq,0),
    'recordId',latest.id,'recordKind',latest.record_kind,'reasonCode',latest.reason_code,'note',latest.note,
    'closesSubject',coalesce(latest.closes_subject,false),'ackActive',coalesce(latest.ack_active,false),
    'classifierVersion',latest.classifier_version,'dispositions',rows_json,
    'links',coalesce((select jsonb_agg(l.linked_operation_id order by l.linked_operation_id) from rcss_resolution.resolution_links l
      where l.shop_id=p_shop_id and l.record_id=latest.id),'[]'::jsonb));
  return subject;
end
$function$;
revoke all on function public.owner_resolution_subject(uuid,text,uuid) from public,anon,service_role;
grant execute on function public.owner_resolution_subject(uuid,text,uuid) to authenticated;

create function public.owner_local_recovery_claims_page(p_shop_id uuid,p_limit integer default 50,p_cursor jsonb default null)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare lim integer; claims jsonb; next_value jsonb; cursor_at timestamptz; cursor_id uuid;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_limit is null or p_limit<1 or p_limit>100 then raise exception 'invalid_limit' using errcode='22023'; end if;
  lim:=p_limit;
  if p_cursor is not null then
    if jsonb_typeof(p_cursor)<>'object' or (select count(*) from jsonb_object_keys(p_cursor))<>2
       or not(p_cursor?'recordedAt' and p_cursor?'claimId') then raise exception 'invalid_cursor' using errcode='22023'; end if;
    begin cursor_at:=(p_cursor->>'recordedAt')::timestamptz; cursor_id:=(p_cursor->>'claimId')::uuid;
    exception when others then raise exception 'invalid_cursor' using errcode='22023'; end;
  end if;
  with page as (select c.* from rcss_resolution.local_recovery_claims c where c.shop_id=p_shop_id
      and (cursor_at is null or (c.recorded_at,c.id)>(cursor_at,cursor_id))
      order by c.recorded_at,c.id limit lim+1), numbered as (select page.*,row_number() over(order by recorded_at,id) rn from page)
  select coalesce(jsonb_agg(jsonb_build_object('claimId',id,'deviceId',device_id,'originalOperationId',original_operation_id,
      'originalLocalSequence',original_local_sequence,'operationType',operation_type,'payloadVersion',payload_version,
      'parseStatus',parse_status,'actorProvenanceStatus',actor_provenance_status,'submittedBy',submitted_by,
      'submittedRole',submitted_role,'recordedAt',recorded_at) order by recorded_at,id) filter(where rn<=lim),'[]'::jsonb),
    (select jsonb_build_object('recordedAt',recorded_at,'claimId',id) from numbered where rn=lim and exists(select 1 from numbered where rn=lim+1))
  into claims,next_value from numbered;
  return jsonb_build_object('claims',claims,'hasMore',next_value is not null,'nextCursor',next_value);
end
$function$;
revoke all on function public.owner_local_recovery_claims_page(uuid,integer,jsonb) from public,anon,service_role;
grant execute on function public.owner_local_recovery_claims_page(uuid,integer,jsonb) to authenticated;

create function public.worker_resolution_observations(p_shop_id uuid,p_device_id uuid,p_operation_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb; actor uuid:=auth.uid(); actor_role public.shop_role;
begin
  if actor is null or coalesce(cardinality(p_operation_ids),0)>200 then raise exception 'not_authorized' using errcode='42501'; end if;
  if exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor
      and m.role='owner' and m.revoked_at is null) then
    actor_role:='owner';
  elsif exists(select 1 from public.device_actors da join public.shop_memberships m
      on m.shop_id=da.shop_id and m.id=da.membership_id
      where da.shop_id=p_shop_id and da.device_id=p_device_id and da.actor_user_id=actor
        and m.user_id=actor and m.role='worker' and m.revoked_at is null) then
    actor_role:='worker';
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
      and (actor_role='owner' or (o.device_id=p_device_id and o.actor_user_id=actor))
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
      and (actor_role='owner' or (c.device_id=p_device_id and c.submitted_by=actor))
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

commit;
