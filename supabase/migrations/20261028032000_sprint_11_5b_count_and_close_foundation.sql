begin;

-- STOP 2 / M-B: additive evidence and close-result foundation. All new fields
-- preserve Sprint 8 rows as count_regime=1 history.
alter table public.closing_attempt_contexts
  add constraint closing_attempt_context_identity_unique
  unique (shop_id, session_id, closing_attempt_seq, context_id);

alter table public.cash_counts
  add column count_regime smallint not null default 1,
  add column blind_context_id uuid,
  add column visibility_generation bigint,
  add column actor_role public.shop_role,
  add column membership_id uuid,
  add column policy_id uuid,
  add column petty_cash_target_cents bigint,
  add column retained_expected_cents bigint,
  add column expected_deposit_cents bigint,
  add column known_unresolved_cash_op_count integer not null default 0,
  add column local_unresolved_physical_count integer,
  add column device_attested_queued_count integer,
  add column device_attested_leased_count integer,
  add column device_attested_awaiting_dependencies_count integer,
  add column device_attested_needs_attention_count integer,
  add column device_attested_rejected_count integer,
  add column device_attested_local_recovery_count integer;

alter table public.cash_counts add constraint cash_counts_device_attestation_ck check (
  count_regime = 1 OR (
    device_attested_queued_count IS NOT NULL
    AND device_attested_leased_count IS NOT NULL
    AND device_attested_awaiting_dependencies_count IS NOT NULL
    AND device_attested_needs_attention_count IS NOT NULL
    AND device_attested_rejected_count IS NOT NULL
    AND device_attested_local_recovery_count IS NOT NULL
    AND local_unresolved_physical_count IS NOT NULL
    AND device_attested_queued_count between 0 and 10000
    AND device_attested_leased_count between 0 and 10000
    AND device_attested_awaiting_dependencies_count between 0 and 10000
    AND device_attested_needs_attention_count between 0 and 10000
    AND device_attested_rejected_count between 0 and 10000
    AND device_attested_local_recovery_count between 0 and 10000
    AND local_unresolved_physical_count = device_attested_needs_attention_count
      + device_attested_rejected_count + device_attested_local_recovery_count
  )
);

alter table public.cash_counts alter column basis_cents drop not null;
alter table public.cash_counts alter column expected_cents drop not null;
alter table public.cash_counts alter column variance_cents drop not null;
alter table public.cash_counts drop constraint cash_counts_basis_source_check;
alter table public.cash_counts drop constraint cash_counts_check;
alter table public.cash_counts drop constraint cash_counts_check1;
alter table public.cash_counts add constraint cash_counts_ck1 check (closing_state = 'closing');
alter table public.cash_counts add constraint cash_counts_ck2 check (counted_cents >= 0);
alter table public.cash_counts add constraint cash_counts_ck3 check (count_regime IN (1, 2));
alter table public.cash_counts add constraint cash_counts_ck4 check (
  count_regime = 1 OR (
    blind_context_id IS NOT NULL AND visibility_generation IS NOT NULL
    AND supersedes_count_id IS NULL AND actor_role IS NOT DISTINCT FROM 'worker'::public.shop_role
  )
);
alter table public.cash_counts add constraint cash_counts_ck5 check (
  basis_source IN ('opening_float','prior_count','carried_uncounted','none')
  AND ((basis_source = 'none') = (basis_cents IS NULL AND expected_cents IS NULL AND variance_cents IS NULL))
);
alter table public.cash_counts add constraint cash_counts_ck6 check (
  variance_cents IS NOT DISTINCT FROM (counted_cents::numeric - expected_cents::numeric)
  AND expected_cents IS NOT DISTINCT FROM (basis_cents::numeric + movement_net_cents::numeric)
);
alter table public.cash_counts add constraint cash_counts_ck7 check (
  num_nonnulls(policy_id, petty_cash_target_cents, retained_expected_cents, expected_deposit_cents) = 0
  OR (
    num_nonnulls(policy_id, petty_cash_target_cents, retained_expected_cents, expected_deposit_cents) = 4
    AND retained_expected_cents::numeric + expected_deposit_cents::numeric = counted_cents::numeric
  )
);
alter table public.cash_counts add constraint cash_counts_context_fk
  foreign key (shop_id, shop_session_id, closing_attempt_seq, blind_context_id)
  references public.closing_attempt_contexts(shop_id, session_id, closing_attempt_seq, context_id) on delete restrict;
