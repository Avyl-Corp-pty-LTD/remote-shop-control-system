begin;

-- Preserve the exact pre-activation algorithm. Activated shops use the latest
-- trustworthy physical count (or opening float) and carry every later
-- canonical movement through uncounted sessions.
alter function private.cash_session_basis(uuid,uuid) rename to cash_session_basis_legacy;

create function private.cash_session_basis(target_shop uuid,target_session uuid)
returns table(basis_cents bigint,basis_source text)
language plpgsql stable security definer set search_path = '' as $function$
declare current_open timestamptz; current_id uuid; float_open timestamptz; float_session uuid;
  float_amount bigint; anchor_session uuid; anchor_open timestamptz; anchor_amount bigint;
  anchor_count public.cash_counts; preceding_session uuid; net numeric; carried numeric;
begin
  if not exists(select 1 from public.closing_regime_activations a where a.shop_id=target_shop) then
    return query select b.basis_cents,b.basis_source from private.cash_session_basis_legacy(target_shop,target_session) b;
    return;
  end if;
  if not exists(select 1 from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session)
    or (auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null)) then
    return query select null::bigint,'none'::text; return;
  end if;
  select s.opened_at,s.id into current_open,current_id from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session;
  select f.shop_session_id,f.amount_cents into float_session,float_amount from public.cash_opening_floats f where f.shop_id=target_shop;
  if float_session is not null then
    select s.opened_at into float_open from public.shop_sessions s where s.shop_id=target_shop and s.id=float_session;
    if float_session=current_id then basis_cents:=float_amount; basis_source:='opening_float'; return next; return; end if;
  end if;

  select c.* into anchor_count
  from public.cash_counts c
  join public.shop_sessions ps on ps.shop_id=c.shop_id and ps.id=c.shop_session_id
  where c.shop_id=target_shop and ps.state='closed' and (ps.opened_at,ps.id)<(current_open,current_id)
    and private.closing_attempt_status(c.shop_id,c.shop_session_id,c.closing_attempt_seq)='closed'
    and (c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq))
    and (c.count_regime=2 or not exists(select 1 from public.cash_counts newer where newer.shop_id=c.shop_id and newer.supersedes_count_id=c.id))
  order by ps.opened_at desc,ps.id desc,c.recorded_at desc limit 1;
  if anchor_count.id is not null then
    anchor_session:=anchor_count.shop_session_id;
    anchor_amount:=anchor_count.counted_cents;
    select s.opened_at into anchor_open from public.shop_sessions s where s.shop_id=target_shop and s.id=anchor_session;
  elsif float_session is not null and (float_open,float_session)<(current_open,current_id) then
    anchor_session:=float_session; anchor_open:=float_open; anchor_amount:=float_amount;
  else
    basis_cents:=null; basis_source:='none'; return next; return;
  end if;

  select s.id into preceding_session from public.shop_sessions s
    where s.shop_id=target_shop and s.state='closed' and (s.opened_at,s.id)<(current_open,current_id)
    order by s.opened_at desc,s.id desc limit 1;
  select coalesce(sum(m.delta_cents::numeric),0) into net
    from public.cash_movements m join public.shop_sessions ms on ms.shop_id=m.shop_id and ms.id=m.shop_session_id
    where m.shop_id=target_shop and (ms.opened_at,ms.id)>(anchor_open,anchor_session)
      and (ms.opened_at,ms.id)<(current_open,current_id);
  carried:=anchor_amount::numeric+net;
  if carried not between -9223372036854775808::numeric and 9223372036854775807::numeric then
    raise exception 'cash_amount_out_of_range' using errcode='22003';
  end if;
  basis_cents:=carried::bigint;
  if anchor_count.id is not null and preceding_session=anchor_session then basis_source:='prior_count';
  elsif anchor_count.id is not null or anchor_session is distinct from current_id then basis_source:='carried_uncounted';
  else basis_source:='opening_float'; end if;
  return next;
end;
$function$;

