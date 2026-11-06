
do $sprint4b_preflight$
begin
  if current_setting('server_version_num')::integer/10000<>17
     or (select max(version) from supabase_migrations.schema_migrations)<>'20261106220000'
     or exists(select 1 from supabase_migrations.schema_migrations where version>'20261106220000')
     or not exists(select 1 from supabase_migrations.schema_migrations
       where version='20261106220000' and name='phase_2_sprint_3f_refund_preview_product_kind_cast') then
    raise exception 'sprint4b_predecessor_identity_or_ledger_mismatch' using errcode='P0001';
  end if;
  if encode(extensions.digest(pg_catalog.pg_get_functiondef(
      'private.assert_sprint13_2a_capabilities()'::regprocedure),'sha256'),'hex')
      is distinct from 'cac75e98ca517aee59f5526481737fde14b002ea04161fa7d3e7d138db6181b8' then
    raise exception 'sprint4b_capability_manifest_predecessor_mismatch' using errcode='P0001';
  end if;
end
$sprint4b_preflight$;

-- Sprint 4B date-range report. Its stable nested reader calls share this
-- statement's MVCC snapshot. The established daily readers remain the sources
-- of accepted sales, refund, COGS, loss, tender, and credit-repayment logic.
create function public.owner_financial_performance_v1(
  p_shop_id uuid,
  p_from_date date,
  p_to_date_exclusive date
)
returns jsonb
language plpgsql stable security definer
set search_path=''
set statement_timeout='10s'
as $function$
declare
  today_local date := (statement_timestamp() at time zone 'Africa/Johannesburg')::date;
  snapshot_at timestamptz := statement_timestamp();
  d date;
  session_count bigint;
  has_open_session boolean;
  sales_day jsonb;
  profit_day jsonb;
  credit_day jsonb;
  day_status text;
  physical_gross numeric := 0;
  signed_corrections numeric := 0;
  completed_refunds numeric := 0;
  physical_net numeric := 0;
  digital_gross numeric := 0;
  digital_corrections numeric := 0;
  digital_refunds numeric := 0;
  digital_net numeric := 0;
  cogs numeric := 0;
  cogs_complete boolean := true;
  cogs_seen boolean := false;
  cost_activated_at timestamptz;
  cost_required_count bigint := 0;
  cost_covered_count bigint := 0;
  cost_missing_count bigint := 0;
  cost_missing_reasons jsonb := '[]'::jsonb;
  profit_quality text := 'PASS';
  sales_quality text := 'PASS';
  sales_amounts_compromised boolean := false;
  credit_quality text := 'PASS';
  tender_quality text := 'AVAILABLE';
  cash_tenders numeric := 0;
  card_tenders numeric := 0;
  credit_tenders numeric := 0;
  repayments numeric := 0;
  expense_original numeric := 0;
  expense_original_count bigint := 0;
  expense_correction_delta numeric := 0;
  expense_correction_count bigint := 0;
  expense_total numeric := 0;
  expense_invalid_count bigint := 0;
  expense_date_mismatch_count bigint := 0;
  writeoff numeric := 0;
  negative_adjustment numeric := 0;
  conversion_loss numeric := 0;
  unknown_loss_count bigint := 0;
  loss_partial boolean := false;
  loss_not_activated boolean := false;
  p_recon jsonb := '{}'::jsonb;
  sales_recon jsonb := '{}'::jsonb;
  credit_recon jsonb := '{}'::jsonb;
  day_recon jsonb;
  limitations jsonb := '[]'::jsonb;
  quality text;
  availability text;
  expense_status text := 'AVAILABLE';
  expense_correction_status text := 'PASS';
  credit_repayment_status text := 'AVAILABLE';
  physical_sales_reconciliation text := 'PASS';
  reconstructed_physical_net numeric;
  period_state text;
  costing_activated boolean := false;
  result jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);

  if p_from_date is null or p_to_date_exclusive is null
     or p_from_date >= p_to_date_exclusive
     or p_from_date > today_local
     or p_to_date_exclusive > today_local + 1
     or p_to_date_exclusive - p_from_date > 366 then
    raise exception 'invalid_period' using errcode='22023';
  end if;

  select count(*)::bigint,
    coalesce(bool_or(s.state <> 'closed'),false)
    into session_count,has_open_session
    from public.shop_sessions s
   where s.shop_id=p_shop_id
     and s.business_date >= p_from_date
     and s.business_date < p_to_date_exclusive;
  if session_count > 400 then
    raise exception 'invalid_period' using errcode='22023';
  end if;
  select a.activated_at into cost_activated_at
    from private.inventory_costing_activations a where a.shop_id=p_shop_id;

  -- Existing financial readers accept DAY/WEEK/MONTH and already implement
  -- canonical event, reconciliation, and cost activation rules. Compose only
  -- distinct session business dates so empty dates do not trigger reader work.
  for d in select distinct s.business_date from public.shop_sessions s
    where s.shop_id=p_shop_id and s.business_date >= p_from_date
      and s.business_date < p_to_date_exclusive order by s.business_date
  loop
    sales_day := public.owner_report_sales_v1(p_shop_id,'DAY',d);
    profit_day := private.profitability_period_facts(p_shop_id,'DAY',d);
    credit_day := public.owner_report_credit_v1(p_shop_id,'DAY',d);

    day_status := coalesce(sales_day->'period'->>'status','UNAVAILABLE');
    if day_status <> 'NO_SESSIONS_IN_PERIOD' then
      if sales_day->>'quality' in ('INTEGRITY_CONFLICT','NEEDS_ATTENTION')
         or sales_day->'reconciliation'->>'R1' = 'MISMATCH'
         or sales_day->'reconciliation'->>'R7' = 'MISMATCH' then
        sales_quality := 'MISMATCH';
      elsif sales_day->>'quality' in ('PARTIAL','INCOMPLETE') and sales_quality = 'PASS' then
        sales_quality := 'INCOMPLETE';
        if tender_quality='AVAILABLE' then tender_quality := 'PARTIAL'; end if;
      end if;
      if nullif(sales_day->'metrics'->>'originalGrossCents','') is null
         or (sales_day->'metrics'->>'originalGrossCents')::numeric is distinct from
            (sales_day->'reconciliation'->>'lineOriginalGrossCents')::numeric
         or nullif(sales_day->'metrics'->>'signedCorrectionEffectsCents','') is null
         or (sales_day->'metrics'->>'signedCorrectionEffectsCents')::numeric is distinct from
            (sales_day->'reconciliation'->>'lineCorrectionEffectsCents')::numeric then
        sales_amounts_compromised := true;
      end if;
      if coalesce((sales_day->'metrics'->>'legacyUnallocatedCents')::numeric,0)<>0 then
        tender_quality := 'PARTIAL';
      end if;
      physical_net := physical_net + coalesce((profit_day->'revenue'->>'physicalNetSalesCents')::numeric,0);
      digital_net := digital_net + coalesce((profit_day->'revenue'->>'digitalNetSalesCents')::numeric,0);
      cash_tenders := cash_tenders + coalesce((sales_day->'metrics'->>'cashTenderEffectCents')::numeric,0);
      card_tenders := card_tenders + coalesce((sales_day->'metrics'->>'cardTenderEffectCents')::numeric,0);
      credit_tenders := credit_tenders + coalesce((sales_day->'metrics'->>'creditTenderEffectCents')::numeric,0);
      if credit_day->'metrics'->>'repaymentsCollectedCents' is not null then
        repayments := repayments + (credit_day->'metrics'->>'repaymentsCollectedCents')::numeric;
      end if;
      if credit_day->>'quality' = 'NEEDS_ATTENTION'
         or credit_day->'reconciliation'->>'R4' = 'MISMATCH' then
        credit_quality := 'MISMATCH';
      elsif (credit_day->'reconciliation'->>'R4' = 'UNKNOWN'
          or credit_day->>'quality' = 'INCOMPLETE') and credit_quality = 'PASS' then
        credit_quality := 'INCOMPLETE';
      elsif (credit_day->'reconciliation'->>'R4' is distinct from 'PASS'
          or credit_day->'metrics'->>'repaymentsCollectedCents' is null
          or credit_day->>'quality' is distinct from 'GOOD') and credit_quality = 'PASS' then
        credit_quality := 'UNAVAILABLE';
      end if;

      day_recon := coalesce(profit_day->'reconciliation','{}'::jsonb);
      for day_status in select key from pg_catalog.jsonb_object_keys(day_recon) key
      loop
        if day_recon->>day_status = 'MISMATCH' then profit_quality := 'MISMATCH';
        elsif day_recon->>day_status not in ('PASS','NOT_APPLICABLE') and profit_quality = 'PASS' then
          profit_quality := 'INCOMPLETE';
        end if;
      end loop;
      p_recon := p_recon || jsonb_build_object(d::text,day_recon);
      sales_recon := sales_recon || jsonb_build_object(d::text,coalesce(sales_day->'reconciliation','{}'::jsonb));
      credit_recon := credit_recon || jsonb_build_object(d::text,coalesce(credit_day->'reconciliation','{}'::jsonb));

      if profit_day->>'quality' = 'MISMATCH' then profit_quality := 'MISMATCH'; end if;
    end if;
    if profit_day->'cost'->>'physicalCogsCents' is not null then
      cogs := cogs + (profit_day->'cost'->>'physicalCogsCents')::numeric;
      cogs_seen := true;
    end if;
    cost_required_count := cost_required_count + coalesce((profit_day->'cost'->>'requiredEventCount')::bigint,0);
    cost_covered_count := cost_covered_count + coalesce((profit_day->'cost'->>'coveredEventCount')::bigint,0);
    cost_missing_count := cost_missing_count + coalesce((profit_day->'cost'->>'missingEventCount')::bigint,0);
    if coalesce((profit_day->'cost'->>'missingEventCount')::bigint,0)>0 then
      cost_missing_reasons := cost_missing_reasons || jsonb_build_array(jsonb_build_object(
        'businessDate',d,'reasons',coalesce(profit_day->'cost'->'missingReasons','[]'::jsonb)));
    end if;
    if coalesce(profit_day->'cost'->>'availability','UNAVAILABLE') not in ('AVAILABLE','MARGIN_UNDEFINED_ZERO_SALES','MARGIN_UNDEFINED_NEGATIVE_SALES') then
      cogs_complete := false;
    end if;
    if coalesce(profit_day->'inventoryLosses'->>'status','UNAVAILABLE') = 'NOT_ACTIVATED' then
      loss_partial := true;
      loss_not_activated := true;
    elsif coalesce(profit_day->'inventoryLosses'->>'status','UNAVAILABLE') = 'PARTIAL' then
      loss_partial := true;
    end if;
    writeoff := writeoff + coalesce((profit_day->'inventoryLosses'->>'writeOffCents')::numeric,0);
    negative_adjustment := negative_adjustment + coalesce((profit_day->'inventoryLosses'->>'negativeAdjustmentCents')::numeric,0);
    conversion_loss := conversion_loss + coalesce((profit_day->'inventoryLosses'->>'conversionLossCents')::numeric,0);
    unknown_loss_count := unknown_loss_count + coalesce((profit_day->'inventoryLosses'->>'unknownLossCount')::bigint,0);
  end loop;

  if session_count=0 then
    costing_activated := cost_activated_at is not null;
    cogs_seen := costing_activated;
    cogs_complete := costing_activated;
    loss_not_activated := not costing_activated;
    loss_partial := not costing_activated;
  end if;

  with selected_sessions as materialized (
    select s.id from public.shop_sessions s where s.shop_id=p_shop_id
      and s.business_date >= p_from_date and s.business_date < p_to_date_exclusive
  ), original_lines as (
  select coalesce(sum(l.line_total_cents::numeric),0) amount
      from public.sales s join selected_sessions x on x.id=s.shop_session_id
      join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id
     where s.shop_id=p_shop_id and l.product_kind='physical'
  ), correction_lines as (
    select coalesce(sum(l.line_total_cents::numeric * case l.line_role when 'reversed' then -1 else 1 end),0) amount
      from public.sale_amendments a join selected_sessions x on x.id=a.event_session_id
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
     where a.shop_id=p_shop_id and a.amendment_kind='correction' and l.product_kind='physical'
  ), refund_lines as (
    select coalesce(sum(l.line_total_cents::numeric),0) amount
      from private.sale_refund_completions f join selected_sessions x on x.id=f.event_session_id
      join public.sale_amendments a on a.shop_id=f.shop_id and a.id=f.amendment_id and a.amendment_kind='refund'
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'
     where f.shop_id=p_shop_id and l.product_kind='physical'
  )
  select (select amount from original_lines),(select amount from correction_lines),(select amount from refund_lines)
    into physical_gross,signed_corrections,completed_refunds;
  reconstructed_physical_net := physical_gross + signed_corrections - completed_refunds;
  if physical_net is distinct from reconstructed_physical_net then
    physical_sales_reconciliation := 'MISMATCH';
    sales_quality := 'MISMATCH';
    sales_amounts_compromised := true;
    limitations := limitations || jsonb_build_array('Physical net sales from the accepted profitability reader do not match independently reconstructed original sales, signed corrections, and completed refund principal.');
  end if;

  with selected_sessions as materialized (
    select s.id from public.shop_sessions s where s.shop_id=p_shop_id
      and s.business_date >= p_from_date and s.business_date < p_to_date_exclusive
  ), original_lines as (
    select coalesce(sum(l.line_total_cents::numeric),0) amount
      from public.sales s join selected_sessions x on x.id=s.shop_session_id
      join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id
     where s.shop_id=p_shop_id and l.product_kind='digital_service'
  ), correction_lines as (
    select coalesce(sum(l.line_total_cents::numeric * case l.line_role when 'reversed' then -1 else 1 end),0) amount
      from public.sale_amendments a join selected_sessions x on x.id=a.event_session_id
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
     where a.shop_id=p_shop_id and a.amendment_kind='correction' and l.product_kind='digital_service'
  ), refund_lines as (
    select coalesce(sum(l.line_total_cents::numeric),0) amount
      from private.sale_refund_completions f join selected_sessions x on x.id=f.event_session_id
      join public.sale_amendments a on a.shop_id=f.shop_id and a.id=f.amendment_id and a.amendment_kind='refund'
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'
     where f.shop_id=p_shop_id and l.product_kind='digital_service'
  )
  select (select amount from original_lines),(select amount from correction_lines),(select amount from refund_lines)
    into digital_gross,digital_corrections,digital_refunds;
  digital_net := digital_gross + digital_corrections - digital_refunds;

  -- Include accepted session and off-session expense facts using the expense
  -- writer contract; correction deltas are applied once on their accounting
  -- date and never restate the original expense date.
  with base as materialized (
    select e.amount_cents::numeric amount,
      (e.shop_session_id is not null and s.business_date is distinct from e.business_date) date_mismatch
      from public.expenses e
      join public.expense_categories c on c.code=e.category_code
      join public.operations o on o.shop_id=e.shop_id and o.operation_id=e.operation_id
      left join public.shop_sessions s on s.shop_id=e.shop_id and s.id=e.shop_session_id
     where e.shop_id=p_shop_id
       and (case when e.shop_session_id is null then e.business_date else s.business_date end) >= p_from_date
       and (case when e.shop_session_id is null then e.business_date else s.business_date end) < p_to_date_exclusive
       and c.is_operating_expense and not c.requires_purchase and e.purchase_id is null
       and o.operation_type in ('expense.record','owner.expense.record_off_session')
  ), corrections as materialized (
    select x.*, original_category.is_operating_expense original_operating,
      original_category.requires_purchase original_requires_purchase,
      corrected_category.is_operating_expense corrected_operating,
      corrected_category.requires_purchase corrected_requires_purchase,
      original_expense.purchase_id original_purchase_id
      from public.owner_expense_corrections x
      join public.expenses original_expense on original_expense.shop_id=x.shop_id and original_expense.id=x.original_expense_id
      join public.expense_categories original_category on original_category.code=x.original_category_code
      left join public.expense_categories corrected_category on corrected_category.code=x.corrected_category_code
      left join public.operations correction_operation on correction_operation.shop_id=x.shop_id and correction_operation.operation_id=x.operation_id
     where x.shop_id=p_shop_id
       and x.correction_accounting_date >= p_from_date and x.correction_accounting_date < p_to_date_exclusive
       and correction_operation.operation_type='owner.expense.correct'
  )
  select coalesce((select sum(amount) from base),0),coalesce((select count(*) from base),0),
    coalesce((select sum(case
      when correction_type in ('erroneous_reversal','duplicate_reversal','amount_correction')
        and original_operating and not original_requires_purchase and original_purchase_id is null
        then amount_delta_cents::numeric
      when correction_type='category_correction' then
        (case when corrected_operating and not corrected_requires_purchase and original_purchase_id is null then original_amount_cents::numeric else 0 end)
        - (case when original_operating and not original_requires_purchase and original_purchase_id is null then original_amount_cents::numeric else 0 end)
      else 0 end) from corrections),0),
    coalesce((select count(*) from corrections),0),
    coalesce((select count(*) from base where date_mismatch),0),
    (select count(*) from public.owner_expense_corrections x
      left join public.operations o on o.shop_id=x.shop_id and o.operation_id=x.operation_id
      where x.shop_id=p_shop_id and x.correction_accounting_date >= p_from_date
        and x.correction_accounting_date < p_to_date_exclusive
        and (o.operation_id is null or o.operation_type <> 'owner.expense.correct'))
    into expense_original,expense_original_count,expense_correction_delta,expense_correction_count,
      expense_date_mismatch_count,expense_invalid_count;
  expense_total := expense_original + expense_correction_delta;
  if expense_invalid_count > 0 then
    expense_correction_status := 'MISMATCH';
    expense_status := 'INTEGRITY_ERROR';
    limitations := limitations || jsonb_build_array('Expense correction source integrity requires review.');
  elsif expense_date_mismatch_count > 0 then
    expense_correction_status := 'INCOMPLETE';
    expense_status := 'PARTIAL';
    limitations := limitations || jsonb_build_array('One or more eligible session expenses have a business date different from their session opening date; included by the session opening date and flagged for review.');
  end if;

  if credit_quality='MISMATCH' then
    credit_repayment_status := 'INTEGRITY_ERROR';
  elsif credit_quality='INCOMPLETE' then
    credit_repayment_status := 'PARTIAL';
  elsif credit_quality='UNAVAILABLE' then
    credit_repayment_status := 'UNAVAILABLE';
  elsif session_count=0 then
    credit_repayment_status := 'UNAVAILABLE';
  end if;

  if sales_amounts_compromised then
    physical_net := null;
    digital_net := null;
    physical_gross := null;
    signed_corrections := null;
    completed_refunds := null;
    digital_gross := null;
    digital_corrections := null;
    digital_refunds := null;
    limitations := limitations || jsonb_build_array('Sale totals do not reconcile to accepted sale and correction lines; revenue components are withheld.');
  end if;
  if sales_quality='MISMATCH' then
    tender_quality := 'INTEGRITY_ERROR';
    limitations := limitations || jsonb_build_array('Sales tender or refund reconciliation requires review; revenue components are retained only where sale and correction line totals reconcile.');
  end if;
  if profit_quality='MISMATCH' then
    cogs_complete := false;
    limitations := limitations || jsonb_build_array('Inventory cost source reconciliation requires review.');
  end if;
  if credit_quality='MISMATCH' then
    limitations := limitations || jsonb_build_array('Credit balance conservation requires review; accepted repayment collection remains separately sourced from the credit reader.');
  end if;

  if not cogs_seen then availability := 'UNKNOWN';
  elsif profit_quality='MISMATCH' then availability := 'INTEGRITY_ERROR';
  elsif not cogs_complete then availability := 'PARTIAL';
  else availability := 'AVAILABLE'; end if;
  if not cogs_complete then
    limitations := limitations || jsonb_build_array('Physical COGS and physical gross profit are withheld where accepted movement-cost coverage is incomplete.');
  end if;
  if loss_partial then
    limitations := limitations || jsonb_build_array('Inventory loss cost coverage is partial or costing is not activated for part of the period.');
  end if;
  if has_open_session then period_state := 'INCOMPLETE';
  elsif p_to_date_exclusive = today_local + 1 then period_state := 'LIVE_REVISABLE';
  else period_state := 'SETTLED_HISTORICAL'; end if;

  limitations := limitations || jsonb_build_array(
    'Every result reflects the single database snapshot at asOf/cutoff. A later-committing transaction may change a subsequent read, including a closed historical business-date period.');

  quality := case when sales_quality='MISMATCH' or profit_quality='MISMATCH' or credit_quality='MISMATCH'
      or expense_correction_status='MISMATCH' then 'NEEDS_ATTENTION'
    when has_open_session then 'INCOMPLETE'
    when sales_quality='INCOMPLETE' or profit_quality='INCOMPLETE' or credit_quality in ('INCOMPLETE','UNAVAILABLE')
      or tender_quality='PARTIAL' or not cogs_complete or loss_partial or expense_status='PARTIAL'
      or expense_correction_status='INCOMPLETE' then 'PARTIAL'
    else 'OK' end;
  result := jsonb_build_object(
    'contractVersion',1,'report','owner_financial_performance_v1','shopId',p_shop_id::text,'currency','ZAR',
    'period',jsonb_build_object('from',p_from_date,'toExclusive',p_to_date_exclusive,'timezone','Africa/Johannesburg',
      'status',period_state,'revisability',case when p_to_date_exclusive=today_local+1 then 'LIVE_REVISABLE' else 'SETTLED' end,
      'sessionCount',session_count),
    'asOf',snapshot_at,'cutoff',snapshot_at,
    'revenue',jsonb_build_object('physicalOriginalGrossCents',case when physical_gross is null then null else physical_gross::text end,
      'signedCorrectionEffectsCents',case when signed_corrections is null then null else signed_corrections::text end,
      'completedRefundPrincipalCents',case when completed_refunds is null then null else completed_refunds::text end,
      'physicalNetRecognizedSalesCents',case when physical_net is null then null else physical_net::text end,
      'digitalOriginalGrossCents',case when digital_net is null then null else digital_gross::text end,
      'digitalSignedCorrectionEffectsCents',case when digital_net is null then null else digital_corrections::text end,
      'digitalCompletedRefundPrincipalCents',case when digital_net is null then null else digital_refunds::text end,
      'digitalTransactionValueCents',case when digital_net is null then null else digital_net::text end,
      'digitalDisclosure','Digital transaction value is original gross plus signed corrections less completed refund principal. It is shown separately; cost, commission, and principal-versus-agent treatment are unresolved.'),
    'physicalCogs',jsonb_build_object('availability',availability,'amountCents',case when availability='AVAILABLE' then cogs::text else null end,
      'grossProfitCents',case when availability='AVAILABLE' and not sales_amounts_compromised
          and sales_quality<>'INCOMPLETE' and physical_net is not null then (physical_net-cogs)::text else null end,
      'grossProfitAvailability',case when sales_amounts_compromised then 'INTEGRITY_ERROR'
        when sales_quality='INCOMPLETE' then 'PARTIAL'
        when availability<>'AVAILABLE' then availability when physical_net is null then 'UNAVAILABLE' else 'AVAILABLE' end,
      'costActivationChecked',true,'costActivatedAt',cost_activated_at,
      'requiredCostEventCount',cost_required_count,'coveredCostEventCount',cost_covered_count,
      'missingCostEventCount',cost_missing_count,'missingCostReasons',cost_missing_reasons,
      'reconciliation',profit_quality),
    'operatingExpenses',jsonb_build_object('availability',expense_status,'originalCents',case when expense_status='INTEGRITY_ERROR' then null else expense_original::text end,
      'originalExpenseCount',expense_original_count,'correctionDeltaCents',case when expense_correction_status='MISMATCH' then null else expense_correction_delta::text end,
      'correctionCount',expense_correction_count,'totalCents',case when expense_status='INTEGRITY_ERROR' then null else expense_total::text end,
      'correctionReconciliation',expense_correction_status,'sessionDateMismatchCount',expense_date_mismatch_count,
      'correctionAccountingDateAppliedOnce',true,'purchaseTransportIsInPhysicalCogs',false),
    'inventoryLosses',jsonb_build_object('availability',case when loss_not_activated then 'UNKNOWN' when loss_partial then 'PARTIAL' else 'AVAILABLE' end,
      'writeOffCents',case when loss_partial then null else writeoff::text end,
      'negativeCountAdjustmentCents',case when loss_partial then null else negative_adjustment::text end,
      'conversionLossCents',case when loss_partial then null else conversion_loss::text end,
      'unknownCostCount',case when loss_not_activated then null else unknown_loss_count end,
      'disclosure','Inventory losses are separate from COGS and do not duplicate movement costs.'),
    'collections',jsonb_build_object('availability',tender_quality,
      'cashTenderEffectCents',case when tender_quality='INTEGRITY_ERROR' then null else cash_tenders::text end,
      'cardTenderEffectCents',case when tender_quality='INTEGRITY_ERROR' then null else card_tenders::text end,
      'customerCreditTenderEffectCents',case when tender_quality='INTEGRITY_ERROR' then null else credit_tenders::text end,
      'tenderQuality',tender_quality,
      'creditRepaymentsCollectedCents',case when repayments is null then null else repayments::text end,
      'creditRepaymentAvailability',credit_repayment_status,
      'repaymentsAreRevenue',false,'cardRepaymentsCreateCashMovement',false),
    'reconciliation',jsonb_build_object('sales',sales_quality,'physicalSalesCrossCheck',physical_sales_reconciliation,
      'expenseCorrections',expense_correction_status,'profitability',profit_quality,'credit',credit_quality,
      'tenders',tender_quality,'salesEvidence',sales_recon,'profitabilityEvidence',p_recon,'creditEvidence',credit_recon),
    'completeness',jsonb_build_object('status',quality,'physicalSales',case when sales_amounts_compromised then 'INTEGRITY_ERROR'
        when sales_quality='INCOMPLETE' then 'PARTIAL' else 'AVAILABLE' end,
      'physicalCogs',availability,'operatingExpenses',expense_status,'collections',tender_quality,'creditRepayments',credit_repayment_status,
      'inventoryLosses',case when loss_not_activated then 'UNKNOWN' when loss_partial then 'PARTIAL' else 'AVAILABLE' end,
      'digitalSales',case when sales_amounts_compromised then 'INTEGRITY_ERROR'
        when sales_quality='INCOMPLETE' then 'PARTIAL' else 'AVAILABLE' end),
    'provenance',jsonb_build_array(
      jsonb_build_object('component','physicalSales','source','owner_report_sales_v1','contractVersion',1,'rule','Accepted sale facts + signed correction effects - canonical completed refund principal'),
      jsonb_build_object('component','physicalCogs','source','owner_report_profitability_v1','contractVersion',1,'rule','Exact accepted inventory_movement cost entries after activation; no retail-price imputation or refund COGS reversal'),
      jsonb_build_object('component','operatingExpenses','source','owner_expense_register_v3','contractVersion',3,'rule','Operating categories only; append-only correction accounting date applied once; purchase transport remains an operating expense outside movement COGS'),
      jsonb_build_object('component','digitalSales','source','owner_report_sales_v1','contractVersion',1,'rule','Separate transaction value; accounting recognition unresolved'),
      jsonb_build_object('component','creditRepayments','source','owner_report_credit_v1','contractVersion',1,'rule','Receivable collection, not revenue')),
    'limitations',limitations);

  return result;
