begin;

create table public.shop_session_counters (
  shop_id uuid primary key references public.shops(id) on delete restrict,
  last_session_ordinal bigint not null default 0 check (last_session_ordinal >= 0),
  visibility_generation bigint not null default 0 check (visibility_generation >= 0)
);
insert into public.shop_session_counters(shop_id) select s.id from public.shops s;
create function private.create_shop_session_counter()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  insert into public.shop_session_counters(shop_id) values(new.id) on conflict(shop_id) do nothing;
  return new;
end;
$function$;
create trigger shops_session_counter after insert on public.shops for each row execute function private.create_shop_session_counter();

alter table public.shop_sessions add column session_ordinal bigint;
alter table public.shop_sessions add column session_order_basis text not null default 'unknown'
  check (session_order_basis in ('allocated','backfilled_proven','unknown'));

-- The migration verifies each history explicitly below. Disable the legacy row guard and
-- deferred consistency trigger so ordinal-only updates do not enqueue deferred events that
-- would prevent PostgreSQL from restoring the triggers before this transaction commits.
alter table public.shop_sessions disable trigger shop_sessions_guard;
alter table public.shop_sessions disable trigger shop_session_state_consistency_from_session;
-- Timestamp values are used here only as evidence. Any tie, overlap, inconsistent history,
-- or non-last non-closed session leaves the entire shop's legacy ordering unknown.
do $migration$
declare
  shop_row record;
  session_row record;
  prior_closed timestamptz;
  is_proven boolean;
  ordinal bigint;
  total bigint;
  position bigint;
begin
  for shop_row in select distinct shop_id from public.shop_sessions order by shop_id loop
    is_proven := true;
    prior_closed := null;
    select count(*) into total from public.shop_sessions s where s.shop_id=shop_row.shop_id;
    if (select count(*) from public.shop_sessions s where s.shop_id=shop_row.shop_id and s.state<>'closed') > 1 then
      is_proven := false;
    end if;
    position := 0;
    for session_row in
      select s.* from public.shop_sessions s where s.shop_id=shop_row.shop_id order by s.opened_at,s.id
    loop
      position := position + 1;
      if position > 1 and session_row.opened_at <= prior_closed then is_proven := false; end if;
      if position < total and session_row.state <> 'closed' then is_proven := false; end if;
      if session_row.state='closed' then prior_closed := session_row.closed_at;
      else prior_closed := 'infinity'::timestamptz; end if;
      begin
        perform private.assert_shop_session_history_consistent(session_row.id);
      exception when others then
        is_proven := false;
      end;
    end loop;
    if is_proven then
      ordinal := 0;
      for session_row in
        select s.id from public.shop_sessions s where s.shop_id=shop_row.shop_id order by s.opened_at,s.id
      loop
        ordinal := ordinal + 1;
        update public.shop_sessions set session_ordinal=ordinal, session_order_basis='backfilled_proven'
          where id=session_row.id;
      end loop;
      update public.shop_session_counters set last_session_ordinal=ordinal where shop_id=shop_row.shop_id;
    end if;
  end loop;
end;
$migration$;
alter table public.shop_sessions enable trigger shop_sessions_guard;
alter table public.shop_sessions enable trigger shop_session_state_consistency_from_session;

alter table public.shop_sessions add constraint shop_sessions_order_pair_check
  check ((session_ordinal is null) = (session_order_basis='unknown'));
create unique index shop_sessions_shop_ordinal_uidx on public.shop_sessions(shop_id,session_ordinal)
  where session_ordinal is not null;

