begin;

-- Workstream 2: Receive stock. A supplier-free, purchase-order-free way to add inventory to existing products.
--
-- inventory.stock_receive v1 (Owner and Worker, online only, no payment). One atomic posting per submission:
--   one synthetic purchase container (new origin 'stock_in', no supplier), one receipt, one receipt line and one
--   purchase line per product, one 'receipt' inventory movement per line, and one cost-basis fact per line
--   (public.stock_receipt_line_costs: known / known_zero / unknown). The cost trigger reads that fact for stock_in
--   receipts, so a known R0.00 is a first-class KNOWN cost and unknown is never zero; the legacy purchase_line_costs
--   table (positive amounts only) is not touched and is never written for stock_in lines.
--   Acquisition cost is NOT payment: this operation writes no expense and no cash movement.
--   A Worker may receive stock but cannot state a cost: server-enforced unknown, surfaced to the Owner as attention.
-- Historical purchase.* operations, tables and readers are unchanged; replay of every accepted operation is unaffected.
-- Patch-from-live with exactly-once anchors; fail closed.

---------------------------------------------------------------------------------------------------------
-- 1. The cost-basis fact
---------------------------------------------------------------------------------------------------------
create table if not exists public.stock_receipt_line_costs (
  shop_id uuid not null,
  receipt_line_id uuid not null,
  purchase_line_id uuid not null,
  operation_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  cost_basis text not null check (cost_basis in ('known','known_zero','unknown')),
  line_cost_cents bigint,
  evidence text,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, receipt_line_id),
  unique (shop_id, purchase_line_id),
  foreign key (shop_id, receipt_line_id) references public.receipt_lines(shop_id, id) on delete restrict,
  foreign key (shop_id, purchase_line_id) references public.purchase_lines(shop_id, id) on delete restrict,
  foreign key (shop_id, operation_id) references public.operations(shop_id, operation_id) on delete restrict,
  constraint stock_receipt_line_costs_shape_ck check (
    (cost_basis = 'known' and line_cost_cents between 1 and 99999999999 and evidence is not null)
    or (cost_basis = 'known_zero' and line_cost_cents = 0 and evidence is not null)
    or (cost_basis = 'unknown' and line_cost_cents is null and evidence is null)),
  constraint stock_receipt_line_costs_evidence_ck check (
    evidence is null or (evidence = btrim(evidence) and length(evidence) between 1 and 500 and evidence !~ '[[:cntrl:]]'))
);
alter table public.stock_receipt_line_costs enable row level security;
revoke all on table public.stock_receipt_line_costs from public, anon, authenticated;
grant select on table public.stock_receipt_line_costs to authenticated;
drop policy if exists stock_receipt_costs_owner_read on public.stock_receipt_line_costs;
create policy stock_receipt_costs_owner_read on public.stock_receipt_line_costs for select to authenticated using
  (exists(select 1 from public.shop_memberships m where m.shop_id = stock_receipt_line_costs.shop_id
    and m.user_id = (select auth.uid()) and m.role = 'owner' and m.revoked_at is null));
drop trigger if exists stock_receipt_line_costs_guard on public.stock_receipt_line_costs;
create trigger stock_receipt_line_costs_guard before insert or update or delete on public.stock_receipt_line_costs
  for each row execute function private.guard_inventory_fact();
drop trigger if exists stock_receipt_line_costs_no_truncate on public.stock_receipt_line_costs;
create trigger stock_receipt_line_costs_no_truncate before truncate on public.stock_receipt_line_costs
  for each statement execute function private.reject_inventory_truncate();

