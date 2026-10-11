begin;

-- Sprint 10.3 correction: a historically legitimate revoked actor may convert
-- their own exact zero-effect waiting operation to the same durable revoked
-- preservation result used for a first submission.
create or replace function private.preserve_revoked_operation(p_envelope jsonb, p_expected_type text)
returns jsonb language plpgsql security invoker set search_path = ''
as $function$
declare
  p jsonb;
  actor uuid;
  shop uuid;
  op_id uuid;
  device uuid;
  historical public.shop_memberships;
  enrolled_at timestamptz;
  min_v integer;
  max_v integer;
  hash bytea;
  current_op public.operations;
  preserved bigint;
begin
  perform set_config('avyl.operation_execute', '', true);
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  shop := (p->>'shop_id')::uuid;
  op_id := (p->>'operation_id')::uuid;
  device := (p->>'device_id')::uuid;
  if actor is null or (p->>'actor_id')::uuid is distinct from actor then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if exists(select 1 from public.shop_memberships m where m.shop_id = shop and m.user_id = actor and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select m.* into historical
    from public.shop_memberships m
   where m.shop_id = shop and m.user_id = actor and m.revoked_at is not null
   order by m.revoked_at desc, m.created_at desc
   limit 1 for share;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  select d.first_seen_at into enrolled_at from public.device_actors d
   where d.shop_id = shop and d.device_id = device and d.actor_user_id = actor;
  if not found or enrolled_at > historical.revoked_at then raise exception 'not_authorized' using errcode = '42501'; end if;
  if not exists(select 1 from public.shop_sessions s where s.id = (p->>'session_id')::uuid and s.shop_id = shop) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if p->>'operation_type' is distinct from p_expected_type then
    raise exception 'operation_type_mismatch' using errcode = '22023';
  end if;
  hash := private.operation_semantic_hash(p);

  -- Match the established lock order used by first-time preservation and
  -- begin_operation: actor quota, then canonical operation identity, then row.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('revoked_preservation:' || shop::text || ':' || actor::text, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(shop::text || ':' || op_id::text, 0));
  select o.* into current_op from public.operations o where o.shop_id = shop and o.operation_id = op_id for update;
  if found then
    if current_op.actor_user_id <> actor then raise exception 'not_authorized' using errcode = '42501'; end if;
    -- Revocation does not remove idempotent receipt access for the original
    -- actor. This branch is read-only for an exact already-terminal operation:
    -- it grants no writer token and cannot execute new business effects.
    if current_op.state in ('accepted', 'rejected', 'needs_attention') then
      if current_op.semantic_hash = hash then
        perform set_config('avyl.operation_claim', '', true);
        return private.operation_result_json(shop, op_id, true);
      end if;
      perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
      insert into public.operation_conflicts(shop_id, operation_id, first_conflicting_hash, last_attempt_actor)
      values (shop, op_id, hash, actor)
      on conflict (shop_id, operation_id) do update
        set attempt_count = case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count + 1 else public.operation_conflicts.attempt_count end,
            last_attempt_at = clock_timestamp(), last_attempt_actor = excluded.last_attempt_actor;
      perform set_config('avyl.operation_claim', '', true);
      return jsonb_build_object('kind', 'conflict', 'operationId', op_id, 'code', 'operation_id_conflict');
    end if;
    if current_op.state = 'awaiting_dependencies'
       and current_op.result_code in ('dependencies_pending', 'session_unresolved') then
      if current_op.semantic_hash <> hash then
        perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
        insert into public.operation_conflicts(shop_id, operation_id, first_conflicting_hash, last_attempt_actor)
        values (shop, op_id, hash, actor)
        on conflict (shop_id, operation_id) do update
          set attempt_count = case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count + 1 else public.operation_conflicts.attempt_count end,
              last_attempt_at = clock_timestamp(), last_attempt_actor = excluded.last_attempt_actor;
        perform set_config('avyl.operation_claim', '', true);
        return jsonb_build_object('kind', 'conflict', 'operationId', op_id, 'code', 'operation_id_conflict');
      end if;
      if not private.offline_operation_eligible(p->>'operation_type', (p->>'payload_version')::integer, p->'payload') then
        raise exception 'not_authorized' using errcode = '42501';
      end if;
      select t.min_payload_version, t.max_payload_version into min_v, max_v
        from public.operation_types t where t.code = p->>'operation_type';
      if not found or (p->>'payload_version')::integer not between min_v and max_v then
        raise exception 'not_authorized' using errcode = '42501';
      end if;
      -- If an active membership was added while this request was waiting on the
      -- operation lock, leave the row untouched. The normal active path can
      -- re-evaluate it on the next request.
      if exists(select 1 from public.shop_memberships m where m.shop_id = shop and m.user_id = actor and m.revoked_at is null) then
        return private.operation_result_json(shop, op_id, true);
      end if;
      perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
      update public.operations
         set state = 'needs_attention', result_code = 'actor_membership_revoked', result_metadata = '{}', processed_at = clock_timestamp()
       where shop_id = shop and operation_id = op_id and state = 'awaiting_dependencies'
         and result_code in ('dependencies_pending', 'session_unresolved');
      perform set_config('avyl.operation_claim', '', true);
      if found then return private.operation_result_json(shop, op_id, false); end if;
      return private.operation_result_json(shop, op_id, true);
    end if;
    -- Do not reveal or rewrite operation results that were not created by the
    -- revoked-preservation path. Claimed and other terminal rows remain denied.
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  -- A new revoked preservation remains limited to the explicitly eligible
  -- offline subset. This check is intentionally after existing-terminal replay.
  if not private.offline_operation_eligible(p->>'operation_type', (p->>'payload_version')::integer, p->'payload') then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select t.min_payload_version, t.max_payload_version into min_v, max_v
    from public.operation_types t where t.code = p->>'operation_type';
  if not found or (p->>'payload_version')::integer not between min_v and max_v then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  select count(*) into preserved from public.operations o
   where o.shop_id = shop and o.actor_user_id = actor and o.result_code = 'actor_membership_revoked';
  if preserved >= private.revoked_preservation_limit() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
  perform set_config('avyl.revoked_operation_insert', shop::text || ':' || op_id::text, true);
  insert into public.operations(shop_id, operation_id, operation_type, payload_version, envelope_version, semantic_hash, hash_version, actor_user_id, actor_role, device_id, local_sequence, shop_session_id, client_created_at, timezone, client_app_version, state, result_code, result_metadata, processed_at)
  values (shop, op_id, p->>'operation_type', (p->>'payload_version')::integer, 1, hash, 1, actor, historical.role, device, (p->>'local_sequence')::bigint, (p->>'session_id')::uuid, (p->>'client_created_at')::timestamptz, p->>'timezone', p->>'client_app_version', 'needs_attention', 'actor_membership_revoked', '{}', clock_timestamp());
  perform set_config('avyl.revoked_operation_insert', '', true);
  insert into public.operation_payloads(shop_id, operation_id, payload) values (shop, op_id, p->'payload');
  insert into public.operation_dependencies(shop_id, operation_id, depends_on_operation_id)
  select shop, op_id, (value#>>'{}')::uuid from jsonb_array_elements(p->'dependencies') d(value);
  perform set_config('avyl.operation_claim', '', true);
  return private.operation_result_json(shop, op_id, false);
end;
$function$;

-- Do not disclose an existing operation ID through the conflict result to a
-- different authenticated actor. Same-actor semantic changes remain ordinary
-- idempotency conflicts. This preserves the operation kernel's existing
-- execution flow and only tightens the actor-ownership branch.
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
  inserted boolean := false;
  dep_state text;
  cycle_found boolean;
begin
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.id, m.role into member_id, member_role from public.shop_memberships m
   where m.shop_id=(p->>'shop_id')::uuid and m.user_id=actor and m.revoked_at is null for share;
  if not found then
    perform set_config('avyl.operation_execute', '', true);
    return private.preserve_revoked_operation(p_envelope, p_expected_type);
  end if;
  if (p->>'actor_id')::uuid <> actor then raise exception 'actor_mismatch' using errcode='42501'; end if;
  perform set_config('avyl.operation_execute', '', true);
  if p->>'operation_type' is distinct from p_expected_type then raise exception 'operation_type_mismatch' using errcode='22023'; end if;
  hash := private.operation_semantic_hash(p);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended((p->>'shop_id')||':'||(p->>'operation_id'),0));
  perform set_config('avyl.operation_claim',(p->>'shop_id')||':'||(p->>'operation_id'),true);
  select o.* into current_op from public.operations o
   where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
  if found and current_op.actor_user_id <> actor then
    -- The caller already supplied this UUID. Return only a stable collision
    -- disposition so the local row can enter terminal recovery without
    -- revealing the canonical actor, payload, or result.
    return jsonb_build_object(
      'kind','conflict',
      'operationId',(p->>'operation_id')::uuid,
      'code','operation_id_conflict'
    );
  end if;
  if found and current_op.semantic_hash <> hash then
    insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
    values(current_op.shop_id,current_op.operation_id,hash,actor)
    on conflict (shop_id,operation_id) do update
      set attempt_count=case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,
          last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
    return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
  end if;
  select t.min_payload_version,t.max_payload_version into min_v,max_v
    from public.operation_types t where t.code=p->>'operation_type';
  if not found then raise exception 'unsupported_operation_type' using errcode='22023'; end if;
  if (p->>'payload_version')::integer > max_v then raise exception 'payload_version_unsupported' using errcode='22023'; end if;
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
    inserted := found;
  exception when unique_violation then
    if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
      and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
      and o.result_code is distinct from 'actor_membership_revoked'
      and o.operation_id<>(p->>'operation_id')::uuid) then
      raise exception 'local_sequence_conflict' using errcode='23505';
    end if;
    raise;
  end;
  if not inserted then
    select o.* into current_op from public.operations o
     where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
    if current_op.actor_user_id <> actor then raise exception 'not_authorized' using errcode='42501'; end if;
    if current_op.semantic_hash <> hash then
      insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
      values(current_op.shop_id,current_op.operation_id,hash,actor)
      on conflict (shop_id,operation_id) do update
        set attempt_count=case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,
            last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
      return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
    end if;
    if current_op.state <> 'awaiting_dependencies' then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    if not exists(select 1 from public.shop_sessions s where s.id=current_op.shop_session_id and s.shop_id=current_op.shop_id) then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    cycle_found := private.operation_dependency_cycle(current_op.shop_id,current_op.operation_id);
    if cycle_found then
      update public.operations set state='rejected',result_code='dependency_cycle',processed_at=clock_timestamp()
       where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
    end if;
    select private.evaluate_operation_dependencies(current_op.shop_id,
      coalesce(jsonb_agg(to_jsonb(d.depends_on_operation_id::text) order by d.depends_on_operation_id::text collate "C"),'[]'::jsonb))
      into dep_state from public.operation_dependencies d
     where d.shop_id=current_op.shop_id and d.operation_id=current_op.operation_id;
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
  if (p->>'payload_version')::integer < min_v then
    insert into public.operation_payloads(shop_id,operation_id,payload)
    values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');
    update public.operations set state='needs_attention',result_code='unsupported_payload_version',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
    and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
    and o.result_code is distinct from 'actor_membership_revoked'
    and o.operation_id<>(p->>'operation_id')::uuid) then
    raise exception 'local_sequence_conflict' using errcode='23505';
  end if;
  insert into public.operation_payloads(shop_id,operation_id,payload)
  values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');
  insert into public.operation_dependencies(shop_id,operation_id,depends_on_operation_id)
  select (p->>'shop_id')::uuid,(p->>'operation_id')::uuid,(value#>>'{}')::uuid
    from jsonb_array_elements(p->'dependencies') d(value);
  cycle_found := private.operation_dependency_cycle((p->>'shop_id')::uuid,(p->>'operation_id')::uuid);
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
  dep_state := private.evaluate_operation_dependencies((p->>'shop_id')::uuid,p->'dependencies');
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

revoke all on function private.preserve_revoked_operation(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function private.begin_operation(jsonb, text) from public, anon, authenticated, service_role;

commit;