create function private.guard_shop_session_order()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare allocated_ordinal bigint;
begin
  if tg_op='INSERT' then
    if current_setting('avyl.session_lifecycle',true) is distinct from 'trusted' then
      raise exception 'new sessions require trusted allocated order' using errcode='23514';
    end if;
    if new.session_ordinal is null then
      perform 1 from public.shops s where s.id=new.shop_id for no key update;
      update public.shop_session_counters set last_session_ordinal=last_session_ordinal+1
        where shop_id=new.shop_id returning last_session_ordinal into allocated_ordinal;
      if not found then raise exception 'session counter missing' using errcode='23514'; end if;
      new.session_ordinal:=allocated_ordinal;
      new.session_order_basis:='allocated';
    elsif new.session_order_basis <> 'allocated'
       or current_setting('avyl.session_order_write',true) is distinct from 'trusted' then
      raise exception 'new sessions require trusted allocated order' using errcode='23514';
    end if;
    return new;
  end if;
  if new.session_ordinal is distinct from old.session_ordinal
     or new.session_order_basis is distinct from old.session_order_basis then
    raise exception 'session order is immutable' using errcode='23514';
  end if;
  return new;
end;
$function$;
create trigger shop_sessions_order_guard before insert or update on public.shop_sessions
  for each row execute function private.guard_shop_session_order();

create table public.closing_attempt_contexts (
  shop_id uuid not null,
  session_id uuid not null,
  closing_attempt_seq integer not null,
  visibility_generation bigint not null check (visibility_generation > 0),
  context_id uuid not null default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, session_id, closing_attempt_seq),
  unique (context_id),
  foreign key (session_id, shop_id) references public.shop_sessions(id,shop_id) on delete restrict,
  foreign key (session_id, shop_id, closing_attempt_seq)
    references public.shop_session_state_history(session_id,shop_id,seq) on delete restrict
);

create function private.guard_closing_attempt_context()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.session_lifecycle',true) is distinct from 'trusted' then
    raise exception 'closing contexts are immutable lifecycle facts' using errcode='42501';
  end if;
  return new;
end;
$function$;
create trigger closing_attempt_context_guard before insert or update or delete on public.closing_attempt_contexts
  for each row execute function private.guard_closing_attempt_context();
create trigger closing_attempt_context_no_truncate before truncate on public.closing_attempt_contexts
  for each statement execute function private.reject_session_truncate();

-- Every committed lifecycle history fact advances one generation in the same transaction.
create function private.advance_session_visibility_generation()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare next_generation bigint;
begin
  update public.shop_session_counters c set visibility_generation=c.visibility_generation+1
    where c.shop_id=new.shop_id returning c.visibility_generation into next_generation;
  if not found then raise exception 'session counter missing' using errcode='23514'; end if;
  if new.to_state='closing' then
    insert into public.closing_attempt_contexts(shop_id,session_id,closing_attempt_seq,visibility_generation)
      values(new.shop_id,new.session_id,new.seq,next_generation);
  end if;
  return new;
end;
$function$;
create trigger shop_session_history_visibility_generation after insert on public.shop_session_state_history
  for each row execute function private.advance_session_visibility_generation();

create or replace function private.guard_shop_session_mutation()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then raise exception 'shop sessions cannot be deleted' using errcode='23514'; end if;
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
     or new.id is distinct from old.id or new.shop_id is distinct from old.shop_id
     or new.opened_at is distinct from old.opened_at or new.opened_by is distinct from old.opened_by
     or new.created_at is distinct from old.created_at or new.business_date is distinct from old.business_date
     or new.session_ordinal is distinct from old.session_ordinal
     or new.session_order_basis is distinct from old.session_order_basis
     or new.state = old.state then
    raise exception 'session mutation is not a trusted lifecycle transition' using errcode = '23514';
  end if;
  if not ((old.state = 'open' and new.state = 'active')
       or (old.state = 'active' and new.state = 'closing')
       or (old.state = 'closing' and new.state in ('active', 'closed'))) then
    raise exception 'illegal session state transition' using errcode = '23514';
  end if;
  if new.state = 'closed' then
    if new.closed_at is null or new.closed_by is null then raise exception 'closed session requires closer and time' using errcode = '23514'; end if;
  elsif new.closed_at is not null or new.closed_by is not null then
    raise exception 'only closed sessions may have closure fields' using errcode = '23514';
  end if;
  return new;