-- Only the Worker can see the current/last close result, and only when it is
-- the latest session. Historical closed-session financial detail is Owner-only.
create or replace function public.get_session_close_result(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); member_role public.shop_role; c public.shop_session_closes;
  cash public.cash_counts; ex public.shop_session_close_exceptions; items jsonb; s public.shop_sessions;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into member_role from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.* into s from public.shop_sessions x where x.shop_id=p_shop_id and x.id=p_session_id;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  if member_role='worker' and exists(select 1 from public.shop_sessions newer where newer.shop_id=p_shop_id
      and (newer.opened_at,newer.id)>(s.opened_at,s.id)) then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.* into c from public.shop_session_closes x where x.shop_id=p_shop_id and x.session_id=p_session_id;
  if not found then return jsonb_build_object('state',s.state,'closeResult',null); end if;
  select x.* into cash from public.cash_counts x where x.shop_id=p_shop_id and x.id=c.cash_count_id;
  if member_role='worker' and cash.id is not null and cash.actor_user_id<>actor then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.* into ex from public.shop_session_close_exceptions x where x.shop_id=p_shop_id and x.close_id=c.close_id;
  select coalesce(jsonb_agg(i.item_code order by i.item_code),'[]'::jsonb) into items from public.shop_session_close_exception_items i where i.shop_id=p_shop_id and i.close_id=c.close_id;
  return jsonb_build_object('state','closed','closeId',c.close_id,'sessionId',p_session_id,'closingAttemptSeq',c.closing_attempt_seq,
    'mode',c.mode,'cashStatus',c.cash_status,'stockStatus',c.stock_status,'cashCountId',c.cash_count_id,'stockCountId',c.stock_count_id,
    'expectedCents',case when cash.expected_cents is null then null else cash.expected_cents::text end,
    'countedCents',case when cash.id is null then null else cash.counted_cents::text end,
    'varianceCents',case when cash.variance_cents is null then null else cash.variance_cents::text end,
    'retainedTargetCents',case when cash.petty_cash_target_cents is null then null else cash.petty_cash_target_cents::text end,
    'retainedCents',case when cash.retained_expected_cents is null then null else cash.retained_expected_cents::text end,
    'expectedDepositCents',case when cash.expected_deposit_cents is null then null else cash.expected_deposit_cents::text end,
    'basisClass',case when cash.id is null then 'not_verified' when cash.basis_source='carried_uncounted' then 'not_verified' when cash.basis_source='none' then 'none' else 'counted' end,
    'exception',case when ex.close_id is null then null else jsonb_build_object('reasonCode',ex.reason_code,'note',case when member_role='owner' then ex.note else null end,'missingItems',items) end,
    'closedBy',(select h.changed_by from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=p_session_id and h.seq=c.closed_history_seq),
    'closedAt',(select h.changed_at from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=p_session_id and h.seq=c.closed_history_seq));
end;
$function$;

create or replace function public.get_cash_count_result(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); member public.shop_memberships; s public.shop_sessions; attempt integer; c public.cash_counts; vis jsonb;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.* into member from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.* into s from public.shop_sessions x where x.shop_id=p_shop_id and x.id=p_session_id;
  if not found then return jsonb_build_object('visibility','blind'); end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=p_session_id and h.to_state='closing' order by h.seq desc limit 1;
  if attempt is null or private.closing_attempt_status(p_shop_id,p_session_id,attempt)='aborted' then return jsonb_build_object('visibility','blind'); end if;
  select x.* into c from public.cash_counts x where x.shop_id=p_shop_id and x.shop_session_id=p_session_id and x.closing_attempt_seq=attempt
    and (x.count_regime=2 or private.attempt_regime_grandfathered(p_shop_id,p_session_id,attempt)) order by x.recorded_at desc limit 1;
  if not found then return jsonb_build_object('visibility','blind'); end if;
  vis:=private.cash_visibility_state(p_shop_id,p_session_id);
  if member.role='worker' and (c.actor_user_id<>actor or
      (s.state='closing' and (vis->>'state'<>'CASH_REVEALED_POST_COUNT' or (vis->>'closingAttemptSeq')::integer<>attempt)) or
      (s.state='closed' and exists(select 1 from public.shop_sessions newer where newer.shop_id=p_shop_id and (newer.opened_at,newer.id)>(s.opened_at,s.id)))) then
    return jsonb_build_object('visibility','blind');
  end if;
  if s.state='closing' and (vis->>'state'<>'CASH_REVEALED_POST_COUNT' or (vis->>'closingAttemptSeq')::integer<>attempt) then return jsonb_build_object('visibility','blind'); end if;
  return jsonb_build_object('visibility','revealed_post_count','sessionId',p_session_id,'closingAttemptSeq',attempt,
    'countId',c.id,'expectedCents',c.expected_cents::text,'countedCents',c.counted_cents::text,'varianceCents',c.variance_cents::text,
    'retainedTargetCents',c.petty_cash_target_cents::text,'retainedCents',c.retained_expected_cents::text,
    'expectedDepositCents',c.expected_deposit_cents::text,'basisClass',case when c.basis_source='carried_uncounted' then 'not_verified' when c.basis_source='none' then 'none' else 'counted' end,
    'knownUnresolvedCashOpCount',c.known_unresolved_cash_op_count,'localUnresolvedPhysicalCount',c.local_unresolved_physical_count,
    'closeStatus',case when s.state='closed' then 'closed' else 'closing' end);
