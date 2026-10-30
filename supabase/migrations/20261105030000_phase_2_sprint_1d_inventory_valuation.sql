begin;

-- Exact, set-based cost positions for the Owner reporting boundary. Values are returned in
-- bounded micro-cents and quantities in milli-units; no volatile writer diagnostic is called.
create function private.cost_report_positions(p_shop_id uuid)
returns table(
  product_id uuid,
  stock_milli numeric,
  costed_milli numeric,
  uncosted_milli numeric,
  known_value_subminor numeric,
  integrity_state text
)
language sql stable set search_path=''
as $function$
  with stock as (
    select m.product_id, sum(m.quantity_delta*1000) stock_milli
    from public.inventory_movements m
    where m.shop_id=p_shop_id
    group by m.product_id
  ), entry_positions as (
    select e.product_id,
      sum(e.costed_quantity_numerator*1000/e.costed_quantity_denominator) costed_milli,
      sum(e.uncosted_quantity_numerator*1000/e.uncosted_quantity_denominator) uncosted_milli,
      sum(coalesce(e.value_minor_numerator*1000000/e.value_minor_denominator,0)) value_subminor,
      bool_and(
        mod(e.costed_quantity_numerator*1000,e.costed_quantity_denominator)=0 and
        mod(e.uncosted_quantity_numerator*1000,e.uncosted_quantity_denominator)=0 and
        (e.value_minor_numerator is null or mod(e.value_minor_numerator*1000000,e.value_minor_denominator)=0) and
        e.cost_state in ('KNOWN','UNKNOWN','PARTIAL')
      ) exact_valid
    from private.inventory_cost_entries e
    where e.shop_id=p_shop_id and e.entry_purpose in ('inventory_movement','cost_adjustment')
    group by e.product_id
  ), opening_positions as (
    select d.product_id,
      sum(case when d.cost_state='KNOWN' then d.quantity_milli else 0 end) costed_milli,
      sum(case when d.cost_state='UNKNOWN' then d.quantity_milli else 0 end) uncosted_milli,
      sum(coalesce(d.value_subminor,0)) value_subminor,
      bool_and(d.quantity_milli>=0 and d.quantity_milli=trunc(d.quantity_milli) and
        (d.cost_state='UNKNOWN' or (d.cost_state='KNOWN' and d.value_subminor>=0 and d.value_subminor=trunc(d.value_subminor)))) exact_valid
    from private.inventory_costing_opening_declarations d
    where d.shop_id=p_shop_id
    group by d.product_id
  ), product_ids as (
    select product_id from stock union select product_id from entry_positions union select product_id from opening_positions
  ), positions as (
    select ids.product_id, coalesce(s.stock_milli,0) stock_milli,
      coalesce(e.costed_milli,0)+coalesce(o.costed_milli,0) costed_milli,
      coalesce(e.uncosted_milli,0)+coalesce(o.uncosted_milli,0) uncosted_milli,
      coalesce(e.value_subminor,0)+coalesce(o.value_subminor,0) value_subminor,
      coalesce(e.exact_valid,true) and coalesce(o.exact_valid,true) exact_valid
    from product_ids ids left join stock s using(product_id)
      left join entry_positions e using(product_id) left join opening_positions o using(product_id)
  )
  select p.product_id,p.stock_milli,p.costed_milli,p.uncosted_milli,p.value_subminor,
    case when not p.exact_valid or p.stock_milli<0 or p.costed_milli<0 or p.uncosted_milli<0
      or p.value_subminor<0 or (p.costed_milli=0 and p.value_subminor<>0)
      or p.costed_milli+p.uncosted_milli<>p.stock_milli
      or p.stock_milli>999999999999 or p.costed_milli+p.uncosted_milli>999999999999
      or p.value_subminor>99999999999999999 then 'INTEGRITY_ERROR' else 'PASS' end
  from positions p;
$function$;
revoke all on function private.cost_report_positions(uuid) from public,anon,authenticated,service_role;

