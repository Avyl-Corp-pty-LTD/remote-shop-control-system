begin;

do $stock_report_source_integrity$
declare
  source text;
  anchor text;
  replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_stock_v1(uuid,text,date)'::regprocedure);
  source:=pg_catalog.replace(source,'declare p record; item_rows jsonb; total_products bigint; has_legacy boolean; r3 text:=''PASS''; last_seq bigint;',
    'declare p record; item_rows jsonb; total_products bigint; has_legacy boolean; r3 text:=''PASS''; last_seq bigint; integrity_operation uuid;');
  anchor:='  if exists(select 1 from public.inventory_balance_view v where v.shop_id=p_shop_id and';
  replacement:=$sql$
  -- The balance view is an aggregate over inventory_movements. Validate the
  -- independent accepted source facts as well, so a missing or contradictory
  -- source movement cannot agree with that derived view and appear reconciled.
  for integrity_operation in
    select distinct o.operation_id from public.operations o
    where o.shop_id=p_shop_id and o.state='accepted'
      and o.operation_type in ('sale.create','purchase.receive','purchase.record_emergency',
        'inventory.convert','inventory.write_off','inventory.opening_balance')
  loop
    begin
      perform private.assert_inventory_source(p_shop_id,integrity_operation);
    exception when others then
      r3:='MISMATCH';
    end;
  end loop;
$sql$;
  if pg_catalog.strpos(source,anchor)>0
     and pg_catalog.strpos(source,'private.assert_inventory_source(p_shop_id,integrity_operation)')=0 then
    execute pg_catalog.replace(source,anchor,replacement||chr(10)||anchor);
  elsif pg_catalog.strpos(source,'private.assert_inventory_source(p_shop_id,integrity_operation)')=0 then
    raise exception 'sprint13_5_stock_source_integrity_anchor_missing' using errcode='P0001';
  end if;
end
$stock_report_source_integrity$;

commit;
