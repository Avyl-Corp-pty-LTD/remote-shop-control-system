-- A Worker must be able to start the app and perform the blind stock count.
-- worker_sync_snapshot_v2 used to raise stock_hidden_during_count for a Worker while a blind count
-- was open, which made the startup projection pull fail and locked the Worker out of the app.
-- During a blind count the Worker now receives the same snapshot with every stock field empty
-- (balances, movements and initialization), so no Expected quantity is disclosed. The legacy
-- worker_sync_snapshot and list_stock_products readers still fail closed. Owners are unchanged.
create or replace function public.worker_sync_snapshot_v2(p_shop_id uuid,p_relevant_session_ids uuid[] default '{}',p_relevant_operation_ids uuid[] default '{}',p_relevant_product_ids uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid; base jsonb; stock jsonb;
begin
  actor:=private.require_stock_reader(p_shop_id);
  if private.stock_count_is_blind(p_shop_id)
     and exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='worker' and m.revoked_at is null) then
    base:=private.worker_sync_snapshot_unmasked(p_shop_id,p_relevant_session_ids,p_relevant_operation_ids,p_relevant_product_ids);
    return jsonb_set(jsonb_set(base,'{snapshot_version}','2'::jsonb),'{inventory}',
      jsonb_build_object('balances','[]'::jsonb,'movements','[]'::jsonb,'initialization','[]'::jsonb));
  end if;
  base:=public.worker_sync_snapshot(p_shop_id,p_relevant_session_ids,p_relevant_operation_ids,p_relevant_product_ids);
  stock:=public.list_stock_products(p_shop_id);
  return jsonb_set(jsonb_set(base,'{snapshot_version}','2'::jsonb),'{inventory,initialization}',coalesce((
    select jsonb_agg(jsonb_build_object('productId',s->>'productId','isInitialized',(s->>'isInitialized')::boolean,
      'isActive',(s->>'isActive')::boolean,'isSellable',(s->>'isSellable')::boolean,
      'expectedQuantityThousandths',s->>'expectedQuantityThousandths','lowStockThresholdThousandths',s->>'lowStockThresholdThousandths',
      'thresholdVersion',(s->>'thresholdVersion')::integer,'inTransitThousandths',s->>'inTransitThousandths',
      'state',private.stock_state((s->>'isInitialized')::boolean,(s->>'expectedQuantityThousandths')::bigint,(s->>'lowStockThresholdThousandths')::bigint)) order by s->>'productId')
    from jsonb_array_elements(stock) s),'[]'::jsonb));
end; $function$;
