begin;

-- EXPLAIN showed repayment history otherwise sorts the customer's matching rows.
create index credit_repayments_customer_history_idx
 on public.credit_repayments(shop_id,customer_id,recorded_at desc,id desc);

create function public.get_customer_credit_position(p_shop_id uuid,p_customer_id uuid)
returns jsonb language plpgsql volatile security definer set search_path=''
as $function$
declare s record;
begin
 if auth.uid() is null or not private.is_active_shop_member(p_shop_id)
  or not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then
  return jsonb_build_object('ok',false,'code','customer_unavailable');
 end if;
 select * into s from private.customer_credit_state_now(p_shop_id,p_customer_id);
 return jsonb_build_object('ok',true,'shopId',p_shop_id,'customerId',p_customer_id,
  'policyConfigured',s.policy_configured,
  'effectiveLimitCents',case when s.effective_limit_cents is null then null else trunc(s.effective_limit_cents)::text end,
  'outstandingCents',trunc(s.outstanding_cents)::text,
  'availableHeadroomCents',case when s.available_headroom_cents is null then null else trunc(s.available_headroom_cents)::text end,
  'overdueOutstandingCents',trunc(s.overdue_outstanding_cents)::text,
  'hasUnpaidOverdue',s.has_unpaid_overdue,'openObligationCount',s.open_obligation_count,
  'oldestOpenDueOn',s.oldest_open_due_on,'banActive',s.ban_active,
  'banStartedOn',s.ban_started_on,'banUntilExclusive',s.ban_until_exclusive,
  'asOfDate',s.as_of_date,'eligible',s.eligible,'eligibilityReason',s.eligibility_reason);
end $function$;
revoke all on function public.get_customer_credit_position(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_customer_credit_position(uuid,uuid) to authenticated;

create function public.list_customer_credit_obligations(
 p_shop_id uuid,p_customer_id uuid,p_status text default 'open',p_limit integer default 50,p_after_cursor text default null
) returns jsonb language plpgsql stable security definer set search_path=''
as $function$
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
  select o.*,coalesce(sum(a.amount_cents::numeric),0::numeric) allocated
  from public.credit_obligations o left join public.credit_repayment_allocations a
   on a.shop_id=o.shop_id and a.customer_id=o.customer_id and a.obligation_id=o.id
  where o.shop_id=p_shop_id and o.customer_id=p_customer_id
  group by o.shop_id,o.customer_id,o.id
 ), picked as (
  select * from rows r where (p_status='all' or r.original_cents::numeric>r.allocated)
   and (cursor_seq is null or (r.ledger_seq,r.id)>(cursor_seq,cursor_id))
  order by r.ledger_seq,r.id limit p_limit+1
 ), numbered as (select picked.*,row_number() over(order by ledger_seq,id) rn from picked)
 select coalesce(jsonb_agg(jsonb_build_object(
  'obligationId',id,'customerId',customer_id,
  'kind',case when ageing_basis='legacy_cutover_due_date' then 'legacy_opening_balance' when source='sale' then 'sale' else 'legacy_known_date' end,
  'issuedOn',issued_on,'dueOn',due_on,'originalCents',original_cents::text,'allocatedCents',allocated::text,
  'remainingCents',(original_cents::numeric-allocated)::text,'isOverdue',(original_cents::numeric-allocated)>0 and due_on<asof,
  'isFullyPaid',(original_cents::numeric-allocated)=0,'recordedAt',recorded_at,'saleId',sale_id)
  order by ledger_seq,id) filter(where rn<=p_limit),'[]'::jsonb),
  (select encode(convert_to((ledger_seq::text||':'||id::text),'UTF8'),'base64') from numbered where rn=p_limit and exists(select 1 from numbered where rn=p_limit+1))
 into page,next_cursor from numbered;
 return jsonb_build_object('ok',true,'asOfDate',asof,'items',page,'nextCursor',next_cursor);
end $function$;
revoke all on function public.list_customer_credit_obligations(uuid,uuid,text,integer,text) from public,anon,service_role;
grant execute on function public.list_customer_credit_obligations(uuid,uuid,text,integer,text) to authenticated;

