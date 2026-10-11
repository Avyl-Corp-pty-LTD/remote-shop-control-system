begin;

-- Sprint 10.1: server foundation for sending queued offline work.
--
-- * Offline eligibility is an explicit, content-aware policy, separate from the
--   known-operation registry: sale.create v2 (cash/card only) and the
--   expense.record v2 subset. Nothing else is offline-eligible.
-- * expense.record v2 is the offline-eligible expense contract. It carries no
--   purchase linkage, applies a stricter ID-like description guard and requires
--   the original session to still be ACTIVE. Version 1 keeps its online
--   ACTIVE/CLOSING semantics unchanged. The payload version is covered by the
--   semantic hash, so the server never trusts an "offline" flag.
-- * device_actors records that an authenticated actor used a shop device while
--   an active membership existed. It confers no business authority.
-- * A revoked historical member may preserve an eligible operation only from a
--   device enrolled no later than revocation. The operation is stored durably as
--   Needs Attention / actor_membership_revoked and never receives execute
--   authority, so no typed writer can create business effects.

-- Revoked rows are evidence, not owners of device sequence positions. They
-- enter their terminal state on INSERT so the partial index excludes them
-- when uniqueness is first checked.
alter table public.operations drop constraint operations_shop_id_device_id_local_sequence_key;
create unique index operations_active_device_sequence_uidx
  on public.operations(shop_id, device_id, local_sequence)
  where result_code is distinct from 'actor_membership_revoked';

create or replace function private.guard_operation_write()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare active_token text;
begin
  if tg_op = 'DELETE' then raise exception 'operation history cannot be deleted' using errcode = '23514'; end if;
  if tg_op = 'INSERT' then
    active_token := current_setting('avyl.operation_claim', true);
    if active_token is distinct from new.shop_id::text || ':' || new.operation_id::text then raise exception 'operation insert requires active trusted claim' using errcode = '42501'; end if;
    if new.state = 'claimed' and new.result_code is null and new.processed_at is null then return new; end if;
    if current_setting('avyl.revoked_operation_insert', true) is distinct from active_token
       or new.state is distinct from 'needs_attention' or new.result_code is distinct from 'actor_membership_revoked'
       or new.processed_at is null then raise exception 'operation must be claimed first' using errcode = '23514'; end if;
    return new;
  end if;
  active_token := current_setting('avyl.operation_claim', true);
  if active_token is distinct from old.shop_id::text || ':' || old.operation_id::text
     or new.shop_id is distinct from old.shop_id or new.operation_id is distinct from old.operation_id
     or new.operation_type is distinct from old.operation_type or new.payload_version is distinct from old.payload_version
     or new.envelope_version is distinct from old.envelope_version or new.semantic_hash is distinct from old.semantic_hash
     or new.hash_version is distinct from old.hash_version or new.actor_user_id is distinct from old.actor_user_id
     or new.actor_role is distinct from old.actor_role or new.device_id is distinct from old.device_id
     or new.local_sequence is distinct from old.local_sequence or new.shop_session_id is distinct from old.shop_session_id
     or new.client_created_at is distinct from old.client_created_at or new.timezone is distinct from old.timezone
     or new.client_app_version is distinct from old.client_app_version or new.received_at is distinct from old.received_at
     or old.state in ('accepted','rejected','needs_attention')
     or not ((old.state = 'claimed' and new.state in ('awaiting_dependencies','accepted','rejected','needs_attention'))
          or (old.state = 'awaiting_dependencies' and new.state in ('accepted','rejected','needs_attention'))) then
    raise exception 'operation mutation is not an allowed trusted transition' using errcode = '23514';
  end if;
  return new;
end;
$function$;

-- The registry may only widen its maximum monotonically.
update public.operation_types set max_payload_version=2 where code='expense.record' and max_payload_version=1;

-- A composite key lets enrollment prove membership, shop and actor agree.
alter table public.shop_memberships add constraint shop_memberships_id_shop_user_key unique (id, shop_id, user_id);

