begin;

-- Additive historical reports. They read only canonical immutable ledgers and
-- preserve unknown history as unavailable; no writer or projection is changed.
create function public.owner_report_credit_v1(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare p record; start_at timestamptz; end_at timestamptz; end_business_date date;
  issued numeric:=0; collected numeric:=0; allocated numeric:=0; opening numeric:=0; closing numeric:=0;
  reductions numeric:=0; incomplete boolean:=false; r4 text:='PASS'; buckets jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select * into p from private.owner_report_period_v1(p_shop_id,p_period,p_anchor_date);
  if p.period_status='NO_SESSIONS_IN_PERIOD' then
    return jsonb_build_object('definitionVersion',1,'report','credit','period',jsonb_build_object(
      'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
      'sessionCount',0,'sessions',p.sessions),'asOf',p.as_of,'status','NO_SESSIONS_IN_PERIOD',
      'quality','UNKNOWN','metrics',null,'reconciliation',null);
  end if;
  start_at:=(p.sessions->0->>'openedAt')::timestamptz;
  end_business_date:=(p.sessions->(jsonb_array_length(p.sessions)-1)->>'businessDate')::date;
  if p.period_status='IN_PROGRESS' then end_at:=p.as_of;
  else end_at:=(p.sessions->(jsonb_array_length(p.sessions)-1)->>'closedAt')::timestamptz+interval '1 microsecond'; end if;
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  issue_rows as (
    select o.id,o.customer_id,o.original_cents::numeric amount,o.due_on,o.recorded_at,o.source,o.ageing_basis,
      op.shop_session_id
    from public.credit_obligations o join public.operations op
      on op.shop_id=o.shop_id and op.operation_id=o.operation_id
    where o.shop_id=p_shop_id
  ),
  credit_tenders as (
    select coalesce(sum(o.amount),0) value from issue_rows o join chosen c on c.id=o.shop_session_id
      where o.source='sale'
  ),
  correction_effects as (
    select coalesce(sum(t.amount_cents::numeric*t.direction),0) value
    from public.sale_amendments a join chosen c on c.id=a.event_session_id
    join public.sale_amendment_tenders t on t.shop_id=a.shop_id and t.amendment_id=a.id
    where a.shop_id=p_shop_id and a.amendment_kind='correction' and t.tender_type='credit'
  ),
  repayments as (
    select coalesce((select sum(r.amount_cents::numeric) from public.credit_repayments r
        join chosen c on c.id=r.shop_session_id where r.shop_id=p_shop_id),0) collected,
      coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a
        join public.credit_repayments r on r.shop_id=a.shop_id and r.id=a.repayment_id
        join chosen c on c.id=r.shop_session_id where r.shop_id=p_shop_id),0) allocated
  ),
  reduction_rows as (
    select x.* from private.credit_obligation_reductions x
    where x.shop_id=p_shop_id and x.recorded_at<end_at
  ),
  at_start as (
    select coalesce(sum(o.original_cents::numeric),0)
      - coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a where a.shop_id=p_shop_id and a.recorded_at<start_at),0)
      - coalesce((select sum(x.amount_cents::numeric) from private.credit_obligation_reductions x where x.shop_id=p_shop_id and x.recorded_at<start_at),0) value
    from public.credit_obligations o where o.shop_id=p_shop_id and o.recorded_at<start_at
  ),
  at_end as (
    select o.id,o.customer_id,o.due_on,o.ageing_basis,o.original_cents::numeric
      - coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a
        where a.shop_id=o.shop_id and a.obligation_id=o.id and a.recorded_at<end_at),0)
      - coalesce((select sum(x.amount_cents::numeric) from private.credit_obligation_reductions x
        where x.shop_id=o.shop_id and x.obligation_id=o.id and x.recorded_at<end_at),0) remaining
    from public.credit_obligations o where o.shop_id=p_shop_id and o.recorded_at<end_at
  )
  select (select value from credit_tenders)+(select value from correction_effects),
    (select rp.collected from repayments rp),(select rp.allocated from repayments rp),
    (select value from at_start),
    (select coalesce(sum(remaining),0) from at_end),
    (select coalesce(sum(x.amount_cents::numeric),0) from reduction_rows x join public.sale_amendments a
      on a.shop_id=x.shop_id and a.id=x.sale_amendment_id join chosen c on c.id=a.event_session_id),
    exists(select 1 from public.credit_obligations o where o.shop_id=p_shop_id
      and o.ageing_basis='legacy_cutover_due_date' and o.recorded_at>=start_at and o.recorded_at<end_at)
  into issued,collected,allocated,opening,closing,reductions,incomplete;
  select jsonb_build_object(
    'notYetDueCents',coalesce(sum(e.remaining) filter(where e.remaining>0 and e.due_on>=end_business_date),0)::text,
    'overdue1To30Cents',coalesce(sum(e.remaining) filter(where e.remaining>0 and end_business_date-e.due_on between 1 and 30),0)::text,
    'overdue31To60Cents',coalesce(sum(e.remaining) filter(where e.remaining>0 and end_business_date-e.due_on between 31 and 60),0)::text,
    'overdue61To90Cents',coalesce(sum(e.remaining) filter(where e.remaining>0 and end_business_date-e.due_on between 61 and 90),0)::text,
    'overdueOver90Cents',coalesce(sum(e.remaining) filter(where e.remaining>0 and end_business_date-e.due_on>90),0)::text,
    'overdueCustomerCount',count(distinct e.customer_id) filter(where e.remaining>0 and e.due_on<end_business_date))
  into buckets from (
    select o.customer_id,o.due_on,o.original_cents::numeric
      - coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a
        where a.shop_id=o.shop_id and a.obligation_id=o.id and a.recorded_at<end_at),0)
      - coalesce((select sum(x.amount_cents::numeric) from private.credit_obligation_reductions x
        where x.shop_id=o.shop_id and x.obligation_id=o.id and x.recorded_at<end_at),0) remaining
    from public.credit_obligations o where o.shop_id=p_shop_id and o.recorded_at<end_at
  ) e;
  if exists(select 1 from public.credit_obligations o where o.shop_id=p_shop_id and o.recorded_at<end_at
      and o.recorded_at>=start_at and o.ageing_basis='legacy_cutover_due_date') then r4:='UNKNOWN'; end if;
  if closing-opening<>issued-allocated-reductions then r4:='MISMATCH'; end if;
  if exists(select 1 from public.credit_obligations o
      where o.shop_id=p_shop_id and o.recorded_at<end_at
        and (coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a
          where a.shop_id=o.shop_id and a.obligation_id=o.id and a.recorded_at<end_at),0)
          +coalesce((select sum(x.amount_cents::numeric) from private.credit_obligation_reductions x
          where x.shop_id=o.shop_id and x.obligation_id=o.id and x.recorded_at<end_at),0))>o.original_cents::numeric) then r4:='MISMATCH'; end if;
  if p.period_status='IN_PROGRESS' and closing<>(select coalesce(sum(l.remaining_cents),0)
      from private.checked_credit_obligation_ledger(p_shop_id,null::uuid) l) then r4:='MISMATCH'; end if;
  return jsonb_build_object('definitionVersion',1,'report','credit','period',jsonb_build_object(
      'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
      'sessionCount',p.session_count,'sessions',p.sessions),'asOf',p.as_of,
    'status',case when r4='UNKNOWN' then 'PARTIAL' else 'AVAILABLE' end,
    'quality',case when r4='MISMATCH' then 'NEEDS_ATTENTION' when r4='UNKNOWN' or p.period_status='IN_PROGRESS' then 'INCOMPLETE' else 'GOOD' end,
    'metrics',jsonb_build_object('creditIssuedCents',issued::text,'repaymentsCollectedCents',collected::text,
      'repaymentAllocationsCents',allocated::text,'unallocatedCollectionsCents',greatest(collected-allocated,0)::text,
      'openingOutstandingCents',case when r4='UNKNOWN' then null else opening::text end,
      'endingOutstandingCents',case when r4='UNKNOWN' then null else closing::text end,
      'refundCreditReductionsCents',reductions::text,'aging',case when r4='UNKNOWN' then null else buckets end,
      'historicalBanState','NOT_RECORDED'),
    'reconciliation',jsonb_build_object('R4',r4,'openingOutstandingCents',opening::text,
      'endingOutstandingCents',closing::text,'issuedCents',issued::text,'allocatedRepaymentsCents',allocated::text,
      'refundReductionsCents',reductions::text,'differenceCents',(closing-opening)::text,
      'expectedDifferenceCents',(issued-allocated-reductions)::text));
