begin;

-- Sprint 11.4 Migration C: low-stock threshold history, excess-delivery attention, stock/receiving readers,
-- Owner emergency cost attention, and the additive worker_sync_snapshot_v2 contract (v1 is unchanged).

-- ---------------------------------------------------------------------------
-- 1. Low-stock threshold history (append-only, physical products only, Owner-written).
-- ---------------------------------------------------------------------------
create table public.product_stock_threshold_history (
 shop_id uuid not null,
 product_id uuid not null,
 product_kind public.product_kind not null default 'physical' check(product_kind='physical'),
 version integer not null check(version>0),
 low_stock_threshold numeric(14,3) check(low_stock_threshold is null or low_stock_threshold>0),
 effective_at timestamptz not null default clock_timestamp(),
 changed_by uuid not null references auth.users(id) on delete restrict,
 primary key(shop_id,product_id,version),
 foreign key(product_id,shop_id) references public.products(id,shop_id) on delete restrict,
 foreign key(product_id,product_kind) references public.products(id,kind) on delete restrict
);
create function private.guard_threshold_history() returns trigger language plpgsql security definer set search_path='' as $function$
begin
 if tg_op<>'INSERT' then raise exception 'threshold history is append-only' using errcode='23514'; end if;
 if current_setting('avyl.threshold_write',true) is distinct from new.shop_id::text||':'||new.product_id::text then
  raise exception 'threshold change requires the trusted Owner command' using errcode='42501';
 end if;
 return new;
end;
$function$;
create trigger product_stock_threshold_history_guard before insert or update or delete on public.product_stock_threshold_history
 for each row execute function private.guard_threshold_history();
create trigger product_stock_threshold_history_no_truncate before truncate on public.product_stock_threshold_history
 for each statement execute function private.reject_inventory_truncate();
alter table public.product_stock_threshold_history enable row level security;
revoke all on public.product_stock_threshold_history from public,anon,authenticated,service_role;

-- Current projection: the highest version per product, including a recorded NULL clear.
create view public.product_stock_threshold_current_view with (security_invoker=true) as
 select distinct on (h.shop_id,h.product_id) h.shop_id,h.product_id,h.version,h.low_stock_threshold,h.effective_at,h.changed_by
   from public.product_stock_threshold_history h order by h.shop_id,h.product_id,h.version desc;
revoke all on public.product_stock_threshold_current_view from public,anon,authenticated,service_role;

-- Owner-only trusted command. Membership FOR SHARE (inside require_catalogue_owner), product FOR SHARE,
-- then the product-keyed version allocator lock. A repeated latest value is an idempotent no-op.
create function public.set_product_low_stock_threshold(p_shop_id uuid,p_product_id uuid,p_threshold text)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare actor uuid; prod public.products; v_value numeric; mx smallint; current_value numeric; current_version integer; next_version integer; has_current boolean;
begin
 actor:=private.require_catalogue_owner(p_shop_id);
 select p.* into prod from public.products p where p.shop_id=p_shop_id and p.id=p_product_id for share;
 if not found then raise exception 'product_not_found' using errcode='P0002'; end if;
 if prod.kind<>'physical' then raise exception 'threshold_requires_physical_product' using errcode='22023'; end if;
 if p_threshold is not null then
  if p_threshold !~ '^[0-9]{1,11}(\.[0-9]{1,3})?$' then raise exception 'threshold_invalid' using errcode='22023'; end if;
  v_value:=p_threshold::numeric;
  if v_value<=0 then raise exception 'threshold_must_be_positive' using errcode='22023'; end if;
  select u.max_decimals into mx from public.units u where u.code=prod.unit_code;
  if v_value*power(10::numeric,mx)<>trunc(v_value*power(10::numeric,mx)) then raise exception 'threshold_precision_invalid' using errcode='22023'; end if;
  -- A new non-null threshold is denied while the product is inactive; history and clearing are not.
  if not prod.is_active then raise exception 'threshold_product_inactive' using errcode='P0001'; end if;
 end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_shop_id::text||':'||p_product_id::text||':threshold',0));
 select h.low_stock_threshold,h.version into current_value,current_version from public.product_stock_threshold_history h
  where h.shop_id=p_shop_id and h.product_id=p_product_id order by h.version desc limit 1;
 has_current:=found;
 if not has_current then current_version:=0; end if;
 if (has_current and current_value is not distinct from v_value) or (not has_current and v_value is null) then
  return jsonb_build_object('code','unchanged','version',current_version,'productId',p_product_id);
 end if;
 next_version:=current_version+1;
 perform set_config('avyl.threshold_write',p_shop_id::text||':'||p_product_id::text,true);
 insert into public.product_stock_threshold_history(shop_id,product_id,version,low_stock_threshold,changed_by)
  values(p_shop_id,p_product_id,next_version,v_value,actor);
 perform set_config('avyl.threshold_write','',true);
 return jsonb_build_object('code',case when v_value is null then 'threshold_cleared' else 'threshold_set' end,'version',next_version,'productId',p_product_id);