create table public.device_actors (
  shop_id uuid not null,
  device_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  membership_id uuid not null,
  first_seen_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, device_id, actor_user_id),
  foreign key (shop_id, device_id) references public.devices(shop_id, id) on delete restrict,
  foreign key (membership_id, shop_id, actor_user_id) references public.shop_memberships(id, shop_id, user_id) on delete restrict
);
create index device_actors_actor_idx on public.device_actors(shop_id, actor_user_id);
create index device_actors_membership_idx on public.device_actors(membership_id);

create function private.guard_device_actor()
returns trigger language plpgsql security invoker set search_path = ''
as $function$
begin
  if tg_op <> 'INSERT' then
    raise exception 'device actor enrollment is append-only' using errcode = '23514';
  end if;
  if current_setting('avyl.device_actor_write', true) is distinct from new.shop_id::text || ':' || new.device_id::text || ':' || new.actor_user_id::text
     or new.actor_user_id is distinct from (select auth.uid()) then
    raise exception 'device actor enrollment requires trusted enrollment' using errcode = '42501';
  end if;
  perform 1 from public.shop_memberships m
    where m.id = new.membership_id and m.shop_id = new.shop_id and m.user_id = new.actor_user_id and m.revoked_at is null
    for share;
  if not found then
    raise exception 'device actor enrollment requires an active membership' using errcode = '23514';
  end if;
  -- Enrollment time is server-derived; a supplied value can never backdate it.
  new.first_seen_at := clock_timestamp();
  return new;
end;
$function$;
create trigger device_actors_guard before insert or update or delete on public.device_actors
for each row execute function private.guard_device_actor();
create trigger device_actors_no_truncate before truncate on public.device_actors
for each statement execute function private.reject_operation_truncate();

alter table public.device_actors enable row level security;
revoke all on table public.device_actors from public, anon, authenticated, service_role;

create function private.enroll_device_actor(target_shop_id uuid, target_device_id uuid, target_membership_id uuid)
returns public.device_actors language plpgsql security invoker set search_path = ''
as $function$
declare actor uuid := (select auth.uid()); enrolled public.device_actors;
begin
  if actor is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform set_config('avyl.device_actor_write', target_shop_id::text || ':' || target_device_id::text || ':' || actor::text, true);
  insert into public.device_actors(shop_id, device_id, actor_user_id, membership_id)
    values (target_shop_id, target_device_id, actor, target_membership_id)
    on conflict (shop_id, device_id, actor_user_id) do nothing;
  perform set_config('avyl.device_actor_write', '', true);
  select d.* into enrolled from public.device_actors d
    where d.shop_id = target_shop_id and d.device_id = target_device_id and d.actor_user_id = actor;
  return enrolled;
end;
$function$;

