begin;

-- 1. Writer fix: a local variable named receipt_id made `l.receipt_id=receipt_id` ambiguous in the movement insert.
--    The variable is now qualified by the function name. Patch-from-live, exactly-once anchor.
do $fix$
declare src text; old_text text; n integer;
begin
  src:=pg_catalog.pg_get_functiondef('public.inventory_stock_receive(jsonb)'::regprocedure);
  if position('l.receipt_id=inventory_stock_receive.receipt_id' in src)=0 then
    old_text:='where l.shop_id=shop and l.receipt_id=receipt_id;';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'stock_receive_fix_anchor_missing_or_ambiguous (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,'where l.shop_id=shop and l.receipt_id=inventory_stock_receive.receipt_id;');
  end if;
end
$fix$;

-- 2. public.inventory_stock_receive inserts inventory movements, so the costing activation preflight requires it to be
--    in the reviewed cost-writer registry (insert-only; an unregistered movement writer blocks every shop's activation
--    with WRITER_CONTRACT_INCOMPLETE). Reviewed together with its cost trigger branch and deferred source invariant.
insert into private.inventory_cost_registered_writers(writer_signature, reviewed_in)
values ('public.inventory_stock_receive(jsonb)', '20261122110000')
on conflict do nothing;

do $registration$
begin
  if not exists(select 1 from private.inventory_cost_registered_writers where writer_signature='public.inventory_stock_receive(jsonb)') then
    raise exception 'stock_receive_writer_registration_failed' using errcode='P0001';
  end if;
  if exists(select 1 from private.cost_activation_preflight('00000000-0000-0000-0000-000000000000'::uuid,'luna.wac.bounded.v1','[]'::jsonb)
            where code='WRITER_CONTRACT_INCOMPLETE') then
    raise exception 'unregistered_cost_writer_remains' using errcode='P0001';
  end if;
end
$registration$;

commit;
