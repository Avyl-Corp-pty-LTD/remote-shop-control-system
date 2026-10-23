begin;

do $preflight$
begin
  if to_regclass('rcss_resolution.local_recovery_claims') is null
     or to_regprocedure('rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)') is null
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_13_3d_precondition_failed';
  end if;
end
$preflight$;

-- Install a fail-closed forward declaration before creating SQL-language
-- guards that reference the final C-1..C-7 graph check. Migration 13.3g
-- replaces this body with the reviewed graph assertion after every reachable
-- function and privilege has been installed. This keeps intermediate replay
-- states non-operational while allowing PostgreSQL to validate the guards.
create function rcss_resolution.resolution_boundary_intact()
returns boolean language sql stable security definer set search_path=''
as $function$ select false $function$;
revoke all on function rcss_resolution.resolution_boundary_intact() from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_boundary_intact() to rcss_resolution_writer;

create function rcss_resolution.resolution_guard_context(p_shop uuid,p_operation uuid,p_expected_type text,p_xid xid8)
returns boolean language sql stable security definer set search_path=''
as $function$
  select current_setting('avyl.resolution_write',true)=p_shop::text||':'||p_operation::text||':'||p_xid::text
    and p_xid=pg_catalog.pg_current_xact_id()
    and exists(select 1 from public.operations o where o.shop_id=p_shop and o.operation_id=p_operation
      and o.operation_type=p_expected_type and o.state='claimed' and o.actor_user_id=auth.uid())
    and rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
    and rcss_resolution.resolution_boundary_intact()
$function$;
revoke all on function rcss_resolution.resolution_guard_context(uuid,uuid,text,xid8) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_guard_context(uuid,uuid,text,xid8) to rcss_resolution_writer;

create function rcss_resolution.guard_resolution_insert()
returns trigger language plpgsql security invoker set search_path=''
as $function$
declare shop uuid; operation uuid; xid_value xid8; expected_type text;
begin
  if current_user<>'rcss_resolution_writer' then raise exception 'resolution_writer_role_required' using errcode='42501'; end if;
  if tg_table_name='resolution_records' then
    shop:=new.shop_id; operation:=new.operation_id; xid_value:=new.creation_xid;
    expected_type:=case new.record_kind when 'verify' then 'resolution.verify' when 'acknowledge' then 'resolution.acknowledge' else 'resolution.withdraw' end;
  elsif tg_table_name='local_recovery_claims' then
    shop:=new.shop_id; operation:=new.submit_operation_id; xid_value:=new.creation_xid; expected_type:='recovery.claim_submit';
  elsif tg_table_name='local_recovery_claim_payloads' then
    shop:=new.shop_id; xid_value:=new.creation_xid;
    select c.submit_operation_id into operation from rcss_resolution.local_recovery_claims c where c.shop_id=shop and c.id=new.claim_id;
    expected_type:='recovery.claim_submit';
  elsif tg_table_name='resolution_dispositions' then
    shop:=new.shop_id; xid_value:=new.creation_xid;
    select r.operation_id into operation from rcss_resolution.resolution_records r where r.shop_id=shop and r.id=new.record_id;
    expected_type:=case (select r.record_kind from rcss_resolution.resolution_records r where r.shop_id=shop and r.id=new.record_id)
      when 'verify' then 'resolution.verify' when 'acknowledge' then 'resolution.acknowledge' else 'resolution.withdraw' end;
  else
    shop:=new.shop_id; xid_value:=new.creation_xid;
    select r.operation_id into operation from rcss_resolution.resolution_records r where r.shop_id=shop and r.id=new.record_id;
    expected_type:=case (select r.record_kind from rcss_resolution.resolution_records r where r.shop_id=shop and r.id=new.record_id)
      when 'verify' then 'resolution.verify' when 'acknowledge' then 'resolution.acknowledge' else 'resolution.withdraw' end;
  end if;
  if operation is null or not rcss_resolution.resolution_guard_context(shop,operation,expected_type,xid_value) then
    raise exception 'resolution_transaction_authority_invalid' using errcode='42501';
  end if;
  return new;
end
$function$;
revoke all on function rcss_resolution.guard_resolution_insert() from public,anon,authenticated,service_role;

create function rcss_resolution.reject_resolution_mutation()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin raise exception 'resolution_records_are_immutable' using errcode='23514'; end
$function$;
revoke all on function rcss_resolution.reject_resolution_mutation() from public,anon,authenticated,service_role;