create function public.register_device_actor(p_shop_id uuid, p_device_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare actor uuid := (select auth.uid()); member_id uuid; already boolean; enrolled public.device_actors;
begin
  if actor is null or p_shop_id is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  select m.id into member_id from public.shop_memberships m
    where m.shop_id = p_shop_id and m.user_id = actor and m.revoked_at is null
    for share;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  if coalesce(p_device_id::text, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'invalid_device' using errcode = '22023';
  end if;
  -- Devices are shop scoped; this mirrors begin_operation's first-use registration
  -- and never changes an existing device identity.
  insert into public.devices(shop_id, id, first_seen_by) values (p_shop_id, p_device_id, actor) on conflict do nothing;
  already := exists(select 1 from public.device_actors d where d.shop_id = p_shop_id and d.device_id = p_device_id and d.actor_user_id = actor);
  enrolled := private.enroll_device_actor(p_shop_id, p_device_id, member_id);
  return jsonb_build_object('kind', 'device_actor', 'shopId', enrolled.shop_id, 'deviceId', enrolled.device_id,
    'actorId', enrolled.actor_user_id, 'firstSeenAt', enrolled.first_seen_at, 'replayed', already);
end;
$function$;

-- Defense-in-depth serialization guard for offline-eligible free text: thirteen
-- or more digits joined only by single ordinary separators (space, no-break
-- space, hyphen/dash, period, slash, underscore) look like a South African ID.
-- It does not prove identity privacy on its own.
create function private.contains_id_like_digits(value text)
returns boolean language sql immutable set search_path = ''
as $function$
  select coalesce(value ~ '[0-9]([ \u00a0._/\u2010\u2011\u2012\u2013\u2014-]?[0-9]){12}', false)
$function$;

create function private.expense_payload_v2_valid(p jsonb)
returns boolean language plpgsql immutable set search_path = ''
as $function$
begin
  if p is null or jsonb_typeof(p) <> 'object' or p ? 'purchaseId' then return false; end if;
  if not private.cash_payload_valid(p, 'expense.record') then return false; end if;
  if p->>'categoryCode' not in ('purchase_transport', 'utilities', 'repairs_maintenance', 'supplies', 'bank_charges', 'other') then return false; end if;
  return not private.contains_id_like_digits(regexp_replace(btrim(p->>'description'), '[[:space:]]+', ' ', 'g'));
exception when others then return false;
end;
$function$;

-- The canonical Sprint 10 offline eligibility policy. Known operation types are
-- not offline-eligible merely because they have an envelope.
create function private.offline_operation_eligible(p_operation_type text, p_payload_version integer, p_payload jsonb)
returns boolean language plpgsql immutable set search_path = ''
as $function$
begin
  if p_operation_type = 'sale.create' and p_payload_version = 2 then
    return private.parse_sale_payload_v2(p_payload) is not null;
  elsif p_operation_type = 'expense.record' and p_payload_version = 2 then
    return private.expense_payload_v2_valid(p_payload);
  end if;
  return false;
end;
$function$;

-- Upper bound on revoked-preserved operations per shop actor. A revoked actor
-- may still hold a refreshable session, so preservation must not be unbounded.
create function private.revoked_preservation_limit()
returns integer language sql immutable set search_path = ''
as $function$ select 1000 $function$;

-- Zero-effect durable ingestion for a revoked historical member. Every failed
-- precondition is the same generic denial, raised before any operation lookup or
-- write, so callers learn nothing about other operations. This function never
-- sets avyl.operation_execute and always returns a non-execute disposition.
create function private.preserve_revoked_operation(p_envelope jsonb, p_expected_type text)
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
    order by m.revoked_at desc, m.created_at desc limit 1;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  if not private.offline_operation_eligible(p->>'operation_type', (p->>'payload_version')::integer, p->'payload') then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select t.min_payload_version, t.max_payload_version into min_v, max_v from public.operation_types t where t.code = p->>'operation_type';
  if not found or (p->>'payload_version')::integer not between min_v and max_v then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select d.first_seen_at into enrolled_at from public.device_actors d
    where d.shop_id = shop and d.device_id = device and d.actor_user_id = actor;
  if not found or enrolled_at > historical.revoked_at then raise exception 'not_authorized' using errcode = '42501'; end if;
  if not exists(select 1 from public.shop_sessions s where s.id = (p->>'session_id')::uuid and s.shop_id = shop) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if p->>'operation_type' is distinct from p_expected_type then raise exception 'operation_type_mismatch' using errcode = '22023'; end if;
  hash := private.operation_semantic_hash(p);
  -- Serialize this actor's preservation quota, then the operation identity using
  -- begin_operation's key so active and revoked claims cannot interleave.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('revoked_preservation:' || shop::text || ':' || actor::text, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(shop::text || ':' || op_id::text, 0));
  select o.* into current_op from public.operations o where o.shop_id = shop and o.operation_id = op_id for update;
  if found then
    -- Only an operation this actor itself preserved while revoked is replayable or
    -- conflictable; historical results from the active period stay private.
    if current_op.actor_user_id <> actor or current_op.result_code is distinct from 'actor_membership_revoked' then
      raise exception 'not_authorized' using errcode = '42501';
    end if;
    if current_op.semantic_hash <> hash then
      perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
      insert into public.operation_conflicts(shop_id, operation_id, first_conflicting_hash, last_attempt_actor)
      values (shop, op_id, hash, actor)
      on conflict (shop_id, operation_id) do update set attempt_count = case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count + 1 else public.operation_conflicts.attempt_count end, last_attempt_at = clock_timestamp(), last_attempt_actor = excluded.last_attempt_actor;
      perform set_config('avyl.operation_claim', '', true);
      return jsonb_build_object('kind', 'conflict', 'operationId', op_id, 'code', 'operation_id_conflict');
    end if;
    return private.operation_result_json(shop, op_id, true);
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
  -- Dependency edges are preserved for audit; this path never executes them.
  insert into public.operation_dependencies(shop_id, operation_id, depends_on_operation_id)
  select shop, op_id, (value#>>'{}')::uuid from jsonb_array_elements(p->'dependencies') d(value);
  perform set_config('avyl.operation_claim', '', true);
  return private.operation_result_json(shop, op_id, false);
end;
$function$;

-- begin_operation keeps every pre-Sprint-10 path. Two narrow changes:
-- an active member's device use is enrolled, and a caller without an active
-- membership is delegated to the zero-effect revoked preservation path, which
-- denies never-members exactly as before.
create or replace function private.begin_operation(p_envelope jsonb, p_expected_type text)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare p jsonb; actor uuid; member_id uuid; member_role public.shop_role; min_v integer; max_v integer; hash bytea; current_op public.operations; inserted boolean := false; dep_state text; cycle_found boolean;
begin
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.id, m.role into member_id, member_role from public.shop_memberships m where m.shop_id=(p->>'shop_id')::uuid and m.user_id=actor and m.revoked_at is null for share;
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
  perform private.enroll_device_actor((p->>'shop_id')::uuid,(p->>'device_id')::uuid,member_id);
  begin
    insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,client_app_version,state)
    values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->>'operation_type',(p->>'payload_version')::integer,1,hash,1,actor,member_role,(p->>'device_id')::uuid,(p->>'local_sequence')::bigint,(p->>'session_id')::uuid,(p->>'client_created_at')::timestamptz,p->>'timezone',p->>'client_app_version','claimed') on conflict (shop_id,operation_id) do nothing;
    inserted := found;
  exception when unique_violation then
    if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint and o.operation_id<>(p->>'operation_id')::uuid and o.result_code is distinct from 'actor_membership_revoked') then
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
  if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint and o.operation_id<>(p->>'operation_id')::uuid and o.result_code is distinct from 'actor_membership_revoked') then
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

