begin;

-- A credit sale reserves its canonical operation row before the client allocates
-- a device sequence or sends create_sale. Reserved rows have no device/session,
-- payload, sequence, or business effects yet.
alter table public.operations alter column device_id drop not null;
alter table public.operations alter column local_sequence drop not null;
alter table public.operations alter column shop_session_id drop not null;
alter table public.operations add column reservation_membership_id uuid
  references public.shop_memberships(id) on delete restrict;
alter table public.operations add column reservation_request_id uuid;
alter table public.operations add column reservation_expires_at timestamptz;

create unique index operations_credit_reservation_request_key
  on public.operations(shop_id,actor_user_id,reservation_request_id,operation_type,payload_version)
  where reservation_request_id is not null;

create function private.credit_reservation_quota()
returns integer language sql immutable set search_path = ''
as $function$ select 5 $function$;

create function private.credit_reservation_ttl()
returns interval language sql immutable set search_path = ''
as $function$ select interval '24 hours' $function$;

alter table public.operations drop constraint operations_state_check;
alter table public.operations add constraint operations_state_check
  check (state in ('reserved','claimed','awaiting_dependencies','accepted','rejected','needs_attention'));
alter table public.operations drop constraint operations_local_sequence_check;
alter table public.operations add constraint operations_local_sequence_check
  check (((state='reserved' or (state='rejected' and result_code in ('client_abandoned','reservation_expired'))) and local_sequence is null) or
         (state<>'reserved' and local_sequence between 1 and 9007199254740991));
alter table public.operations drop constraint operations_result_shape;
alter table public.operations add constraint operations_result_shape check (
  (state in ('reserved','claimed') and result_code is null and processed_at is null)
  or (state not in ('reserved','claimed') and result_code is not null and processed_at is not null)
);
alter table public.operations add constraint operations_reservation_shape check (
  (state='reserved' and device_id is null and local_sequence is null and shop_session_id is null
    and reservation_membership_id is not null and reservation_request_id is not null
    and reservation_expires_at is not null and actor_role='worker')
  or (state='rejected' and result_code in ('client_abandoned','reservation_expired') and device_id is null
    and local_sequence is null and shop_session_id is null
    and reservation_membership_id is not null and reservation_request_id is not null and actor_role='worker')
  or (state<>'reserved' and device_id is not null and local_sequence is not null and shop_session_id is not null)
);
alter table public.operations add constraint operations_credit_reservation_metadata_shape check (
  (reservation_request_id is null and reservation_expires_at is null and reservation_membership_id is null)
  or (reservation_request_id is not null and reservation_membership_id is not null
      and operation_type='sale.create' and payload_version=3)
);

