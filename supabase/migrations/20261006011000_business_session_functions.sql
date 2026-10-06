begin;

create function private.shop_session_close_blockers(target_session_id uuid)
returns table(blocker_code text)
language sql stable security definer set search_path = ''
as $function$
  select null::text where false
$function$;

create function private.transition_shop_session(
  target_session_id uuid,
  target_shop_id uuid,
  expected_from public.shop_session_state,
  target_state public.shop_session_state,
  actor_id uuid,
  actor_membership_role public.shop_role
)
returns public.shop_sessions
language plpgsql security definer set search_path = ''
as $function$
declare
  session_row public.shop_sessions;
  next_seq integer;
  transition_time timestamptz;
begin
  perform set_config('avyl.session_lifecycle', 'trusted', true);
  perform 1 from public.shops s where s.id = target_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  select s.* into session_row from public.shop_sessions s
    where s.id = target_session_id and s.shop_id = target_shop_id for update;
  if not found then raise exception 'session_not_found' using errcode = 'P0002'; end if;
  perform 1 from public.shop_memberships m where m.shop_id=target_shop_id and m.user_id=actor_id and m.role=actor_membership_role and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  if session_row.state <> expected_from then
    raise exception 'illegal_transition' using errcode = 'P0001';
  end if;
  transition_time := clock_timestamp();
  if target_state = 'closed' then
    if exists (select 1 from private.shop_session_close_blockers(target_session_id)) then
      raise exception 'close_blocked' using errcode = 'P0001';
    end if;
    update public.shop_sessions set state='closed', closed_at=transition_time, closed_by=actor_id
      where id=target_session_id returning * into session_row;
  else
    update public.shop_sessions set state=target_state, closed_at=null, closed_by=null
      where id=target_session_id returning * into session_row;
  end if;
  select coalesce(max(h.seq), 0) + 1 into next_seq from public.shop_session_state_history h where h.session_id=target_session_id;
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values (target_session_id,target_shop_id,next_seq,expected_from,target_state,actor_id,actor_membership_role,transition_time);
  perform set_config('avyl.session_lifecycle', 'untrusted', true);
  return session_row;
end;
$function$;

create function private.authorized_session_actor(target_shop_id uuid)
returns table(actor_id uuid, actor_role public.shop_role)
language plpgsql security definer set search_path = ''
as $function$
begin
  if (select auth.uid()) is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  return query select m.user_id, m.role from public.shop_memberships m
    where m.shop_id=target_shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null limit 1;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
end;
$function$;

create function public.open_shop_session(p_session_id uuid, p_shop_id uuid)
returns public.shop_sessions
language plpgsql security definer set search_path = ''
as $function$
declare actor uuid; actor_kind public.shop_role; result public.shop_sessions; found_shop uuid; found_actor uuid; open_time timestamptz;
begin
  if (select auth.uid()) is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  select a.actor_id,a.actor_role into actor,actor_kind from private.authorized_session_actor(p_shop_id) a;
  perform 1 from public.shops s where s.id=p_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role=actor_kind and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  select s.shop_id,s.opened_by into found_shop,found_actor from public.shop_sessions s where s.id=p_session_id;
  if found then
    if found_shop=p_shop_id and found_actor=actor then
      select s.* into result from public.shop_sessions s where s.id=p_session_id;
      return result;
    end if;
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.state <> 'closed') then
    raise exception 'session_already_open' using errcode = 'P0001';
  end if;
  open_time := clock_timestamp();
  perform set_config('avyl.session_lifecycle','trusted',true);
  insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
    values (p_session_id,p_shop_id,'open',open_time,actor,(open_time at time zone 'Africa/Johannesburg')::date)
    returning * into result;
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values(p_session_id,p_shop_id,1,null,'open',actor,actor_kind,result.opened_at);
  perform set_config('avyl.session_lifecycle', 'untrusted', true);
  return result;
end;
$function$;

create function private.transition_session_for_actor(p_session_id uuid, expected_from public.shop_session_state, target_state public.shop_session_state)
returns public.shop_sessions language plpgsql security definer set search_path = ''
as $function$
declare shop_key uuid; actor uuid; actor_kind public.shop_role;
begin
  if (select auth.uid()) is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  select s.shop_id into shop_key from public.shop_sessions s where s.id=p_session_id;
  if not found then raise exception 'session_not_found' using errcode = 'P0002'; end if;
  select m.user_id,m.role into actor,actor_kind from public.shop_memberships m
    where m.shop_id=shop_key and m.user_id=(select auth.uid()) and m.revoked_at is null limit 1;
  if not found then
    if exists (select 1 from public.shop_memberships m where m.shop_id=shop_key and m.user_id=(select auth.uid())) then
      raise exception 'not_authorized' using errcode = '42501';
    end if;
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  return private.transition_shop_session(p_session_id,shop_key,expected_from,target_state,actor,actor_kind);
end;
$function$;

create function public.activate_shop_session(p_session_id uuid) returns public.shop_sessions
language sql security definer set search_path = '' as $function$
  select private.transition_session_for_actor(p_session_id,'open','active')
$function$;
create function public.begin_shop_closing(p_session_id uuid) returns public.shop_sessions
language sql security definer set search_path = '' as $function$
  select private.transition_session_for_actor(p_session_id,'active','closing')
$function$;
create function public.resume_shop_trading(p_session_id uuid) returns public.shop_sessions
language sql security definer set search_path = '' as $function$
  select private.transition_session_for_actor(p_session_id,'closing','active')
$function$;
create function public.close_shop_session(p_session_id uuid) returns public.shop_sessions
language sql security definer set search_path = '' as $function$
  select private.transition_session_for_actor(p_session_id,'closing','closed')
$function$;

revoke all on function private.shop_session_close_blockers(uuid) from public, anon, authenticated;
revoke all on function private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role) from public, anon, authenticated;
revoke all on function private.authorized_session_actor(uuid) from public, anon, authenticated;
revoke all on function private.transition_session_for_actor(uuid,public.shop_session_state,public.shop_session_state) from public, anon, authenticated;
revoke all on function public.open_shop_session(uuid,uuid), public.activate_shop_session(uuid), public.begin_shop_closing(uuid), public.resume_shop_trading(uuid), public.close_shop_session(uuid) from public, anon, authenticated;
grant execute on function public.open_shop_session(uuid,uuid), public.activate_shop_session(uuid), public.begin_shop_closing(uuid), public.resume_shop_trading(uuid), public.close_shop_session(uuid) to authenticated;

commit;
