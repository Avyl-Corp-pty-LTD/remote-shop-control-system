begin;

create policy cash_policy_member_read on public.cash_policies for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=cash_policies.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy expense_categories_authenticated_read on public.expense_categories for select to authenticated using(true);
create policy sale_payments_member_read on public.sale_payments for select to authenticated using
 (exists(select 1 from public.shop_memberships m join public.sales s on s.shop_id=m.shop_id where s.shop_id=sale_payments.shop_id and s.id=sale_payments.sale_id and m.user_id=(select auth.uid()) and m.revoked_at is null and (m.role='owner'::public.shop_role or s.actor_user_id=(select auth.uid()))));
create policy expenses_member_read on public.expenses for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=expenses.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy deposits_member_read on public.bank_deposits for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=bank_deposits.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy counts_member_read on public.cash_counts for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=cash_counts.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy opening_floats_member_read on public.cash_opening_floats for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=cash_opening_floats.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy cash_movements_member_read on public.cash_movements for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=cash_movements.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));

create view public.cash_movement_view with (security_invoker=true) as
 select m.id,m.shop_id,m.shop_session_id,m.operation_id,m.actor_user_id,m.ledger_seq,m.movement_type,
   m.delta_cents::text as signed_delta_cents,m.sale_payment_id,m.expense_id,m.bank_deposit_id,m.recorded_at
 from public.cash_movements m;

create view public.cash_count_view with (security_invoker=true) as
 select c.id,c.shop_id,c.shop_session_id,c.operation_id,c.actor_user_id,c.closing_attempt_seq,c.basis_cents::text,
   c.basis_source,c.movement_watermark,c.movement_net_cents::text,c.expected_cents::text,c.counted_cents::text,
   c.variance_cents::text,c.supersedes_count_id,c.recorded_at,
   not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id) as is_effective_tip,
   c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.shop_id=c.shop_id and h.session_id=c.shop_session_id and h.to_state='closing') as is_current_attempt
 from public.cash_counts c;

create view public.expense_view with (security_invoker=true) as
 select e.id,e.shop_id,e.shop_session_id,e.operation_id,e.actor_user_id,e.category_code,c.label,c.is_operating_expense,
   e.description,e.amount_cents::text,e.payment_source,e.purchase_id,e.recorded_at
 from public.expenses e join public.expense_categories c on c.code=e.category_code;

create view public.bank_deposit_view with (security_invoker=true) as
 select d.id,d.shop_id,d.shop_session_id,d.operation_id,d.actor_user_id,d.banked_on,d.policy_id,d.amount_cents::text as amount_cents,
  d.available_before_cents::text as available_before_cents,d.petty_cash_target_cents::text as petty_cash_target_cents,
  d.expected_deposit_cents::text as expected_deposit_cents,d.variance_cents::text as variance_cents,
  d.amount_cents::numeric>d.available_before_cents::numeric as exceeds_available,d.recorded_at
 from public.bank_deposits d;

create view public.sale_tender_view with (security_invoker=true) as
 select s.shop_id,s.id as sale_id,s.operation_id,s.shop_session_id,s.actor_user_id,s.total_cents::text as total_cents,
   coalesce(sum(p.amount_cents) filter(where p.method='cash'),0)::text as cash_amount_cents,
   coalesce(sum(p.amount_cents) filter(where p.method='card'),0)::text as card_amount_cents,
   (count(p.id)>0) as tender_recorded,
   (count(p.id)=0 and o.payload_version=1) as legacy_v1_untendered
 from public.sales s join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id
 left join public.sale_payments p on p.shop_id=s.shop_id and p.sale_id=s.id
 group by s.shop_id,s.id,s.operation_id,s.shop_session_id,s.actor_user_id,s.total_cents,o.payload_version;