create function public.list_customer_credit_repayments(
 p_shop_id uuid,p_customer_id uuid,p_limit integer default 50,p_after_cursor text default null
) returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare cursor_time timestamptz; cursor_id uuid; page jsonb; next_cursor text;
begin
 if auth.uid() is null or not private.is_active_shop_member(p_shop_id) or not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then return jsonb_build_object('ok',false,'code','customer_unavailable'); end if;
 if p_limit is null or p_limit<1 or p_limit>200 then return jsonb_build_object('ok',false,'code','invalid_input'); end if;
 if p_after_cursor is not null then begin
  cursor_time:=split_part(convert_from(decode(p_after_cursor,'base64'),'UTF8'),'|',1)::timestamptz;
  cursor_id:=split_part(convert_from(decode(p_after_cursor,'base64'),'UTF8'),'|',2)::uuid;
  if cursor_time is null or cursor_id is null then raise exception 'bad cursor'; end if;
 exception when others then return jsonb_build_object('ok',false,'code','invalid_input'); end; end if;
 with rows as (
  select r.id,r.customer_id,r.method,r.amount_cents,r.recorded_at,
   coalesce(sum(a.amount_cents::numeric),0::numeric) allocated,count(a.obligation_id)::integer allocation_count
  from public.credit_repayments r left join public.credit_repayment_allocations a on a.shop_id=r.shop_id and a.repayment_id=r.id
  where r.shop_id=p_shop_id and r.customer_id=p_customer_id
  group by r.shop_id,r.id,r.customer_id,r.method,r.amount_cents,r.recorded_at
 ), picked as (select * from rows x where cursor_time is null or (x.recorded_at,x.id)<(cursor_time,cursor_id) order by x.recorded_at desc,x.id desc limit p_limit+1), numbered as(select picked.*,row_number() over(order by recorded_at desc,id desc) rn from picked)
 select coalesce(jsonb_agg(jsonb_build_object('repaymentId',id,'customerId',customer_id,'method',method,'amountCents',amount_cents::text,'allocatedCents',allocated::text,'allocationCount',allocation_count,'recordedAt',recorded_at) order by recorded_at desc,id desc) filter(where rn<=p_limit),'[]'::jsonb),
  (select encode(convert_to((recorded_at::text||'|'||id::text),'UTF8'),'base64') from numbered where rn=p_limit and exists(select 1 from numbered where rn=p_limit+1))
 into page,next_cursor from numbered;
 return jsonb_build_object('ok',true,'items',page,'nextCursor',next_cursor);
end $function$;
revoke all on function public.list_customer_credit_repayments(uuid,uuid,integer,text) from public,anon,service_role;
grant execute on function public.list_customer_credit_repayments(uuid,uuid,integer,text) to authenticated;

create function public.get_credit_repayment_detail(p_shop_id uuid,p_repayment_id uuid)
returns jsonb language plpgsql volatile security definer set search_path=''
as $function$
declare r record; allocations jsonb;
begin
 select x.* into r from public.credit_repayments x where x.shop_id=p_shop_id and x.id=p_repayment_id
  and private.is_active_shop_member(p_shop_id);
 if not found then return jsonb_build_object('ok',false,'code','repayment_unavailable'); end if;
 select coalesce(jsonb_agg(jsonb_build_object('obligationId',a.obligation_id,'amountCents',a.amount_cents::text) order by a.allocation_seq),'[]'::jsonb)
 into allocations from public.credit_repayment_allocations a where a.shop_id=p_shop_id and a.repayment_id=p_repayment_id;
 return jsonb_build_object('ok',true,'repaymentId',r.id,'customerId',r.customer_id,'method',r.method,
  'amountCents',r.amount_cents::text,'recordedAt',r.recorded_at,'allocations',allocations);
end $function$;
revoke all on function public.get_credit_repayment_detail(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_credit_repayment_detail(uuid,uuid) to authenticated;

-- The incomplete legacy position view is removed; application readers use the RPC contract.
drop view public.customer_credit_position_view;
drop function private.read_customer_credit_position(uuid);
create function private.read_customer_credit_position(target_shop uuid)
returns table(shop_id uuid,customer_id uuid,effective_limit_cents text,outstanding_cents text,
 available_headroom_cents text,limit_configured boolean,overdue_outstanding_cents text,
 has_unpaid_overdue boolean,open_obligation_count bigint,oldest_open_due_on date,
 ban_active boolean,ban_started_on date,ban_until_exclusive date,as_of_date date,eligible boolean,eligibility_reason text)
language sql volatile security definer set search_path=''
as $function$
 select c.shop_id,c.id,s.effective_limit_cents::text,s.outstanding_cents::text,
  s.available_headroom_cents::text,s.policy_configured,s.overdue_outstanding_cents::text,
  s.has_unpaid_overdue,s.open_obligation_count,s.oldest_open_due_on,s.ban_active,
  s.ban_started_on,s.ban_until_exclusive,s.as_of_date,s.eligible,s.eligibility_reason
 from public.customers c cross join lateral private.customer_credit_state_now(c.shop_id,c.id) s
 where (target_shop is null or c.shop_id=target_shop) and private.is_active_shop_member(c.shop_id)
$function$;
revoke all on function private.read_customer_credit_position(uuid) from public,anon,authenticated,service_role;
grant execute on function private.read_customer_credit_position(uuid) to authenticated;
create view public.customer_credit_position_view with (security_invoker=true) as
 select (r).* from private.read_customer_credit_position(null::uuid) r;
revoke all on public.customer_credit_position_view from public,anon,authenticated,service_role;
grant select on public.customer_credit_position_view to authenticated;

commit;
