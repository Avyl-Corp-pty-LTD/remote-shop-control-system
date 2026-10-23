begin;

-- Preserve the historical helper for non-activated shops, but correct its
-- movement boundary. Opening-float anchors are bounded by the float's canonical
-- recorded_at event time. Count anchors absorb every movement of the count's
-- session and of all earlier sessions, so later movements are selected by
-- session order. The session-scoped count watermark is not used as a boundary
-- because it is zero for a count session that has no movements.
create or replace function private.cash_session_basis_legacy(target_shop uuid,target_session uuid)
returns table(basis_cents bigint,basis_source text)
language plpgsql stable security invoker set search_path = '' as $function$
declare current_open timestamptz; float_open timestamptz; float_session uuid; float_recorded_at timestamptz;
  current_id uuid; prior_session uuid; prior_attempt integer; prior_count public.cash_counts;
  prior_count_open timestamptz; prior_count_session uuid;
  prior_basis bigint; prior_net numeric; carried numeric;
begin
 if not exists(select 1 from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session)
   or (auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null)) then
   return query select null::bigint,'no_basis'::text; return;
 end if;
 select f.shop_session_id,f.recorded_at into float_session,float_recorded_at from public.cash_opening_floats f where f.shop_id=target_shop;
 if not found then return query select null::bigint,'no_basis'::text; return; end if;
 select f.amount_cents into basis_cents from public.cash_opening_floats f where f.shop_id=target_shop and f.shop_session_id=target_session;
 if found then basis_source:='opening_float'; return next; return; end if;
 select s.opened_at,s.id into current_open,current_id from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session;
 select s.opened_at into float_open from public.shop_sessions s where s.shop_id=target_shop and s.id=float_session;
 if (current_open,current_id)<(float_open,float_session) then return query select null::bigint,'no_basis'::text; return; end if;
 select s.id into prior_session from public.shop_sessions s where s.shop_id=target_shop and (s.opened_at,s.id)<(current_open,current_id) order by s.opened_at desc,s.id desc limit 1;
 if prior_session is null then return query select null::bigint,'no_basis'::text; return; end if;
 select h.seq into prior_attempt from public.shop_session_state_history h where h.shop_id=target_shop and h.session_id=prior_session and h.to_state='closing' order by h.seq desc limit 1;
 if prior_attempt is not null then
   select c.* into prior_count from public.cash_counts c where c.shop_id=target_shop and c.shop_session_id=prior_session and c.closing_attempt_seq=prior_attempt
    and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id);
 end if;
 if prior_count.id is not null then basis_cents:=prior_count.counted_cents; basis_source:='prior_count'; return next; return; end if;
 select c.* into prior_count from public.cash_counts c join public.shop_sessions ps on ps.shop_id=c.shop_id and ps.id=c.shop_session_id
  where c.shop_id=target_shop and ps.opened_at<current_open and ps.state='closed'
   and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.shop_id=c.shop_id and h.session_id=c.shop_session_id and h.to_state='closing')
   and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id)
  order by ps.opened_at desc,c.recorded_at desc limit 1;
 if prior_count.id is not null then
  prior_count_session:=prior_count.shop_session_id;
  select s.opened_at into prior_count_open from public.shop_sessions s where s.shop_id=target_shop and s.id=prior_count_session;
  prior_basis:=prior_count.counted_cents;
  select coalesce(sum(m.delta_cents::numeric),0) into prior_net from public.cash_movements m join public.shop_sessions ps on ps.shop_id=m.shop_id and ps.id=m.shop_session_id
   where m.shop_id=target_shop and (ps.opened_at,ps.id)>(prior_count_open,prior_count_session) and (ps.opened_at,ps.id)<(current_open,current_id);
 else
  if exists(select 1 from public.cash_movements m join public.shop_sessions ps on ps.shop_id=m.shop_id and ps.id=m.shop_session_id
    where m.shop_id=target_shop and m.recorded_at=float_recorded_at and (ps.opened_at,ps.id)<(current_open,current_id)) then
    return query select null::bigint,'no_basis'::text; return;
  end if;
  select f.amount_cents into prior_basis from public.cash_opening_floats f where f.shop_id=target_shop;
  select coalesce(sum(m.delta_cents::numeric),0) into prior_net from public.cash_movements m join public.shop_sessions ps on ps.shop_id=m.shop_id and ps.id=m.shop_session_id
   where m.shop_id=target_shop and m.recorded_at>float_recorded_at and (ps.opened_at,ps.id)<(current_open,current_id);
 end if;
 carried:=prior_basis::numeric+prior_net;
 if carried not between -9223372036854775808::numeric and 9223372036854775807::numeric then raise exception 'cash_amount_out_of_range' using errcode='22003'; end if;
 basis_cents:=carried::bigint; basis_source:='carried_uncounted'; return next;
end;
$function$;