alter table public.cash_counts add constraint cash_counts_membership_fk
  foreign key (shop_id, membership_id) references public.shop_memberships(shop_id,id) on delete restrict;
alter table public.cash_counts add constraint cash_counts_policy_fk
  foreign key (shop_id, policy_id) references public.cash_policies(shop_id,id) on delete restrict;
alter table public.cash_counts add constraint cash_counts_attempt_parent_unique
  unique (shop_id,id,shop_session_id,closing_attempt_seq);

alter table public.stock_counts add constraint stock_counts_ck8 check (closing_to_state = 'closing');
alter table public.stock_counts add constraint stock_counts_ck9 check (closing_attempt_seq > 0);
alter table public.stock_counts add constraint stock_counts_ck10 check (validity IN ('valid','invalidated'));

create table public.shop_session_closes (
  shop_id uuid not null,
  close_id uuid not null,
  session_id uuid not null,
  closing_attempt_seq integer not null,
  closing_to_state public.shop_session_state not null default 'closing',
  closed_history_seq integer not null,
  closed_to_state public.shop_session_state not null default 'closed',
  mode text not null,
  cash_status text not null,
  stock_status text not null,
  cash_count_id uuid,
  stock_count_id uuid,
  request_hash bytea not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (shop_id,close_id),
  unique (shop_id,session_id),
  unique (shop_id,session_id,closing_attempt_seq),
  unique (shop_id,close_id,session_id,closing_attempt_seq),
  constraint shop_session_closes_ck11 check (closing_to_state = 'closing'),
  constraint shop_session_closes_ck12 check (closed_to_state = 'closed'),
  constraint shop_session_closes_ck13a check (mode IN ('normal','exception')),
  constraint shop_session_closes_ck13b check (cash_status IN ('satisfied','missing_excepted')),
  constraint shop_session_closes_ck13c check (stock_status IN ('satisfied','grandfathered_exempt','missing_excepted')),
  constraint shop_session_closes_ck14 check (mode <> 'normal' OR (cash_status = 'satisfied' AND stock_status IN ('satisfied','grandfathered_exempt'))),
  constraint shop_session_closes_ck15 check (mode <> 'exception' OR (cash_status = 'missing_excepted' OR stock_status = 'missing_excepted')),
  constraint shop_session_closes_ck16_cash check ((cash_status = 'satisfied') = (cash_count_id IS NOT NULL)),
  constraint shop_session_closes_ck16_stock check ((stock_status = 'satisfied') = (stock_count_id IS NOT NULL)),
  constraint shop_session_closes_ck17 check (closing_attempt_seq > 0 AND closed_history_seq > closing_attempt_seq),
  foreign key (session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict,
  foreign key (session_id,shop_id,closing_attempt_seq,closing_to_state)
    references public.shop_session_state_history(session_id,shop_id,seq,to_state) on delete restrict,
  foreign key (session_id,shop_id,closed_history_seq,closed_to_state)
    references public.shop_session_state_history(session_id,shop_id,seq,to_state) on delete restrict,
  foreign key (shop_id,cash_count_id,session_id,closing_attempt_seq)
    references public.cash_counts(shop_id,id,shop_session_id,closing_attempt_seq) on delete restrict,
  foreign key (shop_id,stock_count_id,session_id,closing_attempt_seq)
    references public.stock_counts(shop_id,id,shop_session_id,closing_attempt_seq) on delete restrict
);

create table public.shop_session_close_exceptions (
  shop_id uuid not null,
  close_id uuid not null,
  reason_code text not null,
  note text,
  authorized_by uuid not null references auth.users(id) on delete restrict,
  authorizing_role public.shop_role not null default 'owner',
  authorized_at timestamptz not null default clock_timestamp(),
  primary key (shop_id,close_id),
  constraint shop_session_close_exceptions_ck18 check (reason_code IN (
    'worker_unavailable','physical_count_unavailable','device_or_system_failure',
    'unresolved_operation_recovery','operational_emergency'
  )),
  constraint shop_session_close_exceptions_ck19 check (
    (note IS NULL OR (length(note) BETWEEN 1 AND 200 AND note !~ '[[:cntrl:]]' AND note !~ '[0-9]{13,}'))
    AND authorizing_role = 'owner'
  ),
  foreign key (shop_id,close_id) references public.shop_session_closes(shop_id,close_id) on delete restrict
);

create table public.shop_session_close_exception_items (
  shop_id uuid not null,
  close_id uuid not null,
  item_code text not null,
  primary key (shop_id,close_id,item_code),
  constraint shop_session_close_exception_items_ck20 check (item_code IN ('cash_count_missing','stock_count_missing')),
  foreign key (shop_id,close_id) references public.shop_session_close_exceptions(shop_id,close_id) on delete restrict
);

alter table public.closing_regime_activation_gate add constraint closing_regime_activation_gate_ck21 check (id = true);
alter table public.closing_regime_activations add constraint closing_regime_activations_ck22
  check (boundary_closing_attempt_seq IS NULL OR boundary_session_id IS NOT NULL);

create function private.attempt_stock_exempt(target_shop uuid,target_session uuid,target_attempt integer)
returns boolean language sql stable security definer set search_path = '' as $function$
  select exists (
    select 1 from public.stock_count_regime_activations a
    join public.shop_session_state_history h on h.session_id=a.boundary_session_id
      and h.shop_id=a.shop_id and h.seq=a.boundary_history_seq
    where a.shop_id=target_shop and a.boundary_session_id=target_session
      and h.to_state='closing' and h.seq=target_attempt
  )
$function$;

create function private.attempt_regime_grandfathered(target_shop uuid,target_session uuid,target_attempt integer)
returns boolean language sql stable security definer set search_path = '' as $function$
  select exists (select 1 from public.closing_regime_activations a
    where a.shop_id=target_shop and a.boundary_session_id=target_session
      and a.boundary_closing_attempt_seq=target_attempt)
$function$;

create function private.closing_attempt_status(target_shop uuid,target_session uuid,target_attempt integer)
returns text language sql stable security definer set search_path = '' as $function$
  select case
    when not exists(select 1 from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session) then 'unknown'
    when exists(select 1 from public.shop_session_state_history h where h.shop_id=target_shop and h.session_id=target_session and h.to_state='active' and h.seq>target_attempt) then 'aborted'
    when exists(select 1 from public.shop_session_state_history h where h.shop_id=target_shop and h.session_id=target_session and h.to_state='closed') then 'closed'
    when exists(select 1 from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session and s.state='closing')
      and (select max(h.seq) from public.shop_session_state_history h where h.shop_id=target_shop and h.session_id=target_session and h.to_state='closing')=target_attempt then 'open'
    else 'aborted' end
$function$;

create function private.close_derived_prerequisites(target_shop uuid,target_session uuid,target_attempt integer)
returns table(cash_status text,cash_count_id uuid,stock_status text,stock_count_id uuid)
language plpgsql stable security definer set search_path = '' as $function$
declare regime boolean; cash_row public.cash_counts; stock_row public.stock_counts;
begin
  regime:=exists(select 1 from public.closing_regime_activations a where a.shop_id=target_shop);
  select c.* into cash_row from public.cash_counts c
   where c.shop_id=target_shop and c.shop_session_id=target_session and c.closing_attempt_seq=target_attempt
     and private.closing_attempt_status(target_shop,target_session,target_attempt) in ('open','closed')
     and (c.count_regime=2 or private.attempt_regime_grandfathered(target_shop,target_session,target_attempt))
     and (c.count_regime=2 or not exists(select 1 from public.cash_counts newer where newer.shop_id=c.shop_id and newer.supersedes_count_id=c.id))
   order by case when c.count_regime=2 then 0 else 1 end, c.recorded_at desc limit 1;
  select c.* into stock_row from public.stock_counts c where c.shop_id=target_shop and c.shop_session_id=target_session
    and c.closing_attempt_seq=target_attempt and c.validity='valid';
  cash_status:=case when cash_row.id is not null then 'satisfied' else 'missing' end;
  cash_count_id:=cash_row.id;
  if stock_row.id is not null then stock_status:='satisfied'; stock_count_id:=stock_row.id;
  elsif private.attempt_stock_exempt(target_shop,target_session,target_attempt) then stock_status:='grandfathered_exempt'; stock_count_id:=null;
  else stock_status:='missing'; stock_count_id:=null; end if;
  return next;
end;
$function$;

create or replace function private.cash_session_basis(target_shop uuid,target_session uuid)
returns table(basis_cents bigint,basis_source text)
language plpgsql stable security definer set search_path = '' as $function$
declare current_open timestamptz; float_open timestamptz; float_session uuid; current_id uuid;
  prior_session uuid; prior_attempt integer; prior_count public.cash_counts; prior_basis bigint; prior_net numeric; carried numeric;
begin
  if not exists(select 1 from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session)
    or (auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null)) then
    return query select null::bigint,'none'::text; return;
  end if;
  select s.opened_at,s.id into current_open,current_id from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session;
  select f.shop_session_id,f.amount_cents into float_session,prior_basis from public.cash_opening_floats f where f.shop_id=target_shop;
  if float_session is not null then
    select s.opened_at into float_open from public.shop_sessions s where s.id=float_session and s.shop_id=target_shop;
    if (current_open,current_id)<=(float_open,float_session) and float_session=current_id then
      basis_cents:=prior_basis; basis_source:='opening_float'; return next; return;
    end if;
    if (current_open,current_id)<(float_open,float_session) then
      basis_cents:=null; basis_source:='none'; return next; return;
    end if;
  end if;
  select s.id into prior_session from public.shop_sessions s where s.shop_id=target_shop
    and (s.opened_at,s.id)<(current_open,current_id) and s.state='closed'
    order by s.opened_at desc,s.id desc limit 1;
  if prior_session is not null then
    select max(h.seq) into prior_attempt from public.shop_session_state_history h where h.shop_id=target_shop and h.session_id=prior_session and h.to_state='closing';
    if prior_attempt is not null then
      select c.* into prior_count from public.cash_counts c where c.shop_id=target_shop and c.shop_session_id=prior_session and c.closing_attempt_seq=prior_attempt
        and (c.count_regime=2 or not exists(select 1 from public.cash_counts newer where newer.shop_id=c.shop_id and newer.supersedes_count_id=c.id))
        and not exists(select 1 from public.shop_session_state_history h where h.shop_id=target_shop and h.session_id=prior_session and h.seq>prior_attempt and h.to_state='active');
    end if;
    if prior_count.id is not null then basis_cents:=prior_count.counted_cents; basis_source:='prior_count'; return next; return; end if;
    if float_session is not null then
      prior_basis:=(select f.amount_cents from public.cash_opening_floats f where f.shop_id=target_shop);
      select coalesce(sum(m.delta_cents::numeric),0) into prior_net from public.cash_movements m join public.shop_sessions ps on ps.id=m.shop_session_id and ps.shop_id=m.shop_id
        where m.shop_id=target_shop and (ps.opened_at,ps.id)>(float_open,float_session) and (ps.opened_at,ps.id)<(current_open,current_id);
      carried:=prior_basis::numeric+prior_net;
      if carried between -9223372036854775808::numeric and 9223372036854775807::numeric then basis_cents:=carried::bigint; basis_source:='carried_uncounted'; return next; return; end if;
      raise exception 'cash_amount_out_of_range' using errcode='22003';
    end if;
  elsif float_session=current_id then
    basis_cents:=prior_basis; basis_source:='opening_float'; return next; return;
  end if;
  basis_cents:=null; basis_source:='none'; return next;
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
  where s.id=target_session_id and not private.attempt_stock_exempt(s.shop_id,s.id,h.seq)
    and not exists(select 1 from public.stock_counts c where c.shop_id=s.shop_id and c.shop_session_id=s.id and c.closing_attempt_seq=h.seq and c.validity='valid')
  union all
  select 'cash_count_required'::text
  from public.shop_sessions s
  join public.closing_regime_activations a on a.shop_id=s.shop_id
  join lateral (select h.seq from public.shop_session_state_history h where h.session_id=s.id and h.shop_id=s.shop_id and h.to_state='closing' order by h.seq desc limit 1) h on true
  where s.id=target_session_id and not exists(select 1 from public.cash_counts c where c.shop_id=s.shop_id and c.shop_session_id=s.id and c.closing_attempt_seq=h.seq and (c.count_regime=2 or private.attempt_regime_grandfathered(s.shop_id,s.id,h.seq)))
$function$;

alter table public.cash_counts enable row level security;
alter table public.shop_session_closes enable row level security;
alter table public.shop_session_close_exceptions enable row level security;
alter table public.shop_session_close_exception_items enable row level security;
revoke all on public.shop_session_closes,public.shop_session_close_exceptions,public.shop_session_close_exception_items from public,anon,authenticated,service_role;

revoke all on function private.attempt_stock_exempt(uuid,uuid,integer),
  private.attempt_regime_grandfathered(uuid,uuid,integer),private.closing_attempt_status(uuid,uuid,integer),
  private.close_derived_prerequisites(uuid,uuid,integer) from public,anon,authenticated,service_role;

commit;
