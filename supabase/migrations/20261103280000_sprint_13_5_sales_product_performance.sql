begin;
do $sales_product_performance$
declare source text; declaration_anchor text; declaration_replacement text;
  calculation_anchor text; calculation text; metrics_anchor text; metrics_replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_sales_v1(uuid,text,date)'::regprocedure);
  declaration_anchor:='declare p record; original_gross numeric; correction_effect numeric; refund_principal numeric;';
  declaration_replacement:=declaration_anchor||' products_by_quantity jsonb; products_by_value jsonb; products_truncated boolean;';
  if pg_catalog.strpos(source,declaration_anchor)>0 then
    source:=pg_catalog.replace(source,declaration_anchor,declaration_replacement);
  elsif pg_catalog.strpos(source,'products_by_quantity jsonb')=0 then
    raise exception 'sprint13_5_m08_declaration_anchor_missing' using errcode='P0001';
  end if;
  calculation_anchor:='  return jsonb_build_object(''definitionVersion'',1,''report'',''sales'',''period'',jsonb_build_object(';
  calculation:=$sql$
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  effects as (
    select l.product_id,l.unit_code,l.quantity::numeric quantity,l.line_total_cents::numeric value
      from public.sales s join chosen c on c.id=s.shop_session_id
      join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id
      where s.shop_id=p_shop_id
    union all
    select l.product_id,l.unit_code,
      l.quantity::numeric*case when l.line_role='reversed' then -1 else 1 end,
      l.line_total_cents::numeric*case when l.line_role='reversed' then -1 else 1 end
      from public.sale_amendments a join chosen c on c.id=a.event_session_id
      join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
      where a.shop_id=p_shop_id and (a.amendment_kind='correction' or
        (a.amendment_kind='refund' and exists(select 1 from private.sale_refund_completions f
          where f.shop_id=a.shop_id and f.amendment_id=a.id)))
  ), grouped as (
    select product_id,unit_code,sum(quantity) quantity,sum(value) value
    from effects group by product_id,unit_code having sum(quantity)<>0 or sum(value)<>0
  ), ranked as (
    select *,row_number() over(order by quantity desc,product_id,unit_code) quantity_rank,
      row_number() over(order by value desc,product_id,unit_code) value_rank,count(*) over() total_count
    from grouped
  )
  select coalesce(jsonb_agg(jsonb_build_object('productId',product_id,'unitCode',unit_code,
        'netQuantity',quantity::text,'netValueCents',value::text) order by quantity_rank)
        filter(where quantity_rank<=20),'[]'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object('productId',product_id,'unitCode',unit_code,
        'netQuantity',quantity::text,'netValueCents',value::text) order by value_rank)
        filter(where value_rank<=20),'[]'::jsonb),
    coalesce(bool_or(total_count>20),false)
  into products_by_quantity,products_by_value,products_truncated from ranked;
$sql$;
  if pg_catalog.strpos(source,calculation_anchor)>0 then
    source:=pg_catalog.replace(source,calculation_anchor,calculation||chr(10)||calculation_anchor);
  elsif pg_catalog.strpos(source,'products_by_quantity,products_by_value,products_truncated')=0 then
    raise exception 'sprint13_5_m08_calculation_anchor_missing' using errcode='P0001';
  end if;
  metrics_anchor:='''legacyUnallocatedCents'',unallocated::text),';
  metrics_replacement:='''legacyUnallocatedCents'',unallocated::text,''productsByQuantity'',products_by_quantity,'||
    '''productsByValue'',products_by_value,''productsTruncated'',products_truncated),';
  if pg_catalog.strpos(source,metrics_anchor)>0 then
    source:=pg_catalog.replace(source,metrics_anchor,metrics_replacement);
  elsif pg_catalog.strpos(source,metrics_replacement)=0 then
    raise exception 'sprint13_5_m08_metrics_anchor_missing' using errcode='P0001';
  end if;
  execute source;
end
$sales_product_performance$;
commit;
