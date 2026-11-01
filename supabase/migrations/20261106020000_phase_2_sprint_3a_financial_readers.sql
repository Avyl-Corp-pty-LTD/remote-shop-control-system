begin;

-- Bounded indexes for the new owner keyset readers. These do not change grants
-- on the underlying financial tables.
create index expenses_owner_register_page_idx
  on public.expenses(shop_id,recorded_at desc,id desc);
create index sessions_owner_history_page_idx
  on public.shop_sessions(shop_id,business_date desc,opened_at desc,id desc);
create index credit_obligations_owner_customer_idx
  on public.credit_obligations(shop_id,customer_id,recorded_at desc);
create index customers_owner_credit_cursor_idx
  on public.customers(shop_id,(md5(shop_id::text||':'||id::text)),id);

create function public.owner_expense_register_v1(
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
    select e.id,e.shop_session_id,s.business_date,e.recorded_at,e.category_code,c.label category_label,
      c.is_operating_expense,e.payment_source,e.amount_cents::text amount_cents,e.description,
      o.actor_role::text actor_role
    from public.expenses e
    join public.shop_sessions s on s.shop_id=e.shop_id and s.id=e.shop_session_id
    join public.expense_categories c on c.code=e.category_code
    join public.operations o on o.shop_id=e.shop_id and o.operation_id=e.operation_id
    where e.shop_id=p_shop_id
      and (p_from_date is null or s.business_date>=p_from_date)
      and (p_to_date_exclusive is null or s.business_date<p_to_date_exclusive)
      and (p_category is null or e.category_code=p_category)
      and (p_payment_source is null or e.payment_source=p_payment_source)
      and (cursor_at is null or (e.recorded_at,e.id)<(cursor_at,cursor_id))
    order by e.recorded_at desc,e.id desc limit lim+1
  ), page as (select * from rows order by recorded_at desc,id desc limit lim)
  select coalesce(jsonb_agg(jsonb_build_object(
      'expenseId',id,'sessionId',shop_session_id,'businessDate',business_date,'recordedAt',recorded_at,
      'category',category_code,'categoryLabel',category_label,'isOperatingExpense',is_operating_expense,
      'paymentSource',payment_source,'amountCents',amount_cents,'description',description,'actorRole',actor_role)
      order by recorded_at desc,id desc),'[]'::jsonb),
    (select count(*)>lim from rows),
    (select jsonb_build_object('recordedAt',x.recorded_at,'expenseId',x.id)
      from page x order by x.recorded_at asc,x.id asc limit 1)
  from page
  into items,has_more,next_cursor;
  return jsonb_build_object('contractVersion',1,'asOf',clock_timestamp(),'status','AVAILABLE',
    'filters',jsonb_build_object('fromDate',p_from_date,'toDateExclusive',p_to_date_exclusive,
      'category',p_category,'paymentSource',p_payment_source),
    'definition','Recorded immutable expenses only; no corrections or reversals are inferred.',
    'items',items,'hasMore',has_more,'nextCursor',case when has_more then next_cursor else null end);
end
$function$;

