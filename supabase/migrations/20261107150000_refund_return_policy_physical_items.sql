begin;

-- The policy setting applies to physical product returns only. Digital services
-- have no physical item to return; canonical sale-line identity determines kind.
do $refund_return_policy_fix$
declare source text; old_clause text; new_clause text;
begin
  old_clause:=$old$
  if policy.require_return and exists(select 1 from jsonb_array_elements(p_payload->'lines') x
    where x.value->>'returnDisposition' not in ('returned_sellable','returned_damaged','returned_expired')) then
    return jsonb_build_object('decision','reject','code','physical_return_required'); end if;
$old$;
  new_clause:=$new$
  if policy.require_return and exists(
    select 1 from jsonb_array_elements(p_payload->'lines') x
    join private.effective_sale_lines(p_shop_id,p_sale_id) source_line
      on source_line.line_id::text=x.value->>'sourceLineId'
    where source_line.product_kind='physical'
      and x.value->>'returnDisposition' not in ('returned_sellable','returned_damaged','returned_expired')) then
    return jsonb_build_object('decision','reject','code','physical_return_required'); end if;
$new$;
  source:=pg_catalog.pg_get_functiondef('private.check_worker_refund_policy(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)'::regprocedure);
  if position(old_clause in source)=0 then raise exception 'worker_refund_return_policy_source_changed'; end if;
  execute replace(source,old_clause,new_clause);

  old_clause:=$old$
      if policy.require_return and condition_item->>'returnDisposition' not in ('returned_sellable','returned_damaged','returned_expired') then
        return jsonb_build_object('ok',false,'code','physical_return_required'); end if;
$old$;
  new_clause:=$new$
      if policy.require_return
        and condition_item->>'returnDisposition' not in ('returned_sellable','returned_damaged','returned_expired')
        and exists(select 1 from private.effective_sale_lines(p_shop_id,p_sale_id) source_line
          where source_line.line_id::text=condition_item->>'sourceLineId' and source_line.product_kind='physical') then
        return jsonb_build_object('ok',false,'code','physical_return_required'); end if;
$new$;
  source:=pg_catalog.pg_get_functiondef('private.check_owner_refund_policy_and_cash(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)'::regprocedure);
  if position(old_clause in source)=0 then raise exception 'owner_refund_return_policy_source_changed'; end if;
  execute replace(source,old_clause,new_clause);

  perform private.assert_refund_consumer_registry();
  perform private.assert_sprint13_2b_capabilities();
end
$refund_return_policy_fix$;

commit;
