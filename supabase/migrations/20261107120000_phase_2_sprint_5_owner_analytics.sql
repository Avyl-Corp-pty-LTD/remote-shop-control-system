begin;

-- Sprint 5 composes the accepted 4B financial report for revenue/completeness,
-- and reads only bounded product and movement aggregates in the same MVCC
-- statement snapshot. No browser ledger access and no new writer/source.
create function public.owner_shop_analytics_v1(
  p_shop_id uuid,
  p_from_date date,
  p_to_date_exclusive date,
  p_granularity text default 'DAY'
) returns jsonb
language plpgsql stable security definer
set search_path=''
set statement_timeout='10s'
as $function$
declare
  today_local date := (statement_timestamp() at time zone 'Africa/Johannesburg')::date;
  snapshot_at timestamptz := statement_timestamp();
  current_report jsonb;
  previous_report jsonb;
  daily_report jsonb;
  daily_financial jsonb;
  bucket_day date;
  bucket_from date;
  bucket_to date;
  bucket_key date;
  prior_from date;
  prior_to date;
  days integer;
  session_count integer;
  current_sales numeric;
  prior_sales numeric;
  current_transactions numeric;
  prior_transactions numeric;
  current_units numeric;
  prior_units numeric;
  trend jsonb := '[]'::jsonb;
  trend_acc jsonb := '{}'::jsonb;
  trend_units jsonb := '{}'::jsonb;
  daily_sales numeric;
  daily_transactions numeric;
  prior_bucket jsonb;
  products jsonb := '[]'::jsonb;
  products_truncated boolean := false;
  tenders jsonb := '[]'::jsonb;
  inventory jsonb := '[]'::jsonb;
  inventory_truncated boolean := false;
  inventory_balance_incomplete boolean := false;
  product_quality text := 'CONFIRMED';
  payment_quality text := 'CONFIRMED';
  inventory_quality text := 'CONFIRMED';
  completeness text := 'CONFIRMED';
  reason_list jsonb := '[]'::jsonb;
  sales_delta numeric;
  sales_pct numeric;
  tx_delta numeric;
  units_delta numeric;
  trend_sales numeric;
  trend_reconciliation text := 'PASS';
  shop_name text;
  result jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_from_date is null or p_to_date_exclusive is null
     or p_from_date >= p_to_date_exclusive
     or p_from_date > today_local
     or p_to_date_exclusive > today_local + 1
     or p_to_date_exclusive - p_from_date > 366
     or p_granularity is null or p_granularity not in ('DAY','WEEK','MONTH') then
    raise exception 'invalid_period' using errcode='22023';
  end if;
  days := p_to_date_exclusive - p_from_date;
  prior_to := p_from_date;
  prior_from := prior_to - days;
  select count(*)::integer into session_count from public.shop_sessions s
    where s.shop_id=p_shop_id and s.business_date>=p_from_date and s.business_date<p_to_date_exclusive;
  if session_count > 400 then raise exception 'invalid_period' using errcode='22023'; end if;
  select name into shop_name from public.shops where id=p_shop_id;

  current_report := public.owner_financial_performance_v1(p_shop_id,p_from_date,p_to_date_exclusive);
  previous_report := public.owner_financial_performance_v1(p_shop_id,prior_from,prior_to);
  current_sales := nullif(current_report->'revenue'->>'physicalNetRecognizedSalesCents','')::numeric;
  prior_sales := nullif(previous_report->'revenue'->>'physicalNetRecognizedSalesCents','')::numeric;
  current_transactions := null;
  prior_transactions := null;
  select count(*)::numeric into current_transactions from public.sales s join public.shop_sessions ss
    on ss.shop_id=s.shop_id and ss.id=s.shop_session_id where s.shop_id=p_shop_id
    and ss.business_date>=p_from_date and ss.business_date<p_to_date_exclusive
    and exists(select 1 from public.sale_lines l where l.shop_id=s.shop_id and l.sale_id=s.id and l.product_kind='physical');
  select count(*)::numeric into prior_transactions from public.sales s join public.shop_sessions ss
    on ss.shop_id=s.shop_id and ss.id=s.shop_session_id where s.shop_id=p_shop_id
    and ss.business_date>=prior_from and ss.business_date<prior_to
    and exists(select 1 from public.sale_lines l where l.shop_id=s.shop_id and l.sale_id=s.id and l.product_kind='physical');
  if (current_report->'period'->>'sessionCount')::integer=0 then
    current_sales:=null; current_transactions:=null;
  end if;
  if (previous_report->'period'->>'sessionCount')::integer=0 then
    prior_sales:=null; prior_transactions:=null;
  end if;
  with session_scope as (select id from public.shop_sessions where shop_id=p_shop_id
      and business_date>=p_from_date and business_date<p_to_date_exclusive),
  units as (
    select l.quantity::numeric units from public.sales s join session_scope ss on ss.id=s.shop_session_id
      join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id where s.shop_id=p_shop_id and l.product_kind='physical'
    union all
    select l.quantity::numeric*case when l.line_role='reversed' then -1 else 1 end
      from public.sale_amendments a join session_scope ss on ss.id=a.event_session_id
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
      where a.shop_id=p_shop_id and l.product_kind='physical'
        and (a.amendment_kind='correction' or (a.amendment_kind='refund' and exists(
          select 1 from private.sale_refund_completions f where f.shop_id=a.shop_id and f.amendment_id=a.id)))
  ) select sum(units) into current_units from units;
  with session_scope as (select id from public.shop_sessions where shop_id=p_shop_id
      and business_date>=prior_from and business_date<prior_to),
  units as (
    select l.quantity::numeric units from public.sales s join session_scope ss on ss.id=s.shop_session_id
      join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id where s.shop_id=p_shop_id and l.product_kind='physical'
    union all
    select l.quantity::numeric*case when l.line_role='reversed' then -1 else 1 end
      from public.sale_amendments a join session_scope ss on ss.id=a.event_session_id
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
      where a.shop_id=p_shop_id and l.product_kind='physical'
        and (a.amendment_kind='correction' or (a.amendment_kind='refund' and exists(
          select 1 from private.sale_refund_completions f where f.shop_id=a.shop_id and f.amendment_id=a.id)))
  ) select sum(units) into prior_units from units;
  if (current_report->'period'->>'sessionCount')::integer>0 then current_units:=coalesce(current_units,0); end if;
  if (previous_report->'period'->>'sessionCount')::integer>0 then prior_units:=coalesce(prior_units,0); end if;

  with unit_effects as (
    select ss.business_date,l.quantity::numeric units from public.sales s
      join public.shop_sessions ss on ss.shop_id=s.shop_id and ss.id=s.shop_session_id
      join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id
      where s.shop_id=p_shop_id and l.product_kind='physical'
        and ss.business_date>=p_from_date and ss.business_date<p_to_date_exclusive
    union all
    select ss.business_date,l.quantity::numeric*case when l.line_role='reversed' then -1 else 1 end
      from public.sale_amendments a join public.shop_sessions ss on ss.shop_id=a.shop_id and ss.id=a.event_session_id
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
      where a.shop_id=p_shop_id and l.product_kind='physical'
        and ss.business_date>=p_from_date and ss.business_date<p_to_date_exclusive
        and (a.amendment_kind='correction' or (a.amendment_kind='refund' and exists(
          select 1 from private.sale_refund_completions f where f.shop_id=a.shop_id and f.amendment_id=a.id)))
  ), units_by_bucket as (
    select case p_granularity when 'DAY' then business_date
      when 'WEEK' then date_trunc('week',business_date::timestamp)::date
      else date_trunc('month',business_date::timestamp)::date end bucket,
      sum(units) units from unit_effects group by 1
  ) select coalesce(jsonb_object_agg(bucket::text,units::text),'{}'::jsonb) into trend_units from units_by_bucket;

  -- Read the accepted daily sales evidence and physical revenue contracts once
  -- per active date, then roll up in PostgreSQL. This keeps digital transaction
  -- value out of physical trends and bounds work to active dates.
  for bucket_day in select distinct business_date from public.shop_sessions where shop_id=p_shop_id
      and business_date>=p_from_date and business_date<p_to_date_exclusive order by business_date loop
    bucket_key := case p_granularity when 'DAY' then bucket_day
      when 'WEEK' then date_trunc('week',bucket_day::timestamp)::date
      else date_trunc('month',bucket_day::timestamp)::date end;
    daily_report := public.owner_report_sales_v1(p_shop_id,'DAY',bucket_day);
    daily_financial := private.profitability_period_facts(p_shop_id,'DAY',bucket_day);
    daily_sales := nullif(daily_financial->'revenue'->>'physicalNetSalesCents','')::numeric;
    select count(*)::numeric into daily_transactions from public.sales s
      join public.shop_sessions ss on ss.shop_id=s.shop_id and ss.id=s.shop_session_id
      where s.shop_id=p_shop_id and ss.business_date=bucket_day
        and exists(select 1 from public.sale_lines l where l.shop_id=s.shop_id and l.sale_id=s.id
          and l.product_kind='physical');
    prior_bucket := trend_acc->bucket_key::text;
    trend_acc := trend_acc || jsonb_build_object(bucket_key::text,jsonb_build_object(
      'salesCents',case when daily_sales is null or prior_bucket->>'salesCents' is null then null
        else (coalesce((prior_bucket->>'salesCents')::numeric,0)+daily_sales)::text end,
      'transactionCount',case when daily_transactions is null or prior_bucket->>'transactionCount' is null then null
        else (coalesce((prior_bucket->>'transactionCount')::numeric,0)+daily_transactions)::text end,
      'status',case when daily_report->>'quality' in ('PARTIAL','INCOMPLETE','INTEGRITY_CONFLICT','NEEDS_ATTENTION')
        or daily_report->'period'->>'status'='IN_PROGRESS' or bucket_day=today_local
        or prior_bucket->>'status'='INCOMPLETE' then 'INCOMPLETE' else 'CONFIRMED' end));
  end loop;
  for bucket_day in select generate_series(p_from_date,p_to_date_exclusive-1,interval '1 day')::date loop
    bucket_from := case p_granularity when 'DAY' then bucket_day
      when 'WEEK' then greatest(date_trunc('week',bucket_day::timestamp)::date,p_from_date)
      else greatest(date_trunc('month',bucket_day::timestamp)::date,p_from_date) end;
    bucket_to := case p_granularity when 'DAY' then bucket_day+1
      when 'WEEK' then least(date_trunc('week',bucket_day::timestamp)::date+7,p_to_date_exclusive)
      else least((date_trunc('month',bucket_day::timestamp)+interval '1 month')::date,p_to_date_exclusive) end;
    if exists (select 1 from jsonb_array_elements(trend) x where x->>'from'=bucket_from::text) then continue; end if;
    prior_bucket := trend_acc->case p_granularity when 'DAY' then bucket_from::text
      when 'WEEK' then date_trunc('week',bucket_from::timestamp)::date::text
      else date_trunc('month',bucket_from::timestamp)::date::text end;
    if prior_bucket is null then
      trend := trend||jsonb_build_array(jsonb_build_object('from',bucket_from,'toExclusive',bucket_to,
        'status','UNAVAILABLE','salesCents',null,'transactionCount',null,'unitsSold',null,'averageTransactionCents',null));
    else
      trend := trend||jsonb_build_array(jsonb_build_object('from',bucket_from,'toExclusive',bucket_to,
        'status',prior_bucket->>'status','salesCents',prior_bucket->>'salesCents',
        'transactionCount',prior_bucket->>'transactionCount',
        'unitsSold',coalesce(trend_units->>(case p_granularity when 'DAY' then bucket_from::text
          when 'WEEK' then date_trunc('week',bucket_from::timestamp)::date::text
          else date_trunc('month',bucket_from::timestamp)::date::text end),'0'),
        'averageTransactionCents',case when coalesce((prior_bucket->>'transactionCount')::numeric,0)>0
          and prior_bucket->>'salesCents' is not null then round((prior_bucket->>'salesCents')::numeric /
            (prior_bucket->>'transactionCount')::numeric)::text else null end));
    end if;
  end loop;
  select sum((item->>'salesCents')::numeric) into trend_sales
    from jsonb_array_elements(trend) item where item->>'salesCents' is not null;
  if current_sales is not null and trend_sales is not null and current_sales is distinct from trend_sales then
    trend_reconciliation:='MISMATCH';
    reason_list:=reason_list||jsonb_build_array('The sales trend subtotal does not reconcile to the Sprint 4B financial report; the trend and comparison are marked incomplete.');
  end if;

  -- Physical product attribution follows immutable sale snapshots and completed
  -- refund/correction lines. The ranked list is capped at 100 with stable ties.
  with chosen_sessions as (select id from public.shop_sessions where shop_id=p_shop_id
      and business_date>=p_from_date and business_date<p_to_date_exclusive),
  effects as (
    select l.product_id,l.product_name,l.unit_code,l.quantity::numeric units,l.line_total_cents::numeric value
      from public.sales s join chosen_sessions ss on ss.id=s.shop_session_id
      join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id
      where s.shop_id=p_shop_id and l.product_kind='physical'
    union all
    select l.product_id,coalesce(pr.name,l.product_name),l.unit_code,
      l.quantity::numeric*case when l.line_role='reversed' then -1 else 1 end,
      l.line_total_cents::numeric*case when l.line_role='reversed' then -1 else 1 end
      from public.sale_amendments a join chosen_sessions ss on ss.id=a.event_session_id
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
      left join public.products pr on pr.shop_id=l.shop_id and pr.id=l.product_id
      where a.shop_id=p_shop_id and l.product_kind='physical'
        and (a.amendment_kind='correction' or (a.amendment_kind='refund' and exists(
          select 1 from private.sale_refund_completions f where f.shop_id=a.shop_id and f.amendment_id=a.id)))
  ), grouped as (
    select e.product_id,coalesce(max(pr.name),min(e.product_name)) product_name,e.unit_code,
      sum(e.units) units,sum(e.value) value,coalesce(bool_and(pr.is_active),false) active
      from effects e left join public.products pr on pr.shop_id=p_shop_id and pr.id=e.product_id
      group by e.product_id,e.unit_code
  ), ranked as (
    select *,row_number() over(order by value desc,product_id,unit_code) rank,
      sum(value) over() total_value,count(*) over() total_count from grouped where units<>0 or value<>0
  )
  select coalesce(jsonb_agg(jsonb_build_object('productId',product_id,'name',product_name,'unitCode',unit_code,
    'unitsSold',units::text,'salesCents',value::text,'contributionBps',case when total_value>0 then round(value*10000/total_value)::text else null end,
    'rank',rank,'active',active,'costCents',null,'costStatus','UNAVAILABLE') order by rank,product_id,unit_code)
    filter(where rank<=100),'[]'::jsonb),coalesce(bool_or(total_count>100),false)
    into products,products_truncated from ranked;
  if current_report->'reconciliation'->>'sales' in ('MISMATCH','INCOMPLETE') then product_quality:='INCOMPLETE'; end if;
  if products_truncated then product_quality:='INCOMPLETE'; end if;
  if (current_report->'period'->>'sessionCount')::integer=0 then product_quality:='UNAVAILABLE'; end if;

  -- Original sale tenders only. Refunds, adjustments, credit repayments and
  -- digital transaction values are not added to this gross tender basis.
  with chosen_sales as (select s.shop_id,s.id from public.sales s join public.shop_sessions ss
      on ss.shop_id=s.shop_id and ss.id=s.shop_session_id where s.shop_id=p_shop_id
      and ss.business_date>=p_from_date and ss.business_date<p_to_date_exclusive), tender_rows as (
    select p.method::text method,coalesce(sum(p.amount_cents::numeric),0) amount from public.sale_payments p
      join chosen_sales s on s.shop_id=p.shop_id and s.id=p.sale_id where p.method in ('cash','card') group by p.method
    union all
    select 'credit',coalesce(sum(c.original_cents::numeric),0) from private.checked_credit_obligation_ledger(p_shop_id,null) c
      join chosen_sales s on s.shop_id=c.shop_id and s.id=c.sale_id where c.source='sale'
  ), grouped_tenders as (select method,sum(amount) amount from tender_rows group by method)
  select coalesce(jsonb_agg(jsonb_build_object('method',method,'amountCents',amount::text)
    order by method),'[]'::jsonb) into tenders from grouped_tenders;
  tenders := coalesce(tenders,'[]'::jsonb);
  if current_report->'collections'->>'tenderQuality' in ('PARTIAL','INTEGRITY_ERROR') then payment_quality:='INCOMPLETE'; end if;
  if (current_report->'period'->>'sessionCount')::integer=0 then payment_quality:='UNAVAILABLE'; end if;

  -- Movement categories are source event facts. Remaining quantity is the
  -- accepted balance projection, withheld when the historical ledger has gaps.
  with period_sessions as (select id from public.shop_sessions where shop_id=p_shop_id
      and business_date>=p_from_date and business_date<p_to_date_exclusive),
  movement_rows as (select m.product_id,m.unit_code,m.movement_type,m.quantity_delta::numeric quantity
      from public.inventory_movements m join period_sessions ss on ss.id=m.shop_session_id where m.shop_id=p_shop_id),
  grouped as (select coalesce(p.id,m.product_id) product_id,coalesce(p.name,'Archived product') name,
      coalesce(p.unit_code,m.unit_code) unit_code,
      coalesce(sum(m.quantity) filter(where m.movement_type='receipt'),0) received,
      coalesce(sum(-m.quantity) filter(where m.movement_type='sale'),0) sold,
      coalesce(sum(-m.quantity) filter(where m.movement_type='write_off'),0) written_off,
      coalesce(sum(m.quantity) filter(where m.movement_type='count_adjustment'),0) count_adjustment,
      coalesce(sum(m.quantity) filter(where m.movement_type not in ('receipt','sale','write_off','count_adjustment')),0) other_adjustment,
      (select sum(allm.quantity_delta)::numeric from public.inventory_movements allm
        where allm.shop_id=p_shop_id and allm.product_id=coalesce(p.id,m.product_id)) remaining
    from movement_rows m left join public.products p on p.shop_id=p_shop_id and p.id=m.product_id
    group by p.id,m.product_id,p.name,p.unit_code,m.unit_code), ranked as (
    select *,row_number() over(order by name,product_id) position,count(*) over() total_count from grouped)
  select coalesce(jsonb_agg(jsonb_build_object('productId',product_id,'name',name,'unitCode',unit_code,
      'received',received::text,'sold',sold::text,'writtenOff',written_off::text,'countAdjustment',count_adjustment::text,
      'otherAdjustment',other_adjustment::text,'remainingQuantity',remaining::text) order by name,product_id)
      filter(where position<=1000),'[]'::jsonb),coalesce(bool_or(total_count>1000),false)
    into inventory,inventory_truncated from ranked;
  if exists(select 1 from public.inventory_movements m where m.shop_id=p_shop_id and m.ledger_seq_basis='legacy_unsequenced'
      and m.shop_session_id in (select id from public.shop_sessions where shop_id=p_shop_id
        and business_date>=p_from_date and business_date<p_to_date_exclusive)) then
    inventory_quality:='INCOMPLETE'; inventory_balance_incomplete:=true;
  end if;
  if exists(select 1 from public.inventory_balance_view v where v.shop_id=p_shop_id and
      v.expected_quantity_thousandths::numeric/1000 is distinct from
      (select coalesce(sum(m.quantity_delta),0)::numeric from public.inventory_movements m
        where m.shop_id=v.shop_id and m.product_id=v.product_id)) then
    inventory_quality:='INCOMPLETE'; inventory_balance_incomplete:=true;
  end if;
  if inventory_balance_incomplete then
    select coalesce(jsonb_agg(x.item||jsonb_build_object('remainingQuantity',null) order by x.item->>'name'),'[]'::jsonb)
      into inventory from jsonb_array_elements(inventory) as x(item);
    reason_list:=reason_list||jsonb_build_array('Remaining quantities are withheld because inventory balance evidence is incomplete.');
  end if;
  if inventory_truncated then
    inventory_quality:='INCOMPLETE';
  end if;
  if (current_report->'period'->>'sessionCount')::integer=0 then inventory_quality:='UNAVAILABLE'; end if;

  if current_sales is not null and prior_sales is not null then
    sales_delta:=current_sales-prior_sales;
    if prior_sales<>0 and trend_reconciliation='PASS'
       and current_report->'period'->>'status' not in ('INCOMPLETE','LIVE_REVISABLE')
       and current_report->'completeness'->>'status'='OK'
       and previous_report->'completeness'->>'status'='OK' then sales_pct:=round(sales_delta*10000/prior_sales); end if;
  end if;
  if current_transactions is not null and prior_transactions is not null then tx_delta:=current_transactions-prior_transactions; end if;
  if current_units is not null and prior_units is not null then units_delta:=current_units-prior_units; end if;
  if current_report->'period'->>'status' in ('INCOMPLETE','LIVE_REVISABLE') then completeness:='INCOMPLETE';
    reason_list:=reason_list||jsonb_build_array('The selected reporting window is still trading or remains revisable and may change.'); end if;
  if (current_report->'period'->>'sessionCount')::integer=0 then
    completeness:='UNAVAILABLE';
    reason_list:=reason_list||jsonb_build_array('No trading session exists in this range; sales activity is unavailable rather than assumed to be zero.');
  end if;
  if trend_reconciliation='MISMATCH' and completeness='CONFIRMED' then completeness:='INCOMPLETE'; end if;
  if product_quality='INCOMPLETE' or payment_quality='INCOMPLETE' or inventory_quality='INCOMPLETE'
     or current_report->'completeness'->>'status' not in ('OK','INCOMPLETE') then
    if completeness='CONFIRMED' then completeness:='INCOMPLETE'; end if;
    reason_list:=reason_list||jsonb_build_array('One or more analytics sections have incomplete source evidence.');
  end if;
  reason_list:=reason_list||jsonb_build_array('Product cost and margin are unavailable because authoritative movement costs are not yet reconciled to this product attribution.');
  if products_truncated then reason_list:=reason_list||jsonb_build_array('Only the first 100 ranked products are returned; product totals are incomplete.'); end if;
  reason_list:=reason_list||jsonb_build_array('Payment mix is gross original sale tender. Refunds, credit repayments and digital transaction value are excluded.');

  result:=jsonb_build_object('contractVersion',1,'report','owner_shop_analytics_v1',
    'shop',jsonb_build_object('id',p_shop_id::text,'name',shop_name),'currency','ZAR',
    'period',jsonb_build_object('from',p_from_date,'toExclusive',p_to_date_exclusive,'timezone','Africa/Johannesburg',
      'granularity',p_granularity,'status',current_report->'period'->>'status','sessionCount',
      (current_report->'period'->>'sessionCount')::integer,'comparableFrom',prior_from,'comparableToExclusive',prior_to),
    'asOf',snapshot_at,
    'sales',jsonb_build_object('status',case when current_sales is null then 'UNAVAILABLE'
      when trend_reconciliation='MISMATCH' then 'INCOMPLETE'
      when current_report->'period'->>'status' in ('INCOMPLETE','LIVE_REVISABLE')
        or current_report->'completeness'->>'physicalSales'='PARTIAL'
        or current_report->'reconciliation'->>'sales' in ('MISMATCH','INCOMPLETE') then 'INCOMPLETE' else 'CONFIRMED' end,
      'salesCents',case when current_report->'completeness'->>'physicalSales' in ('INTEGRITY_ERROR','UNAVAILABLE') then null else current_sales::text end,
      'transactionCount',current_transactions::text,'unitsSold',current_units::text,'averageTransactionCents',
      case when current_transactions>0 and current_sales is not null then round(current_sales/current_transactions)::text else null end,
      'trend',trend),
    'products',jsonb_build_object('status',product_quality,'items',products,'limit',100,'truncated',products_truncated,'costAvailability','UNAVAILABLE'),
    'comparison',jsonb_build_object('status',case when sales_delta is null or trend_reconciliation<>'PASS'
      or current_report->'period'->>'status' in ('INCOMPLETE','LIVE_REVISABLE')
      or previous_report->'completeness'->>'status'<>'OK'
      or current_report->'completeness'->>'status'<>'OK' then 'INCOMPLETE' else 'CONFIRMED' end,
      'salesDeltaCents',sales_delta::text,'salesChangeBasisPoints',sales_pct::text,'transactionsDelta',tx_delta::text,
      'unitsSoldDelta',units_delta::text,'priorSalesCents',prior_sales::text,'priorTransactionCount',prior_transactions::text,
      'priorPeriodFrom',prior_from,'priorPeriodToExclusive',prior_to),
    'payments',jsonb_build_object('status',payment_quality,'basis','GROSS_ORIGINAL_SALE_TENDER',
      'refundsIncluded',false,'creditRepaymentsIncluded',false,'digitalValueIncluded',false,'tenders',tenders),
    'inventory',jsonb_build_object('status',inventory_quality,'quantityUnit','PRODUCT_NATIVE_UNIT',
      'financialValueAvailable',false,'items',inventory,'truncated',inventory_truncated,'limit',1000),
    'completeness',jsonb_build_object('classification',completeness,'reasons',reason_list,
      'sales4BStatus',current_report->'completeness'->>'status','sales4BReconciliation',current_report->'reconciliation'->>'sales',
      'trendReconciliation',trend_reconciliation),
    'limitations',jsonb_build_array('Net sales and refunds follow Sprint 4B; trends use Johannesburg session business dates.',
      'Periods without any trading session are unavailable rather than asserted to be zero activity.',
      'Product analytics include physical products only; archived catalogue products retain their stable identifiers.',
      'No product cost, margin, purchase amount, or inferred shrinkage is reported.'));
  return result;