create function public.owner_session_history_v1(p_shop_id uuid,p_limit integer default 50,p_cursor jsonb default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='5s'
as $function$
declare lim integer; cursor_business_date date; cursor_opened_at timestamptz; cursor_session_id uuid;
  items jsonb; has_more boolean; next_cursor jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_limit is null or p_limit<1 then raise exception 'invalid_limit' using errcode='22023'; end if;
  lim:=least(p_limit,100);
  if p_cursor is not null then
    if jsonb_typeof(p_cursor)<>'object' or (select count(*) from jsonb_object_keys(p_cursor))<>3
      or not(p_cursor?'businessDate' and p_cursor?'openedAt' and p_cursor?'sessionId') then
      raise exception 'invalid_cursor' using errcode='22023'; end if;
    begin
      cursor_business_date:=(p_cursor->>'businessDate')::date;
      cursor_opened_at:=(p_cursor->>'openedAt')::timestamptz;
      cursor_session_id:=(p_cursor->>'sessionId')::uuid;
      if cursor_business_date is null or cursor_opened_at is null or cursor_session_id is null then raise exception 'bad cursor'; end if;
    exception when others then raise exception 'invalid_cursor' using errcode='22023'; end;
  end if;
  with candidates as materialized (
    select s.* from public.shop_sessions s where s.shop_id=p_shop_id
      and (cursor_business_date is null or (s.business_date,s.opened_at,s.id)<(cursor_business_date,cursor_opened_at,cursor_session_id))
    order by s.business_date desc,s.opened_at desc,s.id desc limit lim+1
  ), rows as materialized (
    select s.id,s.business_date,upper(s.state::text) state,s.opened_at,s.closed_at,
      close.mode close_mode,close.cash_status,close.stock_status,
      basis.basis_source,
      countrow.id count_id,countrow.expected_cents,countrow.counted_cents,countrow.variance_cents,countrow.recorded_at count_recorded_at,
      case when countrow.id is null then 'NOT_COUNTED'
        when countrow.variance_cents=0 then 'NOT_APPLICABLE'
        else coalesce(private.cash_variance_review_state(p_shop_id,countrow.id)->>'status','OPEN') end review_state,
      (s.state in ('closing','closed') and countrow.id is null) missing_count
    from candidates s
    left join public.shop_session_closes close on close.shop_id=s.shop_id and close.session_id=s.id
    cross join lateral private.cash_session_basis(s.shop_id,s.id) basis
    left join lateral (
      select c.* from public.cash_counts c
      where c.shop_id=s.shop_id and c.shop_session_id=s.id
        and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h
          where h.shop_id=s.shop_id and h.session_id=s.id and h.to_state='closing')
        and not exists(select 1 from public.cash_counts successor where successor.shop_id=c.shop_id and successor.supersedes_count_id=c.id)
      order by c.recorded_at desc,c.id desc limit 1
    ) countrow on true
  ), page as (select * from rows order by business_date desc,opened_at desc,id desc limit lim)
  select coalesce(jsonb_agg(jsonb_build_object('sessionId',id,'businessDate',business_date,'state',state,
      'openedAt',opened_at,'closedAt',closed_at,'closeMode',close_mode,
      'cashCloseStatus',cash_status,'stockCloseStatus',stock_status,
      'basisSource',case when basis_source='no_basis' then 'none' else basis_source end,
      'expectedCashCents',expected_cents::text,'countedCashCents',counted_cents::text,
      'varianceCents',variance_cents::text,'countedAt',count_recorded_at,'reviewState',review_state,
      'missingCount',missing_count)
      order by business_date desc,opened_at desc,id desc),'[]'::jsonb),
    (select count(*)>lim from rows),
    (select jsonb_build_object('businessDate',x.business_date,'openedAt',x.opened_at,'sessionId',x.id)
      from page x order by x.business_date asc,x.opened_at asc,x.id asc limit 1)
  from page
  into items,has_more,next_cursor;
  return jsonb_build_object('contractVersion',1,'asOf',clock_timestamp(),'status','AVAILABLE',
    'items',items,'hasMore',has_more,'nextCursor',case when has_more then next_cursor else null end);
end
$function$;

create function public.owner_last_verified_cash_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='5s'
as $function$
declare result jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select jsonb_build_object('contractVersion',1,'asOf',clock_timestamp(),'status','AVAILABLE',
    'availability','AVAILABLE','sessionId',s.id,'businessDate',s.business_date,
    'sessionClosedAt',s.closed_at,'countedAt',c.recorded_at,'countId',c.id,
    'countedCashCents',c.counted_cents::text,'expectedCashCents',c.expected_cents::text,
    'varianceCents',c.variance_cents::text,'basisSource',c.basis_source)
  into result
  from public.shop_session_closes close
  join public.shop_sessions s on s.shop_id=close.shop_id and s.id=close.session_id and s.state='closed'
  join public.cash_counts c on c.shop_id=close.shop_id and c.id=close.cash_count_id
    and c.shop_session_id=s.id and c.closing_attempt_seq=close.closing_attempt_seq
  where close.shop_id=p_shop_id and close.mode='normal' and close.cash_status='satisfied'
    and not exists(select 1 from public.cash_counts successor
      where successor.shop_id=c.shop_id and successor.supersedes_count_id=c.id)
  order by s.closed_at desc,s.id desc limit 1;
  if result is null then
    return jsonb_build_object('contractVersion',1,'asOf',clock_timestamp(),'status','AVAILABLE',
      'availability','NO_VERIFIED_CASH','sessionId',null,'businessDate',null,'sessionClosedAt',null,
      'countedAt',null,'countId',null,'countedCashCents',null,'expectedCashCents',null,
      'varianceCents',null,'basisSource',null);
  end if;
  return result;
