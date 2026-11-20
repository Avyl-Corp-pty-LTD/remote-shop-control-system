begin;

-- The movement insert selected the receipt's lines with `l.receipt_id=<variable named receipt_id>`, which PL/pgSQL
-- rejects as ambiguous (and the qualified form is not accepted inside the nested block). The lines are now selected
-- through the receipt that belongs to this operation: no variable, no ambiguity.
do $fix$
declare src text; old_text text; n integer;
begin
  src:=pg_catalog.pg_get_functiondef('public.inventory_stock_receive(jsonb)'::regprocedure);
  if position('r.operation_id=oid' in src)=0 then
    old_text:='where l.shop_id=shop and l.receipt_id=inventory_stock_receive.receipt_id;';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'stock_receive_fix2_anchor_missing_or_ambiguous (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,'where l.shop_id=shop and l.receipt_id in (select r.id from public.receipts r where r.shop_id=shop and r.operation_id=oid);');
  end if;
end
$fix$;

commit;
