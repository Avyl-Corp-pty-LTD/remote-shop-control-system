begin;
do $credit_report_alias_correction$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_credit_v1(uuid,text,date)'::regprocedure);
  if pg_catalog.strpos(source,'select coalesce(sum(o.original_cents::numeric),0) value from issue_rows o')>0 then
    execute pg_catalog.replace(source,'select coalesce(sum(o.original_cents::numeric),0) value from issue_rows o',
      'select coalesce(sum(o.amount),0) value from issue_rows o');
  elsif pg_catalog.strpos(source,'select coalesce(sum(o.amount),0) value from issue_rows o')=0 then
    raise exception 'sprint13_5_credit_report_alias_correction_anchor_missing' using errcode='P0001';
  end if;
end
$credit_report_alias_correction$;
commit;