end
$function$;

create function public.owner_credit_customers_page_v1(p_shop_id uuid,p_limit integer default 50,p_after_customer_ref text default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='5s'
as $function$
declare lim integer; rows jsonb; has_more boolean; next_id text; after_id uuid;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_limit is null or p_limit<1 then raise exception 'invalid_limit' using errcode='22023'; end if;
  lim:=least(p_limit,100);
  if p_after_customer_ref is not null then
    if p_after_customer_ref !~ '^[0-9a-f]{32}$' then raise exception 'invalid_cursor' using errcode='22023'; end if;
    select c.id into after_id from public.customers c
      where c.shop_id=p_shop_id and md5(p_shop_id::text||':'||c.id::text)=p_after_customer_ref;
    if after_id is null then raise exception 'invalid_cursor' using errcode='22023'; end if;
  end if;
  with candidate_customers as materialized (
    select c.id from public.customers c
    where c.shop_id=p_shop_id and (after_id is null or c.id>after_id)
      and exists(select 1 from public.credit_obligations o where o.shop_id=c.shop_id and o.customer_id=c.id)
    order by c.id
  ), customers as materialized (
    select c.id,profile.name,profile.surname,st.outstanding_cents,st.available_headroom_cents,st.eligibility_reason,
      st.overdue_outstanding_cents,st.has_unpaid_overdue,st.ban_active,st.ban_until_exclusive,
      st.oldest_open_due_on oldest_due
    from candidate_customers candidate
    join public.customers c on c.shop_id=p_shop_id and c.id=candidate.id
    left join lateral (select v.name,v.surname from public.customer_profile_versions v
      where v.shop_id=c.shop_id and v.customer_id=c.id order by v.version_no desc limit 1) profile on true
    cross join lateral private.customer_credit_state_now(p_shop_id,c.id) st
    where st.outstanding_cents>0
    order by c.id limit lim+1
  ), page as (select * from customers order by id limit lim)
  select coalesce(jsonb_agg(jsonb_build_object('customerRef',left(md5(p_shop_id::text||':'||id::text),12),
      'name',name,'surname',surname,'outstandingCents',outstanding_cents::text,'overdueCents',overdue_outstanding_cents::text,
      'oldestOpenDueOn',oldest_due,'banActive',ban_active,'banUntilExclusive',ban_until_exclusive,
      'availableHeadroomCents',available_headroom_cents::text,'eligibilityReason',eligibility_reason)
      order by id),'[]'::jsonb),
    (select count(*)>lim from customers),
    (select md5(p_shop_id::text||':'||id::text) from page order by id desc limit 1)
  from page
  into rows,has_more,next_id;
  return jsonb_build_object('contractVersion',1,'asOf',clock_timestamp(),'status','AVAILABLE',
    'items',rows,'hasMore',has_more,'nextCursor',case when has_more then next_id else null end);
end
$function$;

create function public.owner_report_cash_v2(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare result jsonb; quality_doc jsonb; chosen_ids uuid[]; missing_count integer:=0; exception_count integer:=0;
  unreviewed_count integer:=0; pending_count integer:=0; attention_count integer:=0; unsynced boolean:=false; quality text;
begin
  perform private.require_owner_dashboard(p_shop_id);
  result:=public.owner_report_cash_v1(p_shop_id,p_period,p_anchor_date);
  select coalesce(array_agg((x->>'sessionId')::uuid),array[]::uuid[]) into chosen_ids
    from jsonb_array_elements(result->'period'->'sessions') x;
  select count(*) filter(where s.state in ('closing','closed') and countrow.id is null),
    count(*) filter(where close.mode='exception'),
    count(*) filter(where countrow.id is not null and countrow.variance_cents<>0
      and private.cash_variance_review_state(p_shop_id,countrow.id)->>'status'<>'CLOSED')
  into missing_count,exception_count,unreviewed_count
  from public.shop_sessions s
  left join public.shop_session_closes close on close.shop_id=s.shop_id and close.session_id=s.id
  left join lateral (
    select c.* from public.cash_counts c where c.shop_id=s.shop_id and c.shop_session_id=s.id
      and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h
        where h.shop_id=s.shop_id and h.session_id=s.id and h.to_state='closing')
      and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id)
    order by c.recorded_at desc,c.id desc limit 1
  ) countrow on true
  where s.shop_id=p_shop_id and s.id=any(chosen_ids);
  select count(*) filter(where o.state='awaiting_dependencies' and o.operation_type in
      ('sale.create','sale.correct','purchase.record_emergency','expense.record','credit.repayment.record','bank_deposit.record')),
    count(*) filter(where o.state in ('needs_attention','rejected') and
      private.owner_operation_effect_risk(p_shop_id,o.operation_id,o.operation_type)<>'NO_EXTERNAL_EFFECT')
  into pending_count,attention_count
  from public.operations o where o.shop_id=p_shop_id and o.shop_session_id=any(chosen_ids)
    and o.operation_type in ('sale.create','sale.correct','purchase.record_emergency','expense.record','credit.repayment.record','bank_deposit.record')
    and o.state in ('awaiting_dependencies','needs_attention','rejected');
  unsynced:=private.owner_possible_unsynced(p_shop_id);
  quality_doc:=jsonb_build_object('missingCountSessions',missing_count,'exceptionCloses',exception_count,
    'unreviewedVariances',unreviewed_count,'pendingCashAffectingOperations',pending_count,
    'needsAttentionOperations',attention_count,'possibleUnsyncedActivity',unsynced);
  quality:=case when result->>'status'='NO_SESSIONS_IN_PERIOD' then 'UNKNOWN'
    when coalesce(result->'reconciliation'->>'R2','UNKNOWN')='MISMATCH' or exception_count>0 or unreviewed_count>0 or attention_count>0 then 'NEEDS_ATTENTION'
    when missing_count>0 or pending_count>0 or unsynced then 'INCOMPLETE'
    else coalesce(result->>'quality','UNKNOWN') end;
  result:=jsonb_set(result,'{definitionVersion}','2'::jsonb,true);
  result:=jsonb_set(result,'{quality}',to_jsonb(quality),true);
  result:=jsonb_set(result,'{qualityDisclosure}',quality_doc,true);
  return result;
