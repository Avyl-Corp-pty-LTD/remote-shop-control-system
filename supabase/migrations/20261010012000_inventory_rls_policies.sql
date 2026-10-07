begin;

insert into public.operation_types(code,min_payload_version,max_payload_version) values
 ('purchase.record',1,1),('purchase.receive',1,1),('purchase.record_emergency',1,1),
 ('inventory.convert',1,1),('inventory.write_off',1,1),('inventory.opening_balance',1,1);

create policy inventory_members_read_purchases on public.purchases for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=purchases.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_members_read_purchase_lines on public.purchase_lines for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=purchase_lines.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_owner_read_costs on public.purchase_line_costs for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=purchase_line_costs.shop_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null));
create policy inventory_members_read_receipts on public.receipts for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=receipts.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_members_read_receipt_lines on public.receipt_lines for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=receipt_lines.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_members_read_movements on public.inventory_movements for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=inventory_movements.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_members_read_conversions on public.inventory_conversions for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=inventory_conversions.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_members_read_conversion_lines on public.conversion_lines for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=conversion_lines.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_members_read_writeoffs on public.stock_write_offs for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=stock_write_offs.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_members_read_writeoff_lines on public.stock_write_off_lines for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=stock_write_off_lines.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_members_read_openings on public.inventory_openings for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=inventory_openings.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_members_read_opening_lines on public.inventory_opening_lines for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=inventory_opening_lines.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null));
create policy inventory_owner_read_suppliers on public.suppliers for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=suppliers.shop_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null));

create or replace view public.shop_catalogue_current with (security_invoker=true) as
select p.id as product_id,p.shop_id,p.name,p.kind,u.code as unit_code,u.name as unit_name,
       u.max_decimals as unit_max_decimals,p.pricing_mode,p.is_active,
       price.id as price_id,price.price_cents::text as price_cents,price.effective_from as price_effective_from,p.updated_at
from public.products p join public.units u on u.code=p.unit_code
left join public.product_prices price on price.product_id=p.id and price.superseded_at is null
where p.pricing_mode<>'not_for_sale';

create view public.inventory_balance_view with (security_invoker=true) as
select p.id as product_id,p.shop_id,p.name,p.unit_code,u.max_decimals as unit_max_decimals,p.is_active,
       (p.pricing_mode<>'not_for_sale') as is_sellable,
       trunc(coalesce(sum(m.quantity_delta),0)*1000)::text as expected_quantity_thousandths,
       count(m.id)::bigint as movement_count,max(m.recorded_at) as last_movement_at,
       (count(m.id)>0) as is_initialized,(coalesce(sum(m.quantity_delta),0)<0) as is_negative
from public.products p join public.units u on u.code=p.unit_code
left join public.inventory_movements m on m.shop_id=p.shop_id and m.product_id=p.id
where p.kind='physical'
group by p.id,p.shop_id,p.name,p.unit_code,u.max_decimals,p.is_active,p.pricing_mode;

create view public.inventory_movement_view with (security_invoker=true) as
select m.id,m.shop_id,m.product_id,m.product_kind,m.unit_code,(m.quantity_delta*1000)::numeric(17,0)::text as quantity_delta_thousandths,
 m.movement_type,m.recorded_at,m.operation_id,m.shop_session_id,m.actor_user_id,m.sale_line_id,m.receipt_line_id,m.conversion_line_id,
 m.write_off_line_id,m.opening_line_id,w.reason_code
from public.inventory_movements m left join public.stock_write_off_lines w on w.shop_id=m.shop_id and w.id=m.write_off_line_id;

create view public.purchase_line_fulfilment_view with (security_invoker=true) as
select l.shop_id,l.purchase_id,l.id as purchase_line_id,l.product_id,l.product_name,l.unit_code,
 trunc(l.quantity*1000)::text as purchased_thousandths,
 trunc(coalesce(sum(r.quantity),0)*1000)::text as received_thousandths,
 trunc(greatest(l.quantity-coalesce(sum(r.quantity),0),0)*1000)::text as outstanding_thousandths,
 trunc(greatest(coalesce(sum(r.quantity),0)-l.quantity,0)*1000)::text as over_received_thousandths
from public.purchase_lines l left join public.receipt_lines r on r.shop_id=l.shop_id and r.purchase_line_id=l.id
group by l.shop_id,l.purchase_id,l.id,l.product_id,l.product_name,l.unit_code,l.quantity;

create view public.purchase_fulfilment_view with (security_invoker=true) as
select p.shop_id,p.id as purchase_id,
 case when bool_or(f.over_received_thousandths<>'0') then 'over_received'
      when bool_and(f.outstanding_thousandths='0') then 'received'
      when bool_or(f.received_thousandths<>'0') then 'partially_received'
      else 'in_transit' end as derived_state