do $trigger_install$
declare t text;
begin
  foreach t in array array['local_recovery_claims','local_recovery_claim_payloads','resolution_records','resolution_dispositions','resolution_links'] loop
    execute format('create trigger %I before insert on rcss_resolution.%I for each row execute function rcss_resolution.guard_resolution_insert()',t||'_write_guard',t);
    execute format('create trigger %I before update or delete on rcss_resolution.%I for each row execute function rcss_resolution.reject_resolution_mutation()',t||'_append_only',t);
    execute format('create trigger %I before truncate on rcss_resolution.%I for each statement execute function rcss_resolution.reject_resolution_mutation()',t||'_no_truncate',t);
  end loop;
end
$trigger_install$;

create function rcss_resolution.check_claim_payload_pair()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare shop uuid; claim uuid; parsed boolean; payload_count integer;
begin
  if tg_table_name='local_recovery_claims' then shop:=coalesce(new.shop_id,old.shop_id); claim:=coalesce(new.id,old.id);
  else shop:=coalesce(new.shop_id,old.shop_id); claim:=coalesce(new.claim_id,old.claim_id); end if;
  select c.parse_status='parsed' into parsed from rcss_resolution.local_recovery_claims c where c.shop_id=shop and c.id=claim;
  select count(*) into payload_count from rcss_resolution.local_recovery_claim_payloads p where p.shop_id=shop and p.claim_id=claim;
  if found and ((parsed and payload_count<>1) or (not parsed and payload_count<>0)) then
    raise exception 'recovery_claim_payload_pair_invalid' using errcode='23514';
  end if;
  return null;
end
$function$;
revoke all on function rcss_resolution.check_claim_payload_pair() from public,anon,authenticated,service_role;
create constraint trigger local_recovery_claims_payload_pair
  after insert on rcss_resolution.local_recovery_claims deferrable initially deferred
  for each row execute function rcss_resolution.check_claim_payload_pair();
create constraint trigger local_recovery_payload_pair
  after insert on rcss_resolution.local_recovery_claim_payloads deferrable initially deferred
  for each row execute function rcss_resolution.check_claim_payload_pair();

create function rcss_resolution.recovery_claim_lock_context(p_shop uuid,p_session uuid,p_memberships uuid[])
returns boolean language plpgsql volatile security definer set search_path=''
as $function$
declare latest_session uuid; member_id uuid;
begin
  perform 1 from public.shops s where s.id=p_shop for share;
  if not found then return false; end if;
  select s.id into latest_session from public.shop_sessions s where s.shop_id=p_shop
    order by s.session_ordinal desc nulls last,s.opened_at desc,s.id desc limit 1;
  if not exists(select 1 from public.shop_sessions s where s.shop_id=p_shop and s.id=p_session
      and s.id=latest_session and s.state='active') then return false; end if;
  for member_id in select distinct x from unnest(coalesce(p_memberships,'{}'::uuid[])) x order by x loop
    perform 1 from public.shop_memberships m where m.shop_id=p_shop and m.id=member_id for share;
  end loop;
  return true;
end
$function$;
revoke all on function rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[]) to rcss_resolution_writer;