create function public.owner_inventory_valuation_v1(p_shop_id uuid)
returns jsonb
language plpgsql stable security definer set search_path=''
as $function$
declare
  result jsonb;
  activated boolean;
  activation_checked boolean:=false;
  contract text;
  cost_state text;
  retail_state text;
  cost_integrity boolean:=true;
  retail_integrity boolean:=true;
  global_cost_failure boolean:=false;
  product_set_valid boolean:=true;
  cost_subminor numeric:=0;
  cost_cents numeric;
  cost_rounding numeric;
  retail_milli_cents numeric:=0;
  retail_cents numeric;
  retail_rounding numeric;
  total_products bigint:=0;
  complete_products bigint:=0;
  partial_products bigint:=0;
  unknown_products bigint:=0;
  stocked_unresolved bigint:=0;
  known_quantity_milli numeric:=0;
  retail_excluded_inactive bigint:=0;
  retail_excluded_not_for_sale bigint:=0;
  retail_excluded_price bigint:=0;
  retail_excluded_unsupported bigint:=0;
  retail_excluded_negative bigint:=0;
  retail_excluded_total bigint:=0;
  stocked bigint:=0;
  unposted bigint:=0;
  product_rows jsonb:='[]'::jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);

  select a.calculation_contract_version into contract from private.inventory_costing_activations a where a.shop_id=p_shop_id;
  activated:=found;
  activation_checked:=true;

  -- The public catalog is limited to products with a physical stock ledger position.
  with positions as materialized (select * from private.cost_report_positions(p_shop_id)), rows as (
    select p.id product_id,p.name,p.kind,p.unit_code,u.max_decimals unit_max_decimals,p.is_active,p.pricing_mode,
      coalesce(pos.stock_milli,0) stock_milli,
      case when not activated then 0 else coalesce(pos.costed_milli,0) end costed_milli,
      case when not activated then coalesce(pos.stock_milli,0) else coalesce(pos.uncosted_milli,0) end uncosted_milli,
      case when activated then coalesce(pos.known_value_subminor,0) else 0 end value_subminor,
      case when activated then coalesce(pos.integrity_state,'PASS') else 'PASS' end integrity_state,
      pp.price_cents
    from public.products p
    join public.units u on u.code=p.unit_code
    left join positions pos on pos.product_id=p.id
    left join public.product_prices pp on pp.product_id=p.id and pp.shop_id=p_shop_id and pp.superseded_at is null
    where p.shop_id=p_shop_id and p.kind='physical'
      and (coalesce(pos.stock_milli,0)<>0 or exists(select 1 from positions p2 where p2.product_id=p.id))
  )
  select count(*) filter(where stock_milli<>0),
    count(*) filter(where stock_milli<>0),
    count(*) filter(where stock_milli>0 and is_active and pricing_mode='fixed' and price_cents is null),
    count(*) filter(where stock_milli>0 and not is_active),
    count(*) filter(where stock_milli>0 and is_active and pricing_mode='not_for_sale'),
    count(*) filter(where stock_milli>0 and is_active and pricing_mode<>'fixed' and pricing_mode<>'not_for_sale'),
    count(*) filter(where stock_milli<0),
    count(*) filter(where stock_milli<0 or (stock_milli>0 and not is_active) or
      (stock_milli>0 and is_active and pricing_mode='not_for_sale') or
      (stock_milli>0 and is_active and pricing_mode<>'fixed' and pricing_mode<>'not_for_sale') or
      (stock_milli>0 and is_active and pricing_mode='fixed' and price_cents is null)),
    coalesce(sum(stock_milli*price_cents) filter(where stock_milli>0 and is_active and pricing_mode='fixed' and price_cents is not null),0),
    coalesce(sum(value_subminor) filter(where stock_milli<>0),0),
    coalesce(bool_and(not activated or integrity_state='PASS'),true),
    coalesce(jsonb_agg(jsonb_build_object(
      'productId',product_id,'name',name,'unitCode',unit_code,'unitMaxDecimals',unit_max_decimals,
      'stockQuantity',trim_scale(stock_milli/1000)::text,
      'costCoverage',case when activated and integrity_state<>'PASS' then 'INTEGRITY_ERROR'
        when stock_milli=0 then 'NO_STOCK' when not activated then 'UNKNOWN'
        when costed_milli=0 then 'UNKNOWN' when uncosted_milli=0 then 'COMPLETE' else 'PARTIAL' end,
      'costedQuantity',trim_scale(costed_milli/1000)::text,
      'knownCostShareNumeratorMilli',case when activated then trunc(costed_milli)::text else '0' end,
      'knownCostShareDenominatorMilli',trunc(stock_milli)::text,
      'unknownQuantity',trim_scale(uncosted_milli/1000)::text,
      'knownCostSubminor',case when activated and costed_milli>0 and integrity_state='PASS' then trunc(value_subminor)::text else null end,
      'knownCostCents',case when activated and costed_milli>0 and integrity_state='PASS' then
        private.cost_round_half_even(value_subminor,1000000)::text else null end,
      'averageKnownCostCents',case when activated and costed_milli>0 and integrity_state='PASS' then
        private.cost_round_half_even(value_subminor,costed_milli*1000)::text else null end,
      'averageKnownCostSubminorNumerator',case when activated and costed_milli>0 and integrity_state='PASS' then trunc(value_subminor*1000)::text else null end,
      'averageKnownCostSubminorDenominator',case when activated and costed_milli>0 and integrity_state='PASS' then trunc(costed_milli)::text else null end,
      'sellingPriceCents',price_cents::text,
      'retailValueMilliCents',case when stock_milli>0 and is_active and pricing_mode='fixed' and price_cents is not null
        then trunc(stock_milli*price_cents)::text else null end,
      'retailValueCents',case when stock_milli>0 and is_active and pricing_mode='fixed' and price_cents is not null then
        private.cost_round_half_even(stock_milli*price_cents,1000)::text else null end,
      'retailExclusionReason',case when stock_milli=0 then null when stock_milli<0 then 'NEGATIVE_STOCK'
        when not is_active then 'INACTIVE' when pricing_mode='not_for_sale' then 'NOT_FOR_SALE'
        when pricing_mode<>'fixed' then 'NOT_FIXED_PRICE' when price_cents is null then 'MISSING_PRICE' else null end,
      'integrityState',integrity_state
    ) order by name,product_id) filter(where stock_milli<>0),'[]'::jsonb)
  into stocked, total_products, retail_excluded_price, retail_excluded_inactive, retail_excluded_not_for_sale,
    retail_excluded_unsupported,retail_excluded_negative,retail_excluded_total,retail_milli_cents,cost_subminor,cost_integrity,product_rows
  from rows;

  select not exists(
    select 1 from private.cost_report_positions(p_shop_id) pos
    left join public.products p on p.id=pos.product_id and p.shop_id=p_shop_id and p.kind='physical'
    where p.id is null
  ) into product_set_valid;
  if not product_set_valid then
    retail_integrity:=false;
    if activated then cost_integrity:=false; global_cost_failure:=true; end if;
  end if;

  if activated then
    select count(*) into unposted from private.cost_unposted_movements(p_shop_id);
    if contract is distinct from private.cost_contract_version() or unposted>0 then
      cost_integrity:=false;
      global_cost_failure:=true;
    end if;
    select coalesce(sum(costed_milli),0),
      count(*) filter(where stock_milli>0 and costed_milli>0 and uncosted_milli=0),
      count(*) filter(where stock_milli>0 and costed_milli>0 and uncosted_milli>0),
      count(*) filter(where stock_milli>0 and costed_milli=0 and uncosted_milli>0),
      count(*) filter(where stock_milli>0 and (costed_milli=0 or uncosted_milli>0))
    into known_quantity_milli,complete_products,partial_products,unknown_products,stocked_unresolved
    from private.cost_report_positions(p_shop_id);
  else
    known_quantity_milli:=0; complete_products:=0; partial_products:=0; unknown_products:=total_products; stocked_unresolved:=stocked;
  end if;

  -- Convert exact aggregate micro-cents to cents once, with deterministic HALF_EVEN metadata.
  if cost_subminor>9999999999999999999999 then cost_integrity:=false; global_cost_failure:=true; end if;
  if retail_milli_cents>9999999999999999999999 then retail_integrity:=false; end if;
  cost_cents:=private.cost_round_half_even(cost_subminor,1000000);
  cost_rounding:=cost_subminor-cost_cents*1000000;
  retail_cents:=private.cost_round_half_even(retail_milli_cents,1000);
  retail_rounding:=retail_milli_cents-retail_cents*1000;

  if not cost_integrity then cost_state:='INTEGRITY_ERROR';
  elsif not activated then cost_state:='NOT_ACTIVATED';
  elsif stocked=0 then cost_state:='NO_STOCK';
  elsif complete_products=total_products then cost_state:='COMPLETE';
  elsif complete_products=0 and partial_products=0 and unknown_products=total_products then cost_state:='UNKNOWN';
  elsif complete_products+partial_products+unknown_products=total_products and partial_products+unknown_products>0 then cost_state:='PARTIAL';
  else cost_state:='UNKNOWN'; end if;

  if not retail_integrity then retail_state:='INTEGRITY_ERROR';
  elsif stocked=0 then retail_state:='NO_STOCK';
  elsif retail_excluded_total>0 then retail_state:='PARTIAL';
  else retail_state:='COMPLETE'; end if;

  if not cost_integrity then
    cost_cents:=null; cost_rounding:=null;
    complete_products:=0; partial_products:=0; unknown_products:=0; stocked_unresolved:=0;
    if global_cost_failure then
      product_rows:= (select coalesce(jsonb_agg(v || jsonb_build_object('costCoverage','INTEGRITY_ERROR',
        'knownCostSubminor',null,'knownCostCents',null,'averageKnownCostCents',null,
        'averageKnownCostSubminorNumerator',null,'averageKnownCostSubminorDenominator',null,
        'integrityState','INTEGRITY_ERROR')),'[]'::jsonb) from jsonb_array_elements(product_rows) v);
    end if;
  elsif not activated or (stocked>0 and known_quantity_milli=0) then
    cost_cents:=null; cost_rounding:=null;
    product_rows:= (select coalesce(jsonb_agg(v || jsonb_build_object('knownCostSubminor',null,'knownCostCents',null,'averageKnownCostCents',null,
      'averageKnownCostSubminorNumerator',null,'averageKnownCostSubminorDenominator',null)),'[]'::jsonb) from jsonb_array_elements(product_rows) v);
  end if;
  if not retail_integrity then retail_cents:=null; retail_rounding:=null; end if;

  result:=jsonb_build_object(
    'asOf',statement_timestamp(),'definitionVersion',1,'report','inventory_valuation','costingActivated',activated,
    'calculationContractVersion',contract,'costValuationState',cost_state,
    'knownCostValueCents',case when cost_cents is null then null else cost_cents::text end,
    'costCoverage',jsonb_build_object('completeProducts',complete_products,'partialProducts',partial_products,
      'unknownProducts',unknown_products,'stockedProductsWithPartialOrUnknownCost',stocked_unresolved),
    'costProducts',product_rows,
    'retailValuationState',retail_state,'retailValueCents',case when retail_cents is null then null else retail_cents::text end,
    'retailExclusions',jsonb_build_object('totalExcludedProducts',retail_excluded_total,
      'negativeStockProducts',retail_excluded_negative,'inactiveProducts',retail_excluded_inactive,
      'notForSaleProducts',retail_excluded_not_for_sale,'unsupportedPricingProducts',retail_excluded_unsupported,
      'missingPriceProducts',retail_excluded_price),
    'retailProducts',product_rows,
    'integrity',jsonb_build_object('cost',case when cost_integrity then 'PASS' else 'INTEGRITY_ERROR' end,
      'retail',case when retail_integrity then 'PASS' else 'INTEGRITY_ERROR' end,
      'unpostedMovements',unposted,'supportedCostContract',case when contract is null then null else contract=private.cost_contract_version() end),
    'rounding',jsonb_build_object('method','HALF_EVEN',
      'costExactMinusRoundedSubminor',case when cost_rounding is null then null else trunc(cost_rounding)::text end,
      'retailExactMinusRoundedMilliCents',case when retail_rounding is null then null else trunc(retail_rounding)::text end)
  );
  return result;