create view public.sale_payment_view with (security_invoker=true) as
 select p.id,p.shop_id,p.sale_id,p.operation_id,p.shop_session_id,p.actor_user_id,p.method,
  p.amount_cents::text as amount_cents,p.terminal_approved,p.recorded_at
 from public.sale_payments p;
create view public.cash_policy_view with (security_invoker=true) as
 select p.id,p.shop_id,p.version_number,p.petty_cash_target_cents::text as petty_cash_target_cents,
  p.banking_weekdays,p.created_by,p.recorded_at from public.cash_policies p;
create view public.cash_opening_float_view with (security_invoker=true) as
 select f.id,f.shop_id,f.shop_session_id,f.amount_cents::text as amount_cents,f.actor_user_id,f.recorded_at
 from public.cash_opening_floats f;

create or replace view public.cash_position_view with (security_invoker=true) as
 select s.shop_id,s.id as shop_session_id,s.state,b.basis_cents::text as basis_cents,b.basis_source,
  m.movement_net_cents::text as movement_net_cents,
  case when b.basis_cents is null then null else private.cash_to_bigint(b.basis_cents::numeric+m.movement_net_cents)::text end as expected_cash_cents,
  case when b.basis_cents is null then false else b.basis_cents::numeric+m.movement_net_cents<0 end as is_negative,
  p.petty_cash_target_cents::text as petty_cash_target_cents,
  case when b.basis_cents is null or p.petty_cash_target_cents is null then null else greatest(private.cash_to_bigint(b.basis_cents::numeric+m.movement_net_cents)::numeric-p.petty_cash_target_cents::numeric,0)::text end as bankable_now_cents,
  exists(select 1 from public.cash_opening_floats f where f.shop_id=s.shop_id) as cash_control_enabled,
  m.ledger_watermark,
  coalesce(extract(dow from s.business_date)::smallint=any(p.banking_weekdays),false) as is_banking_day
 from public.shop_sessions s
 cross join lateral private.cash_session_basis(s.shop_id,s.id) b
 cross join lateral (select coalesce(sum(cm.delta_cents::numeric),0) as movement_net_cents,coalesce(max(cm.ledger_seq),0)::bigint as ledger_watermark from public.cash_movements cm where cm.shop_id=s.shop_id and cm.shop_session_id=s.id) m
 left join lateral (select cp.petty_cash_target_cents,cp.banking_weekdays from public.cash_policies cp where cp.shop_id=s.shop_id order by cp.version_number desc limit 1) p on true;

create view public.cash_session_reconciliation_view with (security_invoker=true) as
 select s.shop_id,s.id as shop_session_id,s.state,
  p.basis_cents,p.basis_source,p.movement_net_cents,p.expected_cash_cents,
  coalesce((select sum(m.amount_cents::numeric) from public.cash_movements m where m.shop_id=s.shop_id and m.shop_session_id=s.id and m.movement_type='cash_sale'),0)::text as cash_sales_cents,
  coalesce((select sum(m.amount_cents::numeric) from public.cash_movements m where m.shop_id=s.shop_id and m.shop_session_id=s.id and m.movement_type='cash_expense'),0)::text as cash_expenses_cents,
  coalesce((select sum(m.amount_cents::numeric) from public.cash_movements m where m.shop_id=s.shop_id and m.shop_session_id=s.id and m.movement_type='bank_deposit'),0)::text as deposits_cents,
  c.id as effective_count_id,c.counted_cents::text as counted_cents,c.variance_cents::text as variance_cents,c.closing_attempt_seq,
  (c.id is not null and not exists(select 1 from public.cash_movements m where m.shop_id=s.shop_id and m.shop_session_id=s.id and m.ledger_seq>c.movement_watermark)) as count_valid,
  coalesce((select count(*) from public.operations o where o.shop_id=s.shop_id and o.shop_session_id=s.id and o.state in ('needs_attention','awaiting_dependencies') and o.operation_type in ('sale.create','expense.record','bank_deposit.record','cash.count')),0)::bigint as unresolved_cash_operation_count
 from public.shop_sessions s join public.cash_position_view p on p.shop_id=s.shop_id and p.shop_session_id=s.id
 left join lateral (select x.* from public.cash_counts x where x.shop_id=s.shop_id and x.shop_session_id=s.id and x.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.session_id=s.id and h.to_state='closing') and not exists(select 1 from public.cash_counts n where n.shop_id=x.shop_id and n.supersedes_count_id=x.id) limit 1) c on true;

