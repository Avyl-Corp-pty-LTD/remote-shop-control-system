begin;

-- The movement guard lists which operation types may author each movement type; stock receipts author 'receipt'
-- movements through inventory.stock_receive. Patch-from-live, exactly-once anchor.
do $guard$
declare src text; old_text text; n integer;
begin
  src:=pg_catalog.pg_get_functiondef('private.guard_inventory_movement()'::regprocedure);
  if position('inventory.stock_receive' in src)=0 then
    old_text:='(new.movement_type=''receipt'' and op_type in (''purchase.receive'',''purchase.record_emergency''))';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'stock_receive_movement_guard_anchor_missing_or_ambiguous (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,'(new.movement_type=''receipt'' and op_type in (''purchase.receive'',''purchase.record_emergency'',''inventory.stock_receive''))');
  end if;
end
$guard$;

commit;
