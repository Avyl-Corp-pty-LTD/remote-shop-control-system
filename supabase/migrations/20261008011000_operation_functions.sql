begin;

create function private.canonical_json_text(value jsonb)
returns text language plpgsql immutable strict set search_path = ''
as $function$
declare kind text; result text; item record; rendered text;
begin
  kind := jsonb_typeof(value);
  if kind = 'object' then
    select string_agg(to_jsonb(key)::text || ':' || private.canonical_json_text(val), ',' order by key collate "C")
      into result from jsonb_each(value) as e(key,val);
    return '{' || coalesce(result,'') || '}';
  elsif kind = 'array' then
    select string_agg(private.canonical_json_text(val), ',' order by ord) into result
      from jsonb_array_elements(value) with ordinality as e(val,ord);
    return '[' || coalesce(result,'') || ']';
  elsif kind = 'number' then
    if value::numeric <> trunc(value::numeric) or value::numeric < -9007199254740991 or value::numeric > 9007199254740991 then
      raise exception 'invalid_envelope' using errcode='22023';
    end if;
    return trunc(value::numeric)::text;
  elsif kind in ('string','boolean','null') then
    return value::text;
  end if;
  raise exception 'invalid_envelope' using errcode='22023';
end;
$function$;

create function private.validate_canonical_keys(value jsonb)
returns void language plpgsql immutable strict set search_path = ''
as $function$
declare entry record; kind text;
begin
  kind := jsonb_typeof(value);
  if kind = 'object' then
    for entry in select key,val from jsonb_each(value) as e(key,val) loop
      if entry.key !~ '^[A-Za-z][A-Za-z0-9_]{0,63}$' then
        raise exception 'invalid_envelope' using errcode='22023';
      end if;
      perform private.validate_canonical_keys(entry.val);
    end loop;
  elsif kind = 'array' then
    for entry in select val from jsonb_array_elements(value) as e(val) loop perform private.validate_canonical_keys(entry.val); end loop;
  elsif kind = 'number' then
    perform private.canonical_json_text(value);
  end if;
end;
$function$;

