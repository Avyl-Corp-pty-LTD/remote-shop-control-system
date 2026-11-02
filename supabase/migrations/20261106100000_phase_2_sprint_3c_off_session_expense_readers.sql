begin;

do $preflight$
begin
  if (select max(version) from supabase_migrations.schema_migrations)<>'20261106090000'
     or exists(select 1 from supabase_migrations.schema_migrations where version>'20261106090000')
     or not exists(select 1 from supabase_migrations.schema_migrations
       where version='20261106090000' and name='phase_2_sprint_3c_off_session_owner_expenses') then
    raise exception 'sprint_3c_reader_predecessor_mismatch' using errcode='P0001';
  end if;
end
$preflight$;

-- Keep the accepted V1 response untouched for existing clients. V2 is additive
-- and reads trusted stored business dates for both session-bound and
-- off-session expenses.
create function public.owner_expense_register_v2(
  p_shop_id uuid,
  p_from_date date default null,
  p_to_date_exclusive date default null,
  p_category text default null,
  p_payment_source text default null,
  p_limit integer default 50,
  p_cursor jsonb default null
)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='5s'
as $function$
declare lim integer; cursor_at timestamptz; cursor_id uuid; items jsonb; has_more boolean; next_cursor jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_from_date is not null and p_to_date_exclusive is not null and p_from_date>=p_to_date_exclusive then
    raise exception 'invalid_period' using errcode='22023';
  end if;
  if p_category is not null and not exists(select 1 from public.expense_categories c where c.code=p_category) then
    raise exception 'invalid_category' using errcode='22023';
  end if;
  if p_payment_source is not null and p_payment_source not in ('till_cash','non_till') then
    raise exception 'invalid_payment_source' using errcode='22023';
  end if;
  if p_limit is null or p_limit<1 then raise exception 'invalid_limit' using errcode='22023'; end if;
  lim:=least(p_limit,100);
  if p_cursor is not null then
    if jsonb_typeof(p_cursor)<>'object' or (select count(*) from jsonb_object_keys(p_cursor))<>2
       or not(p_cursor?'recordedAt' and p_cursor?'expenseId') then
      raise exception 'invalid_cursor' using errcode='22023';
    end if;
    begin
      cursor_at:=(p_cursor->>'recordedAt')::timestamptz;
      cursor_id:=(p_cursor->>'expenseId')::uuid;
      if cursor_at is null or cursor_id is null then raise exception 'bad cursor'; end if;
    exception when others then raise exception 'invalid_cursor' using errcode='22023'; end;
  end if;
  with rows as materialized (
    select e.id,e.shop_session_id,e.business_date,e.recorded_at,e.category_code,c.label category_label,
      c.is_operating_expense,e.payment_source,e.amount_cents::text amount_cents,e.description,
      o.actor_role::text actor_role,
      case when e.shop_session_id is null then 'OFF_SESSION_OWNER' else 'SESSION' end provenance
    from public.expenses e
    join public.expense_categories c on c.code=e.category_code
    join public.operations o on o.shop_id=e.shop_id and o.operation_id=e.operation_id
    where e.shop_id=p_shop_id
      and (p_from_date is null or e.business_date>=p_from_date)
      and (p_to_date_exclusive is null or e.business_date<p_to_date_exclusive)
      and (p_category is null or e.category_code=p_category)
      and (p_payment_source is null or e.payment_source=p_payment_source)
      and (cursor_at is null or (e.recorded_at,e.id)<(cursor_at,cursor_id))
    order by e.recorded_at desc,e.id desc limit lim+1
  ), page as (select * from rows order by recorded_at desc,id desc limit lim)
  select coalesce(jsonb_agg(jsonb_build_object(
      'expenseId',id,'sessionId',shop_session_id,'provenance',provenance,'businessDate',business_date,
      'recordedAt',recorded_at,'category',category_code,'categoryLabel',category_label,
      'isOperatingExpense',is_operating_expense,'paymentSource',payment_source,
      'amountCents',amount_cents,'description',description,'actorRole',actor_role)
      order by recorded_at desc,id desc),'[]'::jsonb),
    (select count(*)>lim from rows),
    (select jsonb_build_object('recordedAt',x.recorded_at,'expenseId',x.id)
      from page x order by x.recorded_at asc,x.id asc limit 1)
  from page
  into items,has_more,next_cursor;
  return jsonb_build_object('contractVersion',2,'asOf',clock_timestamp(),'status','AVAILABLE',
    'filters',jsonb_build_object('fromDate',p_from_date,'toDateExclusive',p_to_date_exclusive,
      'category',p_category,'paymentSource',p_payment_source),
    'definition','Recorded immutable expenses only; no corrections or reversals are inferred.',
    'items',items,'hasMore',has_more,'nextCursor',case when has_more then next_cursor else null end);
