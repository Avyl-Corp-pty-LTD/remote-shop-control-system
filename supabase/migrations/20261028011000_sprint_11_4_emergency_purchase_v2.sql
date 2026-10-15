begin;

-- Sprint 11.4 Migration B1: canonical emergency purchase v2 (Worker and Owner, online-only).
-- v1 remains terminal-replay-capable and is still executable until Migration B2 cutover.

update public.operation_types set max_payload_version=2 where code='purchase.record_emergency' and max_payload_version=1;


create or replace function private.operation_execution_policy(p_operation_type text, p_payload_version integer)
returns jsonb language sql immutable set search_path = ''
as $function$
  select case
    when p_operation_type = 'expense.record' and p_payload_version = 1 then
      jsonb_build_object('membershipProvenance', 'checked_when_present', 'dependencies', 'allow_wait',
        'missingSession', 'await', 'gate', 'expense_worker_v1')
    when p_operation_type = 'expense.record' and p_payload_version = 2 then
      jsonb_build_object('membershipProvenance', 'required', 'dependencies', 'require_empty',
        'missingSession', 'terminal_needs_attention', 'gate', null)
    when p_operation_type = 'purchase.record_emergency' and p_payload_version = 2 then
      jsonb_build_object('membershipProvenance', 'required', 'dependencies', 'require_empty',
        'missingSession', 'terminal_needs_attention', 'gate', null)
    when p_operation_type = 'purchase.receive' and p_payload_version = 1 then
      jsonb_build_object('membershipProvenance', 'required', 'dependencies', 'require_empty',
        'missingSession', 'terminal_needs_attention', 'gate', null)
    else
      jsonb_build_object('membershipProvenance', 'unchecked', 'dependencies', 'allow_wait',
        'missingSession', 'await', 'gate', null)
  end
$function$;


create or replace function private.purchase_record_emergency_v1(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; purchase_id uuid; v_receipt_id uuid; actor uuid; product public.products; supplier_name text; raw_name text; status text; ids uuid[]; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'purchase.record_emergency'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload'; if not private.inventory_payload_valid(p,'purchase.record_emergency') or jsonb_typeof(p->'supplierName')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 raw_name:=p->>'supplierName'; if length(btrim(raw_name)) not between 1 and 120 or raw_name~'[[:cntrl:]]' or raw_name~'[0-9]{13,}' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 supplier_name:=regexp_replace(btrim(raw_name),'[[:space:]]+',' ','g'); purchase_id:=(p->>'purchaseId')::uuid; v_receipt_id:=(p->>'receiptId')::uuid;
 status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value); perform private.inventory_lock_products(shop,ids,'update');
 if private.physical_products_uninitialized(shop,ids) then return private.inventory_result(shop,oid,'rejected','inventory_not_initialized'); end if;
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid; if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 if exists(select 1 from public.purchases p0 where p0.shop_id=shop and p0.id=purchase_id) or exists(select 1 from public.receipts r where r.shop_id=shop and r.id=v_receipt_id) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_name,purchase_date) values(purchase_id,shop,oid,op.shop_session_id,actor,'emergency_local',supplier_name,(select ss.business_date from public.shop_sessions ss where ss.id=op.shop_session_id and ss.shop_id=shop));
  insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id) values(v_receipt_id,shop,purchase_id,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
   insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity) values((item->>'purchaseLineId')::uuid,shop,purchase_id,product.id,product.unit_code,product.name,(item->>'quantityThousandths')::numeric/1000);
   if item->'lineCostCents'<>'null'::jsonb then insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents) values(shop,(item->>'purchaseLineId')::uuid,(item->>'lineCostCents')::bigint); end if;
   insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity) values((item->>'receiptLineId')::uuid,shop,v_receipt_id,purchase_id,(item->>'purchaseLineId')::uuid,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000);
  end loop;
  insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id)
   select l.shop_id,l.product_id,l.unit_code,l.quantity,'receipt',l.id,oid,op.shop_session_id,actor from public.receipt_lines l where l.shop_id=shop and l.receipt_id=v_receipt_id;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name in ('purchases_pkey','receipts_pkey','purchase_lines_pkey','purchase_line_costs_pkey','receipt_lines_pkey','inventory_movement_receipt_source_uidx') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); else raise; end if; end;
 return private.finish_operation(shop,oid,'accepted','emergency_stock_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','purchase','id',purchase_id),jsonb_build_object('type','receipt','id',v_receipt_id))));
