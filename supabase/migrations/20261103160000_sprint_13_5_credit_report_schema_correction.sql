begin;
do $credit_report_source_correction$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_credit_v1(uuid,text,date)'::regprocedure);
  if pg_catalog.strpos(source,',op.accepted_at')>0 then
    execute pg_catalog.replace(source,',op.accepted_at','');
  elsif pg_catalog.strpos(source,'op.accepted_at')>0 then
    raise exception 'sprint13_5_credit_report_schema_correction_anchor_missing' using errcode='P0001';
  end if;
end
$credit_report_source_correction$;
commit;
