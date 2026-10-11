begin;

-- Optional immutable local provenance is transported alongside the semantic
-- envelope. It is verified server-side and intentionally excluded from the
-- semantic hash, preserving existing operation IDs and replay semantics.
create or replace function private.parse_operation_envelope(p_envelope jsonb)
returns jsonb language plpgsql immutable set search_path = ''
as $function$
declare
  allowed text[] := array['envelopeVersion','operationId','operationType','payloadVersion','shopId','actorId','deviceId','localSequence','shopSessionId','clientCreatedAt','timezone','dependencyIds','payload','clientAppVersion','actorMembershipId'];
  key text;
  ts timestamptz;
  deps jsonb;
begin
  if p_envelope is null or jsonb_typeof(p_envelope) <> 'object' then raise exception 'invalid_envelope' using errcode='22023'; end if;
  if exists(select 1 from unnest(array['envelopeVersion','operationId','operationType','payloadVersion','shopId','actorId','deviceId','localSequence','shopSessionId','clientCreatedAt','timezone','dependencyIds','payload']) required(key) where not (p_envelope ? required.key)) then raise exception 'invalid_envelope' using errcode='22023'; end if;
  if jsonb_typeof(p_envelope->'envelopeVersion') is distinct from 'number' or jsonb_typeof(p_envelope->'payloadVersion') is distinct from 'number' or jsonb_typeof(p_envelope->'localSequence') is distinct from 'number' or jsonb_typeof(p_envelope->'operationType') is distinct from 'string' or jsonb_typeof(p_envelope->'clientCreatedAt') is distinct from 'string' or jsonb_typeof(p_envelope->'timezone') is distinct from 'string' or jsonb_typeof(p_envelope->'dependencyIds') is distinct from 'array' or jsonb_typeof(p_envelope->'operationId') is distinct from 'string' or jsonb_typeof(p_envelope->'shopId') is distinct from 'string' or jsonb_typeof(p_envelope->'actorId') is distinct from 'string' or jsonb_typeof(p_envelope->'deviceId') is distinct from 'string' or jsonb_typeof(p_envelope->'shopSessionId') is distinct from 'string' then raise exception 'invalid_envelope' using errcode='22023'; end if;
  for key in select jsonb_object_keys(p_envelope) loop if not key = any(allowed) then raise exception 'invalid_envelope' using errcode='22023'; end if; end loop;
  if (p_envelope->>'envelopeVersion') is distinct from '1' or coalesce(p_envelope->>'operationType','') !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' or (p_envelope->>'payloadVersion') !~ '^[1-9][0-9]*$' or (p_envelope->>'localSequence') !~ '^[1-9][0-9]*$' or coalesce(p_envelope->>'timezone','') <> 'Africa/Johannesburg' or jsonb_array_length(p_envelope->'dependencyIds') > 16 or p_envelope->'payload' is null then raise exception 'invalid_envelope' using errcode='22023'; end if;
  foreach key in array array['operationId','shopId','actorId','deviceId','shopSessionId'] loop if coalesce(p_envelope->>key,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then raise exception 'invalid_envelope' using errcode='22023'; end if; end loop;
  if p_envelope ? 'actorMembershipId' and coalesce(p_envelope->>'actorMembershipId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then raise exception 'invalid_envelope' using errcode='22023'; end if;
  if (p_envelope->>'localSequence')::numeric > 9007199254740991 or (p_envelope->>'payloadVersion')::numeric > 2147483647 then raise exception 'invalid_envelope' using errcode='22023'; end if;
  perform private.validate_canonical_keys(p_envelope->'payload');
  if octet_length(private.canonical_json_text(p_envelope->'payload')) > 65536 then raise exception 'payload_too_large' using errcode='22023'; end if;
  begin ts := (p_envelope->>'clientCreatedAt')::timestamptz; exception when others then raise exception 'invalid_envelope' using errcode='22023'; end;
  if coalesce(p_envelope->>'clientCreatedAt','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then raise exception 'invalid_envelope' using errcode='22023'; end if;
  deps := (select coalesce(jsonb_agg(to_jsonb(id::text) order by id::text collate "C"),'[]'::jsonb) from (select distinct (value#>>'{}')::uuid id from jsonb_array_elements(p_envelope->'dependencyIds') d(value)) q);
  if jsonb_array_length(deps) <> jsonb_array_length(p_envelope->'dependencyIds') or exists(select 1 from jsonb_array_elements(p_envelope->'dependencyIds') d(value) where jsonb_typeof(value) <> 'string' or value#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') then raise exception 'invalid_envelope' using errcode='22023'; end if;
  if (p_envelope->>'operationId')::uuid = any(array(select (value#>>'{}')::uuid from jsonb_array_elements(p_envelope->'dependencyIds') d(value))) then raise exception 'invalid_envelope' using errcode='22023'; end if;
  if p_envelope ? 'clientAppVersion' and (jsonb_typeof(p_envelope->'clientAppVersion') <> 'string' or length(p_envelope->>'clientAppVersion') > 128) then raise exception 'invalid_envelope' using errcode='22023'; end if;
  return jsonb_build_object('operation_id',(p_envelope->>'operationId')::uuid,'operation_type',p_envelope->>'operationType','payload_version',(p_envelope->>'payloadVersion')::integer,'shop_id',(p_envelope->>'shopId')::uuid,'actor_id',(p_envelope->>'actorId')::uuid,'device_id',(p_envelope->>'deviceId')::uuid,'local_sequence',(p_envelope->>'localSequence')::bigint,'session_id',(p_envelope->>'shopSessionId')::uuid,'client_created_at',ts,'timezone',p_envelope->>'timezone','dependencies',deps,'payload',p_envelope->'payload','client_app_version',p_envelope->'clientAppVersion','actor_membership_id',p_envelope->'actorMembershipId');
exception when sqlstate '22023' then raise; when others then raise exception 'invalid_envelope' using errcode='22023';
end;
$function$;

create or replace function private.preserve_revoked_operation(p_envelope jsonb, p_expected_type text)
returns jsonb language plpgsql security invoker set search_path = ''
as $function$
declare p jsonb; actor uuid; shop uuid; op_id uuid; device uuid; historical public.shop_memberships; enrolled_at timestamptz;
  min_v integer; max_v integer; hash bytea; current_op public.operations; preserved bigint; requested_membership uuid;
begin
  perform set_config('avyl.operation_execute', '', true);
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  shop := (p->>'shop_id')::uuid; op_id := (p->>'operation_id')::uuid; device := (p->>'device_id')::uuid;
  requested_membership := nullif(p->>'actor_membership_id','')::uuid;
  if actor is null or (p->>'actor_id')::uuid is distinct from actor then raise exception 'not_authorized' using errcode = '42501'; end if;
  if exists(select 1 from public.shop_memberships m where m.shop_id = shop and m.user_id = actor and m.revoked_at is null) then raise exception 'not_authorized' using errcode = '42501'; end if;
  select m.* into historical from public.shop_memberships m
    where m.shop_id = shop and m.user_id = actor and m.revoked_at is not null
      and (requested_membership is null or m.id = requested_membership)
    order by m.revoked_at desc, m.created_at desc, m.id desc limit 1 for share;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  select t.min_payload_version, t.max_payload_version into min_v, max_v from public.operation_types t where t.code = p->>'operation_type';
  if not found or (p->>'payload_version')::integer not between min_v and max_v then raise exception 'not_authorized' using errcode = '42501'; end if;
  select d.first_seen_at into enrolled_at from public.device_actors d where d.shop_id = shop and d.device_id = device and d.actor_user_id = actor and d.membership_id = historical.id;
  if not found or enrolled_at > historical.revoked_at then raise exception 'not_authorized' using errcode = '42501'; end if;
  if not exists(select 1 from public.shop_sessions s where s.id = (p->>'session_id')::uuid and s.shop_id = shop) then raise exception 'not_authorized' using errcode = '42501'; end if;
  if p->>'operation_type' is distinct from p_expected_type then raise exception 'operation_type_mismatch' using errcode = '22023'; end if;
  hash := private.operation_semantic_hash(p);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('revoked_preservation:' || shop::text || ':' || actor::text, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(shop::text || ':' || op_id::text, 0));
  select o.* into current_op from public.operations o where o.shop_id = shop and o.operation_id = op_id for update;
  if found then
    if current_op.actor_user_id <> actor then raise exception 'not_authorized' using errcode = '42501'; end if;
    if current_op.state in ('accepted', 'rejected', 'needs_attention') then
      if current_op.semantic_hash = hash then perform set_config('avyl.operation_claim', '', true); return private.operation_result_json(shop, op_id, true); end if;
      perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
      insert into public.operation_conflicts(shop_id, operation_id, first_conflicting_hash, last_attempt_actor) values (shop, op_id, hash, actor)
      on conflict (shop_id, operation_id) do update set attempt_count = case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count + 1 else public.operation_conflicts.attempt_count end, last_attempt_at = clock_timestamp(), last_attempt_actor = excluded.last_attempt_actor;
      perform set_config('avyl.operation_claim', '', true); return jsonb_build_object('kind', 'conflict', 'operationId', op_id, 'code', 'operation_id_conflict');
    end if;
    if current_op.state = 'awaiting_dependencies' and current_op.result_code in ('dependencies_pending', 'session_unresolved') then
      if current_op.semantic_hash <> hash then
        perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
        insert into public.operation_conflicts(shop_id, operation_id, first_conflicting_hash, last_attempt_actor) values (shop, op_id, hash, actor)
        on conflict (shop_id, operation_id) do update set attempt_count = case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count + 1 else public.operation_conflicts.attempt_count end, last_attempt_at = clock_timestamp(), last_attempt_actor = excluded.last_attempt_actor;
        perform set_config('avyl.operation_claim', '', true); return jsonb_build_object('kind', 'conflict', 'operationId', op_id, 'code', 'operation_id_conflict');
      end if;
      if not private.offline_operation_eligible(p->>'operation_type', (p->>'payload_version')::integer, p->'payload') then raise exception 'not_authorized' using errcode = '42501'; end if;
      if exists(select 1 from public.shop_memberships m where m.shop_id = shop and m.user_id = actor and m.revoked_at is null) then return private.operation_result_json(shop, op_id, true); end if;
      perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
      update public.operations set state = 'needs_attention', result_code = 'actor_membership_revoked', result_metadata = '{}', processed_at = clock_timestamp()
       where shop_id = shop and operation_id = op_id and state = 'awaiting_dependencies' and result_code in ('dependencies_pending', 'session_unresolved');
      perform set_config('avyl.operation_claim', '', true);
      if found then return private.operation_result_json(shop, op_id, false); end if;
      return private.operation_result_json(shop, op_id, true);
    end if;
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  -- Exact terminal replay precedes the eligibility check in the branch above;
  -- new preservation remains restricted to the existing offline subset.
  if not private.offline_operation_eligible(p->>'operation_type', (p->>'payload_version')::integer, p->'payload') then raise exception 'not_authorized' using errcode = '42501'; end if;
  select t.min_payload_version, t.max_payload_version into min_v, max_v from public.operation_types t where t.code = p->>'operation_type';
  if not found or (p->>'payload_version')::integer not between min_v and max_v then raise exception 'not_authorized' using errcode = '42501'; end if;
  select count(*) into preserved from public.operations o where o.shop_id = shop and o.actor_user_id = actor and o.result_code = 'actor_membership_revoked';
  if preserved >= private.revoked_preservation_limit() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
  perform set_config('avyl.revoked_operation_insert', shop::text || ':' || op_id::text, true);
  insert into public.operations(shop_id, operation_id, operation_type, payload_version, envelope_version, semantic_hash, hash_version, actor_user_id, actor_role, device_id, local_sequence, shop_session_id, client_created_at, timezone, client_app_version, state, result_code, result_metadata, processed_at)
  values (shop, op_id, p->>'operation_type', (p->>'payload_version')::integer, 1, hash, 1, actor, historical.role, device, (p->>'local_sequence')::bigint, (p->>'session_id')::uuid, (p->>'client_created_at')::timestamptz, p->>'timezone', p->>'client_app_version', 'needs_attention', 'actor_membership_revoked', '{}', clock_timestamp());
  perform set_config('avyl.revoked_operation_insert', '', true);
  insert into public.operation_payloads(shop_id, operation_id, payload) values (shop, op_id, p->'payload');
  insert into public.operation_dependencies(shop_id, operation_id, depends_on_operation_id) select shop, op_id, (value#>>'{}')::uuid from jsonb_array_elements(p->'dependencies') d(value);
  perform set_config('avyl.operation_claim', '', true);
  return private.operation_result_json(shop, op_id, false);
end;
$function$;

revoke all on function private.parse_operation_envelope(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.preserve_revoked_operation(jsonb, text) from public, anon, authenticated, service_role;

commit;