end;
$function$;

-- Gate every v2 close mutation and its Owner missing-prerequisite surface.
alter function public.close_shop_session_v2(uuid,integer,uuid,jsonb) set schema private;
alter function private.close_shop_session_v2(uuid,integer,uuid,jsonb) rename to close_shop_session_v2_unchecked;
alter function public.close_shop_session_with_exception(uuid,integer,uuid,text,text,text[]) set schema private;
alter function private.close_shop_session_with_exception(uuid,integer,uuid,text,text,text[]) rename to close_shop_session_with_exception_unchecked;
revoke all on function private.close_shop_session_v2_unchecked(uuid,integer,uuid,jsonb),private.close_shop_session_with_exception_unchecked(uuid,integer,uuid,text,text,text[]) from public,anon,authenticated,service_role;

create function private.require_closing_regime_active(target_session uuid,target_attempt integer,owner_only boolean default false)
returns uuid language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); shop uuid; role public.shop_role; current_attempt integer;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select s.shop_id into shop from public.shop_sessions s where s.id=target_session;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  select m.role into role from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null;
  if not found or (owner_only and role<>'owner'::public.shop_role) or (not owner_only and role not in ('owner'::public.shop_role,'worker'::public.shop_role)) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if not exists(select 1 from public.closing_regime_activations a where a.shop_id=shop) then
    raise exception 'closing_regime_not_active' using errcode='P0001';
  end if;
  select h.seq into current_attempt from public.shop_session_state_history h where h.shop_id=shop and h.session_id=target_session and h.to_state='closing' order by h.seq desc limit 1;
  if current_attempt is distinct from target_attempt then raise exception 'attempt_stale' using errcode='P0001'; end if;
  return shop;
end;
$function$;

