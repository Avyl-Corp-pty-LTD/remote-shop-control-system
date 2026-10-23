begin;

-- Sprint 13.2A: inert reduction facts.  No production function sets the
-- transaction-local reduction token or writes this table.
alter table public.credit_obligations add constraint credit_obligations_reduction_identity_unique
  unique (shop_id,customer_id,id,sale_id);

create table private.credit_obligation_reductions (
  id uuid not null default gen_random_uuid(),
  shop_id uuid not null,
  customer_id uuid not null,
  obligation_id uuid not null,
  sale_id uuid not null,
  sale_amendment_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  recorded_at timestamptz not null,
  primary key (shop_id,id),
  unique (shop_id,sale_amendment_id,obligation_id),
  foreign key (shop_id,customer_id,obligation_id,sale_id)
    references public.credit_obligations(shop_id,customer_id,id,sale_id) on delete restrict,
  foreign key (shop_id,sale_amendment_id,sale_id)
    references public.sale_amendments(shop_id,id,sale_id) on delete restrict
);
create index credit_obligation_reductions_customer_idx
  on private.credit_obligation_reductions(shop_id,customer_id,obligation_id);
-- The unique key already begins (shop_id,sale_amendment_id).
alter table private.credit_obligation_reductions enable row level security;
alter table private.credit_obligation_reductions force row level security;
revoke all on private.credit_obligation_reductions from public,anon,authenticated,service_role;

create function private.guard_credit_obligation_reduction()
returns trigger language plpgsql volatile security definer set search_path='' as $function$
declare amendment public.sale_amendments;
begin
  if tg_op <> 'INSERT' then
    raise exception 'credit obligation reductions are immutable' using errcode='23514';
  end if;
  perform private.customer_credit_lock(new.shop_id,new.customer_id);
  new.recorded_at := clock_timestamp();
  select * into amendment from public.sale_amendments a
    where a.shop_id=new.shop_id and a.id=new.sale_amendment_id;
  if not found or amendment.sale_id is distinct from new.sale_id
    or amendment.amendment_kind not in ('correction','refund')
    or amendment.event_session_id is null
    or current_setting('avyl.credit_reduction_write',true) is distinct from
      new.shop_id::text||':'||new.sale_amendment_id::text||':'||amendment.operation_id::text
        ||':'||pg_catalog.pg_current_xact_id()::text
    or not exists (
      select 1 from public.credit_obligations o
      where o.shop_id=new.shop_id and o.customer_id=new.customer_id
        and o.id=new.obligation_id and o.sale_id=new.sale_id and o.source='sale'
    ) then
    raise exception 'credit reduction requires trusted amendment provenance' using errcode='42501';
  end if;
  -- Enforce the reduction's own current headroom while the customer lock is
  -- held. Later settlement facts in this transaction remain the deferred
  -- conservation guard's responsibility (including allocation-last writes).
  if exists (
    select 1
    from private.checked_credit_obligation_ledger(new.shop_id,new.customer_id) l
    where l.obligation_id=new.obligation_id
      and new.amount_cents::numeric > l.remaining_cents
  ) then
    raise exception 'credit reduction exceeds available obligation headroom' using errcode='23514';
  end if;
  return new;
end $function$;
create function private.reject_credit_reduction_truncate()
returns trigger language plpgsql security definer set search_path='' as $function$
begin raise exception 'credit obligation reductions are immutable' using errcode='23514'; end $function$;
create trigger credit_obligation_reductions_guard
  before insert or update or delete on private.credit_obligation_reductions
  for each row execute function private.guard_credit_obligation_reduction();
create trigger credit_obligation_reductions_no_truncate
  before truncate on private.credit_obligation_reductions
  for each statement execute function private.reject_credit_reduction_truncate();
revoke all on function private.guard_credit_obligation_reduction(),private.reject_credit_reduction_truncate()
  from public,anon,authenticated,service_role;

create function private.credit_obligation_ledger(target_shop uuid,target_customer uuid)
returns table (
  obligation_id uuid,shop_id uuid,customer_id uuid,sale_id uuid,
  original_cents bigint,repaid_cents numeric,reduced_cents numeric,
  remaining_cents numeric,ledger_valid boolean,issued_on date,due_on date,
  ledger_seq bigint,source text,ageing_basis text,recorded_at timestamptz,
  operation_id uuid,legacy_balance_id uuid
)
language sql stable security definer set search_path='' as $function$
  with paid as (
    select a.shop_id,a.customer_id,a.obligation_id,sum(a.amount_cents::numeric) amount
    from public.credit_repayment_allocations a
    where (target_shop is null or a.shop_id=target_shop)
      and (target_customer is null or a.customer_id=target_customer)
    group by a.shop_id,a.customer_id,a.obligation_id
  ), reduced as (
    select x.shop_id,x.customer_id,x.obligation_id,sum(x.amount_cents::numeric) amount
    from private.credit_obligation_reductions x
    where (target_shop is null or x.shop_id=target_shop)
      and (target_customer is null or x.customer_id=target_customer)
    group by x.shop_id,x.customer_id,x.obligation_id
  )
  select o.id,o.shop_id,o.customer_id,o.sale_id,o.original_cents,
    coalesce(p.amount,0::numeric),coalesce(x.amount,0::numeric),
    o.original_cents::numeric-coalesce(p.amount,0::numeric)-coalesce(x.amount,0::numeric),
    coalesce(p.amount,0::numeric)>=0 and coalesce(x.amount,0::numeric)>=0
      and coalesce(p.amount,0::numeric)+coalesce(x.amount,0::numeric)<=o.original_cents::numeric
      and coalesce(p.amount,0::numeric)<=9223372036854775807::numeric
      and coalesce(x.amount,0::numeric)<=9223372036854775807::numeric,
    o.issued_on,o.due_on,o.ledger_seq,o.source,o.ageing_basis,o.recorded_at,
    o.operation_id,o.legacy_balance_id
  from public.credit_obligations o
  left join paid p on p.shop_id=o.shop_id and p.customer_id=o.customer_id and p.obligation_id=o.id
  left join reduced x on x.shop_id=o.shop_id and x.customer_id=o.customer_id and x.obligation_id=o.id
  where (target_shop is null or o.shop_id=target_shop)
    and (target_customer is null or o.customer_id=target_customer)
$function$;

create function private.assert_credit_ledger_row(is_valid boolean)
returns boolean language plpgsql stable security definer set search_path='' as $function$
begin
  if is_valid is distinct from true then
    raise exception 'credit_obligation_ledger_invalid' using errcode='P0001';
  end if;
  return true;
end $function$;
create function private.checked_credit_obligation_ledger(target_shop uuid,target_customer uuid)
returns table (
  obligation_id uuid,shop_id uuid,customer_id uuid,sale_id uuid,
  original_cents bigint,repaid_cents numeric,reduced_cents numeric,
  remaining_cents numeric,ledger_valid boolean,issued_on date,due_on date,
  ledger_seq bigint,source text,ageing_basis text,recorded_at timestamptz,
  operation_id uuid,legacy_balance_id uuid
)
language sql stable security definer set search_path='' as $function$
  select l.* from private.credit_obligation_ledger(target_shop,target_customer) l
  where private.assert_credit_ledger_row(l.ledger_valid)
$function$;

create function private.assert_customer_credit_ledger(target_shop uuid,target_customer uuid)
returns boolean language plpgsql stable security definer set search_path='' as $function$
begin
  if exists (select 1 from private.credit_obligation_ledger(target_shop,target_customer) l
    where l.ledger_valid is distinct from true) then
    raise exception 'credit_obligation_ledger_invalid' using errcode='P0001';
  end if;
  return true;
end $function$;

create function private.credit_decrement_events(target_shop uuid,target_customer uuid)
returns table (
  shop_id uuid,customer_id uuid,obligation_id uuid,event_kind text,
  event_at timestamptz,event_session_id uuid,event_order integer,
  tiebreak_id text,delta_cents numeric
)
language sql stable security definer set search_path='' as $function$
  select a.shop_id,a.customer_id,a.obligation_id,'repayment'::text,
    r.recorded_at,r.shop_session_id,1,
    'repayment:'||r.id::text||':'||a.allocation_seq::text||':'||a.obligation_id::text,
    -a.amount_cents::numeric
  from public.credit_repayment_allocations a
  join public.credit_repayments r on r.shop_id=a.shop_id and r.id=a.repayment_id
  where (target_shop is null or a.shop_id=target_shop)
    and (target_customer is null or a.customer_id=target_customer)
  union all
  select x.shop_id,x.customer_id,x.obligation_id,'reduction'::text,
    x.recorded_at,m.event_session_id,1,'reduction:'||x.id::text,-x.amount_cents::numeric
  from private.credit_obligation_reductions x
  join public.sale_amendments m on m.shop_id=x.shop_id and m.id=x.sale_amendment_id
  where (target_shop is null or x.shop_id=target_shop)
    and (target_customer is null or x.customer_id=target_customer)
$function$;

-- Both row guards use the same already-established customer lock domain.
create or replace function private.guard_repayment_fact()
returns trigger language plpgsql security definer set search_path='' as $function$
begin
  if tg_op<>'INSERT' then raise exception 'credit repayment facts are immutable' using errcode='23514'; end if;
  if tg_table_name='credit_repayments' then
    if current_setting('avyl.repayment_write',true) is distinct from new.shop_id::text||':'||new.operation_id::text
      then raise exception 'repayment requires trusted operation' using errcode='42501'; end if;
  else
    if current_setting('avyl.repayment_allocation_write',true) is distinct from new.shop_id::text||':'||new.repayment_id::text
      then raise exception 'allocation requires trusted repayment' using errcode='42501'; end if;
    perform private.customer_credit_lock(new.shop_id,new.customer_id);
  end if;
  return new;
end $function$;

drop trigger credit_allocation_deferred_guard on public.credit_repayment_allocations;
drop function private.check_credit_allocation_commit();
create function private.check_credit_settlement_conservation()
returns trigger language plpgsql volatile security definer set search_path='' as $function$
declare target_shop uuid:=new.shop_id; target_customer uuid:=new.customer_id;
begin
  if exists (
    select 1 from public.credit_repayments r
    left join lateral (
      select coalesce(sum(a.amount_cents::numeric),0::numeric) amount
      from public.credit_repayment_allocations a
      where a.shop_id=r.shop_id and a.repayment_id=r.id
    ) a on true
    where r.shop_id=target_shop and r.customer_id=target_customer
      and a.amount<>r.amount_cents::numeric
  ) or exists (
    select 1 from public.credit_obligations o
    left join lateral (
      select coalesce(sum(a.amount_cents::numeric),0::numeric) amount
      from public.credit_repayment_allocations a
      where a.shop_id=o.shop_id and a.customer_id=o.customer_id and a.obligation_id=o.id
    ) a on true
    left join lateral (
      select coalesce(sum(x.amount_cents::numeric),0::numeric) amount
      from private.credit_obligation_reductions x
      where x.shop_id=o.shop_id and x.customer_id=o.customer_id and x.obligation_id=o.id
    ) x on true
    where o.shop_id=target_shop and o.customer_id=target_customer
      and (a.amount<0 or x.amount<0 or a.amount+x.amount>o.original_cents::numeric
        or a.amount>9223372036854775807::numeric or x.amount>9223372036854775807::numeric)
  ) then
    raise exception 'credit settlement conservation violated' using errcode='23514';
  end if;
  return null;
end $function$;
create constraint trigger credit_settlement_conservation_guard
  after insert on public.credit_repayments deferrable initially deferred
  for each row execute function private.check_credit_settlement_conservation();
create constraint trigger credit_settlement_conservation_guard
  after insert on public.credit_repayment_allocations deferrable initially deferred
  for each row execute function private.check_credit_settlement_conservation();
create constraint trigger credit_settlement_conservation_guard
  after insert on private.credit_obligation_reductions deferrable initially deferred
  for each row execute function private.check_credit_settlement_conservation();
revoke all on function private.check_credit_settlement_conservation(),
  private.credit_obligation_ledger(uuid,uuid),private.checked_credit_obligation_ledger(uuid,uuid),
  private.assert_credit_ledger_row(boolean),private.assert_customer_credit_ledger(uuid,uuid),
  private.credit_decrement_events(uuid,uuid) from public,anon,authenticated,service_role;

-- Restore the original public column position after the 13.0C cash cutover.
drop view public.sale_tender_view;
drop function private.read_sale_tender_view();
drop view private._sale_tender_view;
create view private._sale_tender_view as
 select s.shop_id,s.id as sale_id,s.operation_id,s.shop_session_id,s.actor_user_id,
   s.total_cents::text as total_cents,
   coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='cash'),0)::text as cash_amount_cents,
   coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='card'),0)::text as card_amount_cents,
   (count(t.tender_type)>0) as tender_recorded,
   (count(t.tender_type)=0 and o.payload_version=1) as legacy_v1_untendered,
   coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='credit'),0)::text as credit_amount_cents
 from public.sales s join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id
 left join lateral private.effective_sale_tenders(s.shop_id,s.id) t on true
 group by s.shop_id,s.id,s.operation_id,s.shop_session_id,s.actor_user_id,s.total_cents,o.payload_version;
