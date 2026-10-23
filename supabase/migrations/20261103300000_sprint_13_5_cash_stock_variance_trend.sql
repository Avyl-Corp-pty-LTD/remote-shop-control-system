begin;
do $cash_stock_variance_trend$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_cash_v1(uuid,text,date)'::regprocedure);
  anchor:='''depositVarianceCents'',s.deposits_variance::text)';
  replacement:=$replacement$
      'depositVarianceCents',s.deposits_variance::text,
      'stockCountId',(select c.id from public.stock_counts c where c.shop_id=p_shop_id
        and c.shop_session_id=s.id order by c.shop_count_ordinal desc limit 1),
      'stockCountValidity',(select c.validity from public.stock_counts c where c.shop_id=p_shop_id
        and c.shop_session_id=s.id order by c.shop_count_ordinal desc limit 1),
      'stockCountVarianceByUnit',(case when (select c.validity from public.stock_counts c where c.shop_id=p_shop_id
        and c.shop_session_id=s.id order by c.shop_count_ordinal desc limit 1)='valid' then
        coalesce((select jsonb_agg(jsonb_build_object('unitCode',q.unit_code,
          'absoluteVarianceQuantity',q.quantity::text) order by q.unit_code) from (
          select l.unit_code,sum(abs(l.difference)) quantity
          from public.stock_counts c join public.stock_count_lines l
            on l.shop_id=c.shop_id and l.count_id=c.id
          where c.shop_id=p_shop_id and c.shop_session_id=s.id and c.validity='valid'
            and c.shop_count_ordinal=(select max(latest.shop_count_ordinal) from public.stock_counts latest
              where latest.shop_id=p_shop_id and latest.shop_session_id=s.id)
          group by l.unit_code) q),'[]'::jsonb) else null end))
$replacement$;
  if pg_catalog.strpos(source,anchor)>0 then
    execute pg_catalog.replace(source,anchor,replacement);
  elsif pg_catalog.strpos(source,'stockCountVarianceByUnit')=0 then
    raise exception 'sprint13_5_m14_variance_anchor_missing' using errcode='P0001';
  end if;
end
$cash_stock_variance_trend$;
commit;