create function public.close_shop_session_v2(p_session_id uuid,p_closing_attempt_seq integer,p_close_id uuid,p_blind_contract jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare shop uuid; derived record;
begin
  shop:=private.require_closing_regime_active(p_session_id,p_closing_attempt_seq,false);
  select * into derived from private.close_derived_prerequisites(shop,p_session_id,p_closing_attempt_seq);
  if derived.cash_status='satisfied' and derived.stock_status<>'missing' then
    if p_blind_contract is null or jsonb_typeof(p_blind_contract)<>'object'
      or p_blind_contract->>'countId' is distinct from derived.cash_count_id::text then
      raise exception 'blind_contract_invalid' using errcode='P0001';
    end if;
  end if;
  return private.close_shop_session_v2_unchecked(p_session_id,p_closing_attempt_seq,p_close_id,p_blind_contract);
end;
$function$;

create function public.close_shop_session_with_exception(p_session_id uuid,p_closing_attempt_seq integer,p_close_id uuid,p_reason_code text,p_note text,p_acknowledged_items text[])
returns jsonb language plpgsql security definer set search_path = '' as $function$
begin
  perform private.require_closing_regime_active(p_session_id,p_closing_attempt_seq,true);
  return private.close_shop_session_with_exception_unchecked(p_session_id,p_closing_attempt_seq,p_close_id,p_reason_code,p_note,p_acknowledged_items);
end;
$function$;

create or replace function public.get_session_close_prerequisites(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); attempt integer; derived record; missing text[];
begin
  if actor is null or not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if not exists(select 1 from public.closing_regime_activations a where a.shop_id=p_shop_id) then
    raise exception 'closing_regime_not_active' using errcode='P0001';
  end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=p_session_id and h.to_state='closing' order by h.seq desc limit 1;
  if attempt is null then return jsonb_build_object('state','not_closing','missingItems','[]'::jsonb); end if;
  select * into derived from private.close_derived_prerequisites(p_shop_id,p_session_id,attempt);
  select coalesce(array_agg(item order by item),'{}'::text[]) into missing from (
    select 'cash_count_missing'::text item where derived.cash_status='missing'
    union all select 'stock_count_missing'::text where derived.stock_status='missing'
  ) x;
  return jsonb_build_object('state','closing','closingAttemptSeq',attempt,'cashStatus',derived.cash_status,'stockStatus',derived.stock_status,'missingItems',to_jsonb(missing));
end;
$function$;

-- Trigger proof compares relation, enabled state, timing, operation set,
-- row/statement mode, function identity, and deferred-constraint properties.
alter function private.assert_closing_regime_capabilities() rename to assert_closing_regime_capabilities_name_only;
create function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path = '' as $function$
declare spec record; matches boolean;
begin
  perform private.assert_closing_regime_capabilities_name_only();
  for spec in select * from (values
    ('public.cash_movements'::regclass,'cash_movements_zz_custody_open','private.assert_custody_open()'::regprocedure,7,false),
    ('public.expenses'::regclass,'expenses_zz_custody_open','private.assert_custody_open()'::regprocedure,7,false),
    ('public.bank_deposits'::regclass,'deposits_zz_custody_open','private.assert_custody_open()'::regprocedure,7,false),
    ('public.cash_counts'::regclass,'cash_counts_guard','private.guard_cash_fact_insert()'::regprocedure,31,false),
    ('public.cash_counts'::regclass,'cash_counts_no_truncate','private.reject_cash_truncate()'::regprocedure,34,false),
    ('public.stock_count_lines'::regclass,'stock_count_lines_immutable','private.guard_stock_count_evidence()'::regprocedure,31,false),
    ('public.shop_session_state_history'::regclass,'shop_session_history_guard','private.guard_shop_session_history()'::regprocedure,31,false),
    ('public.stock_count_regime_activations'::regclass,'stock_activation_choke','private.reject_closing_regime_activation_write()'::regprocedure,7,false),
    ('public.closing_regime_activations'::regclass,'closing_activation_choke','private.reject_closing_regime_activation_write()'::regprocedure,7,false),
    ('public.shop_session_closes'::regclass,'close_integrity_from_close','private.check_close_integrity_trigger()'::regprocedure,29,true),
    ('public.shop_session_close_exceptions'::regclass,'close_integrity_from_exception','private.check_close_integrity_trigger()'::regprocedure,29,true),
    ('public.shop_session_close_exception_items'::regclass,'close_integrity_from_item','private.check_close_integrity_trigger()'::regprocedure,29,true),
    ('public.cash_counts'::regclass,'close_integrity_from_cash_count','private.check_close_integrity_trigger()'::regprocedure,29,true),
    ('public.stock_counts'::regclass,'close_integrity_from_stock_count','private.check_close_integrity_trigger()'::regprocedure,29,true)
  ) as v(relid,name,funcid,expected_type,is_constraint) loop
    select exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid=spec.relid and t.tgname=spec.name
      and t.tgenabled in ('O','A') and t.tgfoid=spec.funcid and t.tgtype=spec.expected_type
      and (t.tgconstraint<>0)=spec.is_constraint
      and (not spec.is_constraint or (t.tgdeferrable and t.tginitdeferred))) into matches;
    if not matches then raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='trigger_shape_invalid:'||spec.relid::text||'.'||spec.name; end if;
  end loop;
