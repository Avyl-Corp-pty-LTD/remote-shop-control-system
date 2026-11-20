begin;

-- Stock receive: the inventory fact guard must resolve a cost-basis fact's owning operation through its receipt line
-- (the same parent-derived rule every child fact follows), not fall through to the opening-table lookup.
do $ws2b$
declare src text; old_text text; n integer;
begin
  src:=pg_catalog.pg_get_functiondef('private.guard_inventory_fact()'::regprocedure);
  if position('stock_receipt_line_costs'' then select' in src)=0 then
    old_text:='   else select o.operation_id into source_operation_id from public.inventory_openings o where o.shop_id=new.shop_id and o.id=new.opening_id; end if;';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws2b_anchor_missing_or_ambiguous (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,$a$   elsif tg_table_name='stock_receipt_line_costs' then select r.operation_id into source_operation_id from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where l.shop_id=new.shop_id and l.id=new.receipt_line_id;
   else select o.operation_id into source_operation_id from public.inventory_openings o where o.shop_id=new.shop_id and o.id=new.opening_id; end if;$a$);
  end if;
end
$ws2b$;

commit;