-- Keep the query plans and security_invoker semantics of the operational views,
-- while preventing application roles from selecting raw bigint fact columns.
-- Each private definer helper exposes one fixed, text-money view and filters
-- rows by the caller's live membership. The helpers take no caller parameters.
alter view public.cash_movement_view set schema private;
alter view private.cash_movement_view rename to _cash_movement_view;
alter view public.cash_count_view set schema private;
alter view private.cash_count_view rename to _cash_count_view;
alter view public.expense_view set schema private;
alter view private.expense_view rename to _expense_view;
alter view public.bank_deposit_view set schema private;
alter view private.bank_deposit_view rename to _bank_deposit_view;
alter view public.sale_tender_view set schema private;
alter view private.sale_tender_view rename to _sale_tender_view;
alter view public.cash_position_view set schema private;
alter view private.cash_position_view rename to _cash_position_view;
alter view public.cash_session_reconciliation_view set schema private;
alter view private.cash_session_reconciliation_view rename to _cash_session_reconciliation_view;
alter view public.sale_payment_view set schema private;
alter view private.sale_payment_view rename to _sale_payment_view;
alter view public.cash_policy_view set schema private;
alter view private.cash_policy_view rename to _cash_policy_view;
alter view public.cash_opening_float_view set schema private;
alter view private.cash_opening_float_view rename to _cash_opening_float_view;

create function private.read_cash_movement_view() returns setof private._cash_movement_view
language sql stable security definer set search_path='' as $function$
 select v from private._cash_movement_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null)
$function$;
create function private.read_cash_count_view() returns setof private._cash_count_view
language sql stable security definer set search_path='' as $function$
 select v from private._cash_count_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null)
$function$;
create function private.read_expense_view() returns setof private._expense_view
language sql stable security definer set search_path='' as $function$
 select v from private._expense_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null)
$function$;
create function private.read_bank_deposit_view() returns setof private._bank_deposit_view
language sql stable security definer set search_path='' as $function$
 select v from private._bank_deposit_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null)
$function$;
create function private.read_sale_tender_view() returns setof private._sale_tender_view
language sql stable security definer set search_path='' as $function$
 select v from private._sale_tender_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid()))
$function$;
create function private.read_cash_position_view(target_shop uuid) returns setof private._cash_position_view
language plpgsql stable security definer set search_path='' as $function$
begin
 if auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null) then return; end if;
 return query select (v).* from private._cash_position_view v where v.shop_id=target_shop;
end
$function$;
create function private.read_cash_session_reconciliation_view(target_shop uuid) returns setof private._cash_session_reconciliation_view
language plpgsql stable security definer set search_path='' as $function$
begin
 if auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null) then return; end if;
 return query select (v).* from private._cash_session_reconciliation_view v where v.shop_id=target_shop;
end
$function$;
create function private.read_sale_payment_view() returns setof private._sale_payment_view
language sql stable security definer set search_path='' as $function$
 select v from private._sale_payment_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid()))
$function$;
create function private.read_cash_policy_view() returns setof private._cash_policy_view
language sql stable security definer set search_path='' as $function$
 select v from private._cash_policy_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null)
$function$;
create function private.read_cash_opening_float_view() returns setof private._cash_opening_float_view
language sql stable security definer set search_path='' as $function$
 select v from private._cash_opening_float_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null)
$function$;