create or replace function private.guard_operation_write()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare active_token text;
begin
  if tg_op = 'DELETE' then raise exception 'operation history cannot be deleted' using errcode = '23514'; end if;
  active_token := current_setting('avyl.operation_claim', true);
  if tg_op = 'INSERT' then
    if active_token is distinct from new.shop_id::text || ':' || new.operation_id::text then
      raise exception 'operation insert requires active trusted claim' using errcode = '42501';
    end if;
    if new.state='reserved' and current_setting('avyl.operation_reserve',true) is distinct from active_token then
      raise exception 'operation reservation requires trusted reservation RPC' using errcode = '42501';
    end if;
    if new.state='reserved' or (new.state='claimed' and new.result_code is null and new.processed_at is null) then
      return new;
    end if;
    if current_setting('avyl.revoked_operation_insert',true) is distinct from active_token
       or new.state is distinct from 'needs_attention'
       or new.result_code is distinct from 'actor_membership_revoked'
       or new.processed_at is null then
      raise exception 'operation must be reserved or claimed first' using errcode = '23514';
    end if;
    return new;
  end if;

  if old.state='reserved' then
    if active_token is distinct from old.shop_id::text || ':' || old.operation_id::text
       or new.shop_id is distinct from old.shop_id or new.operation_id is distinct from old.operation_id
       or new.operation_type is distinct from old.operation_type or new.payload_version is distinct from old.payload_version
       or new.envelope_version is distinct from old.envelope_version or new.hash_version is distinct from old.hash_version
       or new.actor_user_id is distinct from old.actor_user_id or new.actor_role is distinct from old.actor_role
       or new.reservation_membership_id is distinct from old.reservation_membership_id
       or new.reservation_request_id is distinct from old.reservation_request_id
       or new.received_at is distinct from old.received_at then
      raise exception 'operation reservation identity is immutable' using errcode = '23514';
    end if;
    if new.state='rejected' and new.result_code in ('client_abandoned','reservation_expired') then
      if new.semantic_hash is distinct from old.semantic_hash or new.device_id is not null
         or new.local_sequence is not null or new.shop_session_id is not null
         or new.client_created_at is distinct from old.client_created_at
         or new.timezone is distinct from old.timezone or new.client_app_version is distinct from old.client_app_version
         or new.reservation_expires_at is distinct from old.reservation_expires_at
         or new.result_metadata<>'{}'::jsonb or new.processed_at is null then
        raise exception 'reserved operation can only be abandoned without execution' using errcode = '23514';
      end if;
      return new;
    end if;
    if new.state='claimed' then
      if new.semantic_hash is null or new.device_id is null or new.local_sequence is null
         or new.shop_session_id is null or new.client_created_at is null
         or new.reservation_expires_at is not null
         or new.timezone<>'Africa/Johannesburg' or new.result_code is not null or new.processed_at is not null
         or new.result_metadata<>'{}'::jsonb then
        raise exception 'reserved operation promotion is incomplete' using errcode = '23514';
      end if;
      return new;
    end if;
    raise exception 'operation reservation mutation is not an allowed transition' using errcode = '23514';
  end if;

  if active_token is distinct from old.shop_id::text || ':' || old.operation_id::text
     or new.shop_id is distinct from old.shop_id or new.operation_id is distinct from old.operation_id
     or new.operation_type is distinct from old.operation_type or new.payload_version is distinct from old.payload_version
     or new.envelope_version is distinct from old.envelope_version or new.semantic_hash is distinct from old.semantic_hash
     or new.hash_version is distinct from old.hash_version or new.actor_user_id is distinct from old.actor_user_id
     or new.actor_role is distinct from old.actor_role or new.device_id is distinct from old.device_id
     or new.local_sequence is distinct from old.local_sequence or new.shop_session_id is distinct from old.shop_session_id
     or new.client_created_at is distinct from old.client_created_at or new.timezone is distinct from old.timezone
     or new.client_app_version is distinct from old.client_app_version or new.received_at is distinct from old.received_at
     or new.reservation_membership_id is distinct from old.reservation_membership_id
     or new.reservation_request_id is distinct from old.reservation_request_id
     or old.state in ('accepted','rejected','needs_attention')
     or not ((old.state = 'claimed' and new.state in ('awaiting_dependencies','accepted','rejected','needs_attention'))
          or (old.state = 'awaiting_dependencies' and new.state in ('accepted','rejected','needs_attention'))) then
    raise exception 'operation mutation is not an allowed trusted transition' using errcode = '23514';
  end if;
  return new;
end;
$function$;

create or replace function private.assert_operation_commit(target_shop_id uuid, target_operation_id uuid)
returns void language plpgsql security definer set search_path = ''
as $function$
declare op public.operations;
begin
  select o.* into op from public.operations o where o.shop_id=target_shop_id and o.operation_id=target_operation_id;
  if not found then return; end if;
  if op.state='reserved' then return; end if;
  if op.state = 'claimed' then raise exception 'claimed operation cannot commit' using errcode = '23514'; end if;
  if op.state = 'accepted' and not exists (
    select 1 from public.shop_sessions s where s.id=op.shop_session_id and s.shop_id=op.shop_id
  ) then raise exception 'accepted operation requires same-shop session' using errcode = '23514'; end if;
  if not exists (select 1 from public.operation_payloads p where p.shop_id=op.shop_id and p.operation_id=op.operation_id)
     and not (op.state='rejected' and op.result_code in ('client_abandoned','reservation_expired')) then
    raise exception 'operation payload missing' using errcode = '23514';
  end if;