create function private.read_sale_tender_view() returns setof private._sale_tender_view
language sql stable security definer set search_path='' as $function$
 select v from private._sale_tender_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid()))
  and private.cash_reader_visible(v.shop_id,v.shop_session_id)
$function$;
revoke all on function private.read_sale_tender_view() from public,anon,authenticated,service_role;
grant execute on function private.read_sale_tender_view() to authenticated,service_role;
create view public.sale_tender_view with (security_invoker=true) as select (v).* from private.read_sale_tender_view() v;
revoke all on public.sale_tender_view from public,anon;
grant select on public.sale_tender_view to authenticated,service_role;

create or replace function private.credit_position_current(target_shop uuid,target_customer uuid)
returns table(effective_limit bigint,outstanding numeric,headroom numeric)
language sql stable security definer set search_path='' as $function$
  with debt as (
    select coalesce(sum(l.remaining_cents),0::numeric) amount
    from private.checked_credit_obligation_ledger(target_shop,target_customer) l
  ), policy as (
    select private.effective_credit_limit(target_shop,target_customer) lim
  )
  select policy.lim,debt.amount,greatest(coalesce(policy.lim::numeric,0::numeric)-debt.amount,0::numeric)
  from policy cross join debt
$function$;

create or replace function private.customer_credit_state(p_shop_id uuid,p_customer_id uuid,p_today date)
returns table(
 policy_configured boolean,effective_limit_cents numeric,outstanding_cents numeric,
 available_headroom_cents numeric,overdue_outstanding_cents numeric,
 has_unpaid_overdue boolean,open_obligation_count bigint,oldest_open_due_on date,
 ban_active boolean,ban_started_on date,ban_until_exclusive date,as_of_date date,
 eligible boolean,eligibility_reason text
)
language sql stable security definer set search_path='' as $function$
 with policy as (
  select private.effective_credit_limit(p_shop_id,p_customer_id)::numeric lim
 ), sums as (
  select coalesce(sum(l.remaining_cents),0::numeric) outstanding,
   count(*) filter(where l.remaining_cents>0)::bigint open_count,
   min(l.due_on) filter(where l.remaining_cents>0) oldest_due
  from private.checked_credit_obligation_ledger(p_shop_id,p_customer_id) l
 ), delinquency as (
  select * from private.credit_delinquency_state(p_shop_id,p_customer_id,p_today)
 ), raw as (
  select policy.lim,sums.*,delinquency.overdue_outstanding,delinquency.has_unpaid_overdue,
   delinquency.ban_active,delinquency.ban_start_on,delinquency.ban_until_exclusive
  from policy cross join sums cross join delinquency
 ), classified as (
  select raw.*,
   case when raw.lim is null then 'credit_policy_unconfigured'
    when raw.ban_active then 'credit_ban_active'
    when raw.has_unpaid_overdue then 'credit_overdue_outstanding'
    when raw.outstanding<0 or raw.outstanding>=9223372036854775807::numeric then 'credit_balance_out_of_range'
    when raw.lim<=raw.outstanding then 'credit_limit_exceeded'
    else 'eligible' end reason
  from raw
 )
 select lim is not null,lim,outstanding,
  case when lim is null then null else greatest(lim-outstanding,0::numeric) end,
  overdue_outstanding,has_unpaid_overdue,open_count,oldest_due,
  ban_active,ban_start_on,ban_until_exclusive,p_today,reason='eligible',reason
 from classified
$function$;

create or replace function private.credit_delinquency_state(
 target_shop uuid,target_customer uuid,p_today date
)
returns table(
 overdue_outstanding numeric,has_unpaid_overdue boolean,ban_active boolean,
 ban_start_on date,ban_until_exclusive date
)
language sql stable security definer set search_path='' as $function$
 with recursive obligations as (
  select l.obligation_id id,l.original_cents::numeric amount,l.due_on,
   (l.due_on+1)::timestamp at time zone 'Africa/Johannesburg' overdue_at
  from private.checked_credit_obligation_ledger(target_shop,target_customer) l
 ), decrements as (
  select * from private.credit_decrement_events(target_shop,target_customer)
 ), current_overdue as (
  select coalesce(sum(o.amount+coalesce((
    select sum(d.delta_cents) from decrements d where d.obligation_id=o.id
      and d.event_at<((p_today+1)::timestamp at time zone 'Africa/Johannesburg')
  ),0::numeric)),0::numeric) amount
  from obligations o where o.due_on<p_today
 ), events as (
  select o.overdue_at event_at,
   o.amount+coalesce((select sum(d.delta_cents) from decrements d
     where d.obligation_id=o.id and d.event_at<o.overdue_at),0::numeric) delta,
   0 event_order,'onset:'||o.id::text tiebreak_id
  from obligations o
  union all
  select d.event_at,d.delta_cents,d.event_order,d.tiebreak_id
  from decrements d join obligations o on o.id=d.obligation_id
  where d.event_at>=o.overdue_at
 ), balances as (
  select event_at,event_order,tiebreak_id,
   sum(delta) over(order by event_at,event_order,tiebreak_id rows between unbounded preceding and current row) balance,
   sum(delta) over(order by event_at,event_order,tiebreak_id rows between unbounded preceding and 1 preceding) prior_balance
  from events
 ), episode_candidates as (
  select private.johannesburg_date(event_at) start_on from balances
  where balance>0 and coalesce(prior_balance,0)<=0
    and event_at<((p_today+1)::timestamp at time zone 'Africa/Johannesburg')
 ), episodes(start_on) as (
  select min(c.start_on) from episode_candidates c
  union all
  select (select min(c.start_on) from episode_candidates c where c.start_on>=e.start_on+90)
  from episodes e where exists(select 1 from episode_candidates c where c.start_on>=e.start_on+90)
 )
 select c.amount,c.amount>0,
  coalesce((select e.start_on<=p_today and p_today<e.start_on+90
   from episodes e where e.start_on<=p_today order by e.start_on desc limit 1),false),
  (select e.start_on from episodes e where e.start_on<=p_today order by e.start_on desc limit 1),
  (select e.start_on+90 from episodes e where e.start_on<=p_today order by e.start_on desc limit 1)
 from current_overdue c
 where private.assert_customer_credit_ledger(target_shop,target_customer)
$function$;

create or replace function private.read_credit_obligations(target_shop uuid)
returns table(shop_id uuid,customer_id uuid,obligation_id uuid,ledger_seq bigint,source text,ageing_basis text,display_kind text,original_cents text,issued_on date,due_on date,recorded_at timestamptz,allocated_cents text,remaining_cents text,payment_status text)
language sql stable security definer set search_path='' as $function$
 with authorised_shop as materialized (
  select m.shop_id from public.shop_memberships m
  where (target_shop is null or m.shop_id=target_shop)
    and m.user_id=auth.uid() and m.revoked_at is null
 )
 select l.shop_id,l.customer_id,l.obligation_id,l.ledger_seq,l.source,l.ageing_basis,
  case when l.ageing_basis='legacy_cutover_due_date' then 'legacy_opening_balance' else l.source end,
  l.original_cents::text,l.issued_on,l.due_on,l.recorded_at,
  l.repaid_cents::text,l.remaining_cents::text,
  case when l.remaining_cents=0 then 'fully_paid' else 'open' end
 from authorised_shop a
 cross join lateral private.checked_credit_obligation_ledger(a.shop_id,null::uuid) l
$function$;

