begin;

create table public.operation_types (
  code text primary key check (code ~ '^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$'),
  min_payload_version integer not null check (min_payload_version >= 1),
  max_payload_version integer not null check (max_payload_version >= min_payload_version)
);

create table public.devices (
  shop_id uuid not null references public.shops(id) on delete restrict,
  id uuid not null,
  first_seen_by uuid not null references auth.users(id) on delete restrict,
  first_seen_at timestamptz not null default now(),
  primary key (shop_id, id)
);

create table public.operations (
  shop_id uuid not null references public.shops(id) on delete restrict,
  operation_id uuid not null,
  operation_type text not null references public.operation_types(code) on delete restrict,
  payload_version integer not null check (payload_version >= 1),
  envelope_version integer not null check (envelope_version = 1),
  semantic_hash bytea not null check (octet_length(semantic_hash) = 32),
  hash_version integer not null check (hash_version = 1),
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  actor_role public.shop_role not null,
  device_id uuid not null,
  local_sequence bigint not null check (local_sequence between 1 and 9007199254740991),
  shop_session_id uuid not null,
  client_created_at timestamptz not null,
  timezone text not null check (timezone = 'Africa/Johannesburg'),
  client_app_version text,
  received_at timestamptz not null default clock_timestamp(),
  state text not null check (state in ('claimed','awaiting_dependencies','accepted','rejected','needs_attention')),
  result_code text,
  result_metadata jsonb not null default '{}'::jsonb,
  processed_at timestamptz,
  primary key (shop_id, operation_id),
  unique (shop_id, device_id, local_sequence),
  foreign key (shop_id, device_id) references public.devices(shop_id, id) on delete restrict,
  constraint operations_result_shape check (
    (state = 'claimed' and result_code is null and processed_at is null)
    or (state <> 'claimed' and result_code is not null and processed_at is not null)
  ),
  constraint operations_result_code_machine check (result_code is null or result_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  constraint operations_result_metadata_object check (jsonb_typeof(result_metadata) = 'object' and octet_length(result_metadata::text) <= 2048)
);
create index operations_actor_recent_idx on public.operations(shop_id, actor_user_id, received_at desc);
create index operations_shop_recent_idx on public.operations(shop_id, received_at desc);

create table public.operation_payloads (
  shop_id uuid not null,
  operation_id uuid not null,
  -- The authoritative 64 KiB cap is the UTF-8 length of private.canonical_json_text(payload).
  -- This looser storage-render cap avoids counting jsonb's formatting spaces a second time.
  payload jsonb not null check (octet_length(payload::text) <= 131072),
  primary key (shop_id, operation_id),
  foreign key (shop_id, operation_id) references public.operations(shop_id, operation_id) on delete restrict
);

create table public.operation_dependencies (
  shop_id uuid not null,
  operation_id uuid not null,
  depends_on_operation_id uuid not null,
  primary key (shop_id, operation_id, depends_on_operation_id),
  foreign key (shop_id, operation_id) references public.operations(shop_id, operation_id) on delete restrict,
  check (operation_id <> depends_on_operation_id)
);
create index operation_dependencies_prerequisite_idx on public.operation_dependencies(shop_id, depends_on_operation_id);

create table public.operation_conflicts (
  shop_id uuid not null,
  operation_id uuid not null,
  first_conflicting_hash bytea not null check (octet_length(first_conflicting_hash) = 32),
  attempt_count integer not null default 1 check (attempt_count between 1 and 2147483647),
  last_attempt_at timestamptz not null default clock_timestamp(),
  last_attempt_actor uuid not null references auth.users(id) on delete restrict,
  primary key (shop_id, operation_id),
  foreign key (shop_id, operation_id) references public.operations(shop_id, operation_id) on delete restrict
);

create function private.guard_device_identity()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  raise exception 'device identity is immutable' using errcode='23514';
end;
$function$;
create trigger devices_immutable before update or delete on public.devices
for each row execute function private.guard_device_identity();

create function private.guard_operation_type_registry()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_op <> 'INSERT' then raise exception 'operation type registry is append-only' using errcode='23514'; end if;
  return new;
end;
$function$;
create trigger operation_types_append_only before update or delete on public.operation_types
for each row execute function private.guard_operation_type_registry();

create function private.guard_operation_write()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare active_shop text; active_operation text; active_token text;
begin
  if tg_op = 'DELETE' then raise exception 'operation history cannot be deleted' using errcode = '23514'; end if;
  if tg_op = 'INSERT' then
    if current_setting('avyl.operation_claim', true) is distinct from new.shop_id::text || ':' || new.operation_id::text then
      raise exception 'operation insert requires active trusted claim' using errcode = '42501';
    end if;
    if new.state <> 'claimed' then raise exception 'operation must be claimed first' using errcode = '23514'; end if;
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

create trigger operations_guard before insert or update or delete on public.operations
for each row execute function private.guard_operation_write();

create function private.guard_operation_payload()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.operation_claim', true) is distinct from new.shop_id::text || ':' || new.operation_id::text then
    raise exception 'operation payload is immutable and claim controlled' using errcode = '42501';
  end if;
  return new;
end;
$function$;
create trigger operation_payloads_guard before insert or update or delete on public.operation_payloads
for each row execute function private.guard_operation_payload();

create function private.guard_operation_dependency()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.operation_claim', true) is distinct from new.shop_id::text || ':' || new.operation_id::text then
    raise exception 'operation dependencies are immutable and claim controlled' using errcode = '42501';
  end if;
  return new;
end;
$function$;
create trigger operation_dependencies_guard before insert or update or delete on public.operation_dependencies
for each row execute function private.guard_operation_dependency();

create function private.guard_operation_conflict()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_op = 'INSERT' and current_setting('avyl.operation_claim', true) is distinct from new.shop_id::text || ':' || new.operation_id::text then
    raise exception 'operation conflict is kernel controlled' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then raise exception 'operation conflict history cannot be deleted' using errcode = '23514'; end if;
  if tg_op = 'UPDATE' and (new.shop_id is distinct from old.shop_id or new.operation_id is distinct from old.operation_id or new.first_conflicting_hash is distinct from old.first_conflicting_hash or current_setting('avyl.operation_claim', true) is distinct from new.shop_id::text || ':' || new.operation_id::text) then
    raise exception 'operation conflict history is immutable' using errcode = '23514';
  end if;
  return new;
end;
$function$;
create trigger operation_conflicts_guard before insert or update or delete on public.operation_conflicts
for each row execute function private.guard_operation_conflict();

create function private.reject_operation_truncate()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin raise exception 'operation history cannot be truncated' using errcode = '23514'; end;
$function$;
create trigger operations_no_truncate before truncate on public.operations for each statement execute function private.reject_operation_truncate();
create trigger operation_payloads_no_truncate before truncate on public.operation_payloads for each statement execute function private.reject_operation_truncate();
create trigger operation_dependencies_no_truncate before truncate on public.operation_dependencies for each statement execute function private.reject_operation_truncate();
create trigger operation_conflicts_no_truncate before truncate on public.operation_conflicts for each statement execute function private.reject_operation_truncate();
create trigger devices_no_truncate before truncate on public.devices for each statement execute function private.reject_operation_truncate();
create trigger operation_types_no_truncate before truncate on public.operation_types for each statement execute function private.reject_operation_truncate();

create function private.assert_operation_commit(target_shop_id uuid, target_operation_id uuid)
returns void language plpgsql security definer set search_path = ''
as $function$
declare op public.operations;
begin
  select o.* into op from public.operations o where o.shop_id=target_shop_id and o.operation_id=target_operation_id;
  if not found then return; end if;
  if op.state = 'claimed' then raise exception 'claimed operation cannot commit' using errcode = '23514'; end if;
  if op.state = 'accepted' and not exists (
    select 1 from public.shop_sessions s where s.id=op.shop_session_id and s.shop_id=op.shop_id
  ) then raise exception 'accepted operation requires same-shop session' using errcode = '23514'; end if;
  if not exists (select 1 from public.operation_payloads p where p.shop_id=op.shop_id and p.operation_id=op.operation_id) then
    raise exception 'operation payload missing' using errcode = '23514';
  end if;
end;
$function$;
create function private.check_operation_commit()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  perform private.assert_operation_commit(new.shop_id,new.operation_id);
  return null;
end;
$function$;
create constraint trigger operations_commit_guard after insert or update on public.operations deferrable initially deferred
for each row execute function private.check_operation_commit();

alter table public.operation_types enable row level security;
alter table public.devices enable row level security;
alter table public.operations enable row level security;
alter table public.operation_payloads enable row level security;
alter table public.operation_dependencies enable row level security;
alter table public.operation_conflicts enable row level security;

revoke all on table public.operation_types, public.devices, public.operations, public.operation_payloads, public.operation_dependencies, public.operation_conflicts from public, anon, authenticated, service_role;
grant select on table public.operations to authenticated, service_role;
grant select on table public.operation_types to service_role;
grant select on table public.devices, public.operation_payloads, public.operation_dependencies, public.operation_conflicts to service_role;
revoke all on function private.guard_device_identity() from public, anon, authenticated;
revoke all on function private.guard_operation_type_registry() from public, anon, authenticated;
revoke all on function private.reject_operation_truncate() from public, anon, authenticated;
commit;
