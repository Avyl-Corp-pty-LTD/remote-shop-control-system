begin;

-- Owner reporting only. The stable reader uses one PostgreSQL statement snapshot and reads
-- authoritative net revenue, inventory movements, and movement cost entries. Sale snapshots are
-- checked as evidence and never added to COGS.
create function private.profitability_period_facts(p_shop_id uuid,p_period text,p_anchor_date date)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare
  p record; sales_report jsonb; m jsonb; r jsonb; c jsonb; loss jsonb; checks jsonb;
  activated_at timestamptz; activation_version text; physical_sales numeric:=0; digital_sales numeric:=0;
  total_sales numeric:=0; exact_subminor numeric:=0; rounded_cogs numeric; residual numeric;
  required_count bigint:=0; covered_count bigint:=0; missing_count bigint:=0; no_reversal bigint:=0;
  unknown_refund_originals bigint:=0;
  missing_source_events bigint:=0;
  no_entry_count bigint:=0; unknown_cost_count bigint:=0; partial_cost_count bigint:=0;
  preactivation_count bigint:=0;
  unknown_refund_restore_count bigint:=0;
  sale_cost_subminor numeric:=0; correction_replace_subminor numeric:=0;
  correction_restore_subminor numeric:=0; refund_restore_subminor numeric:=0;
  unknown_losses bigint:=0; writeoff_subminor numeric:=0; adjustment_subminor numeric:=0; conversion_subminor numeric:=0;
  r1 text:='PASS'; r2 text:='PASS'; r3 text:='PASS'; r4 text:='PASS'; r5 text:='PASS'; r6 text:='PASS'; r7 text:='PASS';
  integrity_error boolean:=false; availability text; gp_availability text; gp_cents numeric; margin numeric;
  missing_reasons jsonb:='[]'::jsonb; limitations jsonb:='[]'::jsonb; status text;