end; $function$;


create or replace function private.assert_inventory_source(target_shop uuid,target_operation uuid)
returns void language plpgsql security definer set search_path='' as $function$
declare op public.operations; bad boolean;
begin
 select * into op from public.operations where shop_id=target_shop and operation_id=target_operation;
 if not found then return; end if;
 if op.state<>'accepted' then
  if exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation)
   or exists(select 1 from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation)
   or exists(select 1 from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation)
   or exists(select 1 from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)
   or exists(select 1 from public.inventory_conversions c where c.shop_id=target_shop and c.operation_id=target_operation)
   or exists(select 1 from public.stock_write_offs w where w.shop_id=target_shop and w.operation_id=target_operation)
   or exists(select 1 from public.inventory_openings o where o.shop_id=target_shop and o.operation_id=target_operation) then
   raise exception 'non-accepted operation cannot own inventory facts' using errcode='23514';
  end if;
  return;
 end if;
 if op.operation_type='sale.create' then
  select exists(select 1 from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.sale_line_id=l.id
   where l.shop_id=target_shop and s.operation_id=target_operation and ((l.product_kind='physical' and (m.id is null or m.movement_type<>'sale' or m.quantity_delta<>-l.quantity or m.product_id<>l.product_id or m.operation_id<>s.operation_id or m.shop_session_id<>s.shop_session_id or m.actor_user_id<>s.actor_user_id)) or (l.product_kind='digital_service' and m.id is not null))) into bad;
  if bad then raise exception 'sale source movement invariant failed' using errcode='23514'; end if;
 end if;
 if op.operation_type='purchase.record' and (select count(*) from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation and p.origin='owner_procurement')<>1 then raise exception 'accepted purchase.record must own one owner purchase' using errcode='23514'; end if;
 if op.operation_type='purchase.record' and (select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<1 then raise exception 'purchase requires lines' using errcode='23514'; end if;
 if op.operation_type='purchase.record' and (select count(*) from public.purchase_line_costs c join public.purchase_lines l on l.shop_id=c.shop_id and l.id=c.purchase_line_id join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<>(select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation) then raise exception 'purchase lines require costs' using errcode='23514'; end if;
 if op.operation_type='purchase.record' and (exists(select 1 from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation) or exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation)) then raise exception 'purchase.record has no receipt or movement' using errcode='23514'; end if;
 if op.operation_type='purchase.receive' and (select count(*) from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)<>1 then raise exception 'accepted purchase.receive must own one receipt' using errcode='23514'; end if;
 if op.operation_type in ('purchase.receive','purchase.record_emergency') and (select count(*) from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where r.shop_id=target_shop and r.operation_id=target_operation)<1 then raise exception 'receipt requires lines' using errcode='23514'; end if;
 if op.operation_type in ('purchase.receive','purchase.record_emergency') and exists(select 1 from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.receipt_line_id=l.id where r.shop_id=target_shop and r.operation_id=target_operation and (m.id is null or m.movement_type<>'receipt' or m.quantity_delta<>l.quantity or m.product_id<>l.product_id or m.operation_id<>r.operation_id or m.shop_session_id<>r.shop_session_id or m.actor_user_id<>r.actor_user_id)) then raise exception 'receipt movement invariant failed' using errcode='23514'; end if;
 if op.operation_type='purchase.record_emergency' and ((select count(*) from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation and p.origin='emergency_local')<>1 or (select count(*) from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)<>1 or (select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<>(select count(*) from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where r.shop_id=target_shop and r.operation_id=target_operation)) then raise exception 'emergency purchase pairing invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.convert' and ((select count(*) from public.inventory_conversions c where c.shop_id=target_shop and c.operation_id=target_operation)<>1 or (select count(*) from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id where c.shop_id=target_shop and c.operation_id=target_operation and l.role='input')<1 or (select count(*) from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id where c.shop_id=target_shop and c.operation_id=target_operation and l.role='output')<1) then raise exception 'conversion shape invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.convert' and exists(select 1 from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.conversion_line_id=l.id where c.shop_id=target_shop and c.operation_id=target_operation and (m.id is null or m.product_id<>l.product_id or m.operation_id<>c.operation_id or m.shop_session_id<>c.shop_session_id or m.actor_user_id<>c.actor_user_id or (l.role='input' and (m.movement_type<>'conversion_input' or m.quantity_delta<>-l.quantity)) or (l.role='output' and (m.movement_type<>'conversion_output' or m.quantity_delta<>l.quantity)))) then raise exception 'conversion movement invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.write_off' and ((select count(*) from public.stock_write_offs w where w.shop_id=target_shop and w.operation_id=target_operation)<>1 or (select count(*) from public.stock_write_off_lines l join public.stock_write_offs w on w.shop_id=l.shop_id and w.id=l.write_off_id where w.shop_id=target_shop and w.operation_id=target_operation)<1) then raise exception 'write-off shape invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.write_off' and exists(select 1 from public.stock_write_off_lines l join public.stock_write_offs w on w.shop_id=l.shop_id and w.id=l.write_off_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.write_off_line_id=l.id where w.shop_id=target_shop and w.operation_id=target_operation and (m.id is null or m.movement_type<>'write_off' or m.quantity_delta<>-l.quantity or m.product_id<>l.product_id or m.operation_id<>w.operation_id or m.shop_session_id<>w.shop_session_id or m.actor_user_id<>w.actor_user_id)) then raise exception 'write-off movement invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.opening_balance' and ((select count(*) from public.inventory_openings o where o.shop_id=target_shop and o.operation_id=target_operation)<>1 or (select count(*) from public.inventory_opening_lines l join public.inventory_openings o on o.shop_id=l.shop_id and o.id=l.opening_id where o.shop_id=target_shop and o.operation_id=target_operation)<1) then raise exception 'opening shape invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.opening_balance' and exists(select 1 from public.inventory_opening_lines l join public.inventory_openings o on o.shop_id=l.shop_id and o.id=l.opening_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.opening_line_id=l.id where o.shop_id=target_shop and o.operation_id=target_operation and ((l.quantity=0 and m.id is not null) or (l.quantity>0 and (m.id is null or m.movement_type<>'opening_balance' or m.quantity_delta<>l.quantity or m.product_id<>l.product_id or m.operation_id<>o.operation_id or m.shop_session_id<>o.shop_session_id or m.actor_user_id<>o.actor_user_id)))) then raise exception 'opening movement invariant failed' using errcode='23514'; end if;
 if exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation and
  ((m.sale_line_id is not null and not exists(select 1 from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id where l.shop_id=m.shop_id and l.id=m.sale_line_id and s.operation_id=m.operation_id and m.movement_type='sale' and m.quantity_delta=-l.quantity)) or
   (m.receipt_line_id is not null and not exists(select 1 from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where l.shop_id=m.shop_id and l.id=m.receipt_line_id and r.operation_id=m.operation_id and m.movement_type='receipt' and m.quantity_delta=l.quantity)) or
   (m.conversion_line_id is not null and not exists(select 1 from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id where l.shop_id=m.shop_id and l.id=m.conversion_line_id and c.operation_id=m.operation_id and ((l.role='input' and m.movement_type='conversion_input' and m.quantity_delta=-l.quantity) or (l.role='output' and m.movement_type='conversion_output' and m.quantity_delta=l.quantity)))) or
   (m.write_off_line_id is not null and not exists(select 1 from public.stock_write_off_lines l join public.stock_write_offs w on w.shop_id=l.shop_id and w.id=l.write_off_id where l.shop_id=m.shop_id and l.id=m.write_off_line_id and w.operation_id=m.operation_id and m.movement_type='write_off' and m.quantity_delta=-l.quantity)) or
   (m.opening_line_id is not null and not exists(select 1 from public.inventory_opening_lines l join public.inventory_openings o on o.shop_id=l.shop_id and o.id=l.opening_id where l.shop_id=m.shop_id and l.id=m.opening_line_id and o.operation_id=m.operation_id and m.movement_type='opening_balance' and m.quantity_delta=l.quantity)))) then raise exception 'orphan inventory movement' using errcode='23514'; end if;
-- Emergency line costs: every known line has exactly its recorded cost row; unknown lines have none.
 if op.operation_type='purchase.record_emergency' and op.state='accepted' and exists(
  select 1 from public.operation_payloads pl cross join lateral jsonb_array_elements(pl.payload->'lines') x(value)
   left join public.purchase_line_costs c on c.shop_id=pl.shop_id and c.purchase_line_id=(x.value->>'purchaseLineId')::uuid
  where pl.shop_id=target_shop and pl.operation_id=target_operation and
   ((x.value->'lineCostCents'='null'::jsonb and c.purchase_line_id is not null) or
    (x.value->'lineCostCents'<>'null'::jsonb and (c.purchase_line_id is null or c.line_cost_cents<>(x.value->>'lineCostCents')::bigint)))) then
  raise exception 'emergency line cost row invariant failed' using errcode='23514'; end if;
end; $function$;


create or replace function private.assert_cash_operation(target_shop uuid,target_operation uuid) returns void
language plpgsql security definer set search_path='' as $function$
declare op public.operations; payment_count bigint; cash_count bigint; expense_count bigint; deposit_count bigint; count_count bigint; movement_count bigint; total_payments numeric; sale_total bigint; credit_count bigint; credit_amount bigint; obligation_count bigint; obligation_amount bigint;
begin
 select * into op from public.operations o where o.shop_id=target_shop and o.operation_id=target_operation;
 if not found then return; end if;
 select count(*) into payment_count from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation;
 select count(*) into cash_count from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation and p.method='cash';
 select count(*) into expense_count from public.expenses e where e.shop_id=target_shop and e.operation_id=target_operation;
 select count(*) into deposit_count from public.bank_deposits d where d.shop_id=target_shop and d.operation_id=target_operation;
 select count(*) into count_count from public.cash_counts c where c.shop_id=target_shop and c.operation_id=target_operation;
 select count(*) into movement_count from public.cash_movements m where m.shop_id=target_shop and m.operation_id=target_operation;
 if expense_count>0 and op.operation_type<>'expense.record' and not (op.operation_type='purchase.record_emergency' and op.payload_version=2) then raise exception 'expense belongs to wrong operation type' using errcode='23514'; end if;
 if deposit_count>0 and op.operation_type<>'bank_deposit.record' then raise exception 'deposit belongs to wrong operation type' using errcode='23514'; end if;
 if count_count>0 and op.operation_type<>'cash.count' then raise exception 'cash count belongs to wrong operation type' using errcode='23514'; end if;
 if payment_count>0 and (op.operation_type<>'sale.create' or op.payload_version not in (2,3)) then raise exception 'sale payment requires accepted v2 sale operation' using errcode='23514'; end if;
 if op.state<>'accepted' and (payment_count+expense_count+deposit_count+count_count+movement_count)>0 then raise exception 'non-accepted operation owns cash facts' using errcode='23514'; end if;
 if op.operation_type='sale.create' and op.payload_version=2 and exists(select 1 from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation and p.method='credit') then raise exception 'v2 sale cannot have credit payment' using errcode='23514'; end if;
 if op.operation_type='expense.record' and op.state='accepted' then
  if expense_count<>1 then raise exception 'accepted expense.record must own one expense' using errcode='23514'; end if;
  if exists(select 1 from public.expenses e where e.shop_id=target_shop and e.operation_id=target_operation and ((e.payment_source='till_cash' and (select count(*) from public.cash_movements m where m.shop_id=e.shop_id and m.expense_id=e.id)<>1) or (e.payment_source='non_till' and exists(select 1 from public.cash_movements m where m.shop_id=e.shop_id and m.expense_id=e.id)))) then raise exception 'expense cash effect mismatch' using errcode='23514'; end if;
 elsif op.operation_type='bank_deposit.record' and op.state='accepted' then
  if deposit_count<>1 or movement_count<>1 then raise exception 'accepted bank deposit requires one source and movement' using errcode='23514'; end if;
 elsif op.operation_type='cash.count' and op.state='accepted' then
  if count_count<>1 or movement_count<>0 then raise exception 'accepted cash count is an anchor without movement' using errcode='23514'; end if;
 elsif op.operation_type='sale.create' and op.payload_version=2 and op.state='accepted' then
  if payment_count not between 1 and 2 then raise exception 'accepted v2 sale requires tender allocations' using errcode='23514'; end if;
  select s.total_cents into sale_total from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation;
  select coalesce(sum(p.amount_cents::numeric),0) into total_payments from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation;
  if sale_total is null or total_payments<>sale_total::numeric then raise exception 'sale tender total mismatch' using errcode='23514'; end if;
  if cash_count<>(select count(*) from public.cash_movements m join public.sale_payments p on p.shop_id=m.shop_id and p.id=m.sale_payment_id where p.shop_id=target_shop and p.operation_id=target_operation) then raise exception 'sale cash movement mismatch' using errcode='23514'; end if;
 elsif op.operation_type='sale.create' and op.payload_version=3 and op.state='accepted' then
  if payment_count not between 1 and 3 then raise exception 'accepted v3 sale requires tender allocations' using errcode='23514'; end if;
  select s.total_cents into sale_total from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation;
  select coalesce(sum(p.amount_cents::numeric),0) into total_payments from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation;
  if sale_total is null or total_payments<>sale_total::numeric then raise exception 'sale tender total mismatch' using errcode='23514'; end if;
  if cash_count<>(select count(*) from public.cash_movements m join public.sale_payments p on p.shop_id=m.shop_id and p.id=m.sale_payment_id where p.shop_id=target_shop and p.operation_id=target_operation) then raise exception 'sale cash movement mismatch' using errcode='23514'; end if;
  select count(*),coalesce(sum(p.amount_cents),0) into credit_count,credit_amount from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation and p.method='credit';
  select count(*),coalesce(max(o.original_cents),0) into obligation_count,obligation_amount from public.credit_obligations o where o.shop_id=target_shop and o.operation_id=target_operation and o.source='sale';
  if (credit_count=0 and obligation_count<>0) or (credit_count=1 and (obligation_count<>1 or credit_amount<>obligation_amount)) or (credit_count>1) then raise exception 'sale credit payment and obligation mismatch' using errcode='23514'; end if;
  if credit_count=1 and not exists(select 1 from public.sales s join public.credit_obligations o on o.shop_id=s.shop_id and o.sale_id=s.id and o.operation_id=s.operation_id and o.customer_id=s.credit_customer_id where s.shop_id=target_shop and s.operation_id=target_operation) then raise exception 'sale credit customer provenance mismatch' using errcode='23514'; end if;
 elsif op.operation_type='purchase.record_emergency' and op.payload_version=2 and op.state='accepted' then
  -- Emergency v2 owns exactly one purchase_payment expense for its own purchase, and exactly one matching
  -- till movement for till_cash (zero for non_till). Nothing else is admitted.
  if expense_count<>1 or deposit_count<>0 or count_count<>0 or payment_count<>0 then raise exception 'accepted emergency purchase requires one purchase payment expense' using errcode='23514'; end if;
  if not exists(select 1 from public.expenses e join public.purchases x on x.shop_id=e.shop_id and x.id=e.purchase_id
     where e.shop_id=target_shop and e.operation_id=target_operation and e.category_code='purchase_payment'
       and x.operation_id=target_operation and x.origin='emergency_local') then raise exception 'emergency payment must bind its own emergency purchase' using errcode='23514'; end if;
  if movement_count<>(select count(*) from public.expenses e where e.shop_id=target_shop and e.operation_id=target_operation and e.payment_source='till_cash') then raise exception 'emergency till cash movement mismatch' using errcode='23514'; end if;
  if exists(select 1 from public.cash_movements m where m.shop_id=target_shop and m.operation_id=target_operation and not exists(
     select 1 from public.expenses e where e.shop_id=m.shop_id and e.id=m.expense_id and e.operation_id=target_operation and e.payment_source='till_cash'
       and e.amount_cents=m.amount_cents and m.movement_type='cash_expense' and m.direction='out')) then raise exception 'emergency cash movement must match its till payment' using errcode='23514'; end if;
 elsif op.operation_type='sale.create' and op.state<>'accepted' then
  if exists(select 1 from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation) then raise exception 'non-accepted sale owns business facts' using errcode='23514'; end if;
 end if;
 if movement_count>0 and op.state<>'accepted' then raise exception 'cash movement requires accepted operation' using errcode='23514'; end if;
end $function$;


-- Controlled emergency reason set (frozen; no free text).
create function private.emergency_reason_valid(p_reason text)
returns boolean language sql immutable set search_path='' as $function$
 select coalesce(p_reason in ('urgent_restock','unexpected_shortage','supplier_unavailable','local_top_up'),false)
$function$;

-- Strict purchase.record_emergency v2 shape: exact keys, exact strings, positive thousandths and cents.
-- Unknown line cost is only JSON null; a zero or malformed cost is never silently encoded.
create function private.emergency_payload_v2_valid(p jsonb)
returns boolean language plpgsql immutable set search_path='' as $function$
declare item jsonb; n int;
begin
 if jsonb_typeof(p)<>'object' or (select count(*) from jsonb_object_keys(p))<>7 then return false; end if;
 if not(p?'purchaseId' and p?'receiptId' and p?'supplierName' and p?'reason' and p?'paymentSource' and p?'paymentAmountCents' and p?'lines') then return false; end if;
 if jsonb_typeof(p->'purchaseId')<>'string' or jsonb_typeof(p->'receiptId')<>'string' or jsonb_typeof(p->'supplierName')<>'string' then return false; end if;
 if not private.inventory_uuid(p->>'purchaseId') or not private.inventory_uuid(p->>'receiptId') then return false; end if;
 if jsonb_typeof(p->'reason')<>'string' or not private.emergency_reason_valid(p->>'reason') then return false; end if;
 if jsonb_typeof(p->'paymentSource')<>'string' or p->>'paymentSource' not in ('till_cash','non_till') then return false; end if;
 if jsonb_typeof(p->'paymentAmountCents')<>'string' or p->>'paymentAmountCents' !~ '^[1-9][0-9]{0,18}$' or (p->>'paymentAmountCents')::numeric>9223372036854775807 then return false; end if;
 if jsonb_typeof(p->'lines')<>'array' then return false; end if;
 n:=jsonb_array_length(p->'lines');
 if n not between 1 and 100 then return false; end if;
 if (select count(distinct value->>'purchaseLineId') from jsonb_array_elements(p->'lines'))<>n
    or (select count(distinct value->>'receiptLineId') from jsonb_array_elements(p->'lines'))<>n then return false; end if;
 for item in select value from jsonb_array_elements(p->'lines') loop
  if jsonb_typeof(item)<>'object' or (select count(*) from jsonb_object_keys(item))<>5
     or not(item?'purchaseLineId' and item?'receiptLineId' and item?'productId' and item?'quantityThousandths' and item?'lineCostCents') then return false; end if;
  if jsonb_typeof(item->'purchaseLineId')<>'string' or jsonb_typeof(item->'receiptLineId')<>'string' or jsonb_typeof(item->'productId')<>'string' then return false; end if;
  if not private.inventory_uuid(item->>'purchaseLineId') or not private.inventory_uuid(item->>'receiptLineId') or not private.inventory_uuid(item->>'productId') then return false; end if;
  if jsonb_typeof(item->'quantityThousandths')<>'string' or item->>'quantityThousandths' !~ '^[1-9][0-9]{0,13}$' then return false; end if;
  if item->'lineCostCents'<>'null'::jsonb and (jsonb_typeof(item->'lineCostCents')<>'string' or item->>'lineCostCents' !~ '^[1-9][0-9]{0,18}$' or (item->>'lineCostCents')::numeric>9223372036854775807) then return false; end if;
 end loop;
 return true;
exception when others then return false;
end; $function$;




-- Emergency purchase v2 (Sprint 11.4): one server transaction for the whole compound event.
-- Order: claim/identity (begin_operation + named policy) → structure → session lock → products FOR UPDATE
-- → initialization → exact units → payment/cost consistency → entity collision → till range → atomic writes.
-- Sprint 11.4 I29: an emergency identity that arrives under a revoked or replaced membership is refused and
-- recorded terminally in the same transaction, with zero business effects. Without this record the first
-- refusal would leave no durable identity, so a replacement membership could later submit the same
-- operation ID as a new emergency purchase. Already-recorded identities keep the kernel replay and conflict path.
create function private.emergency_membership_refusal(p_envelope jsonb, p_expected_type text) returns jsonb language plpgsql security definer set search_path='' as $function$
declare p jsonb; shop uuid; oid uuid; actor uuid; requested uuid; actor_role_value public.shop_role; inserted_count integer; min_v integer; max_v integer; pv integer;
begin
  p := private.parse_operation_envelope(p_envelope);
  shop := (p->>'shop_id')::uuid; oid := (p->>'operation_id')::uuid; actor := (select auth.uid());
  requested := nullif(p->>'actor_membership_id','')::uuid;
  if actor is null or (p->>'actor_id')::uuid is distinct from actor then return null; end if;
  if exists(select 1 from public.operations o where o.shop_id=shop and o.operation_id=oid) then return null; end if;
  -- Kernel validation first: the helper records a refusal only for the exact expected operation type and a
  -- payload version the canonical registry and versioned gate accept (the same predicate begin_operation uses).
  -- Anything else returns NULL and the canonical kernel handles it without recording the identity.
  if p->>'operation_type' is distinct from p_expected_type then return null; end if;
  select t.min_payload_version, t.max_payload_version into min_v, max_v from public.operation_types t where t.code = p->>'operation_type';
  if not found then return null; end if;
  pv := (p->>'payload_version')::integer;
  if pv < greatest(min_v, private.operation_minimum_gate(p->>'operation_type')) or pv > max_v then return null; end if;
  if requested is not null and exists(select 1 from public.shop_memberships m where m.id=requested and m.shop_id=shop and m.user_id=actor and m.revoked_at is null) then return null; end if;
  if requested is null and exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null) then return null; end if;
  select m.role into actor_role_value from public.shop_memberships m where m.shop_id=shop and m.user_id=actor
   order by (m.revoked_at is null) desc, m.revoked_at desc nulls first, m.created_at desc, m.id desc limit 1;
  if not found then return null; end if;
  -- Same two-step shape as the kernel: claim the identity, then finish it through the kernel finisher.
  perform set_config('avyl.operation_claim', shop::text||':'||oid::text, true);
  insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
      actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,client_app_version,state)
    values(shop,oid,p->>'operation_type',(p->>'payload_version')::integer,1,private.operation_semantic_hash(p),1,
      actor,actor_role_value,(p->>'device_id')::uuid,(p->>'local_sequence')::bigint,(p->>'session_id')::uuid,
      (p->>'client_created_at')::timestamptz,p->>'timezone',p->>'client_app_version','claimed')
    on conflict (shop_id,operation_id) do nothing;
  get diagnostics inserted_count = row_count;
  if inserted_count = 0 then
    perform set_config('avyl.operation_claim', '', true);
    return null;
  end if;
  -- The kernel claim stores the payload with the identity; the deferred commit guard requires it for every
  -- terminal operation, so a refusal recorded without it would fail at COMMIT instead of being stored.
  insert into public.operation_payloads(shop_id,operation_id,payload) values(shop,oid,p->'payload');
  perform set_config('avyl.operation_execute', shop::text||':'||oid::text, true);
  perform private.finish_operation(shop, oid, 'rejected', 'actor_membership_revoked', '{}'::jsonb);
  perform set_config('avyl.operation_execute', '', true);
  perform set_config('avyl.operation_claim', '', true);
  return private.operation_result_json(shop, oid, false);
