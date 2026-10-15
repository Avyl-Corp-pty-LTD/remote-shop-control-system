begin;

-- Realtime carries only a safe change signal. Never publish shop_sessions
-- itself: its row contains opener/closer actor identities.
create table public.shop_session_visibility_signals (
  shop_id uuid not null,
  session_id uuid not null,
  visibility_generation bigint not null check (visibility_generation > 0),
  state public.shop_session_state not null,
  changed_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,session_id,visibility_generation),
  foreign key(session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict
);
alter table public.shop_session_visibility_signals enable row level security;
revoke all on public.shop_session_visibility_signals from public,anon,authenticated,service_role;
grant select on public.shop_session_visibility_signals to authenticated;
create policy shop_session_visibility_signals_select_active_members
  on public.shop_session_visibility_signals for select to authenticated
  using ((select private.is_active_shop_member(shop_id)));

create function private.append_shop_session_visibility_signal()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  insert into public.shop_session_visibility_signals(shop_id,session_id,visibility_generation,state)
  select new.shop_id,new.session_id,c.visibility_generation,s.state
    from public.shop_session_counters c
    join public.shop_sessions s on s.shop_id=c.shop_id and s.id=new.session_id
   where c.shop_id=new.shop_id;
  if not found then raise exception 'visibility signal context missing' using errcode='23514'; end if;
  return new;
end;
$function$;
revoke all on function private.append_shop_session_visibility_signal() from public,anon,authenticated,service_role;
create trigger shop_session_history_visibility_signal after insert on public.shop_session_state_history
  for each row execute function private.append_shop_session_visibility_signal();

create function private.guard_shop_session_visibility_signal()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  raise exception 'session visibility signals are immutable' using errcode='23514';
end;
$function$;
revoke all on function private.guard_shop_session_visibility_signal() from public,anon,authenticated,service_role;
create trigger shop_session_visibility_signals_immutable before update or delete on public.shop_session_visibility_signals
  for each row execute function private.guard_shop_session_visibility_signal();
create trigger shop_session_visibility_signals_no_truncate before truncate on public.shop_session_visibility_signals
  for each statement execute function private.reject_session_truncate();

do $migration$
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime')
     and not exists(
       select 1 from pg_publication_tables
        where pubname='supabase_realtime' and schemaname='public' and tablename='shop_session_visibility_signals'
     ) then
    alter publication supabase_realtime add table public.shop_session_visibility_signals;
  end if;
end;
$migration$;

commit;