begin
  select * into p from private.owner_report_period_v1(p_shop_id,p_period,p_anchor_date);
  select a.activated_at,a.calculation_contract_version into activated_at,activation_version
    from private.inventory_costing_activations a where a.shop_id=p_shop_id;
  select public.owner_report_sales_v1(p_shop_id,p_period,p_anchor_date) into sales_report;
  status:=case when p.period_status='NO_SESSIONS_IN_PERIOD' then 'NO_SESSIONS_IN_PERIOD' else 'AVAILABLE' end;

  if status='NO_SESSIONS_IN_PERIOD' then
    return jsonb_build_object(
      'definitionVersion',1,'report','profitability','period',jsonb_build_object(
        'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
        'sessionCount',0,'sessions',p.sessions),'asOf',p.as_of,'status',status,'quality','PASS',
      'revenue',jsonb_build_object('physicalNetSalesCents','0','digitalNetSalesCents','0','netCompletedSalesCents','0'),
      'cost',jsonb_build_object('availability',case when activated_at is null then 'NOT_ACTIVATED' else 'AVAILABLE' end,
        'physicalCogsCents',case when activated_at is null then null else '0' end,
        'exactSubminor',case when activated_at is null then null else '0' end,
        'exactMinusRoundedSubminor',case when activated_at is null then null else '0' end,
        'requiredEventCount',0,'coveredEventCount',0,'missingEventCount',0,'missingReasons','[]'::jsonb,
        'noCogsReversalPostedCount',0),
      'grossProfit',jsonb_build_object('availability',case when activated_at is null then 'NOT_ACTIVATED' else 'MARGIN_UNDEFINED_ZERO_SALES' end,
        'physicalProductGrossProfitCents',case when activated_at is null then null else '0' end,
        'physicalGrossMarginPercent',null,'disclosure','Excludes digital services'),
      'inventoryLosses',jsonb_build_object('status',case when activated_at is null then 'NOT_ACTIVATED' else 'AVAILABLE' end,
        'writeOffCents',case when activated_at is null then null else '0' end,
        'negativeAdjustmentCents',case when activated_at is null then null else '0' end,
        'conversionLossCents',case when activated_at is null then null else '0' end,'unknownLossCount',0),
      'reconciliation',jsonb_build_object('R-P1','NOT_APPLICABLE','R-P2','NOT_APPLICABLE','R-P3','NOT_APPLICABLE',
        'R-P4','NOT_APPLICABLE','R-P5','NOT_APPLICABLE','R-P6','NOT_APPLICABLE','R-P7','NOT_APPLICABLE'),
      'limitations',jsonb_build_array(case when activated_at is null then 'Costing was not activated; historical costs remain unknown.' else 'No sessions occurred in the selected period.' end));
  end if;

  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  original_lines as (
    select l.product_kind,sum(l.line_total_cents::numeric) amount
    from public.sales s join chosen q on q.id=s.shop_session_id
    join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id
    where s.shop_id=p_shop_id group by l.product_kind
  ), correction_lines as (
    select l.product_kind,sum(l.line_total_cents::numeric*case l.line_role when 'reversed' then -1 else 1 end) amount
    from public.sale_amendments a join chosen q on q.id=a.event_session_id
    join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
    where a.shop_id=p_shop_id and a.amendment_kind='correction' group by l.product_kind
  ), refund_lines as (
    select l.product_kind,sum(l.line_total_cents::numeric) amount
    from private.sale_refund_completions f join chosen q on q.id=f.event_session_id
    join public.sale_amendments a on a.shop_id=f.shop_id and a.id=f.amendment_id and a.amendment_kind='refund'
    join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'
    where f.shop_id=p_shop_id group by l.product_kind
  )
  select coalesce(sum(o.amount) filter(where o.product_kind='physical'),0)
       + coalesce(sum(x.amount) filter(where x.product_kind='physical'),0)
       - coalesce(sum(f.amount) filter(where f.product_kind='physical'),0),
    coalesce(sum(o.amount) filter(where o.product_kind='digital_service'),0)
       + coalesce(sum(x.amount) filter(where x.product_kind='digital_service'),0)
       - coalesce(sum(f.amount) filter(where f.product_kind='digital_service'),0)
  into physical_sales,digital_sales from original_lines o full join correction_lines x using(product_kind)
    full join refund_lines f using(product_kind);
  physical_sales:=coalesce(physical_sales,0); digital_sales:=coalesce(digital_sales,0);
  total_sales:=coalesce((sales_report->'metrics'->>'netCompletedSalesCents')::numeric,0);
  if physical_sales+digital_sales<>total_sales then r7:='MISMATCH'; integrity_error:=true; end if;

  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  required as (
    select m.id,m.shop_session_id,m.movement_type,m.sale_line_id,m.sale_amendment_line_id,m.recorded_at
    from public.inventory_movements m join chosen q on q.id=m.shop_session_id
    where m.shop_id=p_shop_id and m.movement_type in ('sale','correction_replace','correction_restore')
      and m.product_kind='physical'
    union all
    select m.id,m.shop_session_id,m.movement_type,m.sale_line_id,m.sale_amendment_line_id,m.recorded_at
    from public.inventory_movements m join chosen q on q.id=m.shop_session_id
    where m.shop_id=p_shop_id and m.movement_type='refund_restore' and m.product_kind='physical'
  ), cost_rows as (
    select m.id,m.shop_session_id,m.movement_type,e.entry_id,e.cost_state,e.value_minor_numerator,e.value_minor_denominator
    from required m left join private.inventory_cost_entries e
      on e.shop_id=p_shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement'
        and activated_at is not null and m.recorded_at>=activated_at
  )
  select count(*),
    count(*) filter(where entry_id is not null and cost_state='KNOWN' and value_minor_numerator is not null),
    count(*) filter(where entry_id is null or cost_state<>'KNOWN' or value_minor_numerator is null),
    coalesce(-sum(value_minor_numerator*1000000/value_minor_denominator) filter(where value_minor_numerator is not null and value_minor_denominator>0),0),
    coalesce(-sum(value_minor_numerator*1000000/value_minor_denominator) filter(where movement_type='sale' and value_minor_numerator is not null and value_minor_denominator>0),0),
    coalesce(-sum(value_minor_numerator*1000000/value_minor_denominator) filter(where movement_type='correction_replace' and value_minor_numerator is not null and value_minor_denominator>0),0),
    coalesce(-sum(value_minor_numerator*1000000/value_minor_denominator) filter(where movement_type='correction_restore' and value_minor_numerator is not null and value_minor_denominator>0),0),
    coalesce(-sum(value_minor_numerator*1000000/value_minor_denominator) filter(where movement_type='refund_restore' and value_minor_numerator is not null and value_minor_denominator>0),0),
    (select count(*) from private.sale_refund_completions f join chosen q on q.id=f.event_session_id
      join public.sale_amendments a on a.shop_id=f.shop_id and a.id=f.amendment_id
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'
      where f.shop_id=p_shop_id and l.product_kind='physical'
        and not exists(select 1 from public.inventory_movements rm where rm.shop_id=f.shop_id
          and rm.sale_amendment_line_id=l.id and rm.movement_type='refund_restore'))
  into required_count,covered_count,missing_count,exact_subminor,sale_cost_subminor,
    correction_replace_subminor,correction_restore_subminor,refund_restore_subminor,no_reversal from cost_rows;
  select count(*) into unknown_refund_restore_count from public.inventory_movements m
    join (select (x->>'sessionId')::uuid session_id from jsonb_array_elements(p.sessions) x) q
      on q.session_id=m.shop_session_id
    left join private.inventory_cost_entries e on e.shop_id=m.shop_id and e.movement_id=m.id
      and e.entry_purpose='inventory_movement' and activated_at is not null and m.recorded_at>=activated_at
    where m.shop_id=p_shop_id and m.product_kind='physical' and m.movement_type='refund_restore'
      and (e.entry_id is null or e.cost_state<>'KNOWN' or e.value_minor_numerator is null);
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  missing_sales as (
    select count(*) n from public.sales s join chosen q on q.id=s.shop_session_id
    join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id and l.product_kind='physical'
    where s.shop_id=p_shop_id and not exists(select 1 from public.inventory_movements m
      where m.shop_id=s.shop_id and m.sale_line_id=l.id and m.movement_type='sale')
  ), missing_corrections as (
    select count(*) n from public.sale_amendments a join chosen q on q.id=a.event_session_id
    join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.product_kind='physical'
    where a.shop_id=p_shop_id and a.amendment_kind='correction'
      and ((l.line_role='replacement' and l.inventory_effect_state='replacement_posted'
          and not exists(select 1 from public.inventory_movements m where m.shop_id=a.shop_id
            and m.sale_amendment_line_id=l.id and m.movement_type='correction_replace'))
        or (l.line_role='reversed' and l.inventory_effect_state='restore_posted'
          and not exists(select 1 from public.inventory_movements m where m.shop_id=a.shop_id
            and m.sale_amendment_line_id=l.id and m.movement_type='correction_restore')))
  ), missing_refunds as (
    select count(*) n from private.sale_refund_completions f join chosen q on q.id=f.event_session_id
    join public.sale_amendments a on a.shop_id=f.shop_id and a.id=f.amendment_id
    join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'
    where f.shop_id=p_shop_id and l.product_kind='physical' and l.inventory_effect_state='restore_posted'
      and not exists(select 1 from public.inventory_movements m where m.shop_id=f.shop_id
        and m.sale_amendment_line_id=l.id and m.movement_type='refund_restore')
  )
  select coalesce((select n from missing_sales),0)+coalesce((select n from missing_corrections),0)
      +coalesce((select n from missing_refunds),0) into missing_source_events;
  required_count:=required_count+missing_source_events;
  missing_count:=missing_count+missing_source_events;
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  refund_sources as (
    select a.shop_id,l.original_sale_line_id,l.original_amendment_line_id
    from private.sale_refund_completions f join chosen q on q.id=f.event_session_id
    join public.sale_amendments a on a.shop_id=f.shop_id and a.id=f.amendment_id
    join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'
    where f.shop_id=p_shop_id and l.product_kind='physical'
  )
  select count(*) into unknown_refund_originals from refund_sources s
  where not exists(
    select 1 from public.inventory_movements om
    join private.inventory_cost_entries oe on oe.shop_id=om.shop_id and oe.movement_id=om.id
      and oe.entry_purpose='inventory_movement' and oe.cost_state='KNOWN'
      and oe.value_minor_numerator is not null and om.recorded_at>=coalesce(activated_at,'infinity'::timestamptz)
    where om.shop_id=s.shop_id and ((s.original_sale_line_id is not null and om.sale_line_id=s.original_sale_line_id)
      or (s.original_amendment_line_id is not null and om.sale_amendment_line_id=s.original_amendment_line_id))
  );
  if unknown_refund_originals>0 then missing_count:=missing_count+unknown_refund_originals; end if;
  if exists(select 1 from private.inventory_cost_entries e join public.inventory_movements m
       on m.shop_id=e.shop_id and m.id=e.movement_id
      where e.shop_id=p_shop_id and e.entry_purpose='inventory_movement'
        and e.shop_session_id is distinct from m.shop_session_id
        and m.shop_session_id in (select (x->>'sessionId')::uuid from jsonb_array_elements(p.sessions) x)) then r4:='MISMATCH'; integrity_error:=true; end if;
  if exists(select 1 from public.inventory_movements m
      left join public.sale_lines sl on sl.shop_id=m.shop_id and sl.id=m.sale_line_id
      left join public.sales s on s.shop_id=sl.shop_id and s.id=sl.sale_id
      left join public.sale_amendment_lines al on al.shop_id=m.shop_id and al.id=m.sale_amendment_line_id
      left join public.sale_amendments a on a.shop_id=al.shop_id and a.id=al.amendment_id
      left join private.sale_refund_completions f on f.shop_id=m.shop_id
        and f.amendment_id=al.amendment_id and m.movement_type='refund_restore'
      where m.shop_id=p_shop_id and m.shop_session_id in
        (select (x->>'sessionId')::uuid from jsonb_array_elements(p.sessions) x)
        and ((m.movement_type='sale' and (s.id is null or s.shop_session_id is distinct from m.shop_session_id))
          or (m.movement_type in ('correction_replace','correction_restore')
            and (a.id is null or a.event_session_id is distinct from m.shop_session_id)))) then
    r4:='MISMATCH'; integrity_error:=true;
  end if;
  if exists(select 1 from public.inventory_movements m
      left join public.sale_amendment_lines al on al.shop_id=m.shop_id and al.id=m.sale_amendment_line_id
      left join private.sale_refund_completions f on f.shop_id=m.shop_id and f.amendment_id=al.amendment_id
      where m.shop_id=p_shop_id and m.movement_type='refund_restore'
        and m.shop_session_id in (select (x->>'sessionId')::uuid from jsonb_array_elements(p.sessions) x)
        and (f.amendment_id is null or f.event_session_id is distinct from m.shop_session_id)) then
    r4:='MISMATCH'; integrity_error:=true;
  end if;
  if exists(select 1 from private.inventory_cost_entries e join public.inventory_movements m
       on m.shop_id=e.shop_id and m.id=e.movement_id
      where e.shop_id=p_shop_id and e.entry_purpose='inventory_movement'
        and m.product_kind='physical'
        and m.movement_type in ('sale','correction_replace','correction_restore','refund_restore')
        and e.shop_session_id in (select (x->>'sessionId')::uuid from jsonb_array_elements(p.sessions) x)
        and e.value_minor_numerator is not null
        and (e.value_minor_denominator is null or e.value_minor_denominator<=0
          or mod(e.value_minor_numerator*1000000,nullif(e.value_minor_denominator,0))<>0)) then
    integrity_error:=true; r1:='MISMATCH'; end if;
  rounded_cogs:=sign(exact_subminor)*private.cost_round_half_even(abs(exact_subminor),1000000);
  residual:=exact_subminor-rounded_cogs*1000000;
  if rounded_cogs*1000000+residual<>exact_subminor then r5:='MISMATCH'; integrity_error:=true; end if;
  if activated_at is not null and exists(select 1 from public.inventory_movements m
    where m.shop_id=p_shop_id and m.shop_session_id in
      (select (x->>'sessionId')::uuid from jsonb_array_elements(p.sessions) x)
      and m.recorded_at>=activated_at
      and not exists(select 1 from private.inventory_cost_entries e where e.shop_id=m.shop_id
        and e.movement_id=m.id and e.entry_purpose='inventory_movement')) then
    r6:='MISMATCH'; integrity_error:=true;
  end if;
  if exact_subminor is distinct from sale_cost_subminor+correction_replace_subminor+
      correction_restore_subminor+refund_restore_subminor then
    r1:='MISMATCH'; integrity_error:=true;
  end if;

  if exists(select 1 from private.sale_cost_snapshot_sources s
    left join private.inventory_cost_entries snap on snap.shop_id=s.shop_id and snap.entry_id=s.snapshot_entry_id
    left join private.inventory_cost_entries movement on movement.shop_id=s.shop_id and movement.entry_id=s.movement_entry_id
    where s.shop_id=p_shop_id and exists(select 1 from public.inventory_movements sm
      where sm.shop_id=s.shop_id and sm.id=s.movement_id and sm.shop_session_id in
        (select (x->>'sessionId')::uuid from jsonb_array_elements(p.sessions) x))
      and (snap.entry_id is null or movement.entry_id is null
        or (case when snap.value_minor_denominator>0
              and mod(snap.value_minor_numerator*1000000,snap.value_minor_denominator)=0
            then snap.value_minor_numerator*1000000/snap.value_minor_denominator else null end is distinct from
          case when movement.value_minor_denominator>0
              and mod(movement.value_minor_numerator*1000000,movement.value_minor_denominator)=0
            then abs(movement.value_minor_numerator*1000000/movement.value_minor_denominator) else null end))) then
    r2:='MISMATCH'; integrity_error:=true;
  end if;
  if exists(select 1 from private.sale_amendment_cost_snapshots s
    left join private.inventory_cost_entries movement on movement.shop_id=s.shop_id and movement.entry_id=s.movement_entry_id
    where s.shop_id=p_shop_id and exists(select 1 from public.inventory_movements sm
      where sm.shop_id=s.shop_id and sm.id=s.movement_id and sm.shop_session_id in
        (select (x->>'sessionId')::uuid from jsonb_array_elements(p.sessions) x))
      and (s.value_subminor is distinct from
        case when movement.value_minor_denominator>0
          and mod(movement.value_minor_numerator*1000000,movement.value_minor_denominator)=0
          then abs(movement.value_minor_numerator*1000000/movement.value_minor_denominator) else null end)) then
    r3:='MISMATCH'; integrity_error:=true;
  end if;
  if missing_count>0 then
    missing_reasons:='[]'::jsonb;
    if missing_source_events>0 then
      missing_reasons:=missing_reasons||jsonb_build_array(jsonb_build_object('reason','REQUIRED_MOVEMENT_MISSING','eventCount',missing_source_events));
    end if;
    with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x)
    select count(*) filter(where e.entry_id is null),
      count(*) filter(where e.cost_state='UNKNOWN'),count(*) filter(where e.cost_state='PARTIAL'),
      count(*) filter(where activated_at is not null and m.recorded_at<activated_at)
    into no_entry_count,unknown_cost_count,partial_cost_count,preactivation_count
    from public.inventory_movements m join chosen q on q.id=m.shop_session_id
    left join private.inventory_cost_entries e on e.shop_id=m.shop_id and e.movement_id=m.id
      and e.entry_purpose='inventory_movement' and activated_at is not null and m.recorded_at>=activated_at
    where m.shop_id=p_shop_id and m.product_kind='physical'
      and m.movement_type in ('sale','correction_replace','correction_restore','refund_restore');
    if no_entry_count>0 then missing_reasons:=missing_reasons||jsonb_build_array(jsonb_build_object('reason','MOVEMENT_COST_ENTRY_MISSING','eventCount',no_entry_count)); end if;
    if unknown_cost_count>0 then missing_reasons:=missing_reasons||jsonb_build_array(jsonb_build_object('reason','UNKNOWN_COST','eventCount',unknown_cost_count)); end if;
    if partial_cost_count>0 then missing_reasons:=missing_reasons||jsonb_build_array(jsonb_build_object('reason','PARTIAL_COST','eventCount',partial_cost_count)); end if;
    if preactivation_count>0 then missing_reasons:=missing_reasons||jsonb_build_array(jsonb_build_object('reason','PRE_ACTIVATION_EVENT','eventCount',preactivation_count)); end if;
    if unknown_refund_originals>0 then missing_reasons:=missing_reasons||jsonb_build_array(jsonb_build_object('reason','REFUND_ORIGINAL_COST_UNKNOWN','eventCount',unknown_refund_originals)); end if;
    if unknown_refund_restore_count>0 then missing_reasons:=missing_reasons||jsonb_build_array(jsonb_build_object('reason','REFUND_RESTORATION_COST_UNKNOWN','eventCount',unknown_refund_restore_count)); end if;
  end if;
  if no_reversal>0 then limitations:=limitations||jsonb_build_array('No COGS reversal posted for restorations without an authoritative cost movement.'); end if;
  if unknown_refund_originals>0 then limitations:=limitations||jsonb_build_array('The associated original acquisition cost is unknown for one or more refund events.'); end if;

  if activated_at is null then availability:='NOT_ACTIVATED';
  elsif integrity_error then availability:='INTEGRITY_ERROR';
  elsif missing_count>0 or required_count<>covered_count then availability:='PARTIAL_COST_COVERAGE';
  else availability:='AVAILABLE'; end if;
  if availability='AVAILABLE' then
    gp_cents:=physical_sales-rounded_cogs;
    if physical_sales=0 then gp_availability:='MARGIN_UNDEFINED_ZERO_SALES'; margin:=null;
    elsif physical_sales<0 then gp_availability:='MARGIN_UNDEFINED_NEGATIVE_SALES'; margin:=null;
    else
      gp_availability:='AVAILABLE';
      margin:=sign(gp_cents)*private.cost_round_half_even(abs(gp_cents*10000),physical_sales);
    end if;
  else gp_availability:=availability; gp_cents:=null; margin:=null; end if;

  if activated_at is null then limitations:=limitations||jsonb_build_array('Costing was not activated; historical costs remain unknown.'); end if;
  if missing_count>0 then limitations:=limitations||jsonb_build_array('Physical gross profit is withheld because required cost facts are missing or unknown.'); end if;
  if (sales_report->'period'->>'status')='IN_PROGRESS' then limitations:=limitations||jsonb_build_array('Period is in progress and figures may change.'); end if;

  select coalesce(sum(-e.value_minor_numerator*1000000/e.value_minor_denominator)
      filter(where m.movement_type='write_off' and e.value_minor_denominator>0),0),
    coalesce(sum(-e.value_minor_numerator*1000000/e.value_minor_denominator)
      filter(where m.movement_type='count_adjustment' and m.quantity_delta<0 and e.value_minor_denominator>0),0),
    coalesce((select sum(x.value_subminor) from private.inventory_cost_conversion_losses x
      join private.inventory_cost_entries ce on ce.shop_id=x.shop_id and ce.entry_id=x.movement_entry_id
      join public.inventory_movements cm on cm.shop_id=ce.shop_id and cm.id=ce.movement_id
      where x.shop_id=p_shop_id and cm.shop_session_id in
        (select (v->>'sessionId')::uuid from jsonb_array_elements(p.sessions) v)
        and activated_at is not null and cm.recorded_at>=activated_at),0)
  into writeoff_subminor,adjustment_subminor,conversion_subminor
  from public.inventory_movements m left join private.inventory_cost_entries e
    on e.shop_id=m.shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement'
  where m.shop_id=p_shop_id and m.shop_session_id in
    (select (v->>'sessionId')::uuid from jsonb_array_elements(p.sessions) v)
    and m.movement_type in ('write_off','count_adjustment')
    and (activated_at is not null and m.recorded_at>=activated_at);
  select count(*) into unknown_losses from public.inventory_movements m left join private.inventory_cost_entries e
    on e.shop_id=m.shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement'
    where m.shop_id=p_shop_id and m.shop_session_id in
      (select (v->>'sessionId')::uuid from jsonb_array_elements(p.sessions) v)
      and ((m.movement_type='write_off') or (m.movement_type='count_adjustment' and m.quantity_delta<0))
      and (e.value_minor_numerator is null or e.value_minor_denominator is null
        or e.value_minor_denominator<=0
        or mod(e.value_minor_numerator*1000000,nullif(e.value_minor_denominator,0))<>0);
  select unknown_losses + count(*) into unknown_losses from private.inventory_cost_conversion_losses x
    join private.inventory_cost_entries ce on ce.shop_id=x.shop_id and ce.entry_id=x.movement_entry_id
    join public.inventory_movements cm on cm.shop_id=ce.shop_id and cm.id=ce.movement_id
    where x.shop_id=p_shop_id and x.uncosted_milli>0 and cm.shop_session_id in
      (select (v->>'sessionId')::uuid from jsonb_array_elements(p.sessions) v)
      and activated_at is not null and cm.recorded_at>=activated_at;

  checks:=jsonb_build_object('R-P1',r1,'R-P2',r2,'R-P3',r3,'R-P4',r4,'R-P5',r5,'R-P6',r6,'R-P7',r7);
  return jsonb_build_object('definitionVersion',1,'report','profitability','period',jsonb_build_object(
      'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
      'sessionCount',p.session_count,'sessions',p.sessions),'asOf',p.as_of,'status','AVAILABLE',
    'quality',case when integrity_error then 'MISMATCH' else 'PASS' end,
    'revenue',jsonb_build_object('physicalNetSalesCents',physical_sales::text,
      'digitalNetSalesCents',digital_sales::text,'netCompletedSalesCents',total_sales::text),
    'cost',jsonb_build_object('availability',availability,
      'physicalCogsCents',case when availability in ('AVAILABLE','MARGIN_UNDEFINED_ZERO_SALES','MARGIN_UNDEFINED_NEGATIVE_SALES') then rounded_cogs::text else null end,
      'exactSubminor',case when availability in ('AVAILABLE','MARGIN_UNDEFINED_ZERO_SALES','MARGIN_UNDEFINED_NEGATIVE_SALES') then exact_subminor::text else null end,
      'exactMinusRoundedSubminor',case when availability in ('AVAILABLE','MARGIN_UNDEFINED_ZERO_SALES','MARGIN_UNDEFINED_NEGATIVE_SALES') then residual::text else null end,
      'requiredEventCount',required_count,'coveredEventCount',covered_count,'missingEventCount',missing_count,
      'missingReasons',missing_reasons,'noCogsReversalPostedCount',no_reversal),
    'grossProfit',jsonb_build_object('availability',gp_availability,
      'physicalProductGrossProfitCents',gp_cents::text,'physicalGrossMarginPercent',case when margin is null then null else
        (case when margin<0 then '-' else '' end)||trunc(abs(margin)/100)::text||'.'||lpad(mod(abs(margin),100)::text,2,'0') end,
      'disclosure','Excludes digital services'),
    'inventoryLosses',jsonb_build_object('status',case when activated_at is null then 'NOT_ACTIVATED'
        when unknown_losses>0 then 'PARTIAL' else 'AVAILABLE' end,
      'writeOffCents',case when activated_at is null then null else private.cost_round_half_even(writeoff_subminor,1000000)::text end,
      'negativeAdjustmentCents',case when activated_at is null then null else private.cost_round_half_even(adjustment_subminor,1000000)::text end,
      'conversionLossCents',case when activated_at is null then null else private.cost_round_half_even(conversion_subminor,1000000)::text end,
      'unknownLossCount',unknown_losses),
    'reconciliation',checks,'limitations',limitations);
end
$function$;
revoke all on function private.profitability_period_facts(uuid,text,date) from public,anon,authenticated,service_role;

create function public.owner_report_profitability_v1(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
begin
  perform private.require_owner_dashboard(p_shop_id);
  return private.profitability_period_facts(p_shop_id,p_period,p_anchor_date);
end
$function$;
revoke all on function public.owner_report_profitability_v1(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_profitability_v1(uuid,text,date) to authenticated;

commit;
