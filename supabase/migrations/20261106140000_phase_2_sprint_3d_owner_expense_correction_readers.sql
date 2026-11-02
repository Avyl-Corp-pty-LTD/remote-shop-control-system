begin;

do $preflight$
begin
  if (select max(version) from supabase_migrations.schema_migrations)<>'20261106130000'
    or not exists(select 1 from supabase_migrations.schema_migrations
      where version='20261106130000' and name='phase_2_sprint_3d_owner_expense_corrections') then
    raise exception 'sprint_3d_reader_predecessor_mismatch' using errcode='P0001';
  end if;
end
$preflight$;

-- Additive V3; the accepted V1/V2 functions and response schemas stay intact.
create function public.owner_expense_register_v3(
  p_shop_id uuid,p_from_date date default null,p_to_date_exclusive date default null,
  p_category text default null,p_payment_source text default null,p_limit integer default 50,p_cursor jsonb default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='5s'
as $function$
declare lim integer; cursor_at timestamptz; cursor_id uuid; items jsonb; has_more boolean; next_cursor jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_from_date is not null and p_to_date_exclusive is not null and p_from_date>=p_to_date_exclusive then raise exception 'invalid_period' using errcode='22023'; end if;
  if p_category is not null and not exists(select 1 from public.expense_categories c where c.code=p_category) then raise exception 'invalid_category' using errcode='22023'; end if;
  if p_payment_source is not null and p_payment_source not in ('till_cash','non_till') then raise exception 'invalid_payment_source' using errcode='22023'; end if;
  if p_limit is null or p_limit<1 then raise exception 'invalid_limit' using errcode='22023'; end if;
  lim:=least(p_limit,100);
  if p_cursor is not null then
    if jsonb_typeof(p_cursor)<>'object' or (select count(*) from jsonb_object_keys(p_cursor))<>2 or not(p_cursor?'recordedAt' and p_cursor?'expenseId') then raise exception 'invalid_cursor' using errcode='22023'; end if;
    begin cursor_at:=(p_cursor->>'recordedAt')::timestamptz; cursor_id:=(p_cursor->>'expenseId')::uuid;
      if cursor_at is null or cursor_id is null then raise exception 'bad cursor'; end if;
    exception when others then raise exception 'invalid_cursor' using errcode='22023'; end;
  end if;
  with rows as materialized (
    select e.id,e.shop_session_id,e.business_date,e.recorded_at,e.category_code,c.label category_label,
      c.is_operating_expense,e.payment_source,e.amount_cents,e.description,o.actor_role::text actor_role,o.operation_type,
      cor.id correction_id,cor.operation_id correction_operation_id,cor.correction_type,cor.reason correction_reason,cor.original_amount_cents,
      cor.original_category_code,cor.original_business_date,cor.corrected_amount_cents,cor.corrected_category_code,
      cor.amount_delta_cents,cor.correction_accounting_date,cor.recorded_at correction_recorded_at,
      cor.actor_user_id correction_actor_user_id,
      case when cor.id is null then e.amount_cents when cor.correction_type in ('erroneous_reversal','duplicate_reversal') then 0
        when cor.correction_type='amount_correction' then cor.corrected_amount_cents else e.amount_cents end effective_amount_cents,
      coalesce(cor.corrected_category_code,e.category_code) effective_category,
      (e.payment_source='non_till' and c.is_operating_expense and not c.requires_purchase and e.purchase_id is null
        and o.actor_role='owner'::public.shop_role and o.operation_type in ('expense.record','owner.expense.record_off_session')) eligible
    from public.expenses e join public.expense_categories c on c.code=e.category_code
    join public.operations o on o.shop_id=e.shop_id and o.operation_id=e.operation_id
    left join public.owner_expense_corrections cor on cor.shop_id=e.shop_id and cor.original_expense_id=e.id
    where e.shop_id=p_shop_id and (p_from_date is null or e.business_date>=p_from_date)
      and (p_to_date_exclusive is null or e.business_date<p_to_date_exclusive)
      and (p_category is null or e.category_code=p_category) and (p_payment_source is null or e.payment_source=p_payment_source)
      and (cursor_at is null or (e.recorded_at,e.id)<(cursor_at,cursor_id))
    order by e.recorded_at desc,e.id desc limit lim+1
  ), page as (select * from rows order by recorded_at desc,id desc limit lim)
  select coalesce(jsonb_agg(jsonb_build_object(
      'expenseId',id,'sessionId',shop_session_id,'provenance',case when shop_session_id is null then 'OFF_SESSION_OWNER' else 'SESSION' end,
      'businessDate',business_date,'recordedAt',recorded_at,'category',category_code,'categoryLabel',category_label,
      'isOperatingExpense',is_operating_expense,'paymentSource',payment_source,'amountCents',amount_cents::text,
      'description',description,'actorRole',actor_role,'ownerOperatingExpense',eligible,
      'effectiveAmountCents',effective_amount_cents::text,'effectiveCategory',effective_category,
      'correction',case when correction_id is null then null else jsonb_build_object(
        'correctionId',correction_id,'correctionOperationId',correction_operation_id,'correctionType',correction_type,'reason',correction_reason,
        'originalAmountCents',original_amount_cents::text,'originalCategory',original_category_code,
        'originalBusinessDate',original_business_date,'correctedAmountCents',corrected_amount_cents::text,
        'correctedCategory',corrected_category_code,'amountDeltaCents',amount_delta_cents::text,
        'accountingDate',correction_accounting_date,'recordedAt',correction_recorded_at,
        'actorUserId',correction_actor_user_id,'effectiveAmountCents',effective_amount_cents::text,
        'effectiveCategory',effective_category) end) order by recorded_at desc,id desc),'[]'::jsonb),
    (select count(*)>lim from rows),
    (select jsonb_build_object('recordedAt',x.recorded_at,'expenseId',x.id) from page x order by x.recorded_at asc,x.id asc limit 1)
  from page into items,has_more,next_cursor;
  return jsonb_build_object('contractVersion',3,'asOf',clock_timestamp(),'status','AVAILABLE',
    'filters',jsonb_build_object('fromDate',p_from_date,'toDateExclusive',p_to_date_exclusive,'category',p_category,'paymentSource',p_payment_source),
    'definition','Original immutable expenses with separately disclosed Owner bookkeeping corrections.',
    'items',items,'hasMore',has_more,'nextCursor',case when has_more then next_cursor else null end);
end
$function$;
alter function public.owner_expense_register_v3(uuid,date,date,text,text,integer,jsonb) owner to postgres;
revoke all on function public.owner_expense_register_v3(uuid,date,date,text,text,integer,jsonb) from public,anon,service_role;
grant execute on function public.owner_expense_register_v3(uuid,date,date,text,text,integer,jsonb) to authenticated;

create function public.owner_report_cash_v4(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare result jsonb; from_date date; to_date date; original_total numeric; delta_total numeric;
  correction_count bigint; category_deltas jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  result:=public.owner_report_cash_v3(p_shop_id,p_period,p_anchor_date);
  from_date:=nullif(result->'period'->>'from','')::date;
  to_date:=nullif(result->'period'->>'toExclusive','')::date;
  original_total:=coalesce((result->'financialActivity'->>'totalOperatingExpenseCents')::numeric,0);
  with selected as materialized (
    select c.* from public.owner_expense_corrections c where c.shop_id=p_shop_id
      and (from_date is null or c.correction_accounting_date>=from_date)
      and (to_date is null or c.correction_accounting_date<to_date)
  ), category_rows as (
    select original_category_code category,amount_delta_cents::numeric delta from selected where correction_type<>'category_correction'
    union all select original_category_code,-original_amount_cents::numeric from selected where correction_type='category_correction'
    union all select corrected_category_code,original_amount_cents::numeric from selected where correction_type='category_correction'
  ), grouped as (select category,sum(delta) delta from category_rows group by category having sum(delta)<>0)
  select coalesce((select sum(amount_delta_cents::numeric) from selected),0),(select count(*) from selected),
    coalesce((select jsonb_agg(jsonb_build_object('category',category,'deltaCents',delta::text) order by category) from grouped),'[]'::jsonb)
  into delta_total,correction_count,category_deltas;
  return result||jsonb_build_object('financialActivity',(result->'financialActivity')||jsonb_build_object(
    'status',case when correction_count>0 then 'AVAILABLE' else result->'financialActivity'->>'status' end,
    'expenseCorrectionActivity',jsonb_build_object('correctionCount',correction_count,
      'originalGrossExpenseCents',original_total::text,'periodAdjustmentCents',delta_total::text,
      'adjustedOperatingExpenseCents',(original_total+delta_total)::text,'categoryDeltas',category_deltas),
    'totalOperatingExpenseCents',(original_total+delta_total)::text));
end
$function$;
alter function public.owner_report_cash_v4(uuid,text,date) owner to postgres;
revoke all on function public.owner_report_cash_v4(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_cash_v4(uuid,text,date) to authenticated;

do $postconditions$
begin
  if not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.owner_expense_register_v3(uuid,date,date,text,text,integer,jsonb)'::regprocedure
    and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
    and p.proconfig @> array['search_path=""','statement_timeout=5s']::text[]
    and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
    or not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.owner_report_cash_v4(uuid,text,date)'::regprocedure
    and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
    and p.proconfig @> array['search_path=""','statement_timeout=10s']::text[]
    and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
    then raise exception 'sprint_3d_reader_contract_postcondition_failed' using errcode='P0001'; end if;
end
$postconditions$;

commit;