end;
$function$;

create or replace function public.open_shop_session(p_session_id uuid,p_shop_id uuid)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
declare actor uuid; actor_kind public.shop_role; result public.shop_sessions; found_shop uuid; found_actor uuid; open_time timestamptz; next_ordinal bigint;
begin
  if (select auth.uid()) is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select a.actor_id,a.actor_role into actor,actor_kind from private.authorized_session_actor(p_shop_id) a;
  perform 1 from public.shops s where s.id=p_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  perform 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role=actor_kind and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select s.shop_id,s.opened_by into found_shop,found_actor from public.shop_sessions s where s.id=p_session_id;
  if found then
    if found_shop=p_shop_id and found_actor=actor then select s.* into result from public.shop_sessions s where s.id=p_session_id; return result; end if;
    raise exception 'session_not_found' using errcode='P0002';
  end if;
  if exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.state<>'closed') then raise exception 'session_already_open' using errcode='P0001'; end if;
  update public.shop_session_counters set last_session_ordinal=last_session_ordinal+1
    where shop_id=p_shop_id returning last_session_ordinal into next_ordinal;
  if not found then raise exception 'session counter missing' using errcode='23514'; end if;
  open_time:=clock_timestamp();
  perform set_config('avyl.session_lifecycle','trusted',true);
  perform set_config('avyl.session_order_write','trusted',true);
  insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date,session_ordinal,session_order_basis)
    values(p_session_id,p_shop_id,'open',open_time,actor,(open_time at time zone 'Africa/Johannesburg')::date,next_ordinal,'allocated') returning * into result;
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values(p_session_id,p_shop_id,1,null,'open',actor,actor_kind,result.opened_at);
  perform set_config('avyl.session_lifecycle','untrusted',true);
  perform set_config('avyl.session_order_write','untrusted',true);
  return result;
end;
$function$;

create or replace function private.transition_shop_session(
  target_session_id uuid,target_shop_id uuid,expected_from public.shop_session_state,
  target_state public.shop_session_state,actor_id uuid,actor_membership_role public.shop_role
)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
declare session_row public.shop_sessions; next_seq integer; transition_time timestamptz;
begin
  perform set_config('avyl.session_lifecycle','trusted',true);
  perform 1 from public.shops s where s.id=target_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select s.* into session_row from public.shop_sessions s where s.id=target_session_id and s.shop_id=target_shop_id for update;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  perform 1 from public.shop_memberships m where m.shop_id=target_shop_id and m.user_id=actor_id and m.role=actor_membership_role and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  if session_row.state<>expected_from then raise exception 'illegal_transition' using errcode='P0001'; end if;
  if expected_from='closing' and target_state='active'
     and exists(select 1 from public.stock_count_regime_activations a where a.shop_id=target_shop_id)
     and actor_membership_role<>'owner' then raise exception 'not_authorized' using errcode='42501'; end if;
  if target_state='closing' and exists(select 1 from public.stock_count_regime_activations a where a.shop_id=target_shop_id)
     and current_setting('avyl.blind_contract',true) is distinct from '3' then
    raise exception 'stock_count_client_required' using errcode='P0001';
  end if;
  transition_time:=clock_timestamp();
  if target_state='closed' then
    if exists(select 1 from private.shop_session_close_blockers(target_session_id)) then raise exception 'close_blocked' using errcode='P0001'; end if;
    update public.shop_sessions set state='closed',closed_at=transition_time,closed_by=actor_id where id=target_session_id returning * into session_row;
  else
    update public.shop_sessions set state=target_state,closed_at=null,closed_by=null where id=target_session_id returning * into session_row;
  end if;
  select coalesce(max(h.seq),0)+1 into next_seq from public.shop_session_state_history h where h.session_id=target_session_id;
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values(target_session_id,target_shop_id,next_seq,expected_from,target_state,actor_id,actor_membership_role,transition_time);
  perform set_config('avyl.session_lifecycle','untrusted',true);
  return session_row;