end
$function$;

alter function public.owner_financial_performance_v1(uuid,date,date) owner to postgres;
revoke all on function public.owner_financial_performance_v1(uuid,date,date) from public,anon,service_role;
grant execute on function public.owner_financial_performance_v1(uuid,date,date) to authenticated;

-- Mark this reader as a financial consumer for the existing refund and credit
-- conservation registries. The established assertions are extended below.
insert into private.refund_consumer_registry(consumer_signature,classification)
values ('public.owner_financial_performance_v1(uuid,date,date)','financial_reader')
on conflict(consumer_signature) do nothing;
insert into private.credit_consumer_registry(consumer_signature,classification)
values ('public.owner_financial_performance_v1(uuid,date,date)','ledger_consumer')
on conflict(consumer_signature) do nothing;

do $credit_manifest_extension$
declare source text; anchor text; replacement text;
  digest_anchor text; actual_fingerprint text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:=$anchor$        "public.owner_report_profitability_v1(uuid,text,date)":"ledger_consumer"$anchor$;
  replacement:=anchor||E',\n        "public.owner_financial_performance_v1(uuid,date,date)":"ledger_consumer"';
  if pg_catalog.strpos(source,replacement)>0 then
    null;
  elsif pg_catalog.strpos(source,anchor)=0 or
      pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))<>pg_catalog.length(anchor) then
    raise exception 'sprint4b_credit_consumer_assertion_anchor_missing' using errcode='P0001';
  else
    execute pg_catalog.replace(source,anchor,replacement);
  end if;

  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  digest_anchor:=') expected(signature,fingerprint) loop';
  replacement:=E',\n    (''public.owner_financial_performance_v1(uuid,date,date)'',''SPRINT4B_READER_DIGEST'')\n  ) expected(signature,fingerprint) loop';
  if pg_catalog.strpos(source,digest_anchor)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,digest_anchor,''))<>pg_catalog.length(digest_anchor) then
    raise exception 'sprint4b_financial_reader_digest_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,digest_anchor,replacement);
  actual_fingerprint:=pg_catalog.encode(extensions.digest(
    pg_catalog.pg_get_functiondef('public.owner_financial_performance_v1(uuid,date,date)'::regprocedure),'sha256'),'hex');
  if pg_catalog.strpos(source,'SPRINT4B_READER_DIGEST')=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,'SPRINT4B_READER_DIGEST',''))<>pg_catalog.length('SPRINT4B_READER_DIGEST') then
    raise exception 'sprint4b_financial_reader_digest_placeholder_mismatch' using errcode='P0001';
  end if;
  execute pg_catalog.replace(source,'SPRINT4B_READER_DIGEST',actual_fingerprint);
