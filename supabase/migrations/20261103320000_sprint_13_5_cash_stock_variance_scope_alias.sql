begin;
do $cash_stock_variance_scope_alias$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_cash_v1(uuid,text,date)'::regprocedure);
  source:=pg_catalog.replace(source,'c.shop_id=s.shop_id','c.shop_id=p_shop_id');
  source:=pg_catalog.replace(source,'latest.shop_id=s.shop_id','latest.shop_id=p_shop_id');
  if pg_catalog.strpos(source,'stockCountVarianceByUnit')=0 then
    raise exception 'sprint13_5_m14_scope_alias_anchor_missing' using errcode='P0001';
  end if;
  execute source;
end
$cash_stock_variance_scope_alias$;
commit;
