begin;
do $stock_report_variance_aggregate_fix$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_stock_v1(uuid,text,date)'::regprocedure);
  if pg_catalog.strpos(source,'coalesce(v.variance,0) variance')>0 then
    execute pg_catalog.replace(source,'coalesce(v.variance,0) variance','coalesce(max(v.variance),0) variance');
  elsif pg_catalog.strpos(source,'coalesce(max(v.variance),0) variance')=0 then
    raise exception 'sprint13_5_stock_variance_fix_anchor_missing' using errcode='P0001';
  end if;
end
$stock_report_variance_aggregate_fix$;
commit;