end
$function$;
revoke all on function private.emergency_membership_refusal(jsonb,text) from public, anon, authenticated, service_role;

create function private.purchase_record_emergency_v2(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; refused jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; purchase_id uuid; v_receipt_id uuid; actor uuid; product public.products; s public.shop_sessions; cash_basis record; supplier_name text; raw_name text; status text; ids uuid[]; v_constraint_name text; payment_source text; payment_amount numeric; known_total numeric:=0; all_known boolean:=true; movement_net numeric; proposed_movement_net numeric; projected_cash numeric; expense_id uuid;
begin
 refused:=private.emergency_membership_refusal(p_envelope,'purchase.record_emergency'); if refused is not null then return refused; end if;
 started:=private.begin_operation(p_envelope,'purchase.record_emergency'); if started->>'kind'<>'execute' then return started; end if;
 oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid());
 select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload';
 if not private.emergency_payload_v2_valid(p) then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 raw_name:=p->>'supplierName';
 if length(btrim(raw_name)) not between 1 and 120 or raw_name~'[[:cntrl:]]' or raw_name~'[0-9]{13,}' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 supplier_name:=regexp_replace(btrim(raw_name),'[[:space:]]+',' ','g');
 purchase_id:=(p->>'purchaseId')::uuid; v_receipt_id:=(p->>'receiptId')::uuid;
 payment_source:=p->>'paymentSource'; payment_amount:=(p->>'paymentAmountCents')::numeric;
 -- Session lock first: FOR UPDATE serializes the till cash ledger for till_cash; FOR SHARE otherwise.
 if payment_source='till_cash' then
  select * into s from public.shop_sessions x where x.id=op.shop_session_id and x.shop_id=shop for update;
 else
  select * into s from public.shop_sessions x where x.id=op.shop_session_id and x.shop_id=shop for share;
 end if;
 status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value);
 perform private.inventory_lock_products(shop,ids,'update');
 -- Fresh statement after the product locks: an emergency purchase never initializes a product.
 if private.physical_products_uninitialized(shop,ids) then return private.inventory_result(shop,oid,'rejected','inventory_not_initialized'); end if;
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
  if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 -- Known line costs must reconcile exactly with the paid amount only when every line cost is known.
 for item in select value from jsonb_array_elements(p->'lines') loop
  if item->'lineCostCents'='null'::jsonb then all_known:=false; else known_total:=known_total+(item->>'lineCostCents')::numeric; end if;
 end loop;
 if all_known and known_total<>payment_amount then return private.inventory_result(shop,oid,'rejected','purchase_payment_amount_mismatch'); end if;
 if exists(select 1 from public.purchases x where x.shop_id=shop and x.id=purchase_id) or exists(select 1 from public.receipts r where r.shop_id=shop and r.id=v_receipt_id) then
  return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 if payment_source='till_cash' then
  select * into cash_basis from private.cash_session_basis(shop,op.shop_session_id);
  -- Separate statement after the session FOR UPDATE: the ledger read sees every prior committed cash fact.
  select coalesce(sum(m.delta_cents::numeric),0) into movement_net from public.cash_movements m where m.shop_id=shop and m.shop_session_id=op.shop_session_id;
  proposed_movement_net:=movement_net-payment_amount;
  projected_cash:=coalesce(cash_basis.basis_cents::numeric,0)+proposed_movement_net;
  if not private.cash_movement_net_in_bigint_range(movement_net,proposed_movement_net)
    or projected_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then
   return private.inventory_result(shop,oid,'rejected','amount_out_of_range');
  end if;
 end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 perform set_config('avyl.cash_write',shop::text||':'||oid::text,true);
 expense_id:=gen_random_uuid();
 begin
  insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_name,purchase_date)
   values(purchase_id,shop,oid,op.shop_session_id,actor,'emergency_local',supplier_name,(select ss.business_date from public.shop_sessions ss where ss.id=op.shop_session_id and ss.shop_id=shop));
  insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id) values(v_receipt_id,shop,purchase_id,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
   insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity)
    values((item->>'purchaseLineId')::uuid,shop,purchase_id,product.id,product.unit_code,product.name,(item->>'quantityThousandths')::numeric/1000);
   -- Known cost: exactly one immutable cost row. Unknown cost: no row at all, never a zero row.
   if item->'lineCostCents'<>'null'::jsonb then
    insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents) values(shop,(item->>'purchaseLineId')::uuid,(item->>'lineCostCents')::bigint);
   end if;
   insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity)
    values((item->>'receiptLineId')::uuid,shop,v_receipt_id,purchase_id,(item->>'purchaseLineId')::uuid,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000);
  end loop;
  insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id)
   select l.shop_id,l.product_id,l.unit_code,l.quantity,'receipt',l.id,oid,op.shop_session_id,actor from public.receipt_lines l where l.shop_id=shop and l.receipt_id=v_receipt_id;
  -- The one purchase-payment fact of this compound event (reuses the canonical expense model).
  insert into public.expenses(id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,description,amount_cents,payment_source,purchase_id)
   values(expense_id,shop,oid,op.shop_session_id,actor,'purchase_payment','Emergency purchase payment',payment_amount::bigint,payment_source,purchase_id);
  if payment_source='till_cash' then
   insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
    values(shop,oid,op.shop_session_id,actor,'cash_expense',payment_amount::bigint,'out',expense_id);
  end if;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME;
  if v_constraint_name in ('purchases_pkey','receipts_pkey','purchase_lines_pkey','purchase_line_costs_pkey','receipt_lines_pkey','inventory_movement_receipt_source_uidx','expenses_pkey') then
   return private.inventory_result(shop,oid,'rejected','entity_id_conflict');
  else raise; end if;
 end;
 return private.finish_operation(shop,oid,'accepted','emergency_purchase_recorded',jsonb_build_object('entity_refs',jsonb_build_array(
   jsonb_build_object('type','purchase','id',purchase_id),jsonb_build_object('type','receipt','id',v_receipt_id),jsonb_build_object('type','expense','id',expense_id))));
end; $function$;




create or replace function public.purchase_record_emergency(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
begin
 if (p_envelope->>'payloadVersion')='2' then return private.purchase_record_emergency_v2(p_envelope); end if;
 return private.purchase_record_emergency_v1(p_envelope);
end; $function$;

revoke all on function private.purchase_record_emergency_v1(jsonb),private.purchase_record_emergency_v2(jsonb),private.emergency_reason_valid(text),private.emergency_payload_v2_valid(jsonb) from public,anon,authenticated;

commit;