---------------------------------------------------------------------------------------------------------
-- 2. A third purchase origin (no supplier). The supplier-name check is satisfied by a fixed label.
---------------------------------------------------------------------------------------------------------
do $origin$
begin
  if not exists(select 1 from pg_constraint where conrelid='public.purchases'::regclass and conname='purchases_origin_check' and pg_get_constraintdef(oid) like '%stock_in%') then
    alter table public.purchases drop constraint purchases_origin_check;
    alter table public.purchases add constraint purchases_origin_check check (origin in ('owner_procurement','emergency_local','stock_in'));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.purchases'::regclass and conname='purchases_check' and pg_get_constraintdef(oid) like '%stock_in%') then
    alter table public.purchases drop constraint purchases_check;
    alter table public.purchases add constraint purchases_check check (
      (origin = 'owner_procurement' and supplier_id is not null) or (origin in ('emergency_local','stock_in') and supplier_id is null));
  end if;
end
$origin$;

---------------------------------------------------------------------------------------------------------
-- 3. Payload validator (kind 'inventory.stock_receive')
---------------------------------------------------------------------------------------------------------
do $validator$
declare src text; old_text text; n integer;
begin
  src:=pg_catalog.pg_get_functiondef('private.inventory_payload_valid(jsonb,text)'::regprocedure);
  if position('inventory.stock_receive' in src)=0 then
    old_text:=' elsif kind=''inventory.convert'' then';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws2_anchor_missing_or_ambiguous: validator (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,$a$ elsif kind='inventory.stock_receive' then
  if (select count(*) from jsonb_object_keys(p))<>2 or not(p?'receiptId' and p?'lines') or not private.inventory_uuid(p->>'receiptId') or jsonb_typeof(p->'lines')<>'array' then return false; end if;
  n:=jsonb_array_length(p->'lines');
  if n not between 1 and 100 or (select count(distinct value->>'lineId') from jsonb_array_elements(p->'lines'))<>n or (select count(distinct value->>'productId') from jsonb_array_elements(p->'lines'))<>n then return false; end if;
  for item in select value from jsonb_array_elements(p->'lines') loop
   if jsonb_typeof(item)<>'object' or not(item?'lineId' and item?'productId' and item?'quantityThousandths' and item?'cost') or not private.inventory_uuid(item->>'lineId') or not private.inventory_uuid(item->>'productId')
     or jsonb_typeof(item->'quantityThousandths')<>'string' or item->>'quantityThousandths' !~ '^[1-9][0-9]{0,13}$' then return false; end if;
   if (select count(*) from jsonb_object_keys(item))<>4 or jsonb_typeof(item->'cost')<>'object' or coalesce(jsonb_typeof(item->'cost'->'basis'),'')<>'string' then return false; end if;
   if item->'cost'->>'basis'='unknown' then
    if (select count(*) from jsonb_object_keys(item->'cost'))<>1 then return false; end if;
   elsif item->'cost'->>'basis' in ('known','known_zero') then
    if (select count(*) from jsonb_object_keys(item->'cost'))<>3 or not(item->'cost' ?& array['totalCostCents','evidence'])
      or jsonb_typeof(item->'cost'->'totalCostCents')<>'string' or jsonb_typeof(item->'cost'->'evidence')<>'string'
      or length(btrim(item->'cost'->>'evidence')) not between 1 and 500 or (item->'cost'->>'evidence') ~ '[[:cntrl:]]' then return false; end if;
    if item->'cost'->>'basis'='known' and item->'cost'->>'totalCostCents' !~ '^[1-9][0-9]{0,10}$' then return false; end if;
    if item->'cost'->>'basis'='known_zero' and item->'cost'->>'totalCostCents' <> '0' then return false; end if;
   else return false; end if;
  end loop;
$a$||old_text);
  end if;
end
$validator$;

---------------------------------------------------------------------------------------------------------
-- 4. The writer
---------------------------------------------------------------------------------------------------------
create function public.inventory_stock_receive(p_envelope jsonb)
returns jsonb
language plpgsql
security definer
set search_path=''
as $function$
declare refused jsonb; started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; actor uuid;
  receipt_id uuid; purchase_id uuid:=gen_random_uuid(); purchase_line uuid; product public.products; status text; ids uuid[];
  business_day date; v_constraint_name text;