create function private.parse_operation_envelope(p_envelope jsonb)
returns jsonb language plpgsql immutable set search_path = ''
as $function$
declare allowed text[] := array['envelopeVersion','operationId','operationType','payloadVersion','shopId','actorId','deviceId','localSequence','shopSessionId','clientCreatedAt','timezone','dependencyIds','payload','clientAppVersion']; key text; ts timestamptz; deps jsonb;
begin
  if p_envelope is null or jsonb_typeof(p_envelope) <> 'object' then raise exception 'invalid_envelope' using errcode='22023'; end if;
  if exists(select 1 from unnest(array['envelopeVersion','operationId','operationType','payloadVersion','shopId','actorId','deviceId','localSequence','shopSessionId','clientCreatedAt','timezone','dependencyIds','payload']) required(key) where not (p_envelope ? required.key)) then
    raise exception 'invalid_envelope' using errcode='22023';
  end if;
  if jsonb_typeof(p_envelope->'envelopeVersion') is distinct from 'number'
     or jsonb_typeof(p_envelope->'payloadVersion') is distinct from 'number'
     or jsonb_typeof(p_envelope->'localSequence') is distinct from 'number'
     or jsonb_typeof(p_envelope->'operationType') is distinct from 'string'
     or jsonb_typeof(p_envelope->'clientCreatedAt') is distinct from 'string'
     or jsonb_typeof(p_envelope->'timezone') is distinct from 'string'
     or jsonb_typeof(p_envelope->'dependencyIds') is distinct from 'array'
     or jsonb_typeof(p_envelope->'operationId') is distinct from 'string'
     or jsonb_typeof(p_envelope->'shopId') is distinct from 'string'
     or jsonb_typeof(p_envelope->'actorId') is distinct from 'string'
     or jsonb_typeof(p_envelope->'deviceId') is distinct from 'string'
     or jsonb_typeof(p_envelope->'shopSessionId') is distinct from 'string' then
    raise exception 'invalid_envelope' using errcode='22023';
  end if;
  for key in select jsonb_object_keys(p_envelope) loop
    if not key = any(allowed) then raise exception 'invalid_envelope' using errcode='22023'; end if;
  end loop;
  if (p_envelope->>'envelopeVersion') is distinct from '1'
     or coalesce(p_envelope->>'operationType','') !~ '^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$'
     or (p_envelope->>'payloadVersion') !~ '^[1-9][0-9]*$'
     or (p_envelope->>'localSequence') !~ '^[1-9][0-9]*$'
     or coalesce(p_envelope->>'timezone','') <> 'Africa/Johannesburg'
     or jsonb_typeof(p_envelope->'dependencyIds') <> 'array'
     or jsonb_array_length(p_envelope->'dependencyIds') > 16
     or p_envelope->'payload' is null then raise exception 'invalid_envelope' using errcode='22023'; end if;
  foreach key in array array['operationId','shopId','actorId','deviceId','shopSessionId'] loop
    if coalesce(p_envelope->>key,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'invalid_envelope' using errcode='22023';
    end if;
  end loop;
  if (p_envelope->>'localSequence')::numeric > 9007199254740991 or (p_envelope->>'payloadVersion')::numeric > 2147483647 then
    raise exception 'invalid_envelope' using errcode='22023';
  end if;
  if jsonb_typeof(p_envelope->'payload') not in ('object','array','string','number','boolean','null') then raise exception 'invalid_envelope' using errcode='22023'; end if;
  perform private.validate_canonical_keys(p_envelope->'payload');
  if octet_length(private.canonical_json_text(p_envelope->'payload')) > 65536 then raise exception 'payload_too_large' using errcode='22023'; end if;
  begin ts := (p_envelope->>'clientCreatedAt')::timestamptz;
  exception when others then raise exception 'invalid_envelope' using errcode='22023'; end;
  if coalesce(p_envelope->>'clientCreatedAt','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then raise exception 'invalid_envelope' using errcode='22023'; end if;
  deps := (select coalesce(jsonb_agg(to_jsonb(id::text) order by id::text collate "C"),'[]'::jsonb) from (select distinct (value#>>'{}')::uuid id from jsonb_array_elements(p_envelope->'dependencyIds') d(value)) q);
  if jsonb_array_length(deps) <> jsonb_array_length(p_envelope->'dependencyIds') then raise exception 'invalid_envelope' using errcode='22023'; end if;
  if exists(select 1 from jsonb_array_elements(p_envelope->'dependencyIds') d(value) where jsonb_typeof(value) <> 'string' or value#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') then raise exception 'invalid_envelope' using errcode='22023'; end if;
  if (p_envelope->>'operationId')::uuid = any(array(select (value#>>'{}')::uuid from jsonb_array_elements(p_envelope->'dependencyIds') d(value))) then raise exception 'invalid_envelope' using errcode='22023'; end if;
  if p_envelope ? 'clientAppVersion' and (jsonb_typeof(p_envelope->'clientAppVersion') <> 'string' or length(p_envelope->>'clientAppVersion') > 128) then raise exception 'invalid_envelope' using errcode='22023'; end if;
  return jsonb_build_object('operation_id',(p_envelope->>'operationId')::uuid,'operation_type',p_envelope->>'operationType','payload_version',(p_envelope->>'payloadVersion')::integer,'shop_id',(p_envelope->>'shopId')::uuid,'actor_id',(p_envelope->>'actorId')::uuid,'device_id',(p_envelope->>'deviceId')::uuid,'local_sequence',(p_envelope->>'localSequence')::bigint,'session_id',(p_envelope->>'shopSessionId')::uuid,'client_created_at',ts,'timezone',p_envelope->>'timezone','dependencies',deps,'payload',p_envelope->'payload','client_app_version',p_envelope->'clientAppVersion');
exception when sqlstate '22023' then raise;
when others then raise exception 'invalid_envelope' using errcode='22023';
end;
$function$;

create function private.operation_semantic_hash(parsed jsonb)
returns bytea language sql immutable strict set search_path = ''
as $function$
  select sha256(convert_to(private.canonical_json_text(jsonb_build_object(
    'hashVersion',1,'operationType',parsed->>'operation_type','payloadVersion',(parsed->>'payload_version')::integer,
    'shopId',parsed->>'shop_id','sessionId',parsed->>'session_id','deviceId',parsed->>'device_id',
    'localSequence',(parsed->>'local_sequence')::bigint,'dependencyIds',parsed->'dependencies','payload',parsed->'payload'
  )),'UTF8'))
$function$;

create function private.evaluate_operation_dependencies(target_shop_id uuid, dependency_ids jsonb)
returns text language plpgsql stable security definer set search_path = ''
as $function$
declare id uuid; state text; has_pending boolean := false;
begin
  for id in select (value#>>'{}')::uuid from jsonb_array_elements(dependency_ids) d(value) loop
    select o.state into state from public.operations o where o.shop_id=target_shop_id and o.operation_id=id;
    if not found or state='awaiting_dependencies' then has_pending := true;
    elsif state in ('rejected','needs_attention') then return 'failed';
    elsif state <> 'accepted' then has_pending := true;
    end if;
  end loop;
  return case when has_pending then 'pending' else 'satisfied' end;
end;
$function$;

-- Walk each reachable operation once per depth (at most 64 layers). The origin,
-- rather than any repeated node in an unrelated component, is the cycle target.
create function private.operation_dependency_cycle(target_shop_id uuid, origin_operation_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $function$
  with recursive walk(operation_id, depth) as (
    select d.depends_on_operation_id, 1
    from public.operation_dependencies d
    where d.shop_id=target_shop_id and d.operation_id=origin_operation_id
    union
    select d.depends_on_operation_id, w.depth + 1
    from walk w
    join public.operation_dependencies d
      on d.shop_id=target_shop_id and d.operation_id=w.operation_id
    where w.depth < 64
  )
  select exists(select 1 from walk where operation_id=origin_operation_id)
$function$;

create function private.operation_result_json(target_shop_id uuid, target_operation_id uuid, is_replayed boolean default false)
returns jsonb language sql stable security definer set search_path = ''
as $function$
  select jsonb_build_object('kind','result','operationId',o.operation_id,'state',o.state,'code',o.result_code,
    'metadata',o.result_metadata,'payloadHash',encode(o.semantic_hash,'hex'),'receivedAt',o.received_at,
    'processedAt',o.processed_at,'replayed',is_replayed)
  from public.operations o where o.shop_id=target_shop_id and o.operation_id=target_operation_id
$function$;

create function private.begin_operation(p_envelope jsonb, p_expected_type text)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare p jsonb; actor uuid; member_role public.shop_role; min_v integer; max_v integer; hash bytea; current_op public.operations; inserted boolean := false; dep_state text; cycle_found boolean;
begin
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into member_role from public.shop_memberships m where m.shop_id=(p->>'shop_id')::uuid and m.user_id=actor and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  if (p->>'actor_id')::uuid <> actor then raise exception 'actor_mismatch' using errcode='42501'; end if;
  perform set_config('avyl.operation_execute', '', true);
  if p->>'operation_type' is distinct from p_expected_type then raise exception 'operation_type_mismatch' using errcode='22023'; end if;
  hash := private.operation_semantic_hash(p);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended((p->>'shop_id')||':'||(p->>'operation_id'),0));
  perform set_config('avyl.operation_claim',(p->>'shop_id')||':'||(p->>'operation_id'),true);
  select o.* into current_op from public.operations o where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
  if found and (current_op.actor_user_id <> actor or current_op.semantic_hash <> hash) then
    insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
    values(current_op.shop_id,current_op.operation_id,hash,actor)
    on conflict (shop_id,operation_id) do update set attempt_count=case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
    return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
  end if;
  select t.min_payload_version,t.max_payload_version into min_v,max_v from public.operation_types t where t.code=p->>'operation_type';
  if not found then raise exception 'unsupported_operation_type' using errcode='22023'; end if;
  if (p->>'payload_version')::integer > max_v then raise exception 'payload_version_unsupported' using errcode='22023'; end if;
  insert into public.devices(shop_id,id,first_seen_by) values((p->>'shop_id')::uuid,(p->>'device_id')::uuid,actor) on conflict do nothing;
  begin
    insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,client_app_version,state)
    values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->>'operation_type',(p->>'payload_version')::integer,1,hash,1,actor,member_role,(p->>'device_id')::uuid,(p->>'local_sequence')::bigint,(p->>'session_id')::uuid,(p->>'client_created_at')::timestamptz,p->>'timezone',p->>'client_app_version','claimed') on conflict (shop_id,operation_id) do nothing;
    inserted := found;
  exception when unique_violation then
    if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint and o.operation_id<>(p->>'operation_id')::uuid) then
      raise exception 'local_sequence_conflict' using errcode='23505';
    end if;
    raise;
  end;
  if not inserted then
    select o.* into current_op from public.operations o where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
    if current_op.actor_user_id <> actor or current_op.semantic_hash <> hash then
      insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
      values(current_op.shop_id,current_op.operation_id,hash,actor)
      on conflict (shop_id,operation_id) do update set attempt_count=case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
      return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
    end if;
    if current_op.state <> 'awaiting_dependencies' then return private.operation_result_json(current_op.shop_id,current_op.operation_id,true); end if;
    if not exists(select 1 from public.shop_sessions s where s.id=current_op.shop_session_id and s.shop_id=current_op.shop_id) then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    cycle_found := private.operation_dependency_cycle(current_op.shop_id,current_op.operation_id);
    if cycle_found then
      update public.operations set state='rejected',result_code='dependency_cycle',processed_at=clock_timestamp() where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
    end if;
    select private.evaluate_operation_dependencies(current_op.shop_id,coalesce(jsonb_agg(to_jsonb(d.depends_on_operation_id::text) order by d.depends_on_operation_id::text collate "C"),'[]'::jsonb))
      into dep_state from public.operation_dependencies d where d.shop_id=current_op.shop_id and d.operation_id=current_op.operation_id;
    if dep_state='failed' then
      update public.operations set state='needs_attention',result_code='dependency_failed',processed_at=clock_timestamp() where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
    elsif dep_state='pending' then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    perform set_config('avyl.operation_execute',(current_op.shop_id::text||':'||current_op.operation_id::text),true);
    return jsonb_build_object('kind','execute','operationId',current_op.operation_id,'replayed',false,'state','awaiting_dependencies');
  end if;
  if (p->>'payload_version')::integer < min_v then
    insert into public.operation_payloads(shop_id,operation_id,payload) values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');
    update public.operations set state='needs_attention',result_code='unsupported_payload_version',processed_at=clock_timestamp() where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint and o.operation_id<>(p->>'operation_id')::uuid) then
    raise exception 'local_sequence_conflict' using errcode='23505';
  end if;
  insert into public.operation_payloads(shop_id,operation_id,payload) values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');
  insert into public.operation_dependencies(shop_id,operation_id,depends_on_operation_id)
  select (p->>'shop_id')::uuid,(p->>'operation_id')::uuid,(value#>>'{}')::uuid from jsonb_array_elements(p->'dependencies') d(value);
  cycle_found := private.operation_dependency_cycle((p->>'shop_id')::uuid,(p->>'operation_id')::uuid);
  if cycle_found then
    update public.operations set state='rejected',result_code='dependency_cycle',processed_at=clock_timestamp() where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  if not exists(select 1 from public.shop_sessions s where s.id=(p->>'session_id')::uuid and s.shop_id=(p->>'shop_id')::uuid) then
    update public.operations set state='awaiting_dependencies',result_code='session_unresolved',result_metadata='{}',processed_at=clock_timestamp() where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  dep_state := private.evaluate_operation_dependencies((p->>'shop_id')::uuid,p->'dependencies');
  if dep_state='failed' then
    update public.operations set state='needs_attention',result_code='dependency_failed',processed_at=clock_timestamp() where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  elsif dep_state='pending' then
    update public.operations set state='awaiting_dependencies',result_code='dependencies_pending',processed_at=clock_timestamp() where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  perform set_config('avyl.operation_execute',(p->>'shop_id')||':'||(p->>'operation_id'),true);
  return jsonb_build_object('kind','execute','operationId',(p->>'operation_id')::uuid,'replayed',false,'state','claimed');
end;
$function$;

create function private.validate_operation_result_metadata(value jsonb)
returns boolean language plpgsql immutable strict set search_path = ''
as $function$
declare entry jsonb;
begin
  if jsonb_typeof(value)<>'object' or octet_length(value::text)>2048 or exists(select 1 from jsonb_object_keys(value) k where k <> 'entity_refs') then return false; end if;
  if not (value ? 'entity_refs') then return true; end if;
  if jsonb_typeof(value->'entity_refs')<>'array' or jsonb_array_length(value->'entity_refs')>16 then return false; end if;
  for entry in select e.value from jsonb_array_elements(value->'entity_refs') e(value) loop
    if jsonb_typeof(entry)<>'object' or (select count(*) from jsonb_object_keys(entry))<>2
       or not (entry ? 'type' and entry ? 'id')
       or jsonb_typeof(entry->'type')<>'string' or entry->>'type' !~ '^[a-z][a-z0-9_]{0,31}$'
       or jsonb_typeof(entry->'id')<>'string' or entry->>'id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return false; end if;
  end loop;
  return true;
end;
$function$;

create function private.finish_operation(target_shop_id uuid,target_operation_id uuid,target_state text,target_code text,target_metadata jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare row public.operations;
begin
  if current_setting('avyl.operation_claim',true) is distinct from target_shop_id::text||':'||target_operation_id::text
     or current_setting('avyl.operation_execute',true) is distinct from target_shop_id::text||':'||target_operation_id::text then
    raise exception 'execute_claim_required' using errcode='42501';
  end if;
  if target_state not in ('accepted','rejected','needs_attention','awaiting_dependencies') or coalesce(target_code,'') !~ '^[a-z][a-z0-9_]{0,63}$' then raise exception 'invalid_result' using errcode='22023'; end if;
  if not private.validate_operation_result_metadata(target_metadata) then raise exception 'invalid_result_metadata' using errcode='22023'; end if;
  update public.operations set state=target_state,result_code=target_code,result_metadata=target_metadata,processed_at=clock_timestamp()
    where shop_id=target_shop_id and operation_id=target_operation_id and state in ('claimed','awaiting_dependencies') returning * into row;
  if not found then raise exception 'operation_not_finishable' using errcode='23514'; end if;
  return private.operation_result_json(target_shop_id,target_operation_id,false);
end;
$function$;

revoke all on function private.canonical_json_text(jsonb) from public, anon, authenticated;
revoke all on function private.validate_canonical_keys(jsonb) from public, anon, authenticated;
revoke all on function private.parse_operation_envelope(jsonb) from public, anon, authenticated;
revoke all on function private.operation_semantic_hash(jsonb) from public, anon, authenticated;
revoke all on function private.evaluate_operation_dependencies(uuid,jsonb) from public, anon, authenticated;
revoke all on function private.operation_dependency_cycle(uuid,uuid) from public, anon, authenticated;
revoke all on function private.validate_operation_result_metadata(jsonb) from public, anon, authenticated;

commit;