-- R5 validates a claim envelope without ever promoting it to an operation.
create or replace function rcss_resolution.recovery_claim_snapshot(p_shop uuid,p_device uuid,p_envelope jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare parsed jsonb; op_type text; version_value integer; semantic bytea; valid_payload boolean:=false;
  actor uuid; member_id uuid; orig_op uuid; local_seq bigint; held rcss_resolution.local_recovery_claims; duplicate_code text;
  canonical public.operations; sequence_op public.operations; status_value text;
begin
  if jsonb_typeof(p_envelope)<>'object' or octet_length(private.canonical_json_text(p_envelope))>65536 then
    return jsonb_build_object('parseStatus','unparseable','reason','claim_unparseable');
  end if;
  begin
    parsed:=private.parse_operation_envelope(p_envelope);
    op_type:=parsed->>'operation_type'; version_value:=(parsed->>'payload_version')::integer;
    actor:=(parsed->>'actor_id')::uuid; orig_op:=(parsed->>'operation_id')::uuid;
    local_seq:=(parsed->>'local_sequence')::bigint;
    if (parsed->>'shop_id')::uuid<>p_shop or (parsed->>'device_id')::uuid<>p_device then
      return jsonb_build_object('parseStatus','mismatch','reason',case when (parsed->>'shop_id')::uuid<>p_shop then 'claim_shop_mismatch' else 'claim_device_mismatch' end);
    end if;
    if op_type='sale.create' and version_value in (1,2,3) then
      valid_payload:=case version_value when 1 then private.parse_sale_payload_v1(parsed->'payload') is not null
        when 2 then private.parse_sale_payload_v2(parsed->'payload') is not null
        else private.parse_sale_payload_v3(parsed->'payload') is not null end;
    elsif op_type='expense.record' and version_value=2 then valid_payload:=private.expense_payload_v2_valid(parsed->'payload');
    end if;
    semantic:=private.operation_semantic_hash(parsed);
  exception when others then
    return jsonb_build_object('parseStatus','unparseable','reason','claim_unparseable');
  end;
  select d.membership_id into member_id from public.device_actors d
    where d.shop_id=p_shop and d.device_id=p_device and d.actor_user_id=actor;
  if member_id is null then member_id:=null; end if;
  select c.* into held from rcss_resolution.local_recovery_claims c
    where c.shop_id=p_shop and c.device_id=p_device
      and (c.original_operation_id=orig_op or c.original_local_sequence=local_seq)
    order by (c.original_operation_id=orig_op) desc limit 1;
  if found then
    duplicate_code:=case when held.envelope_hash=sha256(convert_to(private.canonical_json_text(p_envelope),'UTF8'))
      then 'claim_already_registered' else 'claim_key_conflict' end;
  end if;
  if not valid_payload then
    return jsonb_build_object('parseStatus','unparseable','reason','claim_unparseable','shopId',p_shop,
      'deviceId',p_device,'originalOperationId',orig_op,'originalLocalSequence',local_seq,
      'claimedActorUserId',actor,'claimedActorMembershipId',member_id,'operationType',op_type,
      'payloadVersion',version_value,'claimedSessionId',(parsed->>'session_id')::uuid,
      'claimedClientCreatedAt',parsed->>'client_created_at','semanticHash',null,
      'envelopeHash',encode(sha256(convert_to(private.canonical_json_text(p_envelope),'UTF8')),'hex'),
      'comparisonCode','claim_unparseable','actorEnrolled',member_id is not null,'payload',null,
      'duplicateCode',duplicate_code,'duplicateClaimId',held.id);
  end if;
  select o.* into canonical from public.operations o where o.shop_id=p_shop and o.operation_id=orig_op;
  select o.* into sequence_op from public.operations o where o.shop_id=p_shop and o.device_id=p_device
    and o.local_sequence=local_seq and o.operation_id<>orig_op;
  if found then status_value:='device_sequence_held_by_different_operation';
  elsif canonical.operation_id is not null and (canonical.semantic_hash<>semantic or canonical.actor_user_id<>actor
      or canonical.operation_type<>op_type or canonical.payload_version<>version_value) then status_value:='operation_id_held_by_different_operation';
  elsif canonical.operation_id is not null and canonical.state='accepted' then status_value:='claim_matches_accepted_operation';
  elsif canonical.operation_id is not null and canonical.state in ('needs_attention','rejected') then status_value:='claim_tracked_by_operation';
  elsif canonical.operation_id is not null then status_value:='canonical_operation_not_terminal';
  else status_value:='no_canonical_operation'; end if;
  return jsonb_build_object('parseStatus','parsed','shopId',p_shop,'deviceId',p_device,'originalOperationId',orig_op,
    'originalLocalSequence',local_seq,'claimedActorUserId',actor,'claimedActorMembershipId',member_id,
    'operationType',op_type,'payloadVersion',version_value,'claimedSessionId',(parsed->>'session_id')::uuid,
    'claimedClientCreatedAt',parsed->>'client_created_at','semanticHash',encode(semantic,'hex'),
    'envelopeHash',encode(sha256(convert_to(private.canonical_json_text(p_envelope),'UTF8')),'hex'),
    'comparisonCode',status_value,'actorEnrolled',member_id is not null,'payload',parsed->'payload',
    'duplicateCode',duplicate_code,'duplicateClaimId',held.id);
end
$function$;
revoke all on function rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb) to rcss_resolution_writer;