begin
 refused:=private.emergency_membership_refusal(p_envelope,'inventory.stock_receive'); if refused is not null then return refused; end if;
 started:=private.begin_operation(p_envelope,'inventory.stock_receive'); if started->>'kind'<>'execute' then return started; end if;
 oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid());
 select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload';
 if not private.inventory_payload_valid(p,'inventory.stock_receive') then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 -- A Worker records that stock arrived; the acquisition cost is the Owner's to state (or resolve later).
 if op.actor_role='worker' and exists(select 1 from jsonb_array_elements(p->'lines') x(value) where x.value->'cost'->>'basis'<>'unknown') then
  return private.inventory_result(shop,oid,'rejected','worker_cost_not_permitted'); end if;
 receipt_id:=(p->>'receiptId')::uuid;
 -- Not a trading requirement: stock can arrive while the shop is open for setup or closed for the day (never while closing).
 status:=private.inventory_session_status(shop,op.shop_session_id,'opening'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value);
 perform private.inventory_lock_products(shop,ids,'update');
 -- Fresh statement after the product locks: a receipt never initializes a product (that is the one opening).
 if private.physical_products_uninitialized(shop,ids) then return private.inventory_result(shop,oid,'rejected','inventory_not_initialized'); end if;
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
  if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 if exists(select 1 from public.receipts r where r.shop_id=shop and r.id=receipt_id)
    or exists(select 1 from jsonb_array_elements(p->'lines') x(value) join public.receipt_lines l on l.shop_id=shop and l.id=(x.value->>'lineId')::uuid) then
  return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 select ss.business_date into business_day from public.shop_sessions ss where ss.id=op.shop_session_id and ss.shop_id=shop;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_name,purchase_date)
   values(purchase_id,shop,oid,op.shop_session_id,actor,'stock_in','Stock received',business_day);
  insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id) values(receipt_id,shop,purchase_id,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
   purchase_line:=gen_random_uuid();
   insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity)
    values(purchase_line,shop,purchase_id,product.id,product.unit_code,product.name,(item->>'quantityThousandths')::numeric/1000);
   insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity)
    values((item->>'lineId')::uuid,shop,receipt_id,purchase_id,purchase_line,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000);
   -- The cost fact precedes the movement: the cost trigger reads it when the movement is inserted.
   insert into public.stock_receipt_line_costs(shop_id,receipt_line_id,purchase_line_id,operation_id,actor_user_id,cost_basis,line_cost_cents,evidence)
    values(shop,(item->>'lineId')::uuid,purchase_line,oid,actor,item->'cost'->>'basis',(item->'cost'->>'totalCostCents')::bigint,nullif(btrim(item->'cost'->>'evidence'),''));
  end loop;
  insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id)
   select l.shop_id,l.product_id,l.unit_code,l.quantity,'receipt',l.id,oid,op.shop_session_id,actor from public.receipt_lines l where l.shop_id=shop and l.receipt_id=receipt_id;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME;
  if v_constraint_name in ('purchases_pkey','receipts_pkey','purchase_lines_pkey','receipt_lines_pkey','stock_receipt_line_costs_pkey','inventory_movement_receipt_source_uidx') then
   return private.inventory_result(shop,oid,'rejected','entity_id_conflict');
  else raise; end if;
 end;
 return private.inventory_result(shop,oid,'accepted','stock_received','receipt',receipt_id);