end; $function$;

-- ---------------------------------------------------------------------------
-- 2. Shop membership helper for the Worker/Owner readers (active, same shop, owner or worker only).
-- ---------------------------------------------------------------------------
create function private.require_stock_reader(p_shop_id uuid) returns uuid language plpgsql security definer set search_path='' as $function$
declare actor uuid:=(select auth.uid());
begin
 if actor is null or p_shop_id is null or not exists(select 1 from public.shop_memberships m
    where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null and m.role in ('owner'::public.shop_role,'worker'::public.shop_role)) then
  raise exception 'not_authorized' using errcode='42501';
 end if;
 return actor;
end; $function$;

-- Canonical stock state, in the frozen deterministic priority order. Expected quantity is never clamped.
create function private.stock_state(p_initialized boolean,p_expected_thousandths bigint,p_threshold_thousandths bigint)
returns text language sql immutable set search_path='' as $function$
 select case when not p_initialized then 'not_initialized'
  when p_expected_thousandths<0 then 'negative_expected'
  when p_expected_thousandths=0 then 'out_of_stock'
  when p_threshold_thousandths is not null and p_expected_thousandths<=p_threshold_thousandths then 'low_stock'
  else 'in_stock' end
$function$;

-- ---------------------------------------------------------------------------
-- 3. Worker/Owner stock reader: every physical product of the shop (active or not), safe fields only.
-- ---------------------------------------------------------------------------
create function public.list_stock_products(p_shop_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $function$
begin
 perform private.require_stock_reader(p_shop_id);
 return coalesce((select jsonb_agg(x order by x->>'name', x->>'productId') from (
  select jsonb_build_object(
    'productId',p.id,'name',p.name,'unitCode',p.unit_code,'unitMaxDecimals',u.max_decimals,
    'isActive',p.is_active,'isSellable',(p.is_active and p.pricing_mode<>'not_for_sale'),
    'isInitialized',exists(select 1 from public.inventory_opening_lines l where l.shop_id=p.shop_id and l.product_id=p.id),
    'expectedQuantityThousandths',(coalesce((select sum(m.quantity_delta) from public.inventory_movements m where m.shop_id=p.shop_id and m.product_id=p.id),0)*1000)::bigint::text,
    'lowStockThresholdThousandths',(select (c.low_stock_threshold*1000)::bigint::text from public.product_stock_threshold_current_view c where c.shop_id=p.shop_id and c.product_id=p.id),
    'thresholdVersion',(select c.version from public.product_stock_threshold_current_view c where c.shop_id=p.shop_id and c.product_id=p.id),
    'inTransitThousandths',(coalesce((select sum(l.quantity-coalesce((select sum(rl.quantity) from public.receipt_lines rl where rl.shop_id=l.shop_id and rl.purchase_line_id=l.id),0))
        from public.purchase_lines l join public.purchases pu on pu.shop_id=l.shop_id and pu.id=l.purchase_id
        where l.shop_id=p.shop_id and l.product_id=p.id and pu.origin='owner_procurement'),0)*1000)::bigint::text,
    'lastReceiptAt',(select max(r.recorded_at) from public.receipt_lines rl join public.receipts r on r.shop_id=rl.shop_id and r.id=rl.receipt_id where rl.shop_id=p.shop_id and rl.product_id=p.id)
  ) as x
  from public.products p join public.units u on u.code=p.unit_code
  where p.shop_id=p_shop_id and p.kind='physical') s), '[]'::jsonb);
end; $function$;

-- ---------------------------------------------------------------------------
-- 4. Worker receiving reader: outstanding owner-procurement lines only. No cost, spend, payment,
--    supplier master ID, actor identity or operation metadata.
-- ---------------------------------------------------------------------------
create function public.list_receiving_lines(p_shop_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $function$
begin
 perform private.require_stock_reader(p_shop_id);
 return coalesce((select jsonb_agg(x order by x->>'purchaseDate' desc, x->>'purchaseId', x->>'purchaseLineId') from (
  select jsonb_build_object(
    'purchaseId',pu.id,'purchaseDate',pu.purchase_date,'supplierName',pu.supplier_name,
    'purchaseLineId',l.id,'productId',l.product_id,'productName',l.product_name,
    'unitCode',l.unit_code,'unitMaxDecimals',u.max_decimals,
    'orderedThousandths',(l.quantity*1000)::bigint::text,
    'receivedThousandths',(coalesce((select sum(rl.quantity) from public.receipt_lines rl where rl.shop_id=l.shop_id and rl.purchase_line_id=l.id),0)*1000)::bigint::text,
    'remainingThousandths',((l.quantity-coalesce((select sum(rl.quantity) from public.receipt_lines rl where rl.shop_id=l.shop_id and rl.purchase_line_id=l.id),0))*1000)::bigint::text,
    'fulfilmentState',case when coalesce((select sum(rl.quantity) from public.receipt_lines rl where rl.shop_id=l.shop_id and rl.purchase_line_id=l.id),0)=0 then 'not_received' else 'partially_received' end,
    'isInitialized',exists(select 1 from public.inventory_opening_lines o where o.shop_id=l.shop_id and o.product_id=l.product_id),
    'isActive',pr.is_active
  ) as x
  from public.purchase_lines l
  join public.purchases pu on pu.shop_id=l.shop_id and pu.id=l.purchase_id
  join public.products pr on pr.shop_id=l.shop_id and pr.id=l.product_id
  join public.units u on u.code=l.unit_code
  where l.shop_id=p_shop_id and pu.origin='owner_procurement'
    and l.quantity>coalesce((select sum(rl.quantity) from public.receipt_lines rl where rl.shop_id=l.shop_id and rl.purchase_line_id=l.id),0)) s), '[]'::jsonb);
end; $function$;

-- ---------------------------------------------------------------------------
-- 5. Excess-delivery attention (Owner-only, read-only, "Not recorded as stock").
--    Written only by the ordinary receipt path after every authority, origin, session, lock and initialization
--    check has passed and the submitted quantity exceeded the authoritative remaining quantity.
-- ---------------------------------------------------------------------------
create table public.receipt_excess_attention (
 shop_id uuid not null,
 operation_id uuid not null,
 purchase_id uuid not null,
 purchase_line_id uuid not null,
 product_id uuid not null,
 shop_session_id uuid not null,
 actor_user_id uuid not null references auth.users(id) on delete restrict,
 remaining_thousandths bigint not null check(remaining_thousandths>=0),
 submitted_thousandths bigint not null check(submitted_thousandths>0 and submitted_thousandths>remaining_thousandths),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,operation_id,purchase_line_id),
 foreign key(shop_id,operation_id) references public.operations(shop_id,operation_id) on delete restrict,
 foreign key(shop_id,purchase_line_id) references public.purchase_lines(shop_id,id) on delete restrict,
 foreign key(shop_id,purchase_id) references public.purchases(shop_id,id) on delete restrict
);
create index receipt_excess_attention_recent_idx on public.receipt_excess_attention(shop_id,recorded_at desc,operation_id desc,purchase_line_id desc);
create function private.guard_excess_attention() returns trigger language plpgsql security definer set search_path='' as $function$
begin
 if tg_op<>'INSERT' then raise exception 'excess delivery attention is immutable' using errcode='23514'; end if;
 if current_setting('avyl.inventory_write',true) is distinct from new.shop_id::text||':'||new.operation_id::text then
  raise exception 'excess attention requires the trusted receipt command' using errcode='42501';
 end if;
 return new;
end; $function$;
create trigger receipt_excess_attention_guard before insert or update or delete on public.receipt_excess_attention
 for each row execute function private.guard_excess_attention();
create trigger receipt_excess_attention_no_truncate before truncate on public.receipt_excess_attention
 for each statement execute function private.reject_inventory_truncate();
alter table public.receipt_excess_attention enable row level security;
revoke all on public.receipt_excess_attention from public,anon,authenticated,service_role;

-- Owner-only keyset page: (recorded_at, operation_id, purchase_line_id) DESC, bounded page, hasMore and exact totalCount.
create function public.list_excess_delivery_attention(p_shop_id uuid,p_limit integer default 25,p_cursor jsonb default null)
returns jsonb language plpgsql stable security definer set search_path='' as $function$
declare cur_at timestamptz; cur_op uuid; cur_line uuid; page_limit integer; total bigint; rows_json jsonb; has_more boolean; next_cursor jsonb;
begin
 perform private.require_catalogue_owner(p_shop_id);
 page_limit:=least(greatest(coalesce(p_limit,25),1),100);
 if p_cursor is not null and jsonb_typeof(p_cursor)='object' then
  if not(p_cursor?'recordedAt' and p_cursor?'operationId' and p_cursor?'purchaseLineId') then raise exception 'invalid_cursor' using errcode='22023'; end if;
  cur_at:=(p_cursor->>'recordedAt')::timestamptz; cur_op:=(p_cursor->>'operationId')::uuid; cur_line:=(p_cursor->>'purchaseLineId')::uuid;
 end if;
 select count(*) into total from public.receipt_excess_attention a where a.shop_id=p_shop_id;
 with page as (
  select a.* from public.receipt_excess_attention a
   where a.shop_id=p_shop_id
     and (cur_at is null or (a.recorded_at,a.operation_id,a.purchase_line_id)<(cur_at,cur_op,cur_line))
   order by a.recorded_at desc,a.operation_id desc,a.purchase_line_id desc
   limit page_limit+1)
 select coalesce(jsonb_agg(jsonb_build_object(
   'operationId',pg.operation_id,'purchaseId',pg.purchase_id,'purchaseLineId',pg.purchase_line_id,
   'productId',pg.product_id,'productName',pl.product_name,'supplierName',pu.supplier_name,
   'recordedAt',pg.recorded_at,'remainingThousandths',pg.remaining_thousandths::text,
   'submittedThousandths',pg.submitted_thousandths::text,'possibleExcessThousandths',(pg.submitted_thousandths-pg.remaining_thousandths)::text,
   'status','unconfirmed_delivery_report','recordedAsStock',false) order by pg.recorded_at desc,pg.operation_id desc,pg.purchase_line_id desc)
   filter (where pg.rn<=page_limit),'[]'::jsonb),
  count(*) filter (where pg.rn>page_limit)>0
 into rows_json, has_more
 from (select p.*, row_number() over (order by p.recorded_at desc,p.operation_id desc,p.purchase_line_id desc) rn from page p) pg
 join public.purchase_lines pl on pl.shop_id=pg.shop_id and pl.id=pg.purchase_line_id
 join public.purchases pu on pu.shop_id=pg.shop_id and pu.id=pg.purchase_id;
 if has_more then
  select jsonb_build_object('recordedAt',x.recorded_at,'operationId',x.operation_id,'purchaseLineId',x.purchase_line_id) into next_cursor
   from (select a.* from public.receipt_excess_attention a where a.shop_id=p_shop_id
     and (cur_at is null or (a.recorded_at,a.operation_id,a.purchase_line_id)<(cur_at,cur_op,cur_line))
     order by a.recorded_at desc,a.operation_id desc,a.purchase_line_id desc limit page_limit) x
   order by x.recorded_at asc,x.operation_id asc,x.purchase_line_id asc limit 1;
 end if;
 return jsonb_build_object('items',rows_json,'hasMore',coalesce(has_more,false),'nextCursor',next_cursor,'totalCount',total::text);
end; $function$;

-- ---------------------------------------------------------------------------
-- 6. Owner emergency cost attention: accepted emergency lines with explicit unknown cost. Stock is still accepted.
-- ---------------------------------------------------------------------------
create function public.list_emergency_cost_attention(p_shop_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $function$
begin
 perform private.require_catalogue_owner(p_shop_id);
 return coalesce((select jsonb_agg(x order by x->>'recordedAt' desc, x->>'purchaseLineId') from (
  select jsonb_build_object('purchaseId',pu.id,'purchaseLineId',l.id,'operationId',pu.operation_id,
    'supplierName',pu.supplier_name,'productName',l.product_name,'recordedAt',pu.recorded_at,
    'attention','cost_incomplete','costState','cost_unknown') as x
  from public.purchases pu join public.purchase_lines l on l.shop_id=pu.shop_id and l.purchase_id=pu.id
  left join public.purchase_line_costs c on c.shop_id=l.shop_id and c.purchase_line_id=l.id
  where pu.shop_id=p_shop_id and pu.origin='emergency_local' and c.purchase_line_id is null) s), '[]'::jsonb);
end; $function$;

-- ---------------------------------------------------------------------------
-- 7. worker_sync_snapshot_v2: the v1 response is produced unchanged, then an explicit v2 contract adds
--    snapshot_version, per-product initialization/threshold/in-transit facts. No cost, supplier ID or actor data.
-- ---------------------------------------------------------------------------
create function public.worker_sync_snapshot_v2(p_shop_id uuid,p_relevant_session_ids uuid[] default '{}',p_relevant_operation_ids uuid[] default '{}',p_relevant_product_ids uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path='' as $function$
declare base jsonb; stock jsonb;
begin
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

revoke all on function public.set_product_low_stock_threshold(uuid,uuid,text),public.list_stock_products(uuid),public.list_receiving_lines(uuid),public.list_excess_delivery_attention(uuid,integer,jsonb),public.list_emergency_cost_attention(uuid),public.worker_sync_snapshot_v2(uuid,uuid[],uuid[],uuid[]) from public,anon;
grant execute on function public.set_product_low_stock_threshold(uuid,uuid,text),public.list_stock_products(uuid),public.list_receiving_lines(uuid),public.list_excess_delivery_attention(uuid,integer,jsonb),public.list_emergency_cost_attention(uuid),public.worker_sync_snapshot_v2(uuid,uuid[],uuid[],uuid[]) to authenticated;
revoke all on function private.guard_threshold_history(),private.require_stock_reader(uuid),private.stock_state(boolean,bigint,bigint),private.guard_excess_attention() from public,anon,authenticated;


-- Ordinary receipt with qualified excess attention (Migration A text plus the attention branch).
create or replace function public.purchase_receive(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; v_receipt_id uuid; actor uuid; purchase public.purchases; line public.purchase_lines; product public.products; status text; ids uuid[]; v_purchase_line_id uuid; remaining_qty numeric; requested_qty numeric; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'purchase.receive'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid;
 env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload'; if not private.inventory_payload_valid(p,'purchase.receive') or coalesce(jsonb_typeof(p->'receiptId'),'')<>'string' or coalesce(jsonb_typeof(p->'purchaseId'),'')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 v_receipt_id:=(p->>'receiptId')::uuid; status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select * into purchase from public.purchases where shop_id=shop and id=(p->>'purchaseId')::uuid;
 -- Emergency/local purchases are never ordinary receipt targets; the server does not rely on UI filtering.
 if not found or purchase.origin<>'owner_procurement' then return private.inventory_result(shop,oid,'rejected','purchase_not_found'); end if;
 if exists(select 1 from jsonb_array_elements(p->'lines') x(value) where not exists(select 1 from public.purchase_lines l where l.shop_id=shop and l.purchase_id=purchase.id and l.id=(x.value->>'purchaseLineId')::uuid)) then return private.inventory_result(shop,oid,'rejected','purchase_line_not_found'); end if;
 -- Lock order: session (above), purchase lines sorted FOR UPDATE, then products sorted FOR UPDATE.
 for v_purchase_line_id in select distinct (x.value->>'purchaseLineId')::uuid from jsonb_array_elements(p->'lines') x(value) order by 1 loop
  perform 1 from public.purchase_lines l where l.shop_id=shop and l.id=v_purchase_line_id for update;
 end loop;
 select array_agg(distinct l.product_id order by l.product_id) into ids from jsonb_array_elements(p->'lines') x(value) join public.purchase_lines l on l.shop_id=shop and l.id=(x.value->>'purchaseLineId')::uuid;
 perform private.inventory_lock_products(shop,ids,'update');
 -- Fresh statement after both lock sets: initialization is a canonical opening, never a receipt.
 if private.physical_products_uninitialized(shop,ids) then return private.inventory_result(shop,oid,'rejected','inventory_not_initialized'); end if;
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into line from public.purchase_lines where shop_id=shop and id=(item->>'purchaseLineId')::uuid;
  select * into product from public.products where id=line.product_id and shop_id=shop;
  if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=line.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 -- Remaining = ordered - accepted receipt lines, read in a fresh statement after the locks.
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into line from public.purchase_lines l where l.shop_id=shop and l.id=(item->>'purchaseLineId')::uuid;
  select line.quantity-coalesce((select sum(rl.quantity) from public.receipt_lines rl where rl.shop_id=shop and rl.purchase_line_id=line.id),0) into remaining_qty;
  requested_qty:=(item->>'quantityThousandths')::numeric/1000;
  if requested_qty>remaining_qty then
   -- Qualified excess attention: every authority, origin, session, lock and initialization check has passed.
   -- The attempt records an UNCONFIRMED DELIVERY REPORT only; it adds no stock, receipt or movement.
   perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
   insert into public.receipt_excess_attention(shop_id,operation_id,purchase_id,purchase_line_id,product_id,shop_session_id,actor_user_id,remaining_thousandths,submitted_thousandths)
    values(shop,oid,purchase.id,line.id,line.product_id,op.shop_session_id,actor,round(remaining_qty*1000)::bigint,round(requested_qty*1000)::bigint);
   return private.inventory_result(shop,oid,'rejected','quantity_exceeds_remaining');
  end if;
 end loop;
 if exists(select 1 from public.receipts r where r.shop_id=shop and r.id=v_receipt_id) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id) values(v_receipt_id,shop,purchase.id,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into line from public.purchase_lines where shop_id=shop and id=(item->>'purchaseLineId')::uuid;
   insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity)
    values((item->>'receiptLineId')::uuid,shop,v_receipt_id,purchase.id,line.id,line.product_id,line.unit_code,(item->>'quantityThousandths')::numeric/1000);
  end loop;
  insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id)
   select l.shop_id,l.product_id,l.unit_code,l.quantity,'receipt',l.id,oid,op.shop_session_id,actor from public.receipt_lines l where l.shop_id=shop and l.receipt_id=v_receipt_id;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name in ('receipts_pkey','receipt_lines_pkey','inventory_movement_receipt_source_uidx') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); else raise; end if; end;
 return private.inventory_result(shop,oid,'accepted','receipt_recorded','receipt',v_receipt_id);
end; $function$;

commit;
