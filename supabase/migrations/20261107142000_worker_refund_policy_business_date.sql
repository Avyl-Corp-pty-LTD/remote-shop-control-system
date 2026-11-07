begin;
do $business_date$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('private.check_worker_refund_policy(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)'::regprocedure);
  source:=replace(source,'select s.created_at::date into sale_date from public.sales s where s.shop_id=p_shop_id and s.id=p_sale_id;',
    'select ss.business_date into sale_date from public.sales s join public.shop_sessions ss on ss.shop_id=s.shop_id and ss.id=s.shop_session_id where s.shop_id=p_shop_id and s.id=p_sale_id;');
  if position('ss.business_date into sale_date' in source)=0 then
    raise exception 'worker_refund_business_date_contract_missing'; end if;
  execute source;
end
$business_date$;
commit;