end
$function$;

revoke all on function public.owner_expense_register_v1(uuid,date,date,text,text,integer,jsonb),
  public.owner_session_history_v1(uuid,integer,jsonb),public.owner_last_verified_cash_v1(uuid),
  public.owner_credit_customers_page_v1(uuid,integer,text),public.owner_report_cash_v2(uuid,text,date)
  from public,anon,service_role;
grant execute on function public.owner_expense_register_v1(uuid,date,date,text,text,integer,jsonb),
  public.owner_session_history_v1(uuid,integer,jsonb),public.owner_last_verified_cash_v1(uuid),
  public.owner_credit_customers_page_v1(uuid,integer,text),public.owner_report_cash_v2(uuid,text,date)
  to authenticated;

-- Credit customer pagination reads canonical credit state. Sprint 2's
-- profitability reader also consumes sale tender/credit ledger helpers; add
-- its two discovered identities to the previously frozen registry here.
insert into private.credit_consumer_registry(consumer_signature,classification)
values
  ('public.owner_credit_customers_page_v1(uuid,integer,text)','ledger_consumer'),
  ('private.profitability_period_facts(uuid,text,date)','ledger_consumer'),
  ('public.owner_report_profitability_v1(uuid,text,date)','ledger_consumer')
on conflict(consumer_signature) do nothing;

do $sprint3a_credit_consumer$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:=$anchor$        "public.owner_attention_quality_totals(uuid)":"session_activity"$anchor$;
  replacement:=anchor||E',\n        "public.owner_credit_customers_page_v1(uuid,integer,text)":"ledger_consumer",\n        "private.profitability_period_facts(uuid,text,date)":"ledger_consumer",\n        "public.owner_report_profitability_v1(uuid,text,date)":"ledger_consumer"';
  if pg_catalog.strpos(source,replacement)>0 then
    null;
  elsif pg_catalog.strpos(source,anchor)=0 or
      pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))
        <>pg_catalog.length(anchor) then
    raise exception 'sprint3a_credit_consumer_assertion_anchor_missing' using errcode='P0001';
  else
    execute pg_catalog.replace(source,anchor,replacement);
  end if;
end
$sprint3a_credit_consumer$;

select private.assert_sprint13_2a_capabilities();

commit;