create view public.cash_movement_view with (security_invoker=true) as select (v).* from private.read_cash_movement_view() v;
create view public.cash_count_view with (security_invoker=true) as select (v).* from private.read_cash_count_view() v;
create view public.expense_view with (security_invoker=true) as select (v).* from private.read_expense_view() v;
create view public.bank_deposit_view with (security_invoker=true) as select (v).* from private.read_bank_deposit_view() v;
create view public.sale_tender_view with (security_invoker=true) as select (v).* from private.read_sale_tender_view() v;
create view public.cash_position_view with (security_invoker=true) as
 select authorized.shop_id,(v).shop_session_id,(v).state,(v).basis_cents,(v).basis_source,(v).movement_net_cents,
  (v).expected_cash_cents,(v).is_negative,(v).petty_cash_target_cents,(v).bankable_now_cents,
  (v).cash_control_enabled,(v).ledger_watermark,(v).is_banking_day from (
  select m.shop_id from public.shop_memberships m where m.user_id=auth.uid() and m.revoked_at is null
  union select s.id from public.shops s where auth.role()='service_role'
 ) authorized cross join lateral private.read_cash_position_view(authorized.shop_id) v;
create view public.cash_session_reconciliation_view with (security_invoker=true) as
 select authorized.shop_id,(v).shop_session_id,(v).state,(v).basis_cents,(v).basis_source,(v).movement_net_cents,
  (v).expected_cash_cents,(v).cash_sales_cents,(v).cash_expenses_cents,(v).deposits_cents,(v).effective_count_id,
  (v).counted_cents,(v).variance_cents,(v).closing_attempt_seq,(v).count_valid,(v).unresolved_cash_operation_count from (
  select m.shop_id from public.shop_memberships m where m.user_id=auth.uid() and m.revoked_at is null
  union select s.id from public.shops s where auth.role()='service_role'
 ) authorized cross join lateral private.read_cash_session_reconciliation_view(authorized.shop_id) v;
create view public.sale_payment_view with (security_invoker=true) as select (v).* from private.read_sale_payment_view() v;
create view public.cash_policy_view with (security_invoker=true) as select (v).* from private.read_cash_policy_view() v;
create view public.cash_opening_float_view with (security_invoker=true) as select (v).* from private.read_cash_opening_float_view() v;

grant usage on schema private to authenticated,service_role;
grant execute on function private.read_cash_movement_view(),private.read_cash_count_view(),private.read_expense_view(),
 private.read_bank_deposit_view(),private.read_sale_tender_view(),private.read_cash_position_view(uuid),
 private.read_cash_session_reconciliation_view(uuid),private.read_sale_payment_view(),private.read_cash_policy_view(),
 private.read_cash_opening_float_view() to authenticated,service_role;
revoke all on function private.read_cash_movement_view(),private.read_cash_count_view(),private.read_expense_view(),
 private.read_bank_deposit_view(),private.read_sale_tender_view(),private.read_cash_position_view(uuid),
 private.read_cash_session_reconciliation_view(uuid),private.read_sale_payment_view(),private.read_cash_policy_view(),
 private.read_cash_opening_float_view() from public,anon;

revoke select on public.sale_payments,public.expenses,public.bank_deposits,public.cash_counts,
 public.cash_opening_floats,public.cash_movements,public.cash_policies from authenticated,service_role;

grant select on public.expense_categories to authenticated,service_role;
grant select on public.cash_movement_view,public.cash_count_view,public.expense_view,public.bank_deposit_view,public.sale_tender_view,public.cash_position_view,public.cash_session_reconciliation_view,public.sale_payment_view,public.cash_policy_view,public.cash_opening_float_view to authenticated,service_role;
revoke all on public.cash_movement_view,public.cash_count_view,public.expense_view,public.bank_deposit_view,public.sale_tender_view,public.cash_position_view,public.cash_session_reconciliation_view,public.sale_payment_view,public.cash_policy_view,public.cash_opening_float_view from public,anon;

commit;
