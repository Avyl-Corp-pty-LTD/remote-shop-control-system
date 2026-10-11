begin;

-- A re-added user receives a new membership identity. Keep enrollment evidence
-- append-only per membership so old membership provenance cannot satisfy a new
-- account binding, while same-membership retries remain idempotent.
alter table public.device_actors drop constraint device_actors_pkey;
alter table public.device_actors
  add constraint device_actors_pkey primary key (shop_id, device_id, actor_user_id, membership_id);

create or replace function private.enroll_device_actor(
  target_shop_id uuid,
  target_device_id uuid,
  target_membership_id uuid
)
returns public.device_actors
language plpgsql security invoker set search_path = ''
as $function$
declare actor uuid := (select auth.uid()); enrolled public.device_actors;
begin
  if actor is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform set_config('avyl.device_actor_write', target_shop_id::text || ':' || target_device_id::text || ':' || actor::text, true);
  insert into public.device_actors(shop_id, device_id, actor_user_id, membership_id)
    values (target_shop_id, target_device_id, actor, target_membership_id)
    on conflict (shop_id, device_id, actor_user_id, membership_id) do nothing;
  perform set_config('avyl.device_actor_write', '', true);
  select d.* into enrolled from public.device_actors d
    where d.shop_id = target_shop_id and d.device_id = target_device_id
      and d.actor_user_id = actor and d.membership_id = target_membership_id;
  return enrolled;
end;
$function$;

create or replace function public.register_device_actor(p_shop_id uuid, p_device_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
  member_id uuid;
  already boolean;
  enrolled public.device_actors;
begin
  if actor is null or p_shop_id is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  select m.id into member_id from public.shop_memberships m
    where m.shop_id = p_shop_id and m.user_id = actor and m.revoked_at is null
    for share;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  if coalesce(p_device_id::text, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'invalid_device' using errcode = '22023';
  end if;
  insert into public.devices(shop_id, id, first_seen_by)
    values (p_shop_id, p_device_id, actor) on conflict do nothing;
  already := exists(
    select 1 from public.device_actors d
    where d.shop_id = p_shop_id and d.device_id = p_device_id
      and d.actor_user_id = actor and d.membership_id = member_id
  );
  enrolled := private.enroll_device_actor(p_shop_id, p_device_id, member_id);
  return jsonb_build_object(
    'kind', 'device_actor', 'shopId', enrolled.shop_id, 'deviceId', enrolled.device_id,
    'actorId', enrolled.actor_user_id, 'membershipId', enrolled.membership_id,
    'firstSeenAt', enrolled.first_seen_at, 'replayed', already
  );
end;
$function$;

create or replace function private.preserve_revoked_operation(p_envelope jsonb, p_expected_type text)
returns jsonb language plpgsql security invoker set search_path = ''
as $function$
declare p jsonb; actor uuid; shop uuid; op_id uuid; device uuid; historical public.shop_memberships; enrolled_at timestamptz;
  min_v integer; max_v integer; hash bytea; current_op public.operations; preserved bigint;
begin
  perform set_config('avyl.operation_execute', '', true);
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  shop := (p->>'shop_id')::uuid; op_id := (p->>'operation_id')::uuid; device := (p->>'device_id')::uuid;
  if actor is null or (p->>'actor_id')::uuid is distinct from actor then raise exception 'not_authorized' using errcode = '42501'; end if;
  if exists(select 1 from public.shop_memberships m where m.shop_id = shop and m.user_id = actor and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select m.* into historical from public.shop_memberships m
    where m.shop_id = shop and m.user_id = actor and m.revoked_at is not null
    order by m.revoked_at desc, m.created_at desc limit 1 for share;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  select t.min_payload_version, t.max_payload_version into min_v, max_v from public.operation_types t where t.code = p->>'operation_type';
  if not found or (p->>'payload_version')::integer not between min_v and max_v then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select d.first_seen_at into enrolled_at from public.device_actors d
    where d.shop_id = shop and d.device_id = device and d.actor_user_id = actor
      and d.membership_id = historical.id;
  if not found or enrolled_at > historical.revoked_at then raise exception 'not_authorized' using errcode = '42501'; end if;
  if not exists(select 1 from public.shop_sessions s where s.id = (p->>'session_id')::uuid and s.shop_id = shop) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if p->>'operation_type' is distinct from p_expected_type then raise exception 'operation_type_mismatch' using errcode = '22023'; end if;
  hash := private.operation_semantic_hash(p);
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

commit;