end;
$function$;

-- Remove a dead variable from the custody trigger without changing behavior.
create or replace function private.assert_custody_open()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare session_row public.shop_sessions;
begin
  if tg_op<>'INSERT' then raise exception 'cash custody facts are immutable' using errcode='42501'; end if;
  if tg_table_name='expenses' then
    if new.payment_source<>'till_cash' then return new; end if;
  end if;
  select s.* into session_row from public.shop_sessions s where s.shop_id=new.shop_id and s.id=new.shop_session_id for update;
  if not found then raise exception 'session_not_active' using errcode='P0001'; end if;
  if not exists(select 1 from public.closing_regime_activations a where a.shop_id=new.shop_id) then return new; end if;
  if session_row.state<>'active' then raise exception 'session_not_active' using errcode='P0001'; end if;
  return new;
end;
$function$;

-- These private implementations run only under their SECURITY DEFINER caller;
-- keeping them INVOKER avoids adding new ambient privileged entry points.
alter function private.cash_session_basis_legacy(uuid,uuid) security invoker;
alter function private.close_shop_session_v2_unchecked(uuid,integer,uuid,jsonb) security invoker;
alter function private.close_shop_session_with_exception_unchecked(uuid,integer,uuid,text,text,text[]) security invoker;
alter function private.require_closing_regime_active(uuid,integer,boolean) security invoker;
alter function private.assert_closing_regime_capabilities_name_only() security invoker;

create or replace function private.check_close_integrity_trigger()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare target_shop uuid; target_session uuid; target_attempt integer;
begin
  if tg_table_name='shop_session_closes' then
    target_shop:=coalesce(new.shop_id,old.shop_id); target_session:=coalesce(new.session_id,old.session_id); target_attempt:=coalesce(new.closing_attempt_seq,old.closing_attempt_seq);
  elsif tg_table_name='cash_counts' then
    target_shop:=coalesce(new.shop_id,old.shop_id); target_session:=coalesce(new.shop_session_id,old.shop_session_id); target_attempt:=coalesce(new.closing_attempt_seq,old.closing_attempt_seq);
  elsif tg_table_name='stock_counts' then
    target_shop:=coalesce(new.shop_id,old.shop_id); target_session:=coalesce(new.shop_session_id,old.shop_session_id); target_attempt:=coalesce(new.closing_attempt_seq,old.closing_attempt_seq);
  elsif tg_table_name in ('shop_session_close_exceptions','shop_session_close_exception_items') then
    select c.shop_id,c.session_id,c.closing_attempt_seq into target_shop,target_session,target_attempt
      from public.shop_session_closes c where c.shop_id=coalesce(new.shop_id,old.shop_id) and c.close_id=coalesce(new.close_id,old.close_id);
  else
    raise exception 'close_integrity_relation_unsupported' using errcode='23514';
  end if;
  if target_shop is not null then perform private.assert_close_integrity(target_shop,target_session,target_attempt); end if;
  return null;
end;
$function$;

revoke all on function private.cash_session_basis_legacy(uuid,uuid),private.close_shop_session_v2_unchecked(uuid,integer,uuid,jsonb),
  private.close_shop_session_with_exception_unchecked(uuid,integer,uuid,text,text,text[]),private.require_closing_regime_active(uuid,integer,boolean),
  private.assert_closing_regime_capabilities_name_only() from public,anon,authenticated,service_role;
revoke all on function public.close_shop_session_v2(uuid,integer,uuid,jsonb),public.close_shop_session_with_exception(uuid,integer,uuid,text,text,text[]),
  public.get_session_close_result(uuid,uuid),public.get_cash_count_result(uuid,uuid),public.get_session_close_prerequisites(uuid,uuid) from public,anon;
grant execute on function public.close_shop_session_v2(uuid,integer,uuid,jsonb),public.close_shop_session_with_exception(uuid,integer,uuid,text,text,text[]),
  public.get_session_close_result(uuid,uuid),public.get_cash_count_result(uuid,uuid),public.get_session_close_prerequisites(uuid,uuid) to authenticated;
grant execute on function private.assert_closing_regime_capabilities() to service_role;

commit;