end
$function$;
revoke all on function public.owner_report_credit_v1(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_credit_v1(uuid,text,date) to authenticated;

create function public.owner_report_stock_v1(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare p record; item_rows jsonb; total_products bigint; has_legacy boolean; r3 text:='PASS'; last_seq bigint;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select * into p from private.owner_report_period_v1(p_shop_id,p_period,p_anchor_date);
  if p.period_status='NO_SESSIONS_IN_PERIOD' then
    return jsonb_build_object('definitionVersion',1,'report','stock','period',jsonb_build_object(
      'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
      'sessionCount',0,'sessions',p.sessions),'asOf',p.as_of,'status','NO_SESSIONS_IN_PERIOD',
      'quality','UNKNOWN','metrics',null,'reconciliation',null);
  end if;
  select coalesce(max(m.ledger_seq),0),exists(select 1 from public.inventory_movements x where x.shop_id=p_shop_id and x.ledger_seq_basis='legacy_unsequenced')
    into last_seq,has_legacy from public.inventory_movements m where m.shop_id=p_shop_id;
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  bounds as (select min(s.business_date) from_date,max(s.business_date) to_date from public.shop_sessions s join chosen c on c.id=s.id where s.shop_id=p_shop_id),
  grouped as (
    select pr.id product_id,pr.name product_name,pr.kind product_kind,pr.unit_code,pr.is_active,
      coalesce(sum(m.quantity_delta) filter(where ss.business_date<b.from_date),0) beginning,
      coalesce(sum(m.quantity_delta) filter(where ss.business_date>=b.from_date and ss.business_date<=b.to_date),0) movement,
      coalesce(sum(m.quantity_delta) filter(where ss.business_date<=b.to_date),0) ending,
      coalesce(count(m.id) filter(where ss.business_date>=b.from_date and ss.business_date<=b.to_date),0) movement_count,
      coalesce(max(v.variance),0) variance
    from public.products pr cross join bounds b
    left join public.inventory_movements m on m.shop_id=pr.shop_id and m.product_id=pr.id
    left join public.shop_sessions ss on ss.shop_id=m.shop_id and ss.id=m.shop_session_id
    left join lateral (
      select sum(abs(l.counted_quantity-l.expected_quantity)) variance
      from public.stock_counts sc join public.stock_count_lines l on l.shop_id=sc.shop_id and l.count_id=sc.id
      where sc.shop_id=pr.shop_id and sc.shop_session_id in (select id from chosen) and l.product_id=pr.id
    ) v on true
    where pr.shop_id=p_shop_id and pr.kind='physical'
    group by pr.id,pr.name,pr.kind,pr.unit_code,pr.is_active,b.from_date,b.to_date
  )
  select coalesce(jsonb_agg(jsonb_build_object('productId',g.product_id,'productName',g.product_name,
    'productKind',g.product_kind,'unitCode',g.unit_code,'active',g.is_active,
    'beginningQuantity',g.beginning::text,'inPeriodMovement',g.movement::text,
    'endingQuantity',g.ending::text,'countVariance',g.variance::text,
    'movementCount',g.movement_count) order by g.product_name,g.product_id,g.unit_code),'[]'::jsonb),count(*)
  into item_rows,total_products from grouped g;
  if has_legacy then r3:='UNKNOWN'; end if;
  if exists(select 1 from public.inventory_balance_view v where v.shop_id=p_shop_id and
      v.expected_quantity_thousandths::numeric/1000 <> (select coalesce(sum(m.quantity_delta),0) from public.inventory_movements m where m.shop_id=v.shop_id and m.product_id=v.product_id)) then r3:='MISMATCH'; end if;
  return jsonb_build_object('definitionVersion',1,'report','stock','period',jsonb_build_object(
    'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
    'sessionCount',p.session_count,'sessions',p.sessions),'asOf',p.as_of,
    'status',case when r3='UNKNOWN' then 'PARTIAL' else 'AVAILABLE' end,
    'quality',case when r3='MISMATCH' then 'NEEDS_ATTENTION' when r3='UNKNOWN' or p.period_status='IN_PROGRESS' then 'INCOMPLETE' else 'GOOD' end,
    'metrics',jsonb_build_object('products',item_rows,'productCount',total_products,
      'movementLedgerWatermark',last_seq::text,'nativeUnitsPreserved',true,
      'lossFactsAreExplanatory',true,'historicalBasis',case when has_legacy then 'LEGACY_UNSEQUENCED' else 'RECORDED_LEDGER' end),
    'reconciliation',jsonb_build_object('R3',r3,'comparedAtLedgerWatermark',last_seq::text,
      'balanceProjectionConsistent',r3='PASS'));
end
$function$;
revoke all on function public.owner_report_stock_v1(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_stock_v1(uuid,text,date) to authenticated;

insert into private.credit_consumer_registry(consumer_signature,classification) values
 ('public.owner_report_credit_v1(uuid,text,date)','independent_conservation')
on conflict(consumer_signature) do update set classification=excluded.classification;
do $credit_report_registry_extension$
declare source text; old_fragment text; new_fragment text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  old_fragment:=$old$
        "public.owner_report_sales_v1(uuid,text,date)":"ledger_consumer",
        "public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamp with time zone,timestamp with time zone)":"session_activity"
      }'::jsonb$old$;
  new_fragment:=$new$
        "public.owner_report_sales_v1(uuid,text,date)":"ledger_consumer",
        "public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamp with time zone,timestamp with time zone)":"session_activity",
        "public.owner_report_credit_v1(uuid,text,date)":"independent_conservation"
      }'::jsonb$new$;
  if pg_catalog.strpos(source,old_fragment)=0 then
    raise exception 'sprint13_5_credit_report_registry_extension_anchor_missing' using errcode='P0001';
  end if;
  execute pg_catalog.replace(source,old_fragment,new_fragment);
end
$credit_report_registry_extension$;
select private.assert_sprint13_2a_capabilities();
commit;