end;
$function$;

create or replace function public.reserve_credit_sale_operation(
  p_shop_id uuid,
  p_reservation_request_id uuid,
  p_operation_type text,
  p_payload_version integer
)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
  member_id uuid;
  member_role public.shop_role;
  operation_row public.operations;
  canonical_id uuid;
  reservation_hash bytea;
  request_lock text;
  quota_lock text;
  operation_lock text;
  active_count integer;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.id,m.role into member_id,member_role from public.shop_memberships m
   where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null for share;
  if not found or member_role<>'worker' then raise exception 'not_authorized' using errcode='42501'; end if;
  if p_reservation_request_id is null or p_operation_type<>'sale.create' or p_payload_version<>3
     or not exists(select 1 from public.operation_types t where t.code=p_operation_type
       and p_payload_version between t.min_payload_version and t.max_payload_version) then
    return jsonb_build_object('kind','conflict','code','operation_id_conflict');
  end if;

  request_lock := 'credit-reservation-request:'||p_shop_id::text||':'||actor::text||':'||p_reservation_request_id::text;
  quota_lock := 'credit-reservation-quota:'||p_shop_id::text||':'||actor::text;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(request_lock,0));
  -- Initial replay lookup is discovery only. Existing operations always take the canonical
  -- shop+operation advisory lock before their row lock, matching begin_operation/resolve.
  select o.* into operation_row from public.operations o
   where o.shop_id=p_shop_id and o.actor_user_id=actor
     and o.reservation_request_id=p_reservation_request_id
     and o.operation_type=p_operation_type and o.payload_version=p_payload_version;
  if found then
    canonical_id := operation_row.operation_id;
    operation_lock := p_shop_id::text||':'||canonical_id::text;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(operation_lock,0));
    -- Re-read authoritative state under the canonical lock; never use discovery state here.
    select o.* into operation_row from public.operations o
     where o.shop_id=p_shop_id and o.operation_id=canonical_id for update;
    if not found or operation_row.actor_user_id<>actor
       or operation_row.reservation_request_id<>p_reservation_request_id
       or operation_row.operation_type<>p_operation_type
       or operation_row.payload_version<>p_payload_version then
      return jsonb_build_object('kind','conflict','code','operation_id_conflict');
    end if;
    if operation_row.state='reserved' and operation_row.reservation_expires_at<=clock_timestamp() then
      perform set_config('avyl.operation_claim',operation_lock,true);
      update public.operations set state='rejected',result_code='reservation_expired',
        result_metadata='{}',processed_at=clock_timestamp()
       where shop_id=p_shop_id and operation_id=canonical_id and state='reserved';
      return private.operation_result_json(p_shop_id,canonical_id,false);
    end if;
    if operation_row.state in ('accepted','rejected','needs_attention') then
      return private.operation_result_json(p_shop_id,canonical_id,true);
    end if;
    if operation_row.state='reserved' then
      return jsonb_build_object('kind','reserved','operationId',canonical_id,'replayed',true);
    end if;
    return jsonb_build_object('kind','in_progress','operationId',canonical_id);
  end if;

  -- Request lock serializes identical tokens; quota is needed only for a fresh insert.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(quota_lock,0));
  select count(*)::integer into active_count from public.operations o
   where o.shop_id=p_shop_id and o.actor_user_id=actor and o.operation_type='sale.create'
     and o.payload_version=3 and o.state='reserved'
     and o.reservation_expires_at>clock_timestamp();
  if active_count>=private.credit_reservation_quota() then
    return jsonb_build_object('kind','quota_exceeded','code','credit_recovery_limit');
  end if;

  canonical_id := gen_random_uuid();
  operation_lock := p_shop_id::text||':'||canonical_id::text;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(operation_lock,0));
  reservation_hash := sha256(convert_to(private.canonical_json_text(jsonb_build_object(
    'reservation',true,'shopId',p_shop_id,'reservationRequestId',p_reservation_request_id,
    'operationId',canonical_id,'actorId',actor,
    'operationType',p_operation_type,'payloadVersion',p_payload_version,'membershipId',member_id
  )),'UTF8'));
  perform set_config('avyl.operation_claim',operation_lock,true);
  perform set_config('avyl.operation_reserve',operation_lock,true);
  insert into public.operations(
    shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
    actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,
    client_app_version,state,reservation_membership_id,reservation_request_id,reservation_expires_at
  ) values (
    p_shop_id,canonical_id,p_operation_type,p_payload_version,1,reservation_hash,1,
    actor,member_role,null,null,null,clock_timestamp(),'Africa/Johannesburg',null,'reserved',member_id,
    p_reservation_request_id,clock_timestamp()+private.credit_reservation_ttl()
  );
  return jsonb_build_object('kind','reserved','operationId',canonical_id,'replayed',false);