CREATE OR REPLACE FUNCTION public.create_sale(p_envelope jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_variable
declare started jsonb; parsed jsonb; payload jsonb; line jsonb; payment jsonb; product_row public.products; price_row public.product_prices;
 operation_row public.operations; session_row public.shop_sessions; shop uuid; op_id uuid; actor uuid; sale_id uuid; line_id uuid; product_id uuid; price_id uuid;
 mode_text text; qty_thousandths numeric; qty numeric; unit_price numeric; line_total numeric; total_value numeric:=0; payment_total numeric:=0;
 expected numeric; cash_basis record; current_cash numeric; proposed_movement_net numeric; cash_amount numeric; projected_cash numeric;
 line_no integer:=0; lines jsonb:='[]'::jsonb; line_data jsonb; constraint_name text; customer_id uuid; credit_amount numeric:=0; credit_limit bigint; outstanding numeric; issue_date date; operation_instant timestamptz; obligation_id uuid; next_seq bigint; actor_membership uuid; credit_state record;
begin
 started:=private.begin_operation(p_envelope,'sale.create'); if started->>'kind'<>'execute' then return started; end if;
 op_id:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope); shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid();
 select * into operation_row from public.operations o where o.shop_id=shop and o.operation_id=op_id;
 if operation_row.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.sale_result(shop,op_id,'rejected','not_authorized'); end if;
 if operation_row.payload_version=1 then return private.sale_result(shop,op_id,'needs_attention','payment_allocation_required'); end if;
 if operation_row.payload_version=3 then payload:=private.parse_sale_payload_v3(parsed->'payload'); else payload:=private.parse_sale_payload_v2(parsed->'payload'); end if; if payload is null then return private.sale_result(shop,op_id,'rejected','invalid_payload'); end if;
 sale_id:=(payload->>'saleId')::uuid;
 if operation_row.payload_version=3 and exists(select 1 from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='credit') then
  -- Shop policy writes take the shop lock first; use the same order before session validation.
  perform 1 from public.shops s where s.id=shop for share;
 end if;
 if exists(select 1 from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='cash') then
  select * into session_row from public.shop_sessions s where s.id=operation_row.shop_session_id and s.shop_id=shop for update;
 else
  select * into session_row from public.shop_sessions s where s.id=operation_row.shop_session_id and s.shop_id=shop for share;
 end if;
 if not found then return private.sale_result(shop,op_id,'awaiting_dependencies','session_unresolved'); end if;
 if session_row.state<>'active' then return private.sale_result(shop,op_id,'needs_attention','session_not_active'); end if;
 if operation_row.payload_version=3 then
  select coalesce(sum((x.value->>'amountCents')::numeric),0) into credit_amount from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='credit';
  if credit_amount>0 then
   customer_id:=(payload->>'customerId')::uuid;
   if not exists(select 1 from public.customers c where c.shop_id=shop and c.id=customer_id) then return private.sale_result(shop,op_id,'rejected','customer_unavailable'); end if;
   if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'credit_write_isolation_unsupported' using errcode='P0001'; end if;
   perform private.customer_credit_lock(shop,customer_id);
   operation_instant:=clock_timestamp();
   select * into credit_state from private.customer_credit_state(shop,customer_id,private.johannesburg_date(operation_instant));
   credit_limit:=credit_state.effective_limit_cents::bigint;
   outstanding:=credit_state.outstanding_cents;
   if credit_limit is null then return private.sale_result(shop,op_id,'rejected','credit_policy_unconfigured'); end if;

   if credit_state.ban_active then return private.sale_result(shop,op_id,'rejected','credit_ban_active'); end if;
   if credit_state.has_unpaid_overdue then return private.sale_result(shop,op_id,'rejected','credit_overdue_outstanding'); end if;
   if outstanding+credit_amount>9223372036854775807::numeric then return private.sale_result(shop,op_id,'rejected','credit_balance_out_of_range'); end if;
   if credit_limit=0 or outstanding+credit_amount>credit_limit::numeric then return private.sale_result(shop,op_id,'rejected','credit_limit_exceeded'); end if;
   issue_date:=private.johannesburg_date(operation_instant);
  end if;
 end if;
 for product_id in select distinct (x.value->>'productId')::uuid from jsonb_array_elements(payload->'lines') x(value) order by (x.value->>'productId')::uuid loop
  perform 1 from public.products p where p.shop_id=shop and p.id=product_id for share;
 end loop;
 if exists(select 1 from public.sales s where s.shop_id=shop and s.id=sale_id) then return private.sale_result(shop,op_id,'rejected','sale_id_conflict'); end if;
 if exists(select 1 from public.sale_lines sl join jsonb_array_elements(payload->'lines') x(value) on sl.id=(x.value->>'lineId')::uuid where sl.shop_id=shop) then return private.sale_result(shop,op_id,'rejected','line_id_conflict'); end if;
 for line in select x.value from jsonb_array_elements(payload->'lines') with ordinality x(value,ord) order by x.ord loop
  line_no:=line_no+1; line_id:=(line->>'lineId')::uuid; product_id:=(line->>'productId')::uuid; mode_text:=line->>'pricingMode';
  select * into product_row from public.products p where p.shop_id=shop and p.id=product_id;
  if not found then return private.sale_result(shop,op_id,'rejected','product_not_found'); end if;
  if product_row.pricing_mode='not_for_sale' then return private.sale_result(shop,op_id,'rejected','product_not_sellable'); end if;
  if product_row.pricing_mode::text<>mode_text then return private.sale_result(shop,op_id,'rejected','line_pricing_mode_mismatch'); end if;
  if not product_row.is_active then return private.sale_result(shop,op_id,'needs_attention','product_inactive'); end if;
  qty_thousandths:=(line->>'quantityThousandths')::numeric; qty:=qty_thousandths/1000;
  if qty_thousandths%power(10::numeric,3-(select u.max_decimals from public.units u where u.code=product_row.unit_code))<>0 then return private.sale_result(shop,op_id,'rejected','quantity_invalid_for_unit'); end if;
   if private.physical_products_uninitialized(shop,array[product_id]) then return private.sale_result(shop,op_id,'rejected','inventory_not_initialized'); end if;
  if mode_text='fixed' then
   price_id:=(line->>'priceId')::uuid; select * into price_row from public.product_prices pp where pp.id=price_id and pp.product_id=product_id and pp.shop_id=shop for share;
   if not found then return private.sale_result(shop,op_id,'rejected','price_reference_invalid'); end if;
   if price_row.superseded_at is not null then return private.sale_result(shop,op_id,'needs_attention','price_superseded'); end if;
   unit_price:=price_row.price_cents::numeric; line_total:=floor((qty_thousandths*unit_price+500)/1000);
   if line_total<1 then return private.sale_result(shop,op_id,'rejected','line_amount_invalid'); end if;
   if line_total>9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
   expected:=(line->>'expectedLineTotalCents')::numeric; if expected<>line_total then return private.sale_result(shop,op_id,'needs_attention','line_total_mismatch'); end if;
  else unit_price:=(line->>'unitPriceCents')::numeric; line_total:=unit_price; price_id:=null; end if;
  total_value:=total_value+line_total; if total_value>9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
  lines:=lines||jsonb_build_array(jsonb_build_object('id',line_id,'line_number',line_no,'product_id',product_id,'product_name',product_row.name,'product_kind',product_row.kind,'unit_code',product_row.unit_code,'pricing_mode',product_row.pricing_mode,'quantity',case when mode_text='entered_at_sale' then 1 else qty end,'unit_price_cents',unit_price,'line_total_cents',line_total,'product_price_id',price_id));
 end loop;
 for payment in select x.value from jsonb_array_elements(payload->'payments') x(value) loop payment_total:=payment_total+(payment->>'amountCents')::numeric; end loop;
 if payment_total<>total_value then return private.sale_result(shop,op_id,'rejected','payment_total_mismatch'); end if;
 select coalesce(sum((x.value->>'amountCents')::numeric),0) into cash_amount from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='cash';
 if cash_amount>0 then
  select * into cash_basis from private.cash_session_basis(shop,operation_row.shop_session_id);
  -- Separate statement after the conditional session lock gets a fresh ledger snapshot.
  select coalesce(sum(m.delta_cents::numeric),0) into current_cash from public.cash_movements m where m.shop_id=shop and m.shop_session_id=operation_row.shop_session_id;
  proposed_movement_net:=current_cash+cash_amount;
  projected_cash:=coalesce(cash_basis.basis_cents::numeric,0)+proposed_movement_net;
  if not private.cash_movement_net_in_bigint_range(current_cash,proposed_movement_net)
    or projected_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then
   return private.sale_result(shop,op_id,'rejected','amount_out_of_range');
  end if;
 end if;
 perform set_config('avyl.sale_write',shop::text||':'||op_id::text,true); perform set_config('avyl.inventory_write',shop::text||':'||op_id::text,true); perform set_config('avyl.cash_write',shop::text||':'||op_id::text,true);
 begin
  insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents,credit_customer_id) values(sale_id,shop,op_id,operation_row.shop_session_id,actor,total_value::bigint,case when credit_amount>0 then customer_id else null end);
  insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
   select (x->>'id')::uuid,shop,sale_id,(x->>'line_number')::smallint,(x->>'product_id')::uuid,x->>'product_name',(x->>'product_kind')::public.product_kind,x->>'unit_code',(x->>'pricing_mode')::public.pricing_mode,(x->>'quantity')::numeric,(x->>'unit_price_cents')::bigint,(x->>'line_total_cents')::bigint,nullif(x->>'product_price_id','')::uuid from jsonb_array_elements(lines) x;
  insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id)
   select sl.shop_id,sl.product_id,sl.product_kind,sl.unit_code,-sl.quantity,'sale',sl.id,op_id,operation_row.shop_session_id,actor from public.sale_lines sl where sl.shop_id=shop and sl.sale_id=sale_id and sl.product_kind='physical';
  insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id)
   select (x.value->>'paymentId')::uuid,shop,sale_id,x.value->>'method',(x.value->>'amountCents')::bigint,case when x.value->>'method'='card' then true else null end,op_id,operation_row.shop_session_id,actor from jsonb_array_elements(payload->'payments') x(value);
  if operation_row.payload_version=3 and credit_amount>0 then
   select coalesce(max(o.ledger_seq),0)+1 into next_seq from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer_id;
   obligation_id:=gen_random_uuid();
   select m.id into actor_membership from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null limit 1;
   perform set_config('avyl.sale_credit_write',shop::text||':'||customer_id::text||':'||sale_id::text,true);
   insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,sale_id,operation_id,effective_limit_cents_applied,outstanding_before_cents,recorded_by,recorded_membership_id)
   values(obligation_id,shop,customer_id,next_seq,'sale','sale_issue',credit_amount::bigint,issue_date,issue_date+90,sale_id,op_id,credit_limit,outstanding::bigint,actor,actor_membership);
  end if;
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
   select p.shop_id,p.operation_id,p.shop_session_id,p.actor_user_id,'cash_sale',p.amount_cents,'in',p.id from public.sale_payments p where p.shop_id=shop and p.sale_id=sale_id and p.method='cash';
 exception when unique_violation then get stacked diagnostics constraint_name=constraint_name;
  if constraint_name='sales_pkey' then return private.sale_result(shop,op_id,'rejected','sale_id_conflict');
  elsif constraint_name='sale_lines_pkey' then return private.sale_result(shop,op_id,'rejected','line_id_conflict');
  elsif constraint_name='sale_payments_pkey' then return private.sale_result(shop,op_id,'rejected','payment_id_conflict'); else raise; end if;
 end;
 return private.sale_result(shop,op_id,'accepted','sale_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','sale','id',sale_id))));
end $function$;

CREATE OR REPLACE FUNCTION public.record_credit_repayment(p_envelope jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_variable
declare started jsonb; parsed jsonb; payload jsonb; op public.operations; existing public.credit_repayments; shop uuid; opid uuid; actor uuid; customer uuid; rid uuid; method text; amount bigint; approved boolean; member uuid; session public.shop_sessions; remaining numeric; allocated numeric; seq integer:=0; row_ob public.credit_obligations; left_cents numeric; each_cents bigint; current_cash numeric; basis record; next_cash numeric;
begin
 started:=private.begin_operation(p_envelope,'credit.repayment.record'); if started->>'kind'<>'execute' then return started; end if;
 opid:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope); shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid(); payload:=parsed->'payload';
 select * into op from public.operations r where r.shop_id=shop and r.operation_id=opid;
 if jsonb_typeof(payload)<>'object' or not (payload ?& array['repaymentId','customerId','method','amountCents']) or exists(select 1 from jsonb_object_keys(payload) k where k not in ('repaymentId','customerId','method','amountCents','terminalApproved')) then return private.finish_operation(shop,opid,'rejected','invalid_payload','{}'); end if;
 if coalesce(payload->>'repaymentId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or coalesce(payload->>'customerId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or payload->>'method' not in ('cash','card') then return private.finish_operation(shop,opid,'rejected','invalid_payload','{}'); end if;
 rid:=(payload->>'repaymentId')::uuid; customer:=(payload->>'customerId')::uuid; method:=payload->>'method';
 begin amount:=private.parse_credit_cents(payload->>'amountCents'); exception when others then return private.finish_operation(shop,opid,'rejected','amount_out_of_range','{}'); end;
 if amount<=0 then return private.finish_operation(shop,opid,'rejected','invalid_amount','{}'); end if;
 if (method='card' and payload->'terminalApproved' is distinct from 'true'::jsonb) or (method='cash' and payload ? 'terminalApproved') then return private.finish_operation(shop,opid,'rejected','terminal_approval_required','{}'); end if;
 approved:=case when method='card' then true else null end;
 perform 1 from public.shops s where s.id=shop for share;
 select * into session from public.shop_sessions s where s.id=op.shop_session_id and s.shop_id=shop for update;
 if not found or session.state<>'active' then return private.finish_operation(shop,opid,'needs_attention','session_not_active','{}'); end if;
 select m.id into member from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null for share;
 if member is null then return private.finish_operation(shop,opid,'rejected','not_authorized','{}'); end if;
 if current_setting('transaction_isolation')<>'read committed' then
  raise exception 'credit_write_isolation_unsupported' using errcode='P0001'; end if;
 perform private.customer_credit_lock(shop,customer);
 if not exists(select 1 from public.customers c where c.shop_id=shop and c.id=customer) then return private.finish_operation(shop,opid,'rejected','customer_unavailable','{}'); end if;
 select * into existing from public.credit_repayments x where x.shop_id=shop and x.id=rid;
 if found then
  if existing.customer_id=customer and existing.method=method and existing.amount_cents=amount and existing.terminal_approved is not distinct from approved then
   return private.finish_operation(shop,opid,'accepted','repayment_replayed',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','credit_repayment','id',rid))));
  end if;
  return private.finish_operation(shop,opid,'rejected','repayment_id_conflict','{}');
 end if;
 select coalesce(sum(l.remaining_cents),0::numeric) into remaining
 from private.checked_credit_obligation_ledger(shop,customer) l;
 if amount::numeric>remaining then return private.finish_operation(shop,opid,'rejected','repayment_exceeds_outstanding','{}'); end if;
 if method='cash' then
  select * into basis from private.cash_session_basis(shop,op.shop_session_id);
  select coalesce(sum(m.delta_cents::numeric),0) into current_cash from public.cash_movements m where m.shop_id=shop and m.shop_session_id=op.shop_session_id;
  next_cash:=current_cash+amount::numeric;
  if not private.cash_movement_net_in_bigint_range(current_cash,next_cash) or coalesce(basis.basis_cents::numeric,0)+next_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then return private.finish_operation(shop,opid,'rejected','amount_out_of_range','{}'); end if;
 end if;
 perform set_config('avyl.repayment_write',shop::text||':'||opid::text,true);
 insert into public.credit_repayments(id,shop_id,customer_id,operation_id,shop_session_id,actor_user_id,method,amount_cents,terminal_approved)
 values(rid,shop,customer,opid,op.shop_session_id,actor,method,amount,approved);
 perform set_config('avyl.repayment_allocation_write',shop::text||':'||rid::text,true);
 left_cents:=amount;
 for row_ob in select o.* from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer order by o.ledger_seq,o.id for update loop
  exit when left_cents=0;
  select l.remaining_cents into allocated from private.checked_credit_obligation_ledger(shop,customer) l
   where l.obligation_id=row_ob.id;
  if allocated<=0 then continue; end if;
  each_cents:=least(left_cents,allocated)::bigint; seq:=seq+1;
  insert into public.credit_repayment_allocations(shop_id,repayment_id,customer_id,obligation_id,allocation_seq,amount_cents) values(shop,rid,customer,row_ob.id,seq,each_cents);
  left_cents:=left_cents-each_cents::numeric;
 end loop;
 if left_cents<>0 then raise exception 'repayment allocation invariant' using errcode='23514'; end if;
 if method='cash' then
  perform set_config('avyl.cash_write',shop::text||':'||opid::text,true);
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,repayment_id)
  values(shop,opid,op.shop_session_id,actor,'cash_repayment',amount,'in',rid);
 end if;
 return private.finish_operation(shop,opid,'accepted','repayment_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','credit_repayment','id',rid))));
end $function$;