exception when insufficient_privilege then
  raise exception 'not_authorized' using errcode='42501';
when others then
  return jsonb_build_object('asOf',statement_timestamp(),'definitionVersion',1,'report','inventory_valuation',
    'costingActivated',case when activation_checked then activated else null end,
    'calculationContractVersion',null,'costValuationState','UNAVAILABLE','knownCostValueCents',null,
    'costCoverage',jsonb_build_object('completeProducts',0,'partialProducts',0,'unknownProducts',0,'stockedProductsWithPartialOrUnknownCost',0),
    'costProducts','[]'::jsonb,'retailValuationState','UNAVAILABLE','retailValueCents',null,
    'retailExclusions',jsonb_build_object('totalExcludedProducts',0,'negativeStockProducts',0,
      'inactiveProducts',0,'notForSaleProducts',0,'unsupportedPricingProducts',0,'missingPriceProducts',0),
    'retailProducts','[]'::jsonb,'integrity',jsonb_build_object('cost','UNAVAILABLE','retail','UNAVAILABLE'),
    'rounding',jsonb_build_object('method','HALF_EVEN','costExactMinusRoundedSubminor',null,
      'retailExactMinusRoundedMilliCents',null));
end;
$function$;
revoke all on function public.owner_inventory_valuation_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function public.owner_inventory_valuation_v1(uuid) to authenticated;

commit;