create function public.recovery_claim_submit(p_envelope jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $function$
declare started jsonb; payload jsonb; claim_env jsonb; ctx jsonb; shop uuid; sid uuid; actor uuid;
 submit_op uuid; device uuid; claim_id uuid:=gen_random_uuid(); members uuid[]; code text;
begin
  started:=rcss_resolution.resolution_begin(p_envelope,'recovery.claim_submit');
  if started->>'kind'<>'execute' then return started; end if;
  shop:=(started->>'shopId')::uuid; sid:=(started->>'sessionId')::uuid;
  actor:=(started->>'actorId')::uuid; submit_op:=(started->>'operationId')::uuid;
  device:=(started->>'deviceId')::uuid; payload:=started->'payload';
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>2
     or not(payload?'claimEnvelope' and payload?'deviceRecoveryCode')
     or jsonb_typeof(payload->'claimEnvelope')<>'object'
     or jsonb_typeof(payload->'deviceRecoveryCode')<>'string'
     or payload->>'deviceRecoveryCode' !~ '^[A-Z0-9]{4,12}(-[A-Z0-9]{4,12}){1,3}$' then
    return rcss_resolution.resolution_finish(shop,submit_op,'rejected','invalid_payload','{}');
  end if;
  if started->>'actorRole' not in ('owner','worker') then
    return rcss_resolution.resolution_finish(shop,submit_op,'rejected','not_authorized','{}');
  end if;
  claim_env:=payload->'claimEnvelope';
  ctx:=rcss_resolution.recovery_claim_snapshot(shop,device,claim_env);
  if ctx->>'reason'='claim_shop_mismatch' then return rcss_resolution.resolution_finish(shop,submit_op,'rejected','claim_shop_mismatch','{}'); end if;
  if ctx->>'reason'='claim_device_mismatch' then return rcss_resolution.resolution_finish(shop,submit_op,'rejected','claim_device_mismatch','{}'); end if;
  if ctx->>'parseStatus' not in ('parsed','unparseable') or ctx->>'originalOperationId' is null then
    return rcss_resolution.resolution_finish(shop,submit_op,'rejected','invalid_payload','{}');
  end if;
  if started->>'actorRole'='worker' and ctx->>'claimedActorUserId'<>actor::text then
    return rcss_resolution.resolution_finish(shop,submit_op,'rejected','claim_actor_not_authorized','{}');
  end if;
  if ctx->>'claimedActorMembershipId' is not null then members:=array[(ctx->>'claimedActorMembershipId')::uuid]; else members:='{}'::uuid[]; end if;
  if not rcss_resolution.recovery_claim_lock_context(shop,sid,members) then
    return rcss_resolution.resolution_finish(shop,submit_op,'rejected','resolution_session_stale','{}');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('recovery-device:'||shop::text||':'||device::text,0));
  perform pg_advisory_xact_lock(hashtextextended('recovery-operation:'||shop::text||':'||device::text||':'||(ctx->>'originalOperationId'),0));
  perform pg_advisory_xact_lock(hashtextextended('recovery-sequence:'||shop::text||':'||device::text||':'||(ctx->>'originalLocalSequence'),0));
  ctx:=rcss_resolution.recovery_claim_snapshot(shop,device,claim_env);
  if ctx->>'duplicateCode' is not null then
    code:=ctx->>'duplicateCode';
    return rcss_resolution.resolution_finish(shop,submit_op,'rejected',code,
      jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','local_recovery_claim','id',ctx->>'duplicateClaimId'))));
  end if;
  perform set_config('avyl.resolution_write',shop::text||':'||submit_op::text||':'||pg_current_xact_id()::text,true);
  insert into rcss_resolution.local_recovery_claims(shop_id,id,device_id,original_operation_id,original_local_sequence,
    claimed_actor_user_id,claimed_actor_membership_id,operation_type,payload_version,claimed_session_id,
    claimed_client_created_at,device_recovery_code,envelope_hash,parse_status,actor_provenance_status,
    submit_operation_id,submit_session_id,submitted_by,submitted_role,semantic_hash)
  values(shop,claim_id,device,(ctx->>'originalOperationId')::uuid,(ctx->>'originalLocalSequence')::bigint,
    (ctx->>'claimedActorUserId')::uuid,nullif(ctx->>'claimedActorMembershipId','')::uuid,ctx->>'operationType',
    (ctx->>'payloadVersion')::integer,(ctx->>'claimedSessionId')::uuid,(ctx->>'claimedClientCreatedAt')::timestamptz,
    payload->>'deviceRecoveryCode',decode(ctx->>'envelopeHash','hex'),ctx->>'parseStatus',
    case when coalesce((ctx->>'actorEnrolled')::boolean,false) then 'enrollment_verified' else 'enrollment_unproven' end,
    submit_op,sid,actor,(started->>'actorRole')::public.shop_role,
    case when ctx->>'parseStatus'='parsed' then decode(ctx->>'semanticHash','hex') else null end);
  if ctx->>'parseStatus'='parsed' then
    insert into rcss_resolution.local_recovery_claim_payloads(shop_id,claim_id,payload) values(shop,claim_id,ctx->'payload');
  end if;
  return rcss_resolution.resolution_finish(shop,submit_op,'accepted','recovery_claim_registered',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','local_recovery_claim','id',claim_id::text))));
end
$function$;
revoke all on function public.recovery_claim_submit(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.recovery_claim_submit(jsonb) to authenticated;
grant create on schema public to rcss_resolution_writer;
alter function public.recovery_claim_submit(jsonb) owner to rcss_resolution_writer;
revoke create on schema public from rcss_resolution_writer;

commit;
