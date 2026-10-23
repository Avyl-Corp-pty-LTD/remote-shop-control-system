begin;
do $credit_report_opening_correction$
declare source text; old_fragment text; new_fragment text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_credit_v1(uuid,text,date)'::regprocedure);
  old_fragment:='select coalesce(sum(o.amount),0)'||chr(10)||
    '      - coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a where a.shop_id=p_shop_id and a.recorded_at<start_at),0)';
  new_fragment:='select coalesce(sum(o.original_cents::numeric),0)'||chr(10)||
    '      - coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a where a.shop_id=p_shop_id and a.recorded_at<start_at),0)';
  if pg_catalog.strpos(source,old_fragment)>0 then
    execute pg_catalog.replace(source,old_fragment,new_fragment);
  elsif pg_catalog.strpos(source,new_fragment)=0 then
    raise exception 'sprint13_5_credit_report_opening_correction_anchor_missing' using errcode='P0001';
  end if;
end
$credit_report_opening_correction$;
commit;