end
$function$;
alter function public.owner_expense_register_v2(uuid,date,date,text,text,integer,jsonb) owner to postgres;
revoke all on function public.owner_expense_register_v2(uuid,date,date,text,text,integer,jsonb) from public,anon,service_role;
grant execute on function public.owner_expense_register_v2(uuid,date,date,text,text,integer,jsonb) to authenticated;

create function public.owner_report_cash_v3(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare result jsonb; from_date date; to_date date; sessions integer; expense_total numeric; expense_count bigint;
  session_expense_total numeric; financial_status text;
begin
  perform private.require_owner_dashboard(p_shop_id);
  result:=public.owner_report_cash_v2(p_shop_id,p_period,p_anchor_date);
  from_date:=nullif(result->'period'->>'from','')::date;
  to_date:=nullif(result->'period'->>'toExclusive','')::date;
  sessions:=coalesce((result->'period'->>'sessionCount')::integer,0);
  select coalesce(sum(e.amount_cents::numeric),0),count(*)
    into expense_total,expense_count
  from public.expenses e join public.expense_categories c on c.code=e.category_code
  where e.shop_id=p_shop_id and e.shop_session_id is null and c.is_operating_expense
    and (from_date is null or e.business_date>=from_date)
    and (to_date is null or e.business_date<to_date);
  session_expense_total:=coalesce((result->'metrics'->'totals'->>'operatingExpenseCents')::numeric,0);
  financial_status:=case when sessions=0 and expense_count=0 then 'NO_FINANCIAL_ACTIVITY'
    when sessions=0 then 'NO_SESSIONS' else 'AVAILABLE' end;
  return result||jsonb_build_object('financialActivity',jsonb_build_object(
    'status',financial_status,'offSessionOperatingExpenseCents',expense_total::text,
    'offSessionExpenseCount',expense_count::integer,
    'totalOperatingExpenseCents',(session_expense_total+expense_total)::text));
end
$function$;
alter function public.owner_report_cash_v3(uuid,text,date) owner to postgres;
revoke all on function public.owner_report_cash_v3(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_cash_v3(uuid,text,date) to authenticated;

do $postconditions$
begin
  if not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.owner_expense_register_v2(uuid,date,date,text,text,integer,jsonb)'::regprocedure
      and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
      and p.proconfig @> array['search_path=""','statement_timeout=5s']::text[]
      and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
     or not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.owner_report_cash_v3(uuid,text,date)'::regprocedure
      and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
      and p.proconfig @> array['search_path=""','statement_timeout=10s']::text[]
      and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef(
        'public.owner_expense_register_v1(uuid,date,date,text,text,integer,jsonb)'::regprocedure),
        '''contractVersion'',1')=0
     or pg_catalog.pg_get_functiondef('public.owner_expense_register_v1(uuid,date,date,text,text,integer,jsonb)'::regprocedure)
        like '%provenance%' then
    raise exception 'sprint_3c_reader_security_or_compatibility_postcondition_failed' using errcode='P0001';
  end if;
end
$postconditions$;

commit;
