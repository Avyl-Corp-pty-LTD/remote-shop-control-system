begin;
do $sale_detail_snapshot_time$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_sale_detail_v1(uuid,uuid)'::regprocedure);
  anchor:='''definitionVersion'',1,''saleId'',s.id';
  replacement:='''definitionVersion'',1,''asOf'',statement_timestamp(),''saleId'',s.id';
  if pg_catalog.strpos(source,anchor)>0 then
    execute pg_catalog.replace(source,anchor,replacement);
  elsif pg_catalog.strpos(source,replacement)=0 then
    raise exception 'sprint13_5_sale_detail_asof_anchor_missing' using errcode='P0001';
  end if;
end
$sale_detail_snapshot_time$;
commit;