-- expense.record v1 is unchanged. v2 is the offline-eligible subset and only
-- executes while its original session is still ACTIVE.
create or replace function public.expense_record(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid; sid uuid; expense_id uuid; purchase uuid; amount bigint; category text; source text; description_value text; s public.shop_sessions; cash_basis record; movement_net numeric; proposed_movement_net numeric; projected_cash numeric; conflict_name text;
begin
 started:=private.begin_operation(p_envelope,'expense.record'); if started->>'kind'<>'execute' then return started; end if;
 env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; oid:=(started->>'operationId')::uuid; actor:=auth.uid();
 select * into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
 if op.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.finish_operation(shop,oid,'rejected','not_authorized','{}'::jsonb); end if;
 p:=env->'payload';
 if op.payload_version=2 then
  if not private.expense_payload_v2_valid(p) then return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb); end if;
 elsif not private.cash_payload_valid(p,'expense.record') then return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb); end if;
 sid:=op.shop_session_id; expense_id:=(p->>'expenseId')::uuid; category:=p->>'categoryCode'; source:=p->>'paymentSource'; amount:=(p->>'amountCents')::bigint;
 description_value:=regexp_replace(btrim(p->>'description'),'[[:space:]]+',' ','g'); purchase:=nullif(p->>'purchaseId','')::uuid;
 if source='till_cash' then
  select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for update;
 else
  select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for share;
 end if;
 if not found then return private.finish_operation(shop,oid,'awaiting_dependencies','session_unresolved','{}'::jsonb); end if;
 if op.payload_version=2 and s.state<>'active' then return private.finish_operation(shop,oid,'needs_attention','session_not_active','{}'::jsonb); end if;
 if s.state not in ('active','closing') then return private.finish_operation(shop,oid,'needs_attention','session_not_active','{}'::jsonb); end if;
 if s.state='closing' and exists(select 1 from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.session_id=sid and h.to_state='closing')) then return private.finish_operation(shop,oid,'needs_attention','session_cash_counted','{}'::jsonb); end if;
 if source='till_cash' then
  select * into cash_basis from private.cash_session_basis(shop,sid);
  -- Separate statement after FOR UPDATE: the waiter sees the prior commit under READ COMMITTED.
  select coalesce(sum(m.delta_cents::numeric),0) into movement_net from public.cash_movements m where m.shop_id=shop and m.shop_session_id=sid;
  proposed_movement_net:=movement_net-amount::numeric;
  projected_cash:=coalesce(cash_basis.basis_cents::numeric,0)+proposed_movement_net;
  if not private.cash_movement_net_in_bigint_range(movement_net,proposed_movement_net)
    or projected_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then
   return private.finish_operation(shop,oid,'rejected','amount_out_of_range','{}'::jsonb);
  end if;
 end if;
 if purchase is not null and not exists(select 1 from public.purchases x where x.shop_id=shop and x.id=purchase) then return private.finish_operation(shop,oid,'rejected','purchase_not_found','{}'::jsonb); end if;
 if exists(select 1 from public.expenses e where e.shop_id=shop and e.id=expense_id) then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); end if;
 perform set_config('avyl.cash_write',shop::text||':'||oid::text,true);
 begin
  insert into public.expenses(id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,description,amount_cents,payment_source,purchase_id)
   values(expense_id,shop,oid,sid,actor,category,description_value,amount,source,purchase);
  if source='till_cash' then insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
   values(shop,oid,sid,actor,'cash_expense',amount,'out',expense_id); end if;
 exception when unique_violation then get stacked diagnostics conflict_name=constraint_name;
  if conflict_name='expenses_one_purchase_payment_uidx' then return private.finish_operation(shop,oid,'rejected','purchase_already_paid','{}'::jsonb);
  elsif conflict_name='expenses_pkey' then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); else raise; end if;
 end;
 return private.finish_operation(shop,oid,'accepted','expense_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','expense','id',expense_id))));
end $function$;

-- Only register_device_actor is a new SECURITY DEFINER entry point. The internal
-- helpers are SECURITY INVOKER: they run solely inside definer-owned kernel/RPC
-- code (or as triggers on writes that only that code can perform) and no API
-- role may execute them directly.
revoke all on function private.guard_device_actor() from public, anon, authenticated, service_role;
revoke all on function private.enroll_device_actor(uuid,uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function private.contains_id_like_digits(text) from public, anon, authenticated, service_role;
revoke all on function private.expense_payload_v2_valid(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.offline_operation_eligible(text,integer,jsonb) from public, anon, authenticated, service_role;
revoke all on function private.revoked_preservation_limit() from public, anon, authenticated, service_role;
revoke all on function private.preserve_revoked_operation(jsonb,text) from public, anon, authenticated, service_role;
revoke all on function private.begin_operation(jsonb,text) from public, anon, authenticated, service_role;
revoke all on function public.register_device_actor(uuid,uuid) from public, anon, service_role;
grant execute on function public.register_device_actor(uuid,uuid) to authenticated;

commit;
