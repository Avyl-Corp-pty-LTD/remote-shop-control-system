begin;

-- STOP 3 / M-C. One server authority decides whether a Worker may read any
-- Expected-derived cash value. Readers fail closed by returning zero rows.
create function private.cash_visibility_state(target_shop uuid,target_session uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid := (select auth.uid()); member_role public.shop_role; s public.shop_sessions;
  attempt integer; generation bigint; context_id uuid; cash_count_id uuid; regime boolean;
begin
  if auth.role()='service_role' then
    return jsonb_build_object('state','CASH_VISIBLE_ACTIVE','leaseSeconds',30);
  end if;
  select m.role into member_role from public.shop_memberships m
    where m.shop_id=target_shop and m.user_id=actor and m.revoked_at is null;
  if not found then return jsonb_build_object('state','CASH_HIDDEN_UNCONFIRMED','leaseSeconds',30); end if;
  select x.* into s from public.shop_sessions x where x.shop_id=target_shop and x.id=target_session;
  if not found then return jsonb_build_object('state','CASH_HIDDEN_UNCONFIRMED','leaseSeconds',30); end if;
  regime:=exists(select 1 from public.closing_regime_activations a where a.shop_id=target_shop);
  if not regime then return jsonb_build_object('state','CASH_LEGACY','leaseSeconds',30); end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=target_shop
    and h.session_id=target_session and h.to_state='closing' order by h.seq desc limit 1;
  if attempt is null or private.attempt_regime_grandfathered(target_shop,target_session,attempt) then
    return jsonb_build_object('state','CASH_LEGACY','closingAttemptSeq',attempt,'leaseSeconds',30);
  end if;
  select c.visibility_generation,c.blind_context_id,c.id into generation,context_id,cash_count_id
    from public.cash_counts c where c.shop_id=target_shop and c.shop_session_id=target_session
      and c.closing_attempt_seq=attempt and c.count_regime=2;
  if s.state='closing' and cash_count_id is null then
    return jsonb_build_object('state','CASH_BLIND_CLOSING_PRECOUNT','closingAttemptSeq',attempt,'leaseSeconds',30);
  end if;
  if s.state='closing' and cash_count_id is not null then
    return jsonb_build_object('state','CASH_REVEALED_POST_COUNT','closingAttemptSeq',attempt,
      'visibilityGeneration',generation,'contextId',context_id,'countId',cash_count_id,'leaseSeconds',30);
  end if;
  if s.state='closed' then
    return jsonb_build_object('state','CASH_CLOSED_RESULT','closingAttemptSeq',attempt,'countId',cash_count_id,'leaseSeconds',30);
  end if;
  return jsonb_build_object('state','CASH_VISIBLE_ACTIVE','closingAttemptSeq',attempt,'leaseSeconds',30);
end;
$function$;

create function private.cash_reader_visible(target_shop uuid,target_session uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $function$
declare member_role public.shop_role; visibility jsonb;
begin
  if auth.role()='service_role' then return true; end if;
  select m.role into member_role from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null;
  if not found then return false; end if;
  if member_role='owner'::public.shop_role then return true; end if;
  visibility:=private.cash_visibility_state(target_shop,target_session);
  return visibility->>'state' not in ('CASH_BLIND_CLOSING_PRECOUNT','CASH_CLOSED_RESULT','CASH_HIDDEN_UNCONFIRMED');
end;
$function$;

create or replace function private.read_cash_movement_view() returns setof private._cash_movement_view
language sql stable security definer set search_path = '' as $function$
 select v from private._cash_movement_view v where
  (auth.role()='service_role' or exists(select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid())))
  and private.cash_reader_visible(v.shop_id,v.shop_session_id)
$function$;
create or replace function private.read_cash_count_view() returns setof private._cash_count_view
language sql stable security definer set search_path = '' as $function$
 select v from private._cash_count_view v where
  (auth.role()='service_role' or exists(select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid())))
  and private.cash_reader_visible(v.shop_id,v.shop_session_id)
$function$;
create or replace function private.read_expense_view() returns setof private._expense_view
language sql stable security definer set search_path = '' as $function$
 select v from private._expense_view v where
  (auth.role()='service_role' or exists(select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and m.role='owner'::public.shop_role))
  and private.cash_reader_visible(v.shop_id,v.shop_session_id)
$function$;
create or replace function private.read_bank_deposit_view() returns setof private._bank_deposit_view
language sql stable security definer set search_path = '' as $function$
 select v from private._bank_deposit_view v where
  (auth.role()='service_role' or exists(select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid())))
  and private.cash_reader_visible(v.shop_id,v.shop_session_id)
$function$;
create or replace function private.read_sale_tender_view() returns setof private._sale_tender_view
language sql stable security definer set search_path = '' as $function$
 select v from private._sale_tender_view v where
  (auth.role()='service_role' or exists(select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid())))
  and private.cash_reader_visible(v.shop_id,v.shop_session_id)