end;
$function$;

create or replace function private.transition_session_for_actor(p_session_id uuid,expected_from public.shop_session_state,target_state public.shop_session_state)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
declare shop_key uuid; actor uuid; actor_kind public.shop_role;
begin
  if (select auth.uid()) is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select s.shop_id into shop_key from public.shop_sessions s where s.id=p_session_id;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  select m.user_id,m.role into actor,actor_kind from public.shop_memberships m
    where m.shop_id=shop_key and m.user_id=(select auth.uid()) and m.revoked_at is null limit 1;
  if not found then
    if exists(select 1 from public.shop_memberships m where m.shop_id=shop_key and m.user_id=(select auth.uid())) then
      raise exception 'not_authorized' using errcode='42501';
    end if;
    raise exception 'session_not_found' using errcode='P0002';
  end if;
  return private.transition_shop_session(p_session_id,shop_key,expected_from,target_state,actor,actor_kind);
end;
$function$;

create function public.begin_shop_closing_v2(p_session_id uuid,p_blind_contract integer)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
declare shop_key uuid; actor uuid; actor_kind public.shop_role; result public.shop_sessions;
begin
  if p_blind_contract < 3 then raise exception 'stock_count_client_required' using errcode='P0001'; end if;
  select s.shop_id into shop_key from public.shop_sessions s where s.id=p_session_id;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  actor:=(select auth.uid());
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into actor_kind from public.shop_memberships m where m.shop_id=shop_key and m.user_id=actor and m.revoked_at is null;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  perform set_config('avyl.blind_contract','3',true);
  result:=private.transition_shop_session(p_session_id,shop_key,'active','closing',actor,actor_kind);
  perform set_config('avyl.blind_contract','',true);
  return result;
end;
$function$;

create or replace function public.begin_shop_closing(p_session_id uuid)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
begin
  if exists(select 1 from public.shop_sessions s join public.stock_count_regime_activations a on a.shop_id=s.shop_id where s.id=p_session_id) then
    raise exception 'stock_count_client_required' using errcode='P0001';
  end if;
  return private.transition_session_for_actor(p_session_id,'active','closing');
end;
$function$;

create or replace function private.shop_session_close_blockers(target_session_id uuid)
returns table(blocker_code text) language sql stable security definer set search_path = '' as $function$
  select * from private.cash_session_close_blockers(target_session_id)
  union all
  select 'stock_count_required'::text
  from public.shop_sessions s
  join public.stock_count_regime_activations a on a.shop_id=s.shop_id
  join lateral (select h.seq from public.shop_session_state_history h where h.session_id=s.id and h.shop_id=s.shop_id and h.to_state='closing' order by h.seq desc limit 1) h on true
  where s.id=target_session_id
    and not (a.boundary_session_id=s.id and h.seq<=a.boundary_history_seq)
    and not exists(select 1 from public.stock_counts c where c.shop_id=s.shop_id and c.shop_session_id=s.id and c.closing_attempt_seq=h.seq and c.validity='valid')
$function$;

alter table public.shop_session_counters enable row level security;
alter table public.closing_attempt_contexts enable row level security;
revoke all on public.shop_session_counters,public.closing_attempt_contexts from public,anon,authenticated,service_role;
revoke all on function private.guard_shop_session_order(),private.guard_closing_attempt_context(),
  private.advance_session_visibility_generation(),private.create_shop_session_counter() from public,anon,authenticated;
revoke all on function public.begin_shop_closing_v2(uuid,integer) from public,anon,authenticated;
grant execute on function public.begin_shop_closing_v2(uuid,integer) to authenticated;

commit;