CREATE OR REPLACE FUNCTION public.list_customer_credit_obligations(p_shop_id uuid, p_customer_id uuid, p_status text DEFAULT 'open'::text, p_limit integer DEFAULT 50, p_after_cursor text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare cursor_seq bigint; cursor_id uuid; page jsonb; next_cursor text; asof date;
begin
 if auth.uid() is null or not private.is_active_shop_member(p_shop_id) or not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then
  return jsonb_build_object('ok',false,'code','customer_unavailable'); end if;
 if p_status is null or p_status not in ('open','all') or p_limit is null or p_limit<1 or p_limit>200 then return jsonb_build_object('ok',false,'code','invalid_input'); end if;
 if p_after_cursor is not null then
  begin
   cursor_seq:=split_part(convert_from(decode(p_after_cursor,'base64'),'UTF8'),':',1)::bigint;
   cursor_id:=split_part(convert_from(decode(p_after_cursor,'base64'),'UTF8'),':',2)::uuid;
   if cursor_seq<=0 or cursor_id is null then raise exception 'bad cursor'; end if;
  exception when others then return jsonb_build_object('ok',false,'code','invalid_input'); end;
 end if;
 asof:=private.johannesburg_date(clock_timestamp());
 with rows as (
  select l.obligation_id id,l.shop_id,l.customer_id,l.ledger_seq,l.source,l.ageing_basis,
   l.issued_on,l.due_on,l.original_cents,l.recorded_at,l.sale_id,
   l.repaid_cents allocated,l.remaining_cents
  from private.checked_credit_obligation_ledger(p_shop_id,p_customer_id) l ), picked as (
  select * from rows r where (p_status='all' or r.remaining_cents>0)
   and (cursor_seq is null or (r.ledger_seq,r.id)>(cursor_seq,cursor_id))
  order by r.ledger_seq,r.id limit p_limit+1
 ), numbered as (select picked.*,row_number() over(order by ledger_seq,id) rn from picked)
 select coalesce(jsonb_agg(jsonb_build_object(
  'obligationId',id,'customerId',customer_id,
  'kind',case when ageing_basis='legacy_cutover_due_date' then 'legacy_opening_balance' when source='sale' then 'sale' else 'legacy_known_date' end,
  'issuedOn',issued_on,'dueOn',due_on,'originalCents',original_cents::text,'allocatedCents',allocated::text,
  'remainingCents',remaining_cents::text,'isOverdue',remaining_cents>0 and due_on<asof,
  'isFullyPaid',remaining_cents=0,'recordedAt',recorded_at,'saleId',sale_id)
  order by ledger_seq,id) filter(where rn<=p_limit),'[]'::jsonb),
  (select encode(convert_to((ledger_seq::text||':'||id::text),'UTF8'),'base64') from numbered where rn=p_limit and exists(select 1 from numbered where rn=p_limit+1))
 into page,next_cursor from numbered;
 return jsonb_build_object('ok',true,'asOfDate',asof,'items',page,'nextCursor',next_cursor);
end $function$;

CREATE OR REPLACE FUNCTION public.owner_credit_summary(p_shop_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb; now_at timestamptz:=clock_timestamp(); today date:=private.johannesburg_date(clock_timestamp()); sid uuid;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select (x->'currentSession'->>'sessionId')::uuid into sid from (select public.owner_session_windows(p_shop_id) x) q;
  with customers as (
    select c.id,profile.name,profile.surname,st.outstanding_cents,st.available_headroom_cents,st.eligibility_reason,
      ds.overdue_outstanding,ds.has_unpaid_overdue,ds.ban_active,ds.ban_until_exclusive,
      st.oldest_open_due_on oldest_due
    from public.customers c
    left join lateral (select v.name,v.surname from public.customer_profile_versions v where v.shop_id=c.shop_id and v.customer_id=c.id order by v.version_no desc limit 1) profile on true
    cross join lateral private.customer_credit_state_now(p_shop_id,c.id) st
    cross join lateral private.credit_delinquency_state_now(p_shop_id,c.id) ds where c.shop_id=p_shop_id
  )
  select jsonb_build_object('asOf',now_at,'asOfDate',today,'status','AVAILABLE',
    'outstandingCents',coalesce(sum(outstanding_cents::numeric),0)::text,'customerCount',count(*) filter(where outstanding_cents>0),
    'overdueCents',coalesce(sum(overdue_outstanding),0)::text,'overdueCustomers',count(*) filter(where has_unpaid_overdue),
    'bannedCustomers',count(*) filter(where ban_active),
    'customersWithHeadroom',count(*) filter(where available_headroom_cents>0),
    'repaymentsCurrentSessionCents',case when sid is null then null else coalesce((select sum(r.amount_cents::numeric)::text from public.credit_repayments r where r.shop_id=p_shop_id and r.shop_session_id=sid),'0') end,
    'quality',case when count(*) filter(where has_unpaid_overdue)>0 then 'NEEDS_ATTENTION' else 'GOOD' end,
    'recentCreditSales',private.owner_recent_credit_sales(p_shop_id),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('customerRef',left(md5(p_shop_id::text||':'||c.id::text),12),
      'name',c.name,'surname',c.surname,'outstandingCents',c.outstanding_cents::text,'overdueCents',c.overdue_outstanding::text,
      'oldestOpenDueOn',c.oldest_due,'banActive',c.ban_active,'banUntilExclusive',c.ban_until_exclusive,
      'availableHeadroomCents',c.available_headroom_cents::text,'eligibilityReason',c.eligibility_reason)
      order by c.has_unpaid_overdue desc,c.oldest_due nulls last,c.outstanding_cents desc,c.id) from (select * from customers c where c.outstanding_cents>0 order by c.has_unpaid_overdue desc,c.oldest_due nulls last,c.outstanding_cents desc,c.id limit 50) c),'[]'::jsonb))
    into result from customers;
  return result;
end $function$;