$function$;
create or replace function private.read_sale_payment_view() returns setof private._sale_payment_view
language sql stable security definer set search_path = '' as $function$
 select v from private._sale_payment_view v where
  (auth.role()='service_role' or exists(select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid())))
  and private.cash_reader_visible(v.shop_id,v.shop_session_id)
$function$;
create or replace function private.read_cash_opening_float_view() returns setof private._cash_opening_float_view
language sql stable security definer set search_path = '' as $function$
 select v from private._cash_opening_float_view v where
  (auth.role()='service_role' or exists(select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null))
  and private.cash_reader_visible(v.shop_id,v.shop_session_id)
$function$;
create or replace function private.read_cash_position_view(target_shop uuid) returns setof private._cash_position_view
language plpgsql stable security definer set search_path = '' as $function$
begin
 if auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null) then return; end if;
 return query
 with selected_sessions as materialized (select ss.* from public.shop_sessions ss where ss.shop_id=target_shop)
 select s.shop_id,s.id,s.state,b.basis_cents::text,
   case when b.basis_source='none' and not exists(select 1 from public.closing_regime_activations a where a.shop_id=s.shop_id) then 'no_basis' else b.basis_source end,
   m.movement_net_cents::text,
   case when b.basis_cents is null then null else private.cash_to_bigint(b.basis_cents::numeric+m.movement_net_cents)::text end,
   case when b.basis_cents is null then false else b.basis_cents::numeric+m.movement_net_cents<0 end,
   p.petty_cash_target_cents::text,
   case when b.basis_cents is null or p.petty_cash_target_cents is null then null else greatest(private.cash_to_bigint(b.basis_cents::numeric+m.movement_net_cents)::numeric-p.petty_cash_target_cents::numeric,0)::text end,
   exists(select 1 from public.cash_opening_floats f where f.shop_id=s.shop_id),m.ledger_watermark,
   coalesce(extract(dow from s.business_date)::smallint=any(p.banking_weekdays),false)
 from selected_sessions s
 cross join lateral private.cash_session_basis(s.shop_id,s.id) b
 cross join lateral (select coalesce(sum(cm.delta_cents::numeric),0) movement_net_cents,coalesce(max(cm.ledger_seq),0)::bigint ledger_watermark
   from public.cash_movements cm where cm.shop_id=s.shop_id and cm.shop_session_id=s.id) m
 left join lateral (select cp.petty_cash_target_cents,cp.banking_weekdays from public.cash_policies cp where cp.shop_id=s.shop_id order by cp.version_number desc limit 1) p on true
 where s.shop_id=target_shop and private.cash_reader_visible(s.shop_id,s.id);
end;
$function$;
create or replace function private.read_cash_session_reconciliation_view(target_shop uuid) returns setof private._cash_session_reconciliation_view
language plpgsql stable security definer set search_path = '' as $function$
begin
 if auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null) then return; end if;
 return query select (v).* from private._cash_session_reconciliation_view v where v.shop_id=target_shop and private.cash_reader_visible(v.shop_id,v.shop_session_id);
end;
$function$;

-- All physical cash inserts serialize with the session row and fail closed in
-- an activated, non-grandfathered CLOSING/CLOSED session.
create function private.assert_custody_open()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare session_row public.shop_sessions; attempt integer;
begin
  if tg_op<>'INSERT' then raise exception 'cash custody facts are immutable' using errcode='42501'; end if;
  if tg_table_name='expenses' then
    if new.payment_source<>'till_cash' then return new; end if;
  end if;
  select s.* into session_row from public.shop_sessions s where s.shop_id=new.shop_id and s.id=new.shop_session_id for update;
  if not found then raise exception 'session_not_active' using errcode='P0001'; end if;
  if not exists(select 1 from public.closing_regime_activations a where a.shop_id=new.shop_id) then return new; end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=new.shop_id and h.session_id=new.shop_session_id and h.to_state='closing' order by h.seq desc limit 1;
  if session_row.state<>'active' then
    raise exception 'session_not_active' using errcode='P0001';
  end if;
  return new;
end;
$function$;
create trigger cash_movements_zz_custody_open before insert on public.cash_movements
  for each row execute function private.assert_custody_open();
create trigger expenses_zz_custody_open before insert on public.expenses
  for each row execute function private.assert_custody_open();
create trigger deposits_zz_custody_open before insert on public.bank_deposits
  for each row execute function private.assert_custody_open();

grant execute on function private.cash_visibility_state(uuid,uuid),private.cash_reader_visible(uuid,uuid) to authenticated,service_role;
revoke all on function private.cash_visibility_state(uuid,uuid),private.cash_reader_visible(uuid,uuid),
  private.assert_custody_open() from public,anon;
revoke all on function private.assert_custody_open() from authenticated,service_role;

commit;