create or replace function private.cash_session_basis(target_shop uuid,target_session uuid)
returns table(basis_cents bigint,basis_source text)
language plpgsql stable security definer set search_path = '' as $function$
declare current_open timestamptz; current_id uuid; float_open timestamptz; float_session uuid;
  float_amount bigint; float_recorded_at timestamptz; anchor_session uuid; anchor_open timestamptz;
  anchor_amount bigint; anchor_count public.cash_counts; preceding_session uuid; net numeric; carried numeric;
begin
  if not exists(select 1 from public.closing_regime_activations a where a.shop_id=target_shop) then
    return query select b.basis_cents,b.basis_source from private.cash_session_basis_legacy(target_shop,target_session) b; return;
  end if;
  if not exists(select 1 from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session)
    or (auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null)) then
    return query select null::bigint,'none'::text; return;
  end if;
  select s.opened_at,s.id into current_open,current_id from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session;
  select f.shop_session_id,f.amount_cents,f.recorded_at into float_session,float_amount,float_recorded_at from public.cash_opening_floats f where f.shop_id=target_shop;
  if float_session is not null then
    select s.opened_at into float_open from public.shop_sessions s where s.id=float_session and s.shop_id=target_shop;
    if float_session=current_id then basis_cents:=float_amount; basis_source:='opening_float'; return next; return; end if;
  end if;
  select c.* into anchor_count from public.cash_counts c join public.shop_sessions ps on ps.shop_id=c.shop_id and ps.id=c.shop_session_id
  where c.shop_id=target_shop and ps.state='closed' and (ps.opened_at,ps.id)<(current_open,current_id)
    and private.closing_attempt_status(c.shop_id,c.shop_session_id,c.closing_attempt_seq)='closed'
    and (c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq))
    and not exists(select 1 from public.cash_counts newer where newer.shop_id=c.shop_id and newer.supersedes_count_id=c.id)
  order by ps.opened_at desc,ps.id desc,c.recorded_at desc limit 1;
  if anchor_count.id is not null then anchor_session:=anchor_count.shop_session_id; anchor_amount:=anchor_count.counted_cents;
    select s.opened_at into anchor_open from public.shop_sessions s where s.shop_id=target_shop and s.id=anchor_session;
  elsif float_session is not null and (float_open,float_session)<(current_open,current_id) then
    anchor_session:=float_session; anchor_open:=float_open; anchor_amount:=float_amount;
  else basis_cents:=null; basis_source:='none'; return next; return;
  end if;
  select s.id into preceding_session from public.shop_sessions s where s.shop_id=target_shop and s.state='closed' and (s.opened_at,s.id)<(current_open,current_id) order by s.opened_at desc,s.id desc limit 1;
  if anchor_count.id is null and exists(select 1 from public.cash_movements m join public.shop_sessions ms on ms.shop_id=m.shop_id and ms.id=m.shop_session_id
    where m.shop_id=target_shop and m.recorded_at=float_recorded_at and (ms.opened_at,ms.id)<(current_open,current_id)) then
    basis_cents:=null; basis_source:='none'; return next; return;
  end if;
  select coalesce(sum(m.delta_cents::numeric),0) into net from public.cash_movements m join public.shop_sessions ms on ms.shop_id=m.shop_id and ms.id=m.shop_session_id
  where m.shop_id=target_shop and (ms.opened_at,ms.id)<(current_open,current_id)
    and case when anchor_count.id is not null then (ms.opened_at,ms.id)>(anchor_open,anchor_session)
      else m.recorded_at>float_recorded_at end;
  carried:=anchor_amount::numeric+net;
  if carried not between -9223372036854775808::numeric and 9223372036854775807::numeric then raise exception 'cash_amount_out_of_range' using errcode='22003'; end if;
  basis_cents:=carried::bigint;
  if anchor_count.id is not null and preceding_session=anchor_session then basis_source:='prior_count';
  elsif anchor_count.id is not null or anchor_session is distinct from current_id then basis_source:='carried_uncounted';
  else basis_source:='opening_float'; end if;
  return next;
end;
$function$;

-- Both helpers are part of the closing regime's protected capability. The
-- canonical 13.0B assertion is extended below with the exact helper digests.
alter function private.assert_closing_regime_capabilities() rename to assert_closing_regime_capabilities_sprint13b;
create function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path = '' as $function$
declare actual text;
begin
  perform private.assert_closing_regime_capabilities_sprint13b();
  select encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure),'sha256'),'hex') into actual;
  if actual is distinct from '74030c9ba7c13f6eef863d8017a9db6a01bef3b4e4e698baf95e686f6db91a69' then raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='cash_session_basis_semantics_invalid'; end if;
  select encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis_legacy(uuid,uuid)'::regprocedure),'sha256'),'hex') into actual;
  if actual is distinct from '1d849a9495f9c9c5fe5bcbdbe020ca7abba2e8ddb8a16f0d3dd87b534b1df680' then raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='cash_session_basis_legacy_semantics_invalid'; end if;
end;
$function$;
revoke all on function private.assert_closing_regime_capabilities_sprint13b(),private.assert_closing_regime_capabilities()
  from public,anon,authenticated,service_role;

commit;
