begin;
do $possible_effect_exposure$
declare source text; declaration_anchor text; declaration_replacement text;
  return_anchor text; injected text; metric_anchor text; metric_replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_sales_v1(uuid,text,date)'::regprocedure);
  declaration_anchor:='products_by_quantity jsonb; products_by_value jsonb; products_truncated boolean;';
  declaration_replacement:=declaration_anchor||' possible_effects jsonb; exposure_quality text;';
  if pg_catalog.strpos(source,declaration_anchor)>0 then
    source:=pg_catalog.replace(source,declaration_anchor,declaration_replacement);
  elsif pg_catalog.strpos(source,'possible_effects jsonb')=0 then
    raise exception 'sprint13_5_m09_declaration_anchor_missing' using errcode='P0001';
  end if;
  return_anchor:='  return jsonb_build_object(''definitionVersion'',1,''report'',''sales'',''period'',jsonb_build_object(';
  injected:=$sql$
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  candidates as (
    select o.operation_id,o.operation_type,o.state,o.shop_session_id,
      private.owner_operation_effect_risk(o.shop_id,o.operation_id,o.operation_type) effect_risk,
      payload.payload,
      case
        when o.operation_type in ('expense.record','credit.repayment.record','bank_deposit.record')
          and payload.payload->>'amountCents' ~ '^[0-9]{1,18}$'
          then (payload.payload->>'amountCents')::numeric
        when o.operation_type='purchase.record_emergency'
          and payload.payload->>'paymentAmountCents' ~ '^[0-9]{1,18}$'
          then (payload.payload->>'paymentAmountCents')::numeric
        when o.operation_type='sale.refund.attempt_start' then (
          select a.refund_value_cents::numeric from private.sale_refund_authorizations a
          where a.shop_id=o.shop_id and a.id=case when payload.payload->>'authorizationId'
            ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            then (payload.payload->>'authorizationId')::uuid end)
        else null::numeric end known_amount
    from public.operations o join chosen s on s.id=o.shop_session_id
    left join public.operation_payloads payload on payload.shop_id=o.shop_id and payload.operation_id=o.operation_id
    where o.shop_id=p_shop_id and o.state in ('awaiting_dependencies','rejected','needs_attention')
  ), eligible as (
    select * from candidates where effect_risk<>'NO_EXTERNAL_EFFECT'
  ), by_category as (
    select operation_type category,effect_risk,count(*)::integer operation_count,
      count(known_amount)::integer known_amount_count
    from eligible group by operation_type,effect_risk
  ), event_quality as (
    select case when bool_or(state in ('rejected','needs_attention')) then 'NEEDS_ATTENTION'
      when count(*)>0 then 'INCOMPLETE' else 'GOOD' end quality from eligible
  )
  select jsonb_build_object(
      'count',(select count(*) from eligible),
      'byCategoryRisk',coalesce((select jsonb_agg(jsonb_build_object('operationCategory',category,
        'effectRisk',effect_risk,'operationCount',operation_count,'knownAmountCount',known_amount_count)
        order by category,effect_risk) from by_category),'[]'::jsonb),
      'operations',coalesce((select jsonb_agg(jsonb_build_object('operationId',operation_id,
        'operationCategory',operation_type,'state',state,'effectRisk',effect_risk,
        'sessionId',shop_session_id,'knownAmountCents',known_amount::text,
        'amountState',case when known_amount is null then 'UNKNOWN_AMOUNT' else 'KNOWN_REQUEST_AMOUNT' end)
        order by operation_id) from (select * from eligible order by operation_id limit 100) limited),'[]'::jsonb),
      'truncated',(select count(*)>100 from eligible)),
    (select eq.quality from event_quality eq)
  into possible_effects,exposure_quality;
  if exposure_quality='NEEDS_ATTENTION' then quality:='NEEDS_ATTENTION';
  elsif exposure_quality='INCOMPLETE' and quality='GOOD' then quality:='INCOMPLETE'; end if;
$sql$;
  if pg_catalog.strpos(source,return_anchor)>0 then
    source:=pg_catalog.replace(source,return_anchor,injected||chr(10)||return_anchor);
  elsif pg_catalog.strpos(source,'possible_effects,exposure_quality')=0 then
    raise exception 'sprint13_5_m09_return_anchor_missing' using errcode='P0001';
  end if;
  metric_anchor:='''productsTruncated'',products_truncated),';
  metric_replacement:='''productsTruncated'',products_truncated,''possibleEffects'',possible_effects),';
  if pg_catalog.strpos(source,metric_anchor)>0 then
    source:=pg_catalog.replace(source,metric_anchor,metric_replacement);
  elsif pg_catalog.strpos(source,metric_replacement)=0 then
    raise exception 'sprint13_5_m09_metric_anchor_missing' using errcode='P0001';
  end if;
  execute source;
end
$possible_effect_exposure$;
commit;