end;
$function$;

revoke all on function public.reserve_credit_sale_operation(uuid,uuid,text,integer) from public,anon;
grant execute on function public.reserve_credit_sale_operation(uuid,uuid,text,integer) to authenticated;

create or replace function public.resolve_credit_sale(p_shop_id uuid, p_operation_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare
  actor uuid := (select auth.uid());
  member_role public.shop_role;
  operation_row public.operations;
  operation_payload jsonb;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into member_role from public.shop_memberships m
   where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null for share;
  if not found or member_role<>'worker' then raise exception 'not_authorized' using errcode='42501'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_shop_id::text || ':' || p_operation_id::text, 0));
  select o.* into operation_row from public.operations o
   where o.shop_id=p_shop_id and o.operation_id=p_operation_id for update;
  if not found then
    return jsonb_build_object('kind','conflict','operationId',p_operation_id,'code','operation_id_conflict');
  end if;
  if operation_row.actor_user_id<>actor or operation_row.operation_type<>'sale.create'
     or operation_row.payload_version<>3 then
    return jsonb_build_object('kind','conflict','operationId',p_operation_id,'code','operation_id_conflict');
  end if;
  if operation_row.state='reserved' and operation_row.reservation_expires_at<=clock_timestamp() then
    perform set_config('avyl.operation_claim',p_shop_id::text || ':' || p_operation_id::text,true);
    update public.operations set state='rejected',result_code='reservation_expired',
      result_metadata='{}',processed_at=clock_timestamp()
     where shop_id=p_shop_id and operation_id=p_operation_id and state='reserved';
    perform set_config('avyl.operation_claim','',true);
    return private.operation_result_json(p_shop_id,p_operation_id,false);
  end if;
  if operation_row.state in ('accepted','rejected','needs_attention') then
    return private.operation_result_json(p_shop_id,p_operation_id,true);
  end if;

  if operation_row.state<>'reserved' then
    select p.payload into operation_payload from public.operation_payloads p
     where p.shop_id=p_shop_id and p.operation_id=p_operation_id;
    if not found or not exists(
      select 1 from jsonb_array_elements(coalesce(operation_payload->'payments','[]'::jsonb)) p(value)
       where p.value->>'method'='credit'
    ) then
      return jsonb_build_object('kind','conflict','operationId',p_operation_id,'code','operation_id_conflict');
    end if;
  end if;

  perform set_config('avyl.operation_claim',p_shop_id::text || ':' || p_operation_id::text,true);
  update public.operations
     set state='rejected',result_code='client_abandoned',result_metadata='{}',processed_at=clock_timestamp()
   where shop_id=p_shop_id and operation_id=p_operation_id
     and state in ('reserved','claimed','awaiting_dependencies');
  perform set_config('avyl.operation_claim','',true);
  return private.operation_result_json(p_shop_id,p_operation_id,false);