end
$function$;

alter function public.owner_shop_analytics_v1(uuid,date,date,text) owner to postgres;
revoke all on function public.owner_shop_analytics_v1(uuid,date,date,text) from public,anon,service_role;
grant execute on function public.owner_shop_analytics_v1(uuid,date,date,text) to authenticated;

insert into private.refund_consumer_registry(consumer_signature,classification)
values ('public.owner_shop_analytics_v1(uuid,date,date,text)','financial_reader')
on conflict(consumer_signature) do nothing;
insert into private.credit_consumer_registry(consumer_signature,classification)
values ('public.owner_shop_analytics_v1(uuid,date,date,text)','approved_direct_source_exception')
on conflict(consumer_signature) do nothing;

-- Preserve the accepted credit-consumer discovery guard while registering this
-- narrowly audited original-tender ledger read. The body fingerprint pins it.
do $credit_manifest_extension$
declare source text; anchor text; replacement text; digest_anchor text; fingerprint text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:=$anchor$        "public.owner_financial_position_v1(uuid,date)":"approved_direct_source_exception"$anchor$;
  replacement:=anchor||E',\n        "public.owner_shop_analytics_v1(uuid,date,date,text)":"approved_direct_source_exception"';
  if pg_catalog.strpos(source,replacement)=0 then
    if pg_catalog.strpos(source,anchor)=0 or
       pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))<>pg_catalog.length(anchor) then
      raise exception 'sprint5_credit_consumer_assertion_anchor_missing' using errcode='P0001';
    end if;
    execute pg_catalog.replace(source,anchor,replacement);
  end if;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  digest_anchor:=') expected(signature,fingerprint) loop';
  replacement:=E',\n    (''public.owner_shop_analytics_v1(uuid,date,date,text)'',''SPRINT5_READER_DIGEST'')\n  ) expected(signature,fingerprint) loop';
  if pg_catalog.strpos(source,digest_anchor)=0 or
     pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,digest_anchor,''))<>pg_catalog.length(digest_anchor) then
    raise exception 'sprint5_financial_reader_digest_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,digest_anchor,replacement);
  fingerprint:=pg_catalog.encode(extensions.digest(
    pg_catalog.pg_get_functiondef('public.owner_shop_analytics_v1(uuid,date,date,text)'::regprocedure),'sha256'),'hex');
  if pg_catalog.strpos(source,'SPRINT5_READER_DIGEST')=0 then
    raise exception 'sprint5_financial_reader_digest_placeholder_missing' using errcode='P0001';
  end if;
  execute pg_catalog.replace(source,'SPRINT5_READER_DIGEST',fingerprint);