CREATE OR REPLACE FUNCTION public.owner_attention_page(p_shop_id uuid, p_limit integer DEFAULT 100, p_cursor jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare items jsonb; asof timestamptz:=clock_timestamp(); lim integer; total_items integer; next_cursor jsonb; totals_json jsonb;
  cursor_time timestamptz; cursor_id text; cursor_severity integer; cursor_category integer;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_limit is null or p_limit<1 then raise exception 'invalid_limit' using errcode='22023'; end if;
  lim:=least(p_limit,100);
  if p_cursor is not null then
    if jsonb_typeof(p_cursor)<>'object' or (select count(*) from jsonb_object_keys(p_cursor))<>4
      or not(p_cursor?'severityRank' and p_cursor?'categoryRank' and p_cursor?'openedAt' and p_cursor?'attentionId') then
      raise exception 'invalid_cursor' using errcode='22023';
    end if;
    begin cursor_time:=(p_cursor->>'openedAt')::timestamptz; cursor_id:=p_cursor->>'attentionId';
      cursor_severity:=(p_cursor->>'severityRank')::integer; cursor_category:=(p_cursor->>'categoryRank')::integer;
      if cursor_time is null or cursor_id is null or length(cursor_id)>128 or cursor_severity not between 1 and 4 or cursor_category not between 1 and 6 then raise exception 'bad cursor'; end if;
    exception when others then raise exception 'invalid_cursor' using errcode='22023'; end;
  end if;
  with op_items as (
    select jsonb_build_object('attentionId','operation:'||o.operation_id,'type',
      case when o.state='awaiting_dependencies' then case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then 'A2' else 'W7' end
        when o.state='needs_attention' then case when e.risk='NO_EXTERNAL_EFFECT' then 'A1' else 'C1' end
        when e.risk='NO_EXTERNAL_EFFECT' then 'A1' else case when e.offline_ack then 'C1' else 'A1' end end,
      'severity',case when o.state='awaiting_dependencies' then case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then 'ACTION_REQUIRED' else 'WARNING' end
        when o.state='needs_attention' and e.risk<>'NO_EXTERNAL_EFFECT' then 'CRITICAL'
        when o.state='rejected' and e.risk='NO_EXTERNAL_EFFECT' then 'INFORMATIONAL'
        when o.state='rejected' and e.offline_ack then 'CRITICAL' else 'ACTION_REQUIRED' end,
      'effectRisk',e.risk,'status','OPEN','openedAt',o.received_at,
      'canonicalRef',jsonb_build_object('kind','operation','id',o.operation_id,'sessionId',o.shop_session_id),
      'titleCode',case when o.state='awaiting_dependencies' then case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then 'A2' else 'W7' end
        when o.state='needs_attention' then case when e.risk='NO_EXTERNAL_EFFECT' then 'A1' else 'C1' end
        when e.risk='NO_EXTERNAL_EFFECT' then 'A1' else case when e.offline_ack then 'C1' else 'A1' end end,
      'params',jsonb_build_object('reasonCode','operation_needs_attention','payloadVersion',o.payload_version),
      'childReasons',(case when o.state='awaiting_dependencies' then jsonb_build_array(jsonb_build_object('reasonCode','awaiting_dependencies','canonicalRef',jsonb_build_object('kind','shop_session','id',s.id),'severity','ACTION_REQUIRED')) else '[]'::jsonb end) ||
        (case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then jsonb_build_array(jsonb_build_object('reasonCode','closing_blocked_by_operation','canonicalRef',jsonb_build_object('kind','operation','id',o.operation_id,'sessionId',s.id),'severity','ACTION_REQUIRED')) else '[]'::jsonb end),
      'actionRoute','attention','quality',case when o.state='awaiting_dependencies' then 'INCOMPLETE' else 'NEEDS_ATTENTION' end,'sourceLatestAt',o.received_at) item
    from public.operations o join public.shop_sessions s on s.shop_id=o.shop_id and s.id=o.shop_session_id
    cross join lateral (select private.owner_operation_effect_risk(o.shop_id,o.operation_id,o.operation_type) risk,
      (o.operation_type in ('sale.create','expense.record') and o.payload_version=2) as offline_ack
    ) e
    where o.shop_id=p_shop_id and o.state in ('awaiting_dependencies','rejected','needs_attention')
      and not (o.state='rejected' and e.risk='NO_EXTERNAL_EFFECT')
  ), cash_items as (
    select jsonb_build_object('attentionId','cash_variance:'||c.id,'type','A4','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',c.recorded_at,'canonicalRef',jsonb_build_object('kind','cash_count','id',c.id,'sessionId',c.shop_session_id,'attemptSeq',c.closing_attempt_seq),
      'titleCode','A4','params',jsonb_build_object('amountCents',c.variance_cents::text,'reasonCode',case when r.disposition='REOPENED' then 'cash_variance_reopened' else 'cash_variance_unreviewed' end),
      'childReasons','[]'::jsonb,'actionRoute','cash','quality','NEEDS_ATTENTION','sourceLatestAt',c.recorded_at) item
    from public.cash_counts c left join lateral (select rv.disposition from public.owner_cash_variance_reviews rv where rv.shop_id=c.shop_id and rv.cash_count_id=c.id order by rv.revision desc limit 1) r on true
    where c.shop_id=p_shop_id and c.variance_cents::numeric<>0 and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id)
      and r.disposition is distinct from 'REVIEWED'
  ), basis_items as (
    select jsonb_build_object('attentionId','basis_unverified:'||p.shop_session_id,'type','W6','severity','WARNING','effectRisk',null,
      'status','OPEN','openedAt',s.opened_at,'canonicalRef',jsonb_build_object('kind','shop_session','id',s.id),
      'titleCode','W6','params',jsonb_build_object('reasonCode','basis_unverified'),
      'childReasons','[]'::jsonb,'actionRoute','cash','quality','UNKNOWN','sourceLatestAt',s.opened_at) item
    from public.cash_position_view p join public.shop_sessions s on s.shop_id=p.shop_id and s.id=p.shop_session_id
    where p.shop_id=p_shop_id and p.basis_source='carried_uncounted'
      and s.id=(select (x->'currentSession'->>'sessionId')::uuid from (select public.owner_session_windows(p_shop_id) x) q)
  ), closing_items as (
    select jsonb_build_object('attentionId','closing:'||s.id||':'||(prereq.prereq_json->>'closingAttemptSeq'),'type','A3','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',h.changed_at,'canonicalRef',jsonb_build_object('kind','shop_session','id',s.id,'sessionId',s.id,'attemptSeq',(prereq.prereq_json->>'closingAttemptSeq')::integer),
      'titleCode','A3','params',jsonb_build_object('smallInteger',jsonb_array_length(prereq.prereq_json->'missingItems'),'reasonCode',case when prereq.prereq_json->'missingItems' ? 'cash_count_missing' then 'cash_count_missing' else 'stock_count_missing' end),
      'childReasons',coalesce((select jsonb_agg(jsonb_build_object('reasonCode',missing.value#>>'{}','canonicalRef',jsonb_build_object('kind','shop_session','id',s.id,'sessionId',s.id,'attemptSeq',(prereq.prereq_json->>'closingAttemptSeq')::integer),'severity','ACTION_REQUIRED'))
        from jsonb_array_elements(prereq.prereq_json->'missingItems') missing(value)),'[]'::jsonb),
      'actionRoute','attention','quality','INCOMPLETE','sourceLatestAt',h.changed_at) item
    from (select * from public.shop_sessions where shop_id=p_shop_id and state='closing'
      and exists(select 1 from public.closing_regime_activations a where a.shop_id=p_shop_id)) s
    cross join lateral (select public.get_session_close_prerequisites(p_shop_id,s.id) prereq_json) prereq
    join lateral (select history.changed_at from public.shop_session_state_history history where history.shop_id=s.shop_id and history.session_id=s.id and history.to_state='closing' order by history.seq desc limit 1) h on true
    where jsonb_array_length(prereq.prereq_json->'missingItems')>0
  ), stock_items as (
    select jsonb_build_object('attentionId','stock_negative:'||p.id||':'||m.movement_id,'type','A7','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',m.recorded_at,'canonicalRef',jsonb_build_object('kind','product','id',p.id),
      'titleCode','A7','params',jsonb_build_object('quantityThousandths',b.expected_quantity_thousandths,'productName',p.name,'reasonCode','negative_expected_stock'),
      'childReasons','[]'::jsonb,'actionRoute','stock','quality','NEEDS_ATTENTION','sourceLatestAt',m.recorded_at) item
    from public.inventory_balance_view b join public.products p on p.shop_id=b.shop_id and p.id=b.product_id
    join lateral (
      with balances as (
        select movement.id movement_id,movement.recorded_at,
          sum(movement.quantity_delta) over(order by movement.recorded_at,movement.id) balance
        from public.inventory_movements movement where movement.shop_id=b.shop_id and movement.product_id=b.product_id
      ), transitions as (
        select balances.*,lag(balance,1,0) over(order by recorded_at,movement_id) prior_balance from balances
      ) select movement_id,recorded_at from transitions where balance<0 and prior_balance>=0 order by recorded_at desc,movement_id desc limit 1
    ) m on true
    where b.shop_id=p_shop_id and b.expected_quantity_thousandths::numeric<0
  ), deposit_items as (
    select jsonb_build_object('attentionId','deposit_variance:'||d.id,'type','W1','severity','WARNING','effectRisk',null,
      'status','OPEN','openedAt',d.recorded_at,'canonicalRef',jsonb_build_object('kind','deposit','id',d.id,'sessionId',d.shop_session_id),
      'titleCode','W1','params',jsonb_build_object('amountCents',d.variance_cents::text,'reasonCode','deposit_variance'),
      'childReasons','[]'::jsonb,'actionRoute','cash','quality','NEEDS_ATTENTION','sourceLatestAt',d.recorded_at) item
    from public.bank_deposits d join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id
    where d.shop_id=p_shop_id and d.variance_cents::numeric<>0 and s.state<>'closed'
  ), stock_level_items as (
    select jsonb_build_object('attentionId',case when state='low_stock' then 'stock_level:'||product_id||':low' else 'stock_level:'||product_id||':out' end,
      'type',case when state='low_stock' then 'W2' else 'W3' end,'severity','WARNING','effectRisk',null,'status','OPEN',
      'openedAt',private.owner_stock_level_opened_at(p_shop_id,product_id,state,expected::numeric/1000,threshold,threshold_changed_at,product_created_at),
      'canonicalRef',jsonb_build_object('kind','product','id',product_id),
      'titleCode',case when state='low_stock' then 'W2' else 'W3' end,
      'params',jsonb_build_object('quantityThousandths',expected,'reasonCode',case when state='low_stock' then 'low_stock' else 'out_of_stock' end),
      'childReasons','[]'::jsonb,'actionRoute','stock','quality','NEEDS_ATTENTION','sourceLatestAt',null) item
    from (select b.product_id,b.expected_quantity_thousandths expected,p.created_at product_created_at,
      t.low_stock_threshold threshold,
      (select h.effective_at from public.product_stock_threshold_history h where h.shop_id=b.shop_id and h.product_id=b.product_id order by h.version desc limit 1) threshold_changed_at,
      case when b.expected_quantity_thousandths::numeric=0 then 'out_of_stock' else 'low_stock' end state
      from public.inventory_balance_view b join public.products p on p.shop_id=b.shop_id and p.id=b.product_id
      left join lateral (select h.low_stock_threshold from public.product_stock_threshold_history h where h.shop_id=b.shop_id and h.product_id=b.product_id order by h.version desc limit 1) t on true
      where b.shop_id=p_shop_id and b.is_active and b.is_initialized and ((b.expected_quantity_thousandths::numeric=0 and b.is_sellable) or (t.low_stock_threshold is not null and b.expected_quantity_thousandths::numeric>0 and b.expected_quantity_thousandths::numeric<=t.low_stock_threshold*1000))) stock
  ), threshold_items as (
    select jsonb_build_object('attentionId','unthresholded:'||p_shop_id,'type','I1','severity','INFORMATIONAL','effectRisk',null,
      'status','OPEN','openedAt',min(p.created_at),'canonicalRef',jsonb_build_object('kind','shop','id',p_shop_id),
      'titleCode','I1','params',jsonb_build_object('productCount',count(*)::integer,'reasonCode','unthresholded_product'),
      'childReasons',coalesce((select jsonb_agg(jsonb_build_object('reasonCode','unthresholded_product',
        'canonicalRef',jsonb_build_object('kind','product','id',bp.product_id),'severity','INFORMATIONAL') order by bp.product_id)
        from (select b.product_id from public.inventory_balance_view b left join lateral (select h.low_stock_threshold from public.product_stock_threshold_history h where h.shop_id=b.shop_id and h.product_id=b.product_id order by h.version desc limit 1) t on true
          where b.shop_id=p_shop_id and b.is_active and b.is_initialized and t.low_stock_threshold is null order by b.product_id limit 10) bp),'[]'::jsonb),
      'actionRoute','stock','quality','GOOD','sourceLatestAt',null) item
    from public.inventory_balance_view b join public.products p on p.shop_id=b.shop_id and p.id=b.product_id
    left join lateral (select h.low_stock_threshold from public.product_stock_threshold_history h where h.shop_id=b.shop_id and h.product_id=b.product_id order by h.version desc limit 1) t on true
    where b.shop_id=p_shop_id and b.is_active and b.is_initialized and t.low_stock_threshold is null
    having count(*)>0
  ), excess_items as (
    select jsonb_build_object('attentionId','excess_report:'||a.id,'type','A8','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',a.recorded_at,'canonicalRef',jsonb_build_object('kind','receipt_report','id',a.id),
      'titleCode','A8','params',jsonb_build_object('quantityThousandths',(a.submitted_thousandths-a.remaining_thousandths)::text,
        'productName',left(pl.product_name,80),'reasonCode','excess_delivery'),
      'childReasons','[]'::jsonb,'actionRoute','stock','quality','NEEDS_ATTENTION','sourceLatestAt',a.recorded_at) item
    from public.receipt_excess_attention a join public.purchase_lines pl on pl.shop_id=a.shop_id and pl.id=a.purchase_line_id
    where a.shop_id=p_shop_id
  ), credit_items as (
    select jsonb_build_object('attentionId',case when has_unpaid_overdue then 'credit_overdue:'||customer_id else 'credit_ban:'||customer_id end,
      'type',case when has_unpaid_overdue then 'A9' else 'W4' end,'severity',case when has_unpaid_overdue then 'ACTION_REQUIRED' else 'WARNING' end,
      'effectRisk',null,'status','OPEN','openedAt',coalesce(first_overdue_at,ban_started_on::timestamptz,customer_created_at),'canonicalRef',jsonb_build_object('kind','customer','id',customer_id),
      'titleCode',case when has_unpaid_overdue then 'A9' else 'W4' end,
      'params',jsonb_build_object('amountCents',overdue_outstanding::text,'reasonCode',case when has_unpaid_overdue then 'overdue_obligation' else 'credit_ban_active' end),
      'childReasons',case when has_unpaid_overdue and ban_active then jsonb_build_array(jsonb_build_object('reasonCode','credit_ban_active',
        'canonicalRef',jsonb_build_object('kind','customer','id',customer_id),'severity','WARNING')) else '[]'::jsonb end,
      'actionRoute','credit','quality','NEEDS_ATTENTION','sourceLatestAt',null) item
    from (select c.id customer_id,d.overdue_outstanding,d.has_unpaid_overdue,d.ban_active,d.ban_start_on ban_started_on, c.created_at customer_created_at,
        (select min(l.due_on)::timestamptz from private.checked_credit_obligation_ledger(c.shop_id,c.id) l
          where l.due_on<=private.johannesburg_date(asof) and l.remaining_cents>0) first_overdue_at
      from public.customers c cross join lateral private.credit_delinquency_state_now(p_shop_id,c.id) d where c.shop_id=p_shop_id
      and (d.has_unpaid_overdue or d.ban_active)) credit
    where has_unpaid_overdue or ban_active
  ), discrepancy_items as (
    select jsonb_build_object('attentionId','stock_discrepancy:'||(count_doc->>'countId')||':'||(line->>'productId'),'type','A6','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',count_doc->>'recordedAt','canonicalRef',jsonb_build_object('kind','stock_count','id',count_doc->>'countId','sessionId',count_doc->>'sessionId','attemptSeq',(count_doc->>'closingAttemptSeq')::integer),
      'titleCode','A6','params',jsonb_build_object('quantityThousandths',line->>'differenceThousandths',
        'reasonCode',case when line->>'state'='pending_investigation' then 'stock_discrepancy_blocked' else 'stock_discrepancy_unresolved' end),
      'childReasons',case when line->>'state'='pending_investigation' then coalesce((
        select jsonb_agg(jsonb_build_object('reasonCode','stock_discrepancy_blocked',
          'canonicalRef',jsonb_build_object('kind','operation','id',op->>'operationId'),'severity','ACTION_REQUIRED') order by op->>'operationId')
        from (select value op from jsonb_array_elements(line->'unresolvedOperations') limit 10) blocked),
        jsonb_build_array(jsonb_build_object('reasonCode','stock_discrepancy_blocked',
          'canonicalRef',jsonb_build_object('kind','stock_count','id',count_doc->>'countId'),'severity','ACTION_REQUIRED')))
        else '[]'::jsonb end,
      'actionRoute','stock','quality','NEEDS_ATTENTION','sourceLatestAt',count_doc->>'recordedAt') item
    from jsonb_array_elements(private.owner_current_stock_reconciliation(p_shop_id)) count_doc
    cross join lateral jsonb_array_elements(count_doc->'lines') line
    where line->>'state' in ('pending','pending_investigation')
  ), freshness_items as (
    select jsonb_build_object('attentionId','device_freshness:'||d.id,'type','W5','severity','WARNING','effectRisk',null,
      'status','OPEN','openedAt',coalesce(h.observed_at,d.first_seen_at),
      'canonicalRef',jsonb_build_object('kind','device','id',d.id),
      'titleCode','W5','params',jsonb_build_object('reasonCode',case when not enrollment.enrolled or (h.device_id is not null and not enrollment.valid_head) then 'device_not_enrolled' when coalesce(h.pending_count,0)>0 then 'worker_pending_work' when fresh.freshness='UNKNOWN' then 'worker_checkin_unknown' else 'worker_checkin_stale' end,
      'smallInteger',case when h.device_id is null then null else least(h.pending_count,10000) end),
      'childReasons','[]'::jsonb,'actionRoute','system','quality',case when fresh.freshness='UNKNOWN' then 'UNKNOWN' else 'NEEDS_ATTENTION' end,
      'sourceLatestAt',h.observed_at) item
    from public.devices d
    left join public.worker_sync_checkin_heads h on h.shop_id=d.shop_id and h.device_id=d.id
    cross join lateral (select
      exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id
        where a.shop_id=d.shop_id and a.device_id=d.id and m.role='worker' and m.revoked_at is null) enrolled,
      exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id
        where a.shop_id=d.shop_id and a.device_id=d.id and m.user_id=h.actor_user_id and m.id=h.membership_id
          and m.role='worker' and m.revoked_at is null) valid_head) enrollment
    cross join lateral (select case when h.device_id is null or not enrollment.valid_head then 'UNKNOWN'
      when asof-h.observed_at<=interval '15 minutes' then 'CURRENT'
      when asof-h.observed_at<=interval '60 minutes' then 'RECENT' else 'STALE' end freshness) fresh
    where d.shop_id=p_shop_id
      and exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id
        where a.shop_id=d.shop_id and a.device_id=d.id and m.role='worker')
      and (fresh.freshness<>'CURRENT' or coalesce(h.pending_count,0)>0 or not enrollment.enrolled)
  ), all_items as (select item from op_items union all select item from cash_items union all select item from basis_items union all select item from closing_items union all select item from stock_items
    union all select item from deposit_items union all select item from stock_level_items union all select item from threshold_items
    union all select item from excess_items union all select item from credit_items union all select item from discrepancy_items union all select item from freshness_items),
  ranked as (select item,
      case item->>'severity' when 'CRITICAL' then 1 when 'ACTION_REQUIRED' then 2 when 'WARNING' then 3 else 4 end severity_rank,
      case when item->>'type' in ('A3','A4','W1','W6') or (item->>'type' in ('C1','A1','A2','W7') and item->>'effectRisk' in ('POSSIBLE_CASH_CUSTODY','POSSIBLE_EXTERNAL_PAYMENT','POSSIBLE_COMBINED')) then 1
        when item->>'type' in ('A6','A7','A8') then 2 when item->>'type' in ('C1','A1','A2','W7') then 3
        when item->>'type' in ('A9','W4') then 4 when item->>'type' in ('W2','W3','I1') then 5 else 6 end category_rank,
      (item->>'openedAt')::timestamptz opened_at,item->>'attentionId' attention_id from all_items),
  bounded as (select * from ranked where cursor_time is null or (severity_rank,category_rank,opened_at,attention_id)>(cursor_severity,cursor_category,cursor_time,cursor_id)
    order by severity_rank,category_rank,opened_at,attention_id limit lim+1),
  numbered as (select bounded.*,row_number() over(order by severity_rank,category_rank,opened_at,attention_id) rn from bounded),
  totals as (select count(*)::integer open_parents,
      count(*) filter(where item->>'severity'='CRITICAL')::integer critical,
      count(*) filter(where item->>'severity'='ACTION_REQUIRED')::integer action_required,
      count(*) filter(where item->>'severity'='WARNING')::integer warning,
      count(*) filter(where item->>'severity'='INFORMATIONAL')::integer informational,
      count(*) filter(where item->>'severity' in ('CRITICAL','ACTION_REQUIRED'))::integer actionable,
      count(*) filter(where category_rank=1)::integer cash_integrity,count(*) filter(where category_rank=2)::integer stock_integrity,
      count(*) filter(where category_rank=3)::integer unresolved_operations,count(*) filter(where category_rank=4)::integer credit,
      count(*) filter(where category_rank=5)::integer stock_level,count(*) filter(where category_rank=6)::integer freshness,
      count(*) filter(where item->>'effectRisk'='NO_EXTERNAL_EFFECT')::integer no_effect,
      count(*) filter(where item->>'effectRisk'='POSSIBLE_CASH_CUSTODY')::integer cash_effect,
      count(*) filter(where item->>'effectRisk'='POSSIBLE_EXTERNAL_PAYMENT')::integer payment_effect,
      count(*) filter(where item->>'effectRisk'='POSSIBLE_PHYSICAL_GOODS')::integer physical_effect,
      count(*) filter(where item->>'effectRisk'='POSSIBLE_COMBINED')::integer combined_effect,
      count(*) filter(where item->>'effectRisk'='UNKNOWN_EFFECT')::integer unknown_effect from ranked)
  select coalesce((select jsonb_agg(item order by severity_rank,category_rank,opened_at,attention_id) filter(where rn<=lim) from numbered),'[]'::jsonb),
    totals.open_parents,
    (select jsonb_build_object('severityRank',severity_rank,'categoryRank',category_rank,'openedAt',opened_at,'attentionId',attention_id) from numbered where rn=lim and exists(select 1 from numbered where rn=lim+1)),
    jsonb_build_object('openParents',totals.open_parents,'critical',totals.critical,'actionRequired',totals.action_required,'warning',totals.warning,'informational',totals.informational,'actionable',totals.actionable,
      'categories',jsonb_build_object('cashIntegrity',totals.cash_integrity,'stockIntegrity',totals.stock_integrity,'unresolvedOperations',totals.unresolved_operations,'credit',totals.credit,'stockLevel',totals.stock_level,'freshness',totals.freshness),
      'effectRisk',jsonb_build_object('NO_EXTERNAL_EFFECT',totals.no_effect,'POSSIBLE_CASH_CUSTODY',totals.cash_effect,'POSSIBLE_EXTERNAL_PAYMENT',totals.payment_effect,'POSSIBLE_PHYSICAL_GOODS',totals.physical_effect,'POSSIBLE_COMBINED',totals.combined_effect,'UNKNOWN_EFFECT',totals.unknown_effect))
    into items,total_items,next_cursor,totals_json from totals;
  return jsonb_build_object('asOf',asof,'status','AVAILABLE','items',items,'count',total_items,'totals',totals_json,'hasMore',next_cursor is not null,'nextCursor',next_cursor);
