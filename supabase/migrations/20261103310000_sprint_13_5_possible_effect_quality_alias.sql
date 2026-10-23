begin;
do $possible_effect_quality_alias$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_sales_v1(uuid,text,date)'::regprocedure);
  anchor:='(select quality from event_quality)';
  replacement:='(select eq.quality from event_quality eq)';
  if pg_catalog.strpos(source,anchor)>0 then
    execute pg_catalog.replace(source,anchor,replacement);
  elsif pg_catalog.strpos(source,replacement)=0 then
    raise exception 'sprint13_5_m09_quality_alias_anchor_missing' using errcode='P0001';
  end if;
end
$possible_effect_quality_alias$;
commit;
