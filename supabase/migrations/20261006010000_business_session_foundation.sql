begin;

create type public.shop_session_state as enum ('open', 'active', 'closing', 'closed');

create table public.shop_sessions (
  id uuid primary key,
  shop_id uuid not null references public.shops(id) on delete restrict,
  state public.shop_session_state not null,
  opened_at timestamptz not null,
  opened_by uuid not null references auth.users(id) on delete restrict,
  closed_at timestamptz,
  closed_by uuid references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  business_date date not null,
  constraint shop_sessions_id_shop_unique unique (id, shop_id),
  constraint shop_sessions_closed_pair check ((closed_at is null) = (closed_by is null)),
  constraint shop_sessions_closed_state_consistency check ((state = 'closed') = (closed_at is not null)),
  constraint shop_sessions_closure_after_open check (closed_at is null or closed_at >= opened_at)
);

create unique index shop_sessions_one_nonclosed_per_shop_idx
  on public.shop_sessions(shop_id) where state <> 'closed';
create index shop_sessions_recent_closed_by_shop_idx
  on public.shop_sessions(shop_id, closed_at desc) where state = 'closed';

create table public.shop_session_state_history (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null,
  shop_id uuid not null references public.shops(id) on delete restrict,
  seq integer not null check (seq >= 1),
  from_state public.shop_session_state,
  to_state public.shop_session_state not null,
  changed_by uuid not null references auth.users(id) on delete restrict,
  actor_role public.shop_role not null,
  changed_at timestamptz not null default now(),
  constraint shop_session_history_session_shop_fkey
    foreign key (session_id, shop_id) references public.shop_sessions(id, shop_id) on delete restrict,
  constraint shop_session_history_session_seq_unique unique (session_id, seq),
  constraint shop_session_history_opening_shape check (
    (seq = 1 and from_state is null and to_state = 'open')
    or (seq > 1 and (
      (from_state = 'open' and to_state = 'active')
      or (from_state = 'active' and to_state = 'closing')
      or (from_state = 'closing' and to_state in ('active', 'closed'))
    ))
  )
);
create index shop_session_history_shop_recent_idx
  on public.shop_session_state_history(shop_id, changed_at desc);

create function private.guard_shop_session_mutation()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    raise exception 'shop sessions cannot be deleted' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then
    if current_setting('avyl.session_lifecycle', true) is distinct from 'trusted' then
      raise exception 'shop sessions require trusted lifecycle command' using errcode = '42501';
    end if;
    if new.state <> 'open' or new.closed_at is not null or new.closed_by is not null then
      raise exception 'sessions must be created open' using errcode = '23514';
    end if;
    if new.business_date <> (new.opened_at at time zone 'Africa/Johannesburg')::date then
      raise exception 'business date must match operational opening date' using errcode = '23514';
    end if;
    return new;
  end if;
  if current_setting('avyl.session_lifecycle', true) is distinct from 'trusted'
     or new.id is distinct from old.id
     or new.shop_id is distinct from old.shop_id
     or new.opened_at is distinct from old.opened_at
     or new.opened_by is distinct from old.opened_by
     or new.created_at is distinct from old.created_at
     or new.business_date is distinct from old.business_date
     or new.state = old.state then
    raise exception 'session mutation is not a trusted lifecycle transition' using errcode = '23514';
  end if;
  if not ((old.state = 'open' and new.state = 'active')
       or (old.state = 'active' and new.state = 'closing')
       or (old.state = 'closing' and new.state in ('active', 'closed'))) then
    raise exception 'illegal session state transition' using errcode = '23514';
  end if;
  if new.state = 'closed' then
    if new.closed_at is null or new.closed_by is null then
      raise exception 'closed session requires closer and time' using errcode = '23514';
    end if;
  elsif new.closed_at is not null or new.closed_by is not null then
    raise exception 'only closed sessions may have closure fields' using errcode = '23514';
  end if;
  return new;
end;
$function$;

create trigger shop_sessions_guard
  before insert or update or delete on public.shop_sessions
  for each row execute function private.guard_shop_session_mutation();

create function private.guard_shop_session_history()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.session_lifecycle', true) is distinct from 'trusted' then
    raise exception 'session history is append-only and lifecycle controlled' using errcode = '42501';
  end if;
  return new;
end;
$function$;

create trigger shop_session_history_guard
  before insert or update or delete on public.shop_session_state_history
  for each row execute function private.guard_shop_session_history();

create function private.reject_session_truncate()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  raise exception 'session records cannot be truncated' using errcode = '23514';
end;
$function$;
create trigger shop_sessions_no_truncate before truncate on public.shop_sessions
  for each statement execute function private.reject_session_truncate();
create trigger shop_session_history_no_truncate before truncate on public.shop_session_state_history
  for each statement execute function private.reject_session_truncate();

create function private.assert_shop_session_history_consistent(target_session_id uuid)
returns void language plpgsql security definer set search_path = ''
as $function$
declare
  current_state public.shop_session_state;
  latest_state public.shop_session_state;
  latest_seq integer;
begin
  select s.state into current_state from public.shop_sessions s where s.id = target_session_id;
  if not found then return; end if;
  select h.to_state, h.seq into latest_state, latest_seq
    from public.shop_session_state_history h
    where h.session_id = target_session_id order by h.seq desc limit 1;
  if not found or current_state is distinct from latest_state then
    raise exception 'session state and history diverged' using errcode = '23514';
  end if;
  if exists (select 1 from public.shop_session_state_history h where h.session_id=target_session_id and h.seq <> 1)
     and latest_seq <> (select count(*)::integer from public.shop_session_state_history h where h.session_id=target_session_id) then
    raise exception 'session history sequence has a gap' using errcode = '23514';
  end if;
end;
$function$;
create function private.check_shop_session_history_consistency()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_table_name = 'shop_sessions' then
    perform private.assert_shop_session_history_consistent(new.id);
  else
    perform private.assert_shop_session_history_consistent(new.session_id);
  end if;
  return null;
end;
$function$;
create constraint trigger shop_session_state_consistency_from_session
  after insert or update on public.shop_sessions deferrable initially deferred
  for each row execute function private.check_shop_session_history_consistency();
create constraint trigger shop_session_state_consistency_from_history
  after insert on public.shop_session_state_history deferrable initially deferred
  for each row execute function private.check_shop_session_history_consistency();

alter table public.shop_sessions enable row level security;
alter table public.shop_session_state_history enable row level security;
revoke all on table public.shop_sessions, public.shop_session_state_history from public, anon, authenticated;
revoke all on function private.guard_shop_session_mutation() from public, anon, authenticated;
revoke all on function private.guard_shop_session_history() from public, anon, authenticated;
revoke all on function private.reject_session_truncate() from public, anon, authenticated;
revoke all on function private.assert_shop_session_history_consistent(uuid) from public, anon, authenticated;
revoke all on function private.check_shop_session_history_consistency() from public, anon, authenticated;
grant all on table public.shop_sessions, public.shop_session_state_history to service_role;
grant usage on type public.shop_session_state to authenticated;

commit;