end $function$;

CREATE OR REPLACE FUNCTION private.owner_recent_credit_sales(p_shop_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare sale_row record; credit_cents numeric; result jsonb:='[]'::jsonb; found_count integer:=0;
begin
  for sale_row in
    select s.id,s.shop_session_id,s.recorded_at,s.total_cents
    from public.sales s where s.shop_id=p_shop_id order by s.recorded_at desc,s.id desc
  loop
    select sum(sp.amount_cents::numeric) into credit_cents from public.sale_payments sp
      where sp.shop_id=p_shop_id and sp.sale_id=sale_row.id and sp.method='credit';
    if credit_cents is not null then
      select coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='credit'),0::numeric)
        into credit_cents from private.effective_sale_tenders(p_shop_id,sale_row.id) t;
      result:=result||jsonb_build_array(jsonb_build_object('saleId',sale_row.id,'sessionId',sale_row.shop_session_id,
        'recordedAt',sale_row.recorded_at,'grossCents',sale_row.total_cents::text,'creditCents',credit_cents::text));
      found_count:=found_count+1;
      exit when found_count=20;
    end if;
  end loop;
  return result;
end $function$;

CREATE OR REPLACE FUNCTION public.owner_sales_summary(p_shop_id uuid, p_window text DEFAULT 'TODAY'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb; gross numeric; tx bigint; cash numeric; card numeric; credit numeric; unknown_tender numeric;
  products_by_quantity jsonb; products_by_revenue jsonb; recent jsonb; correction_risk boolean;
begin
  result:=public.owner_sales_summary_sprint12(p_shop_id,p_window);
  if result->>'status'<>'AVAILABLE' then return result; end if;
  with chosen as (
    select (s->>'sessionId')::uuid session_id from jsonb_array_elements(result->'sessions') s
  ), rows as (
    select sale.*,op.payload_version,op.actor_role,t.cash,t.card,t.credit
    from public.sales sale join chosen c on c.session_id=sale.shop_session_id
    join public.operations op on op.shop_id=sale.shop_id and op.operation_id=sale.operation_id
    cross join lateral (
      select coalesce(sum(amount_cents::numeric) filter(where method='cash'),0) cash,
        coalesce(sum(amount_cents::numeric) filter(where method='card'),0) card,
        coalesce(sum(amount_cents::numeric) filter(where method='credit'),0) credit
      from public.sale_payments p where p.shop_id=sale.shop_id and p.sale_id=sale.id
    ) t
    where sale.shop_id=p_shop_id
  )
  select coalesce(sum(r.total_cents::numeric),0),count(*)::bigint,
    coalesce(sum(r.cash),0)+coalesce((select sum(t.amount_cents::numeric*t.direction) from public.sale_amendment_tenders t
      join public.sale_amendments a on a.shop_id=t.shop_id and a.id=t.amendment_id
      join chosen c on c.session_id=a.event_session_id where t.shop_id=p_shop_id and t.tender_type='cash'),0),
    coalesce(sum(r.card),0)+coalesce((select sum(t.amount_cents::numeric*t.direction) from public.sale_amendment_tenders t
      join public.sale_amendments a on a.shop_id=t.shop_id and a.id=t.amendment_id
      join chosen c on c.session_id=a.event_session_id where t.shop_id=p_shop_id and t.tender_type='card'),0),
    coalesce(sum(case when r.payload_version=3 then r.credit else 0 end),0)+
    coalesce((select sum(t.amount_cents::numeric*t.direction) from public.sale_amendment_tenders t
      join public.sale_amendments a on a.shop_id=t.shop_id and a.id=t.amendment_id
      join chosen c on c.session_id=a.event_session_id where t.shop_id=p_shop_id and t.tender_type='credit'),0),
    coalesce(sum(case when r.payload_version=1 then greatest(r.total_cents::numeric-r.cash-r.card,0) else 0 end),0)
  into gross,tx,cash,card,credit,unknown_tender from rows r;
  select coalesce(jsonb_agg(jsonb_build_object('productId',q.product_id,'productName',q.product_name,
      'unitCode',q.unit_code,'quantityThousandths',q.quantity_thousandths::text,'grossSalesCents',q.gross_cents::text)
      order by q.quantity_thousandths desc,q.product_id),'[]'::jsonb)
  into products_by_quantity
  from (select e.product_id,max(e.product_name) product_name,e.unit_code,(sum(e.quantity)*1000)::bigint quantity_thousandths,
      sum(e.line_total_cents::numeric) gross_cents
    from (
      select l.product_id,l.product_name,l.unit_code,l.quantity quantity,l.line_total_cents::numeric line_total_cents
      from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id
      join jsonb_array_elements(result->'sessions') as session_row(value)
        on (session_row.value->>'sessionId')::uuid=s.shop_session_id
      where l.shop_id=p_shop_id
      union all
      select l.product_id,l.product_name,l.unit_code,
        l.quantity*case when l.line_role='reversed' then -1 else 1 end,
        l.line_total_cents::numeric*case when l.line_role='reversed' then -1 else 1 end
      from public.sale_amendment_lines l join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
      join jsonb_array_elements(result->'sessions') as session_row(value)
        on (session_row.value->>'sessionId')::uuid=a.event_session_id
      where l.shop_id=p_shop_id
    ) e
    group by e.product_id,e.unit_code
    having sum(e.quantity)<>0 or sum(e.line_total_cents)<>0
    order by sum(e.quantity) desc,e.product_id limit 20) q;
  select coalesce(jsonb_agg(jsonb_build_object('productId',q.product_id,'productName',q.product_name,
      'unitCode',q.unit_code,'quantityThousandths',q.quantity_thousandths::text,'grossSalesCents',q.gross_cents::text)
      order by q.gross_cents desc,q.product_id),'[]'::jsonb)
  into products_by_revenue
  from (select e.product_id,max(e.product_name) product_name,e.unit_code,(sum(e.quantity)*1000)::bigint quantity_thousandths,
      sum(e.line_total_cents::numeric) gross_cents
    from (
      select l.product_id,l.product_name,l.unit_code,l.quantity quantity,l.line_total_cents::numeric line_total_cents
      from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id
      join jsonb_array_elements(result->'sessions') as session_row(value)
        on (session_row.value->>'sessionId')::uuid=s.shop_session_id
      where l.shop_id=p_shop_id
      union all
      select l.product_id,l.product_name,l.unit_code,
        l.quantity*case when l.line_role='reversed' then -1 else 1 end,
        l.line_total_cents::numeric*case when l.line_role='reversed' then -1 else 1 end
      from public.sale_amendment_lines l join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
      join jsonb_array_elements(result->'sessions') as session_row(value)
        on (session_row.value->>'sessionId')::uuid=a.event_session_id
      where l.shop_id=p_shop_id
    ) e
    group by e.product_id,e.unit_code
    having sum(e.quantity)<>0 or sum(e.line_total_cents)<>0
    order by sum(e.line_total_cents) desc,e.product_id limit 20) q;
  select coalesce(jsonb_agg(jsonb_build_object('saleId',r.id,'sessionId',r.shop_session_id,'recordedAt',r.recorded_at,
      'grossCents',r.total_cents::text,'cashCents',r.cash::text,'cardCents',r.card::text,
      'creditCents',(case when r.payload_version=3 then r.credit else 0 end)::text,
      'unallocatedTenderCents',(case when r.payload_version=1 then greatest(r.total_cents::numeric-r.cash-r.card,0) else 0 end)::text,
      'actorRole',r.actor_role::text) order by r.recorded_at desc,r.id desc),'[]'::jsonb)
  into recent
  from (select sale.*,op.payload_version,op.actor_role,t.cash,t.card,t.credit
    from public.sales sale join jsonb_array_elements(result->'sessions') as session_row(value)
      on (session_row.value->>'sessionId')::uuid=sale.shop_session_id
    join public.operations op on op.shop_id=sale.shop_id and op.operation_id=sale.operation_id
    cross join lateral (select coalesce(sum(p.amount_cents::numeric) filter(where p.method='cash'),0) cash,
        coalesce(sum(p.amount_cents::numeric) filter(where p.method='card'),0) card
      from public.sale_payments p where p.shop_id=sale.shop_id and p.sale_id=sale.id) raw_t
    cross join lateral (select raw_t.cash,raw_t.card,
        coalesce((select sum(e.amount_cents::numeric) from private.effective_sale_tenders(sale.shop_id,sale.id) e
          where e.tender_type='credit'),0::numeric) credit) t
    where sale.shop_id=p_shop_id order by sale.recorded_at desc,sale.id desc limit 20) r;
  select exists(select 1 from public.operations o join jsonb_array_elements(result->'sessions') as session_row(value)
      on (session_row.value->>'sessionId')::uuid=o.shop_session_id
    where o.shop_id=p_shop_id and o.operation_type='sale.correct' and o.state in ('rejected','needs_attention')
      and private.owner_operation_effect_risk(o.shop_id,o.operation_id,o.operation_type)<>'NO_EXTERNAL_EFFECT') into correction_risk;
  result:=jsonb_set(result,'{grossSalesCents}',to_jsonb(gross::text),true);
  result:=jsonb_set(result,'{transactionCount}',to_jsonb(tx),true);
  result:=jsonb_set(result,'{cashCents}',to_jsonb(cash::text),true);
  result:=jsonb_set(result,'{cardCents}',to_jsonb(card::text),true);
  result:=jsonb_set(result,'{creditCents}',to_jsonb(credit::text),true);
  result:=jsonb_set(result,'{unallocatedTenderCents}',to_jsonb(unknown_tender::text),true);
  result:=jsonb_set(result,'{averageBasketNumeratorCents}',to_jsonb(gross::text),true);
  result:=jsonb_set(result,'{averageBasketDenominator}',to_jsonb(tx),true);
  result:=jsonb_set(result,'{topProductsByQuantity}',products_by_quantity,true);
  result:=jsonb_set(result,'{topProductsByRevenue}',products_by_revenue,true);
  result:=jsonb_set(result,'{recentSales}',recent,true);
  if correction_risk then result:=jsonb_set(result,'{quality}','"NEEDS_ATTENTION"'::jsonb,true); end if;
  return result;
end
$function$;

-- Exact object/classification registry for direct readers, helper consumers,
-- history/provenance readers, and narrowly approved direct-source exceptions.
-- Catalog discovery follows source and canonical helper/view references; it
-- does not assume every registered history/command object reads a table.
create table private.credit_consumer_registry (
  consumer_signature text primary key,
  classification text not null check (classification in
    ('canonical_ledger','canonical_event','canonical_helper','ledger_consumer','effective_sale','session_activity','history_integrity','independent_conservation',
     'repayment_history','trusted_guard','approved_direct_source_exception'))
);
insert into private.credit_consumer_registry(consumer_signature,classification) values
 ('private.credit_obligation_ledger(uuid,uuid)','canonical_ledger'),
 ('private.credit_decrement_events(uuid,uuid)','canonical_event'),
 ('private.check_credit_settlement_conservation()','independent_conservation'),
 ('private.credit_position_current(uuid,uuid)','ledger_consumer'),
 ('private.locked_customer_credit_position(uuid,uuid)','ledger_consumer'),
 ('private.credit_delinquency_state(uuid,uuid,date)','ledger_consumer'),
 ('private.credit_delinquency_state_now(uuid,uuid)','ledger_consumer'),
 ('private.customer_credit_state(uuid,uuid,date)','ledger_consumer'),
 ('private.customer_credit_state_now(uuid,uuid)','ledger_consumer'),
 ('private.read_customer_credit_position(uuid)','ledger_consumer'),
 ('public.get_customer_credit_position(uuid,uuid)','ledger_consumer'),
 ('private.read_credit_obligations(uuid)','ledger_consumer'),
 ('public.list_customer_credit_obligations(uuid,uuid,text,integer,text)','ledger_consumer'),
 ('public.owner_credit_summary(uuid)','ledger_consumer'),
 ('public.owner_attention_page(uuid,integer,jsonb)','ledger_consumer'),
 ('public.create_sale(jsonb)','ledger_consumer'),
 -- This writer uses the canonical checked ledger; its subtraction is the
 -- requested repayment remainder, not a reconstructed outstanding balance.
 ('public.record_credit_repayment(jsonb)','approved_direct_source_exception'),
 ('private.read_sale_tender_view()','effective_sale'),
 ('private.owner_recent_credit_sales(uuid)','effective_sale'),
 ('public.owner_sales_summary(uuid,text)','session_activity'),
 ('private.assert_repayment_operation(uuid,uuid)','history_integrity'),
 ('private.guard_legacy_after_repayment()','history_integrity'),
 ('public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)','history_integrity'),
 ('public.reserve_credit_sale_operation(uuid,uuid,text,integer)','history_integrity'),
 ('public.resolve_credit_sale(uuid,uuid)','history_integrity'),
 ('public.get_credit_repayment_detail(uuid,uuid)','repayment_history'),
 ('public.list_customer_credit_repayments(uuid,uuid,integer,text)','repayment_history'),
 ('private.read_credit_repayments(uuid)','repayment_history'),
 ('public.credit_obligation_view','ledger_consumer'),
 ('private.guard_credit_fact_insert()','trusted_guard'),
 ('private.assert_cash_operation(uuid,uuid)','trusted_guard'),
 ('private.guard_repayment_fact()','trusted_guard'),
 ('private.guard_credit_obligation_reduction()','trusted_guard'),
 ('public.credit_repayment_view','repayment_history'),
 ('public.owner_activity_page(uuid,integer,jsonb)','session_activity'),
 ('private.checked_credit_obligation_ledger(uuid,uuid)','canonical_helper'),
 ('private.assert_customer_credit_ledger(uuid,uuid)','canonical_helper'),
 ('private.check_cash_operation_commit()','trusted_guard'),
 ('private.check_repayment_operation_commit()','trusted_guard'),
 ('public.customer_credit_position_view','ledger_consumer'),
 ('public.owner_home_summary(uuid)','ledger_consumer');
revoke all on private.credit_consumer_registry from public,anon,authenticated,service_role;

-- Local integration suites install narrowly scoped RPC wrappers that delegate to
-- canonical credit consumers. Keep those temporary identities explicit without
-- weakening the production consumer registry. This table is empty after reset.
create table private.credit_consumer_test_registry (
  consumer_signature text primary key,
  classification text not null check (classification in
    ('canonical_ledger','canonical_event','canonical_helper','ledger_consumer','effective_sale','session_activity','history_integrity','independent_conservation',
     'repayment_history','trusted_guard','approved_direct_source_exception'))
);
revoke all on private.credit_consumer_test_registry from public,anon,authenticated,service_role;

create function private.scan_unclassified_credit_balance()
returns table(function_signature text,formula_class text)
language sql stable security definer set search_path='' as $function$
  with definitions as (
    select pg_catalog.format('%I.%I(%s)',n.nspname,p.proname,
        pg_catalog.replace(pg_catalog.oidvectortypes(p.proargtypes),', ',',')) identity,
      pg_catalog.lower(p.prosrc) definition,
      p.oid in ('private.credit_obligation_ledger(uuid,uuid)'::regprocedure,
        'private.check_credit_settlement_conservation()'::regprocedure) canonical
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('private','public') and p.prokind in ('f','p')
      and p.proname not in ('scan_unclassified_credit_balance','credit_catalog_consumer_signatures',
        'credit_catalog_consumer_discovery',
        'assert_sprint13_2a_capabilities')
    union all
    select n.nspname||'.'||c.relname,pg_catalog.lower(pg_catalog.pg_get_viewdef(c.oid,true)),false
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('private','public') and c.relkind in ('v','m')
  ), candidates as (
    select identity,definition,
      definition ~ 'credit_repayment_allocations' allocation_source,
      definition ~ 'credit_repayments' repayment_header_source,
      definition ~ 'credit_obligation_reductions' reduction_source,
      definition ~ '\mcredit_obligation_view\M' view_source
    from definitions
    where not canonical
      -- A reconstruction needs an obligation balance source and at least one
      -- immutable settlement source.  Examine the whole routine body so local
      -- assignments and renamed PL/pgSQL variables cannot hide the relationship.
      -- This deliberately reports candidates conservatively; the exact registry
      -- and narrowly approved canonical/direct-source exceptions decide whether
      -- a candidate is permitted.  It is not a proof of arbitrary SQL semantics.
      and definition ~ '\m(credit_obligations|credit_obligation_view)\M'
      and (definition ~ '\m(credit_repayment_allocations|credit_repayments|credit_obligation_reductions)\M'
        or definition ~ '\mcredit_obligation_view\M')
      and definition ~ '[[:alnum:]_)][[:space:]]*-[[:space:]]*[[:alnum:]_(]'
      and (definition ~ '\m(original_cents|remaining_cents|allocated|outstanding|balance|total)\M'
        or definition ~ '\m(amount_cents)\M')
  )
  select identity,case when view_source then 'view_based_reconstruction'
    when allocation_source and repayment_header_source and reduction_source then 'repayment_header_allocation_and_reduction'
    when allocation_source and reduction_source then 'allocation_and_reduction'
    when repayment_header_source and reduction_source then 'repayment_header_and_reduction'
    when allocation_source then 'allocation_only'
    when repayment_header_source then 'repayment_header_only'
    else 'reduction_only' end
  from candidates c
  where not exists (
    select 1 from private.credit_consumer_registry r
    where r.consumer_signature=c.identity
      and r.classification in ('canonical_ledger','canonical_helper','independent_conservation',
        'approved_direct_source_exception')
  )
$function$;
revoke all on function private.scan_unclassified_credit_balance()
  from public,anon,authenticated,service_role;

create function private.credit_catalog_consumer_discovery()
returns table(consumer_signature text,discovery_kind text)
language sql stable security definer set search_path='' as $function$
  with recursive definitions as (
    select p.oid,p.proname,
      pg_catalog.format('%I.%I(%s)',n.nspname,p.proname,
        pg_catalog.replace(pg_catalog.oidvectortypes(p.proargtypes),', ',',')) signature,
      pg_catalog.lower(p.prosrc) definition,false is_view
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('private','public') and p.prokind in ('f','p')
      and p.proname not in ('credit_catalog_consumer_signatures','credit_catalog_consumer_discovery',
        'scan_unclassified_credit_balance',
        'assert_sprint13_2a_capabilities')
    union all
    select c.oid,c.relname,n.nspname||'.'||c.relname,
      pg_catalog.lower(pg_catalog.pg_get_viewdef(c.oid,true)),true
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('private','public') and c.relkind in ('v','m')
  ), direct as (
    select signature,is_view,
      definition ~ '\m(credit_obligations|credit_repayments|credit_repayment_allocations|credit_obligation_reductions)\M' direct_source,
      definition ~ '\m(credit_obligation_ledger|checked_credit_obligation_ledger|assert_credit_ledger_row|assert_customer_credit_ledger|credit_decrement_events|read_credit_obligations|credit_obligation_view|credit_position_current|customer_credit_state|credit_delinquency_state|locked_customer_credit_position|read_customer_credit_position|get_customer_credit_position|customer_credit_position_view|owner_credit_summary|owner_attention_page|owner_home_summary|create_sale|record_credit_repayment)\M' helper_source
    from definitions
  ), discovered(signature,discovery_kind) as (
    select signature,case when is_view then 'view_dependency'
      when direct_source then 'direct_economic_source' else 'canonical_helper_consumer' end
    from direct where direct_source or helper_source
    union
    select d.signature,case when d.is_view then 'view_dependency' else 'transitive_helper_consumer' end
    from definitions d join discovered parent
      on d.definition ~ ('\m'||pg_catalog.split_part(pg_catalog.split_part(parent.signature,'.',2),'(',1)||'\M')
    where d.signature<>parent.signature
  ), ranked as (
    select signature,discovery_kind,
      pg_catalog.row_number() over(partition by signature order by
        case discovery_kind when 'view_dependency' then 1 when 'direct_economic_source' then 2
          when 'canonical_helper_consumer' then 3 else 4 end) preference
    from discovered
  )
  select signature,discovery_kind from ranked where preference=1
$function$;
revoke all on function private.credit_catalog_consumer_discovery() from public,anon,authenticated,service_role;

create function private.credit_catalog_consumer_signatures()
returns table(consumer_signature text)
language sql stable security definer set search_path='' as $function$
  select d.consumer_signature from private.credit_catalog_consumer_discovery() d
$function$;
revoke all on function private.credit_catalog_consumer_signatures() from public,anon,authenticated,service_role;


create function private.assert_sprint13_2a_capabilities()
returns void language plpgsql security definer set search_path='' as $function$
declare spec record;
begin
  if to_regclass('private.credit_obligation_reductions') is null
    or not (select relrowsecurity and relforcerowsecurity from pg_catalog.pg_class
      where oid='private.credit_obligation_reductions'::regclass)
    or exists(select 1 from unnest(array['anon','authenticated','service_role']) role_name
      cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) privilege_name
      where has_table_privilege(role_name,'private.credit_obligation_reductions',privilege_name))
    or (select count(*) from pg_catalog.pg_attribute a
      where a.attrelid='private.credit_obligation_reductions'::regclass and a.attnotnull
      and a.attname in ('shop_id','customer_id','obligation_id','sale_id','sale_amendment_id','amount_cents','recorded_at'))<>7
    or not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='private.credit_obligation_reductions'::regclass
      and c.contype='c' and c.convalidated and pg_catalog.pg_get_constraintdef(c.oid) like '%amount_cents > 0%')
    or not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='private.credit_obligation_reductions'::regclass
      and c.contype='f' and c.convalidated and pg_catalog.pg_get_constraintdef(c.oid) like
        'FOREIGN KEY (shop_id, customer_id, obligation_id, sale_id) REFERENCES public.credit_obligations(shop_id, customer_id, id, sale_id)%')
    or not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='private.credit_obligation_reductions'::regclass
      and c.contype='f' and c.convalidated and pg_catalog.pg_get_constraintdef(c.oid) like
        'FOREIGN KEY (shop_id, sale_amendment_id, sale_id) REFERENCES public.sale_amendments(shop_id, id, sale_id)%')
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.credit_obligation_reductions'::regclass
      and t.tgname='credit_obligation_reductions_guard' and t.tgenabled='O')
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.credit_obligation_reductions'::regclass
      and t.tgname='credit_obligation_reductions_no_truncate' and t.tgenabled='O')
    or (select count(*) from pg_catalog.pg_trigger t where t.tgname='credit_settlement_conservation_guard'
      and t.tgenabled='O' and t.tgdeferrable and t.tginitdeferred
      and t.tgrelid in ('public.credit_repayments'::regclass,'public.credit_repayment_allocations'::regclass,
        'private.credit_obligation_reductions'::regclass))<>3
    or exists(select 1 from pg_catalog.pg_trigger t where t.tgname='credit_allocation_deferred_guard')
    or to_regprocedure('private.check_credit_allocation_commit()') is not null
    or (select provolatile from pg_catalog.pg_proc where oid='private.check_credit_settlement_conservation()'::regprocedure)<>'v'
    or (select ordinal_position from information_schema.columns where table_schema='public'
      and table_name='sale_tender_view' and column_name='credit_amount_cents')<>11
    or exists(select 1 from public.operation_types where code='sale.refund')
    or exists(select 1 from private.scan_unclassified_credit_balance())
    or exists(select 1 from private.credit_catalog_consumer_signatures() c
      left join private.credit_consumer_registry r using(consumer_signature)
      left join private.credit_consumer_test_registry t using(consumer_signature)
      where r.consumer_signature is null and t.consumer_signature is null)
    or exists(select 1 from unnest(array['anon','authenticated','service_role']) role_name
      where has_function_privilege(role_name,'private.scan_unclassified_credit_balance()','EXECUTE')
        or has_function_privilege(role_name,'private.credit_catalog_consumer_signatures()','EXECUTE')
        or has_function_privilege(role_name,'private.credit_catalog_consumer_discovery()','EXECUTE'))
    or exists(select 1 from private.credit_consumer_registry r
      where (position('(' in r.consumer_signature)>0 and to_regprocedure(r.consumer_signature) is null)
        or (position('(' in r.consumer_signature)=0 and to_regclass(r.consumer_signature) is null))
    or exists(select 1 from private.credit_consumer_test_registry r
      where (position('(' in r.consumer_signature)>0 and to_regprocedure(r.consumer_signature) is null)
        or (position('(' in r.consumer_signature)=0 and to_regclass(r.consumer_signature) is null))
    or exists(select 1 from private.credit_consumer_test_registry r
      left join private.credit_catalog_consumer_discovery() d using(consumer_signature)
      where d.consumer_signature is null)
    or (select jsonb_object_agg(consumer_signature,classification) from private.credit_consumer_registry)
      is distinct from '{
        "private.credit_obligation_ledger(uuid,uuid)":"canonical_ledger",
        "private.credit_decrement_events(uuid,uuid)":"canonical_event",
        "private.checked_credit_obligation_ledger(uuid,uuid)":"canonical_helper",
        "private.assert_customer_credit_ledger(uuid,uuid)":"canonical_helper",
        "private.check_credit_settlement_conservation()":"independent_conservation",
        "private.credit_position_current(uuid,uuid)":"ledger_consumer",
        "private.locked_customer_credit_position(uuid,uuid)":"ledger_consumer",
        "private.credit_delinquency_state(uuid,uuid,date)":"ledger_consumer",
        "private.credit_delinquency_state_now(uuid,uuid)":"ledger_consumer",
        "private.customer_credit_state(uuid,uuid,date)":"ledger_consumer",
        "private.customer_credit_state_now(uuid,uuid)":"ledger_consumer",
        "private.read_customer_credit_position(uuid)":"ledger_consumer",
        "public.get_customer_credit_position(uuid,uuid)":"ledger_consumer",
        "private.read_credit_obligations(uuid)":"ledger_consumer",
        "public.list_customer_credit_obligations(uuid,uuid,text,integer,text)":"ledger_consumer",
        "public.owner_credit_summary(uuid)":"ledger_consumer",
        "public.owner_attention_page(uuid,integer,jsonb)":"ledger_consumer",
        "public.create_sale(jsonb)":"ledger_consumer",
        "public.record_credit_repayment(jsonb)":"approved_direct_source_exception",
        "private.read_sale_tender_view()":"effective_sale",
        "private.owner_recent_credit_sales(uuid)":"effective_sale",
        "public.owner_sales_summary(uuid,text)":"session_activity",
        "private.assert_repayment_operation(uuid,uuid)":"history_integrity",
        "private.guard_legacy_after_repayment()":"history_integrity",
        "public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)":"history_integrity",
        "public.reserve_credit_sale_operation(uuid,uuid,text,integer)":"history_integrity",
        "public.resolve_credit_sale(uuid,uuid)":"history_integrity",
        "public.get_credit_repayment_detail(uuid,uuid)":"repayment_history",
        "public.list_customer_credit_repayments(uuid,uuid,integer,text)":"repayment_history",
        "private.read_credit_repayments(uuid)":"repayment_history",
        "public.credit_obligation_view":"ledger_consumer",
        "private.guard_credit_fact_insert()":"trusted_guard",
        "private.assert_cash_operation(uuid,uuid)":"trusted_guard",
        "private.guard_repayment_fact()":"trusted_guard",
        "private.guard_credit_obligation_reduction()":"trusted_guard",
        "private.check_cash_operation_commit()":"trusted_guard",
        "private.check_repayment_operation_commit()":"trusted_guard",
        "public.customer_credit_position_view":"ledger_consumer",
        "public.owner_home_summary(uuid)":"ledger_consumer",
        "public.credit_repayment_view":"repayment_history",
        "public.owner_activity_page(uuid,integer,jsonb)":"session_activity"
      }'::jsonb
    or exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname in ('private','public') and p.oid<>'private.assert_sprint13_2a_capabilities()'::regprocedure
      and p.prosrc like '%set_config(''avyl.credit_reduction_write''%')
    or (select count(*) from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname in ('private','public') and p.oid<>'private.assert_sprint13_2a_capabilities()'::regprocedure
      and p.prosrc like '%avyl.credit_reduction_write%')<>1
  then raise exception 'sprint13_2a_capabilities_incomplete' using errcode='P0001'; end if;
  for spec in select * from (values
    ('private.credit_obligation_ledger(uuid,uuid)','774d474f5c44b0168d4e75ef8ebc833da9fb837d1c2a9397bd7c09d9c8f5bd9a'),
    ('private.checked_credit_obligation_ledger(uuid,uuid)','e2c4226baf56914898cb672b5bd36744ef442c6eb2dee9de36fc3f743db0fd85'),
    ('private.credit_decrement_events(uuid,uuid)','d18870013b9c6840a8ef2b8368c7eb805f9c8663d43654ccc655e060256da345'),
    ('private.assert_credit_ledger_row(boolean)','72573e6e37b0893baa6f528c9c0f41a93fe66cabceeed0a3f8960e2e70fb575b'),
    ('private.assert_customer_credit_ledger(uuid,uuid)','cc375e6b3ae77ca6f34e55cc942a4ada01b6abf58ecc79014035687978bb1ed6'),
    ('private.check_credit_settlement_conservation()','71a6e3498b195a84b653aeef5ac069e24c9cf963930e336d90a0f2332990e024'),
    ('private.guard_repayment_fact()','cd6c29c6185c04bfba583231068f3986ffba328a10053e7dec846f17f7c1670d'),
    ('private.guard_credit_obligation_reduction()','1dddd1b0e224c42746fe370884a1beaa17a77625abc08c25f910fd9dda01de6a'),
    ('private.credit_position_current(uuid,uuid)','1c02cb0a9902bbead6ffa9af3820040e2b243d65d0861795fbd50d11743fdb3d'),
    ('private.customer_credit_state(uuid,uuid,date)','db9e564279e524a9d3ddff87a915e4fb567ad9656ade85c49a2726cf362bf60c'),
    ('private.credit_delinquency_state(uuid,uuid,date)','74283cfd0d7f2e9e069dcd45cf0f1947b91c0e95d0bcf0f787a2962f44f77adc'),
    ('private.read_credit_obligations(uuid)','1ee0385b85fb21ee0d94b451af764377960e5cb68a4b7a477bbbf64c04c5689f'),
    ('public.list_customer_credit_obligations(uuid,uuid,text,integer,text)','bee7b4f25744edb21cecc4666e3855606c19432606f3071483ec8344a1b4a45c'),
    ('public.create_sale(jsonb)','af4565ee4139a590b06ec45acef4d979864f8633f84df239bc772e47f7d7ed34'),
    ('public.record_credit_repayment(jsonb)','b8aa381e0a19d83be675a3d1f9f5c1151eb2c2387cbc6f21d010c2b2be6fe5ac'),
    ('public.owner_credit_summary(uuid)','dc227b65349e35596e535fa5fafe20cb600da0f3fd57d3dbfb004c12d85092de'),
    ('public.owner_attention_page(uuid,integer,jsonb)','56aed6329e339547880ce5e69b636c54c506fb79f902e2fd1e1e585216f2d099'),
    ('public.owner_sales_summary(uuid,text)','b7b3fc95955285fddf9cfef4e309fe226498851f7e36238d777b050b27cb0e2c'),
    ('private.owner_recent_credit_sales(uuid)','e8cf7b8b9a49f503d345b4e196ed53316f91f3a97c69980e1509968de0e690cb'),
    ('private.scan_unclassified_credit_balance()','c9b4e4c64e94a53ac0048a3b86e440c9aeccee8f43cf53a33d159742ab17bf71'),
    ('private.credit_catalog_consumer_signatures()','6042c88e09a4de6186637e426235cc1e298cabec1097cdc8a078058df4ba142b'),
    ('private.credit_catalog_consumer_discovery()','ba540b45bb1dc0c6efb4bb2113c4e43b799eb717b98d34e17391352f9634d48a')
  ) expected(signature,fingerprint) loop
    if extensions.digest(pg_catalog.pg_get_functiondef(spec.signature::regprocedure),'sha256')
       is distinct from pg_catalog.decode(spec.fingerprint,'hex') then
      raise exception 'sprint13_2a_function_drift:%',spec.signature using errcode='P0001';
    end if;
  end loop;