end
$credit_manifest_extension$;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_2a_capabilities();

do $reader_postconditions$
begin
  if not exists(select 1 from pg_catalog.pg_proc p
      where p.oid='public.owner_shop_analytics_v1(uuid,date,date,text)'::regprocedure
        and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
        and p.proconfig @> array['search_path=""','statement_timeout=10s']::text[]
        and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
        and pg_catalog.strpos(p.prosrc,'private.require_owner_dashboard(p_shop_id)')>0)
     or not exists(select 1 from private.refund_consumer_registry
        where consumer_signature='public.owner_shop_analytics_v1(uuid,date,date,text)' and classification='financial_reader')
     or not exists(select 1 from private.credit_consumer_registry
        where consumer_signature='public.owner_shop_analytics_v1(uuid,date,date,text)' and classification='approved_direct_source_exception') then
    raise exception 'sprint5_reader_contract_invalid' using errcode='P0001';
  end if;
  if has_function_privilege('anon','public.owner_shop_analytics_v1(uuid,date,date,text)','EXECUTE')
     or has_function_privilege('service_role','public.owner_shop_analytics_v1(uuid,date,date,text)','EXECUTE')
     or not has_function_privilege('authenticated','public.owner_shop_analytics_v1(uuid,date,date,text)','EXECUTE') then
    raise exception 'sprint5_reader_acl_invalid' using errcode='P0001';
  end if;
end
$reader_postconditions$;
commit;
