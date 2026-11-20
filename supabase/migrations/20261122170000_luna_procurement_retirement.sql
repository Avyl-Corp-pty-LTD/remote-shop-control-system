begin;

-- Workstream 3: retire Procurement authoring (the reviewed retirement contract).
--
-- New purchase orders and supplier administration are retired; everything that already exists keeps working:
--   * purchase.receive is UNCHANGED, so every order created before the cutover can still be received to completion;
--     nothing is silently cancelled and the in-transit / exception readers still see open orders.
--   * Historical purchases, receipts, costs, payments, evidence and movements are untouched and stay readable.
--   * The operation registry is append-only and unchanged; replay of every previously accepted operation returns its
--     stored result (the refusal below sits AFTER the kernel's replay lookup and the Owner check, never before).
--   * Standalone emergency purchase is retired from the product interface only; its writers are unchanged.
-- The contract is one policy row, private.procurement_policy.new_orders_allowed, set to false by this migration. It is
-- not reachable by any application role; re-enabling would be a separate, reviewed migration.
-- purchase.record then answers a stable, named refusal: procurement_retired.

create table if not exists private.procurement_policy (
  singleton boolean primary key default true check (singleton),
  new_orders_allowed boolean not null,
  retired_at timestamptz,
  retirement_reference text
);
revoke all on table private.procurement_policy from public, anon, authenticated, service_role;
insert into private.procurement_policy(singleton,new_orders_allowed,retired_at,retirement_reference)
values (true,false,clock_timestamp(),'LUNA stock simplification: Add product, Receive stock, Resolve unknown stock cost')
on conflict (singleton) do nothing;

do $retire$
declare src text; old_text text; n integer;
begin
  ---------------------------------------------------------------- purchase.record
  src:=pg_catalog.pg_get_functiondef('public.purchase_record(jsonb)'::regprocedure);
  if position('procurement_retired' in src)=0 then
    old_text:='if op.actor_role<>''owner'' then return private.inventory_result(shop,oid,''rejected'',''not_authorized''); end if;';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws3_anchor_missing_or_ambiguous: purchase_record (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,old_text||E'\n -- Procurement authoring is retired: no new purchase order. Replay of an accepted order never reaches here.\n if not coalesce((select pp.new_orders_allowed from private.procurement_policy pp),false) then return private.inventory_result(shop,oid,''rejected'',''procurement_retired''); end if;');
  end if;

  ---------------------------------------------------------------- supplier administration
  src:=pg_catalog.pg_get_functiondef('public.create_supplier(uuid,uuid,text)'::regprocedure);
  if position('procurement_retired' in src)=0 then
    old_text:=' perform set_config(''avyl.supplier_write'',p_shop_id::text||'':''||p_supplier_id::text,true);';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws3_anchor_missing_or_ambiguous: create_supplier (found %)',n using errcode='P0001'; end if;
    -- An exact repeat of an existing supplier still returns it (handled above); only a NEW supplier is refused.
    execute replace(src,old_text,E' if not coalesce((select pp.new_orders_allowed from private.procurement_policy pp),false) then raise exception ''procurement_retired'' using errcode=''55000''; end if;\n'||old_text);
  end if;
  for old_text in select unnest(array['public.rename_supplier(uuid,text)','public.set_supplier_active(uuid,boolean)']) loop
    src:=pg_catalog.pg_get_functiondef(old_text::regprocedure);
    if position('procurement_retired' in src)=0 then
      n:=(length(src)-length(replace(src,E'\nbegin\n','')))/length(E'\nbegin\n');
      if n<>1 then raise exception 'ws3_anchor_missing_or_ambiguous: % (found %)',old_text,n using errcode='P0001'; end if;
      execute replace(src,E'\nbegin\n',E'\nbegin\n if not coalesce((select pp.new_orders_allowed from private.procurement_policy pp),false) then raise exception ''procurement_retired'' using errcode=''55000''; end if;\n');
    end if;
  end loop;
end
$retire$;

commit;