end $function$;
revoke all on function private.assert_sprint13_2a_capabilities() from public,anon,authenticated,service_role;

alter function private.assert_closing_regime_capabilities() rename to assert_closing_regime_capabilities_sprint132a_pre;
revoke all on function private.assert_closing_regime_capabilities_sprint132a_pre()
  from public,anon,authenticated,service_role;
create function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path='' as $function$
begin
  perform private.assert_closing_regime_capabilities_sprint132a_pre();
  perform private.assert_sprint13_2a_capabilities();
end $function$;
revoke all on function private.assert_closing_regime_capabilities() from public,anon,authenticated,service_role;
grant execute on function private.assert_closing_regime_capabilities() to service_role;

-- 13.2B must narrow production reduction eligibility to refund amendments,
-- credit-tender reversal, same-transaction child creation, and creation_xid
-- equality.  This migration intentionally has no production reduction writer.

-- Keep the canonical owner stock projection within owner_home_summary's
-- existing statement timeout.  The lateral per-product evidence lookup
-- rescanned the full evidence set once per product; pre-aggregate the exact
-- same latest applicable ordinal once per shop instead.
create or replace function private.owner_current_stock_reconciliation(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb;
begin
  with evidence as materialized (
    select e.shop_id,e.product_id,e.shop_count_ordinal
    from private.stock_supersession_evidence e
    where e.shop_id=p_shop_id
  ), latest_applicable as materialized (
    select e.product_id,max(e.shop_count_ordinal) shop_count_ordinal
    from evidence e group by e.product_id
  ), candidate_lines as (
    select candidate_count.id count_id,p.id product_id
    from public.products p
    left join latest_applicable latest on latest.product_id=p.id
    join public.stock_counts candidate_count on candidate_count.shop_id=p_shop_id
      and candidate_count.validity='valid'
      and candidate_count.shop_count_ordinal>=coalesce(latest.shop_count_ordinal,0)
    join public.stock_count_lines candidate_line on candidate_line.shop_id=candidate_count.shop_id
      and candidate_line.count_id=candidate_count.id and candidate_line.product_id=p.id
      and candidate_line.difference<>0
    where p.shop_id=p_shop_id
    union
    select distinct x.count_id,x.count_line_product_id product_id
    from public.stock_count_line_unresolved_ops x
    join public.stock_count_lines l on l.shop_id=x.shop_id and l.count_id=x.count_id and l.product_id=x.count_line_product_id
    join public.stock_counts c on c.shop_id=x.shop_id and c.id=x.count_id and c.validity='valid'
    where x.shop_id=p_shop_id and l.difference<>0
    union
    select distinct x.count_id,x.product_id
    from public.stock_unresolved_physical_op_association_view x
    join public.stock_count_lines l on l.shop_id=x.shop_id and l.count_id=x.count_id and l.product_id=x.product_id
    join public.stock_counts c on c.shop_id=x.shop_id and c.id=x.count_id and c.validity='valid'
    where x.shop_id=p_shop_id and l.difference<>0 and not x.represented_by_count_adjustment
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'countId',document->'countId','sessionId',document->'sessionId',
      'closingAttemptSeq',document->'closingAttemptSeq','countOrdinal',document->'countOrdinal',
      'recordedAt',document->'recordedAt','lines',(
        select coalesce(jsonb_agg(line order by line->>'productName',line->>'productId'),'[]'::jsonb)
        from jsonb_array_elements(document->'lines') line
        where line->>'state' in ('pending','pending_investigation')
      )) order by (document->>'countOrdinal')::bigint desc),'[]'::jsonb) into result
  from jsonb_array_elements(private.stock_reconciliation_counts(p_shop_id,
    array(select distinct count_id from candidate_lines))) document
  where exists(select 1 from jsonb_array_elements(document->'lines') line
    where line->>'state' in ('pending','pending_investigation'));
  return coalesce(result,'[]'::jsonb);
end $function$;
revoke all on function private.owner_current_stock_reconciliation(uuid) from public,anon,authenticated,service_role;

commit;
