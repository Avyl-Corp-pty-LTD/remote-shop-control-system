begin;
update private.credit_consumer_registry set classification='independent_conservation'
where consumer_signature='public.owner_report_credit_v1(uuid,text,date)';
do $credit_report_registry_classification$
declare source text; old_fragment text; new_fragment text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  old_fragment:='"public.owner_report_credit_v1(uuid,text,date)":"ledger_consumer"';
  new_fragment:='"public.owner_report_credit_v1(uuid,text,date)":"independent_conservation"';
  if pg_catalog.strpos(source,old_fragment)>0 then
    execute pg_catalog.replace(source,old_fragment,new_fragment);
  elsif pg_catalog.strpos(source,new_fragment)=0 then
    raise exception 'sprint13_5_credit_registry_classification_anchor_missing' using errcode='P0001';
  end if;
end
$credit_report_registry_classification$;
select private.assert_sprint13_2a_capabilities();
commit;