from public.purchases p join public.purchase_line_fulfilment_view f on f.shop_id=p.shop_id and f.purchase_id=p.id
group by p.shop_id,p.id;

create view public.purchase_line_cost_view with (security_invoker=true) as
select p.shop_id,p.id as purchase_id,p.origin,p.supplier_id,p.supplier_name,p.purchase_date,p.recorded_at,
 l.id as purchase_line_id,l.product_id,l.product_name,l.unit_code,(l.quantity*1000)::numeric(17,0)::text as quantity_thousandths,
 c.line_cost_cents::text as line_cost_cents,
 (c.line_cost_cents::numeric*1000/l.quantity)::numeric(30,3)::text as derived_unit_cost_micros
from public.purchase_line_costs c
join public.purchase_lines l on l.shop_id=c.shop_id and l.id=c.purchase_line_id
join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id;

create view public.conversion_line_view with (security_invoker=true) as
select c.shop_id,c.id as conversion_id,c.operation_id,c.shop_session_id,c.actor_user_id,c.recorded_at,l.id as line_id,l.role,
 l.product_id,p.name as product_name,l.unit_code,(l.quantity*1000)::numeric(17,0)::text as quantity_thousandths,
 (l.declared_loss*1000)::numeric(17,0)::text as declared_loss_thousandths
from public.inventory_conversions c join public.conversion_lines l on l.shop_id=c.shop_id and l.conversion_id=c.id join public.products p on p.shop_id=l.shop_id and p.id=l.product_id;

create view public.inventory_item_view with (security_invoker=true) as
select p.id,p.shop_id,p.name,p.unit_code,u.max_decimals,p.is_active,(p.pricing_mode<>'not_for_sale') as is_sellable
from public.products p join public.units u on u.code=p.unit_code where p.kind='physical' and p.is_active;

grant select on public.suppliers,public.purchases,public.purchase_lines,public.receipts,public.receipt_lines,public.inventory_movements,public.inventory_conversions,public.conversion_lines,public.stock_write_offs,public.stock_write_off_lines,public.inventory_openings,public.inventory_opening_lines to authenticated;
grant select on public.purchase_line_costs to authenticated;
grant select on public.inventory_balance_view,public.inventory_movement_view,public.purchase_line_fulfilment_view,public.purchase_fulfilment_view,public.purchase_line_cost_view,public.conversion_line_view,public.inventory_item_view,public.shop_catalogue_current to authenticated;
grant select on public.suppliers,public.purchases,public.purchase_lines,public.purchase_line_costs,public.receipts,public.receipt_lines,public.inventory_movements,public.inventory_conversions,public.conversion_lines,public.stock_write_offs,public.stock_write_off_lines,public.inventory_openings,public.inventory_opening_lines,public.inventory_balance_view,public.inventory_movement_view,public.purchase_line_fulfilment_view,public.purchase_fulfilment_view,public.purchase_line_cost_view,public.conversion_line_view,public.inventory_item_view to service_role;
revoke insert,update,delete,truncate on public.suppliers,public.purchases,public.purchase_lines,public.purchase_line_costs,public.receipts,public.receipt_lines,public.inventory_movements,public.inventory_conversions,public.conversion_lines,public.stock_write_offs,public.stock_write_off_lines,public.inventory_openings,public.inventory_opening_lines from anon,authenticated,service_role;
revoke all on public.inventory_balance_view,public.inventory_movement_view,public.purchase_line_fulfilment_view,public.purchase_fulfilment_view,public.purchase_line_cost_view,public.conversion_line_view,public.inventory_item_view from public,anon;
revoke all on function public.purchase_record(jsonb),public.purchase_receive(jsonb),public.purchase_record_emergency(jsonb),public.inventory_convert(jsonb),public.inventory_write_off(jsonb),public.inventory_opening_balance(jsonb),public.create_supplier(uuid,uuid,text),public.rename_supplier(uuid,text),public.set_supplier_active(uuid,boolean) from public,anon;
grant execute on function public.purchase_record(jsonb),public.purchase_receive(jsonb),public.purchase_record_emergency(jsonb),public.inventory_convert(jsonb),public.inventory_write_off(jsonb),public.inventory_opening_balance(jsonb),public.create_supplier(uuid,uuid,text),public.rename_supplier(uuid,text),public.set_supplier_active(uuid,boolean) to authenticated;
revoke all on function private.inventory_result(uuid,uuid,text,text,text,uuid),private.inventory_payload_valid(jsonb,text),private.inventory_lock_products(uuid,uuid[],text),private.inventory_session_status(uuid,uuid,text) from public,anon,authenticated;

commit;
