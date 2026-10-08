begin;

-- One SQL statement gives all position fields the same READ COMMITTED snapshot.
create function private.customer_credit_state(p_shop_id uuid,p_customer_id uuid,p_today date)
returns table(
 policy_configured boolean,effective_limit_cents numeric,outstanding_cents numeric,
 available_headroom_cents numeric,overdue_outstanding_cents numeric,
 has_unpaid_overdue boolean,open_obligation_count bigint,oldest_open_due_on date,
 ban_active boolean,ban_started_on date,ban_until_exclusive date,as_of_date date,
 eligible boolean,eligibility_reason text
)
language sql stable security definer set search_path=''
as $function$
 with policy as (
  select private.effective_credit_limit(p_shop_id,p_customer_id)::numeric as lim
 ), obligations as (
  select o.id,o.original_cents::numeric original,o.due_on,
   coalesce(sum(a.amount_cents::numeric),0::numeric) allocated
  from public.credit_obligations o
  left join public.credit_repayment_allocations a
   on a.shop_id=o.shop_id and a.customer_id=o.customer_id and a.obligation_id=o.id
  where o.shop_id=p_shop_id and o.customer_id=p_customer_id
  group by o.id,o.original_cents,o.due_on
 ), sums as (
  select coalesce(sum(original-allocated),0::numeric) outstanding,
   coalesce(sum(original-allocated) filter(where due_on<p_today),0::numeric) overdue,
   count(*) filter(where original-allocated>0)::bigint open_count,
   min(due_on) filter(where original-allocated>0) oldest_due
  from obligations
 ), delinquency as (
  select * from private.credit_delinquency_state(p_shop_id,p_customer_id,p_today)
 ), raw as (
  select policy.lim,sums.*,delinquency.overdue_outstanding,delinquency.has_unpaid_overdue,
   delinquency.ban_active,delinquency.ban_start_on,delinquency.ban_until_exclusive
  from policy cross join sums cross join delinquency
 ), classified as (
  select raw.*,
   (raw.lim is not null and raw.outstanding between 0 and 9223372036854775807::numeric) as in_range,
   case when raw.lim is null then 'credit_policy_unconfigured'
    when raw.ban_active then 'credit_ban_active'
    when raw.has_unpaid_overdue then 'credit_overdue_outstanding'
    when raw.outstanding<0 or raw.outstanding>9223372036854775807::numeric then 'credit_balance_out_of_range'
    when raw.lim<=raw.outstanding then 'credit_limit_exceeded'
    else 'eligible' end as reason
  from raw
 )
 select lim is not null,lim,outstanding,
  case when lim is null then null else greatest(lim-outstanding,0::numeric) end,
  overdue_outstanding,has_unpaid_overdue,open_count,oldest_due,
  ban_active,ban_start_on,ban_until_exclusive,p_today,
  reason='eligible',reason
 from classified
$function$;
revoke all on function private.customer_credit_state(uuid,uuid,date) from public,anon,authenticated,service_role;

create function private.customer_credit_state_now(p_shop_id uuid,p_customer_id uuid)
returns table(
 policy_configured boolean,effective_limit_cents numeric,outstanding_cents numeric,
 available_headroom_cents numeric,overdue_outstanding_cents numeric,
 has_unpaid_overdue boolean,open_obligation_count bigint,oldest_open_due_on date,
 ban_active boolean,ban_started_on date,ban_until_exclusive date,as_of_date date,
 eligible boolean,eligibility_reason text
)
language sql volatile security definer set search_path=''
as $function$
 select * from private.customer_credit_state(p_shop_id,p_customer_id,private.johannesburg_date(clock_timestamp()))
$function$;
revoke all on function private.customer_credit_state_now(uuid,uuid) from public,anon,authenticated,service_role;

commit;