end
$credit_manifest_extension$;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_2a_capabilities();
select private.assert_sprint13_2b_capabilities();
select private.assert_sprint13c_capabilities();
select private.assert_closing_regime_capabilities();

do $reader_postconditions$
begin
  if not exists(select 1 from pg_catalog.pg_proc p
      where p.oid='public.owner_financial_performance_v1(uuid,date,date)'::regprocedure
        and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
        and p.proconfig @> array['search_path=""','statement_timeout=10s']::text[]
        and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
        and pg_catalog.strpos(p.prosrc,'private.require_owner_dashboard(p_shop_id)')>0)
     or not exists(select 1 from private.refund_consumer_registry
        where consumer_signature='public.owner_financial_performance_v1(uuid,date,date)' and classification='financial_reader')
     or not exists(select 1 from private.credit_consumer_registry
        where consumer_signature='public.owner_financial_performance_v1(uuid,date,date)' and classification='ledger_consumer') then
    raise exception 'sprint4b_financial_reader_contract_invalid' using errcode='P0001';
  end if;
  if has_function_privilege('anon','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE')
     or has_function_privilege('service_role','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE')
     or not has_function_privilege('authenticated','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE') then
    raise exception 'sprint4b_financial_reader_acl_invalid' using errcode='P0001';
  end if;
end
$reader_postconditions$;

