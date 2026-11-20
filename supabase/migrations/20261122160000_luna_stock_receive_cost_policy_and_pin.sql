begin;

-- 1. The cost posting policy lists, per movement type, which operation types may author it. Stock receipts author
--    'receipt' movements, costed from their own cost-basis fact (the policy basis string is descriptive only).
do $policy$
declare src text; old_text text; n integer;
begin
  src:=pg_catalog.pg_get_functiondef('private.cost_posting_policy(text)'::regprocedure);
  if position('inventory.stock_receive' in src)=0 then
    old_text:='array[''purchase.receive'',''purchase.record_emergency''],''purchase_line_cost_share''';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'stock_receive_policy_anchor_missing_or_ambiguous (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,'array[''purchase.receive'',''purchase.record_emergency'',''inventory.stock_receive''],''purchase_line_cost_share''');
  end if;
end
$policy$;

-- 2. The Sprint 13c capability assertion pins the movement guard's definition (INVENTORY_AUTHORITY). The guard was
--    extended in 20261122150000 to allow stock receipts; its pinned fingerprint is re-pinned to the new definition.
--    Fixed old literal; anything unexpected aborts.
do $pin$
declare src text; old_fp constant text:='6a4c499f02ec4750906d50c953a3679c1a6706d7213e5dd9c3d682c0777de4eb'; new_fp text; n integer;
begin
  src:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  if position(old_fp in src)>0 then
    n:=(length(src)-length(replace(src,old_fp,'')))/length(old_fp);
    if n<>1 then raise exception 'stock_receive_inventory_authority_pin_ambiguous (found %)',n using errcode='P0001'; end if;
    new_fp:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.guard_inventory_movement()'::regprocedure),'sha256'),'hex');
    execute replace(src,old_fp,new_fp);
    revoke all on function private.assert_sprint13c_capabilities() from public, anon, authenticated, service_role;
  end if;
  perform private.assert_closing_regime_capabilities();
end
$pin$;

commit;