end;
$function$;

revoke all on function public.resolve_credit_sale(uuid,uuid) from public,anon;
grant execute on function public.resolve_credit_sale(uuid,uuid) to authenticated;

create or replace function private.begin_operation(p_envelope jsonb, p_expected_type text)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare
  p jsonb;
  actor uuid;
  member_id uuid;
  member_role public.shop_role;
  min_v integer;
  max_v integer;
  hash bytea;
  current_op public.operations;
  op_found boolean := false;
  inserted boolean := false;
  dep_state text;
  cycle_found boolean;
begin
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.id,m.role into member_id,member_role from public.shop_memberships m
   where m.shop_id=(p->>'shop_id')::uuid and m.user_id=actor and m.revoked_at is null for share;
  if not found then
    perform set_config('avyl.operation_execute', '', true);
    return private.preserve_revoked_operation(p_envelope,p_expected_type);
  end if;
  if (p->>'actor_id')::uuid<>actor then raise exception 'actor_mismatch' using errcode='42501'; end if;
  perform set_config('avyl.operation_execute','',true);
  if p->>'operation_type' is distinct from p_expected_type then raise exception 'operation_type_mismatch' using errcode='22023'; end if;
  hash:=private.operation_semantic_hash(p);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended((p->>'shop_id')||':'||(p->>'operation_id'),0));
  perform set_config('avyl.operation_claim',(p->>'shop_id')||':'||(p->>'operation_id'),true);
  select o.* into current_op from public.operations o
   where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
  op_found:=found;
  if op_found and current_op.actor_user_id<>actor then
    return jsonb_build_object('kind','conflict','operationId',(p->>'operation_id')::uuid,'code','operation_id_conflict');
  end if;
  if op_found and current_op.operation_type='sale.create' and current_op.payload_version=3
     and current_op.state='reserved' and current_op.reservation_expires_at<=clock_timestamp() then
    update public.operations set state='rejected',result_code='reservation_expired',
      result_metadata='{}',processed_at=clock_timestamp()
     where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
    return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
  end if;
  if op_found and current_op.operation_type='sale.create' and current_op.payload_version=3
     and current_op.state='rejected' and current_op.result_code in ('client_abandoned','reservation_expired') then
    return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
  end if;

  select t.min_payload_version,t.max_payload_version into min_v,max_v
    from public.operation_types t where t.code=p->>'operation_type';
  if not found then raise exception 'unsupported_operation_type' using errcode='22023'; end if;
  if (p->>'payload_version')::integer>max_v then raise exception 'payload_version_unsupported' using errcode='22023'; end if;
  if op_found and (current_op.operation_type is distinct from p->>'operation_type'
      or current_op.payload_version is distinct from (p->>'payload_version')::integer) then
    return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
  end if;

  if op_found and current_op.state='reserved' then
    if p->>'operation_type'<>'sale.create' or (p->>'payload_version')::integer<>3 then
      return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
    end if;
    insert into public.devices(shop_id,id,first_seen_by)
    values((p->>'shop_id')::uuid,(p->>'device_id')::uuid,actor) on conflict do nothing;
    perform private.enroll_device_actor((p->>'shop_id')::uuid,(p->>'device_id')::uuid,member_id);
    if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
      and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
      and o.result_code is distinct from 'actor_membership_revoked'
      and o.operation_id<>(p->>'operation_id')::uuid) then
      raise exception 'local_sequence_conflict' using errcode='23505';
    end if;
    update public.operations set semantic_hash=hash,actor_role=member_role,device_id=(p->>'device_id')::uuid,
      local_sequence=(p->>'local_sequence')::bigint,shop_session_id=(p->>'session_id')::uuid,
      client_created_at=(p->>'client_created_at')::timestamptz,timezone=p->>'timezone',
      client_app_version=p->>'client_app_version',state='claimed',reservation_expires_at=null
     where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
    inserted:=true;
  elsif op_found and current_op.semantic_hash<>hash then
    insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
    values(current_op.shop_id,current_op.operation_id,hash,actor)
    on conflict (shop_id,operation_id) do update
      set attempt_count=case when public.operation_conflicts.attempt_count<2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,
          last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
    return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
  end if;

  if not op_found and p->>'operation_type'='sale.create' and (p->>'payload_version')::integer=3 then
    raise exception 'operation_not_reserved' using errcode='42501';
  end if;

  if not inserted then
    insert into public.devices(shop_id,id,first_seen_by)
    values((p->>'shop_id')::uuid,(p->>'device_id')::uuid,actor) on conflict do nothing;
    perform private.enroll_device_actor((p->>'shop_id')::uuid,(p->>'device_id')::uuid,member_id);
    begin
      insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
        actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,client_app_version,state)
      values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->>'operation_type',(p->>'payload_version')::integer,1,hash,1,
        actor,member_role,(p->>'device_id')::uuid,(p->>'local_sequence')::bigint,(p->>'session_id')::uuid,
        (p->>'client_created_at')::timestamptz,p->>'timezone',p->>'client_app_version','claimed')
      on conflict (shop_id,operation_id) do nothing;
      inserted:=found;
    exception when unique_violation then
      if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
        and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
        and o.result_code is distinct from 'actor_membership_revoked' and o.operation_id<>(p->>'operation_id')::uuid) then
        raise exception 'local_sequence_conflict' using errcode='23505';
      end if;
      raise;
    end;
  end if;

  if not inserted then
    select o.* into current_op from public.operations o
     where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
    if current_op.actor_user_id<>actor then raise exception 'not_authorized' using errcode='42501'; end if;
    if current_op.operation_type='sale.create' and current_op.payload_version=3
       and current_op.state='rejected' and current_op.result_code in ('client_abandoned','reservation_expired') then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    if current_op.semantic_hash<>hash then
      insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
      values(current_op.shop_id,current_op.operation_id,hash,actor)
      on conflict (shop_id,operation_id) do update
        set attempt_count=case when public.operation_conflicts.attempt_count<2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,
            last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
      return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
    end if;
    if current_op.state<>'awaiting_dependencies' then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    if not exists(select 1 from public.shop_sessions s where s.id=current_op.shop_session_id and s.shop_id=current_op.shop_id) then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    cycle_found:=private.operation_dependency_cycle(current_op.shop_id,current_op.operation_id);
    if cycle_found then
      update public.operations set state='rejected',result_code='dependency_cycle',processed_at=clock_timestamp()
       where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
    end if;
    select private.evaluate_operation_dependencies(current_op.shop_id,
      coalesce(jsonb_agg(to_jsonb(d.depends_on_operation_id::text) order by d.depends_on_operation_id::text collate "C"),'[]'::jsonb))
      into dep_state from public.operation_dependencies d where d.shop_id=current_op.shop_id and d.operation_id=current_op.operation_id;
    if dep_state='failed' then
      update public.operations set state='needs_attention',result_code='dependency_failed',processed_at=clock_timestamp()
       where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
    elsif dep_state='pending' then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    perform set_config('avyl.operation_execute',current_op.shop_id::text||':'||current_op.operation_id::text,true);
    return jsonb_build_object('kind','execute','operationId',current_op.operation_id,'replayed',false,'state','awaiting_dependencies');
  end if;

  if (p->>'payload_version')::integer<min_v then
    insert into public.operation_payloads(shop_id,operation_id,payload) values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');
    update public.operations set state='needs_attention',result_code='unsupported_payload_version',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
    and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
    and o.result_code is distinct from 'actor_membership_revoked' and o.operation_id<>(p->>'operation_id')::uuid) then
    raise exception 'local_sequence_conflict' using errcode='23505';
  end if;
  insert into public.operation_payloads(shop_id,operation_id,payload) values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');
  insert into public.operation_dependencies(shop_id,operation_id,depends_on_operation_id)
    select (p->>'shop_id')::uuid,(p->>'operation_id')::uuid,(value#>>'{}')::uuid from jsonb_array_elements(p->'dependencies') d(value);
  cycle_found:=private.operation_dependency_cycle((p->>'shop_id')::uuid,(p->>'operation_id')::uuid);
  if cycle_found then
    update public.operations set state='rejected',result_code='dependency_cycle',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  if not exists(select 1 from public.shop_sessions s where s.id=(p->>'session_id')::uuid and s.shop_id=(p->>'shop_id')::uuid) then
    update public.operations set state='awaiting_dependencies',result_code='session_unresolved',result_metadata='{}',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  dep_state:=private.evaluate_operation_dependencies((p->>'shop_id')::uuid,p->'dependencies');
  if dep_state='failed' then
    update public.operations set state='needs_attention',result_code='dependency_failed',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  elsif dep_state='pending' then
    update public.operations set state='awaiting_dependencies',result_code='dependencies_pending',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  perform set_config('avyl.operation_execute',(p->>'shop_id')||':'||(p->>'operation_id'),true);
  return jsonb_build_object('kind','execute','operationId',(p->>'operation_id')::uuid,'replayed',false,'state','claimed');
end;
$function$;

revoke all on function private.begin_operation(jsonb,text) from public,anon,authenticated,service_role;

-- V1 v3 is currently the online credit path. Its supported shapes are credit
-- only and cash plus credit; card-plus-credit and three-way allocations need a
-- separately approved consumer before the server contract is expanded.
create or replace function private.parse_sale_payload_v3(value jsonb)
returns jsonb language plpgsql immutable set search_path=''
as $function$
declare payment jsonb; method_seen text[]:='{}'; id_seen uuid[]:='{}'; amount_text text;
begin
  if jsonb_typeof(value)<>'object' or (select count(*) from jsonb_object_keys(value)) not between 3 and 4
     or not(value?'saleId' and value?'lines' and value?'payments')
     or (value?'customerId' and (jsonb_typeof(value->'customerId')<>'string'
       or coalesce(value->>'customerId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')) then return null; end if;
  if private.parse_sale_payload_v1(value-'payments'-'customerId') is null
     or jsonb_typeof(value->'payments')<>'array' or jsonb_array_length(value->'payments') not between 1 and 2 then return null; end if;
  for payment in select x.value from jsonb_array_elements(value->'payments') x(value) loop
    if jsonb_typeof(payment)<>'object' or payment->>'method' not in ('cash','card','credit')
       or coalesce(payment->>'paymentId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return null; end if;
    if payment->>'method' in ('cash','credit') and ((select count(*) from jsonb_object_keys(payment))<>3
       or not(payment?'amountCents') or payment?'terminalApproved') then return null; end if;
    if payment->>'method'='card' and ((select count(*) from jsonb_object_keys(payment))<>4
       or not(payment?'amountCents' and payment->'terminalApproved'='true'::jsonb)) then return null; end if;
    amount_text:=payment->>'amountCents';
    if jsonb_typeof(payment->'amountCents')<>'string' or amount_text !~ '^[1-9][0-9]{0,18}$'
       or amount_text::numeric>9223372036854775807 then return null; end if;
    if (payment->>'paymentId')::uuid=any(id_seen) or payment->>'method'=any(method_seen) then return null; end if;
    id_seen:=array_append(id_seen,(payment->>'paymentId')::uuid); method_seen:=array_append(method_seen,payment->>'method');
  end loop;
  if not('credit'=any(method_seen)) or 'card'=any(method_seen)
     or (array_length(method_seen,1)=2 and not('cash'=any(method_seen)))
     or (array_length(method_seen,1)=1 and 'cash'=any(method_seen))
     or not(value?'customerId') then return null; end if;
  return value;
exception when others then return null;
end;
$function$;
revoke all on function private.parse_sale_payload_v3(jsonb) from public,anon,authenticated,service_role;

commit;