end; $function$;
alter function public.inventory_stock_receive(jsonb) owner to postgres;
revoke all on function public.inventory_stock_receive(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.inventory_stock_receive(jsonb) to authenticated;

---------------------------------------------------------------------------------------------------------
-- 5. Patches to the pinned and shared plumbing
---------------------------------------------------------------------------------------------------------
do $plumbing$
declare src text; old_text text; n integer; old_policy_fp text; new_policy_fp text;
begin
  ---------------------------------------------------------------- guard_inventory_fact allow-list
  src:=pg_catalog.pg_get_functiondef('private.guard_inventory_fact()'::regprocedure);
  if position('inventory.stock_receive' in src)=0 then
    for old_text,n in select * from (values
      ($a$(operation_type='purchase.record_emergency' and (to_jsonb(new)->>'origin')='emergency_local')$a$,1),
      ($a$when 'purchase_lines' then operation_type in ('purchase.record','purchase.record_emergency')$a$,1),
      ($a$when 'receipts' then operation_type in ('purchase.receive','purchase.record_emergency')$a$,1),
      ($a$when 'receipt_lines' then operation_type in ('purchase.receive','purchase.record_emergency')$a$,1)) v(a,b) loop
      if (length(src)-length(replace(src,old_text,'')))/length(old_text)<>n then raise exception 'ws2_anchor_missing_or_ambiguous: guard %',left(old_text,50) using errcode='P0001'; end if;
    end loop;
    src:=replace(src,$a$(operation_type='purchase.record_emergency' and (to_jsonb(new)->>'origin')='emergency_local')$a$,
      $a$(operation_type='purchase.record_emergency' and (to_jsonb(new)->>'origin')='emergency_local') or (operation_type='inventory.stock_receive' and (to_jsonb(new)->>'origin')='stock_in')$a$);
    src:=replace(src,$a$when 'purchase_lines' then operation_type in ('purchase.record','purchase.record_emergency')$a$,$a$when 'purchase_lines' then operation_type in ('purchase.record','purchase.record_emergency','inventory.stock_receive')$a$);
    src:=replace(src,$a$when 'receipts' then operation_type in ('purchase.receive','purchase.record_emergency')$a$,$a$when 'receipts' then operation_type in ('purchase.receive','purchase.record_emergency','inventory.stock_receive')$a$);
    src:=replace(src,$a$when 'receipt_lines' then operation_type in ('purchase.receive','purchase.record_emergency')$a$,$a$when 'receipt_lines' then operation_type in ('purchase.receive','purchase.record_emergency','inventory.stock_receive')$a$);
    old_text:='  when ''inventory_opening_line_costs'' then operation_type=''inventory.opening_balance''';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws2_anchor_missing_or_ambiguous: guard fact (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,old_text||E'\n  when ''stock_receipt_line_costs'' then operation_type=''inventory.stock_receive''');
  end if;

  ---------------------------------------------------------------- cost trigger: stock_in receipts read their own cost fact
  src:=pg_catalog.pg_get_functiondef('private.cost_post_movement(uuid)'::regprocedure);
  if position('stock_receipt_line_costs' in src)=0 then
    old_text:=E'  oc public.inventory_opening_line_costs%rowtype;';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws2_anchor_missing_or_ambiguous: cost declare (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,old_text||E'\n  sc public.stock_receipt_line_costs%rowtype;');
    old_text:=E'    if line_cost is null then\n      u:=q;\n    else\n      select coalesce(sum(r.quantity),0)*1000 into prior';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws2_anchor_missing_or_ambiguous: cost receipt branch (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,$a$    if exists(select 1 from public.purchases pu where pu.shop_id=pl.shop_id and pu.id=pl.purchase_id and pu.origin='stock_in') then
      -- A stock receipt states its cost explicitly (one receipt line per purchase line): known and known-zero are KNOWN
      -- at the stated total; unknown, or a missing fact, is UNKNOWN. A blank is never read as zero.
      select s.* into sc from public.stock_receipt_line_costs s where s.shop_id=rl.shop_id and s.receipt_line_id=rl.id;
      if sc.receipt_line_id is not null and sc.cost_basis in ('known','known_zero') then
        k:=q; v:=sc.line_cost_cents::numeric*1000000;
      else
        u:=q;
      end if;
    elsif line_cost is null then
      u:=q;
    else
      select coalesce(sum(r.quantity),0)*1000 into prior$a$);
    execute src;
  end if;

  ---------------------------------------------------------------- deferred source invariant
  src:=pg_catalog.pg_get_functiondef('private.assert_inventory_source(uuid,uuid)'::regprocedure);
  if position('stock receipt row invariant failed' in src)=0 then
    old_text:='(''purchase.receive'',''purchase.record_emergency'')';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>2 then raise exception 'ws2_anchor_missing_or_ambiguous: assert receipt tuples (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,'(''purchase.receive'',''purchase.record_emergency'',''inventory.stock_receive'')');
    old_text:='-- Opening cost facts: a version-1 opening owns none; a version-2 opening owns exactly the cost its payload declared';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws2_anchor_missing_or_ambiguous: assert anchor (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,$a$-- Stock receipts: exactly one stock_in purchase and one receipt; every payload line has its receipt line, movement
 -- (checked above) and exactly its stated cost-basis fact; no legacy cost row; a Worker's lines are all unknown.
 if op.operation_type<>'inventory.stock_receive' and exists(select 1 from public.stock_receipt_line_costs c where c.shop_id=target_shop and c.operation_id=target_operation) then
  raise exception 'only a stock receipt may own receipt cost facts' using errcode='23514'; end if;
 if op.operation_type='inventory.stock_receive' and op.state='accepted' then
  if (select count(*) from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation and p.origin='stock_in')<>1
     or (select count(*) from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)<>1
     or exists(select 1 from public.purchase_line_costs c join public.purchase_lines l on l.shop_id=c.shop_id and l.id=c.purchase_line_id
          join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)
     or (select count(*) from public.stock_receipt_line_costs c where c.shop_id=target_shop and c.operation_id=target_operation)
        <> (select count(*) from public.operation_payloads pl cross join lateral jsonb_array_elements(pl.payload->'lines') x(value)
            where pl.shop_id=target_shop and pl.operation_id=target_operation)
     or (op.actor_role='worker' and exists(select 1 from public.stock_receipt_line_costs c where c.shop_id=target_shop and c.operation_id=target_operation and c.cost_basis<>'unknown'))
     or exists(select 1 from public.operation_payloads pl cross join lateral jsonb_array_elements(pl.payload->'lines') x(value)
        left join public.receipt_lines rl on rl.shop_id=pl.shop_id and rl.id=(x.value->>'lineId')::uuid
        left join public.stock_receipt_line_costs c on c.shop_id=pl.shop_id and c.receipt_line_id=(x.value->>'lineId')::uuid
        where pl.shop_id=target_shop and pl.operation_id=target_operation and (
          rl.id is null or rl.product_id<>(x.value->>'productId')::uuid or rl.quantity*1000<>(x.value->>'quantityThousandths')::numeric
          or rl.receipt_id is distinct from (pl.payload->>'receiptId')::uuid
          or c.receipt_line_id is null or c.operation_id<>target_operation or c.actor_user_id is distinct from op.actor_user_id
          or c.purchase_line_id is distinct from rl.purchase_line_id
          or c.cost_basis is distinct from (x.value->'cost'->>'basis')
          or c.line_cost_cents is distinct from (x.value->'cost'->>'totalCostCents')::bigint
          or c.evidence is distinct from nullif(btrim(x.value->'cost'->>'evidence'),''))) then
   raise exception 'stock receipt row invariant failed' using errcode='23514'; end if;
 end if;
 $a$||old_text);
  end if;

  ---------------------------------------------------------------- recovery classification
  src:=pg_catalog.pg_get_functiondef('rcss_resolution.no_external_effect_v1(text,integer)'::regprocedure);
  if position($a$('inventory.stock_receive',1)$a$ in src)=0 then
    old_text:=$a$('inventory.opening_balance',2),$a$;
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws2_anchor_missing_or_ambiguous: no_external_effect (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,old_text||$a$('inventory.stock_receive',1),$a$);
  end if;

  ---------------------------------------------------------------- unknown-cost attention includes Worker/unknown stock receipts
  src:=pg_catalog.pg_get_functiondef('public.list_emergency_cost_attention(uuid)'::regprocedure);
  if position('stock_in' in src)=0 then
    old_text:=$a$    'attention','cost_incomplete','costState','cost_unknown') as x
  from public.purchases pu join public.purchase_lines l on l.shop_id=pu.shop_id and l.purchase_id=pu.id
  left join public.purchase_line_costs c on c.shop_id=l.shop_id and c.purchase_line_id=l.id
  where pu.shop_id=p_shop_id and pu.origin='emergency_local' and c.purchase_line_id is null) s)$a$;
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws2_anchor_missing_or_ambiguous: attention (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,$a$    'attention','cost_incomplete','costState','cost_unknown',
    'source',case when pu.origin='stock_in' then 'stock_received' else 'emergency_purchase' end,'recordedByRole',o.actor_role::text) as x
  from public.purchases pu join public.purchase_lines l on l.shop_id=pu.shop_id and l.purchase_id=pu.id
  join public.operations o on o.shop_id=pu.shop_id and o.operation_id=pu.operation_id
  left join public.purchase_line_costs c on c.shop_id=l.shop_id and c.purchase_line_id=l.id
  left join public.stock_receipt_line_costs sc on sc.shop_id=l.shop_id and sc.purchase_line_id=l.id
  where pu.shop_id=p_shop_id and ((pu.origin='emergency_local' and c.purchase_line_id is null)
    or (pu.origin='stock_in' and sc.cost_basis='unknown')) ) s)$a$);
  end if;

  ---------------------------------------------------------------- registry, execution policy and its pinned fingerprint
  insert into public.operation_types(code,min_payload_version,max_payload_version) values ('inventory.stock_receive',1,1) on conflict do nothing;
  src:=pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure);
  if position($a$p_operation_type='inventory.stock_receive'$a$ in src)=0 then
    old_policy_fp:=encode(extensions.digest(src,'sha256'),'hex');
    old_text:=$a$    else jsonb_build_object('membershipProvenance','unchecked','dependencies','allow_wait','missingSession','await','gate',null)$a$;
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws2_anchor_missing_or_ambiguous: policy (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,$a$    when p_operation_type='inventory.stock_receive' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
$a$||old_text);
    new_policy_fp:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),'sha256'),'hex');
    src:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
    if position(old_policy_fp in src)=0 then raise exception 'ws2_policy_fingerprint_pin_not_found' using errcode='P0001'; end if;
    execute replace(src,old_policy_fp,new_policy_fp);
    revoke all on function private.assert_sprint13c_capabilities() from public, anon, authenticated, service_role;
  end if;
