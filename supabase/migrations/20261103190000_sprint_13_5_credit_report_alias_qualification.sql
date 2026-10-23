begin;
do $credit_report_alias_qualification$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_credit_v1(uuid,text,date)'::regprocedure);
  if pg_catalog.strpos(source,'(select collected from repayments)')>0 then
    source:=pg_catalog.replace(source,'(select collected from repayments)','(select rp.collected from repayments rp)');
  elsif pg_catalog.strpos(source,'(select rp.collected from repayments rp)')=0 then
    raise exception 'sprint13_5_credit_report_qualification_anchor_missing' using errcode='P0001';
  end if;
  if pg_catalog.strpos(source,'(select allocated from repayments)')>0 then
    source:=pg_catalog.replace(source,'(select allocated from repayments)','(select rp.allocated from repayments rp)');
  elsif pg_catalog.strpos(source,'(select rp.allocated from repayments rp)')=0 then
    raise exception 'sprint13_5_credit_report_qualification_anchor_missing' using errcode='P0001';
  end if;
  execute source;
end
$credit_report_alias_qualification$;
commit;
