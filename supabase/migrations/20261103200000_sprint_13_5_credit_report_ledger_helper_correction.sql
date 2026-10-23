begin;
do $credit_report_ledger_helper_correction$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_credit_v1(uuid,text,date)'::regprocedure);
  if pg_catalog.strpos(source,'public.credit_obligation_ledger(p_shop_id,null)')>0 then
    execute pg_catalog.replace(source,'public.credit_obligation_ledger(p_shop_id,null)',
      'private.credit_obligation_ledger(p_shop_id,null::uuid)');
  elsif pg_catalog.strpos(source,'private.credit_obligation_ledger(p_shop_id,null::uuid)')=0
    and pg_catalog.strpos(source,'private.checked_credit_obligation_ledger(p_shop_id,null::uuid)')=0 then
    -- A from-zero replay reaches this point with the reader already calling the
    -- checked helper (0314); only an unrecognised body is an error.
    raise exception 'sprint13_5_credit_report_ledger_helper_anchor_missing' using errcode='P0001';
  end if;
end
$credit_report_ledger_helper_correction$;
commit;