end
$plumbing$;

-- Re-pin the C1-C7 boundary fingerprint (pinned pipeline functions were patched above).
do $cost_aware_stock_receive_manifest_repin$
declare source text; old_hash constant text:='2d1cadece80c1b9fe0dbbf02206d3b96194071834460b5a06b84e17c92b64041';
  expected_hash constant text:='6b8e36467883f2f4b69a3f746692944a39a948694466185892aedce73a708752';
  actual_count bigint; actual_hash text; saved_owner oid; saved_secdef boolean; saved_config text[]; saved_acl aclitem[];
  after_owner oid; after_secdef boolean; after_config text[]; after_acl aclitem[];
begin
  if current_setting('server_version_num')::integer / 10000<>17
     or (select max(version) from supabase_migrations.schema_migrations)<>'20261122100000'
     or exists(select 1 from supabase_migrations.schema_migrations where version>'20261122100000')
     or not exists(select 1 from supabase_migrations.schema_migrations where version='20261122100000' and name='luna_opening_stock_declaration_before_activation')
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'cost_aware_stock_receive_manifest_repin_precondition_failed' using errcode='P0001';
  end if;
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into saved_owner,saved_secdef,saved_config,saved_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('rcss_resolution.resolution_boundary_manifest()'::regprocedure);
  if saved_owner is distinct from 'postgres'::regrole::oid or saved_secdef is distinct from true
     or saved_config is distinct from array['search_path=""']::text[]
     or saved_acl is distinct from '{postgres=X/postgres}'::aclitem[]
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_hash,''))<>64 then
    raise exception 'cost_aware_stock_receive_manifest_definition_precondition_failed' using errcode='P0001';
  end if;
  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with pinned_functions as (
    select unnest(array[
      'public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,
      'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure,
      'rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'::regprocedure,'rcss_resolution.resolution_begin(jsonb,text)'::regprocedure,
      'rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb)'::regprocedure,'rcss_resolution.resolution_lock_context(uuid,uuid)'::regprocedure,
      'rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[])'::regprocedure,'rcss_resolution.resolution_snapshot(uuid,text,uuid)'::regprocedure,
      'rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)'::regprocedure,'rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'::regprocedure,
      'rcss_resolution.resolution_residue_present(uuid,uuid)'::regprocedure,'rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb)'::regprocedure,
      'rcss_resolution.assert_resolution_record(uuid,uuid)'::regprocedure,'rcss_resolution.resolution_boundary_intact()'::regprocedure,
      'rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8)'::regprocedure,'rcss_resolution.resolution_subject_eligible(uuid,text,uuid)'::regprocedure
    ]) oid
    union
    select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where (n.nspname='private' and p.proname=any(array[
      'begin_operation','finish_operation','enroll_device_actor','preserve_revoked_operation','operation_result_json',
      'evaluate_operation_dependencies','operation_dependency_cycle','operation_origin_membership','operation_execution_policy',
      'operation_minimum_gate','run_operation_gate','offline_operation_eligible','parse_operation_envelope','operation_semantic_hash',
      'canonical_json_text','validate_canonical_keys','validate_operation_result_metadata','revoked_preservation_limit',
      'cash_payload_valid','expense_payload_v2_valid','parse_sale_payload_v1','parse_sale_payload_v2','parse_sale_payload_v3',
      'owner_operation_effect_risk','stock_count_line_decision_state','stock_operation_quantity_provenance',
      'contains_control_or_format','contains_id_like_digits','guard_operation_write','guard_operation_payload',
      'guard_operation_conflict','guard_operation_dependency','guard_device_identity','guard_device_actor',
      'reject_operation_truncate','check_operation_commit','assert_operation_commit','check_operation_sale_commit',
      'assert_operation_sale_commit','check_inventory_source','assert_inventory_source','check_cash_operation_commit',
      'assert_cash_operation','check_repayment_operation_commit','assert_repayment_operation','check_sale_correction_integrity',
      'assert_sale_correction_integrity'
    ]::text[])) or (n.nspname='rcss_resolution' and p.proname=any(array[
      'guard_resolution_insert','reject_resolution_mutation','check_claim_payload_pair','check_resolution_record_commit'
    ]::text[]))
  ), graph_rows as (
    select n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' signature,
      encode(extensions.digest(pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
    from pinned_functions f join pg_proc p on p.oid=f.oid join pg_namespace n on n.oid=p.pronamespace
  )
  select count(*),encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex')
    into actual_count,actual_hash from graph_rows;
  perform pg_catalog.set_config('search_path','',true);
  if actual_count<>69 or actual_hash is distinct from expected_hash then
    raise exception 'cost_aware_stock_receive_c1c7_graph_mismatch' using errcode='P0001',detail=actual_count::text||':'||coalesce(actual_hash,'NULL');
  end if;
  execute pg_catalog.replace(source,old_hash,expected_hash);
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into after_owner,after_secdef,after_config,after_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  if after_owner is distinct from saved_owner or after_secdef is distinct from saved_secdef
     or after_config is distinct from saved_config or after_acl is distinct from saved_acl
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'cost_aware_stock_receive_c1c7_manifest_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_3_capabilities();
end
$cost_aware_stock_receive_manifest_repin$;



commit;
