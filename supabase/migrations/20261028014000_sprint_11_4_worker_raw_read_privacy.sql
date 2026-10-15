begin;

-- Sprint 11.4 Migration D: Worker raw procurement and inventory read privacy.
-- Raw source facts are readable by the Owner only through RLS. Worker stock, receiving, emergency-form and
-- Sale-settlement data is served by the narrow readers and the definer snapshot (v1 and v2), which are unchanged.
-- Owner detail views (security_invoker) keep working through the Owner policies below. Service paths are unchanged.

drop policy inventory_members_read_purchases on public.purchases;
create policy inventory_owner_read_purchases on public.purchases for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=purchases.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_purchase_lines on public.purchase_lines;
create policy inventory_owner_read_purchase_lines on public.purchase_lines for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=purchase_lines.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_receipts on public.receipts;
create policy inventory_owner_read_receipts on public.receipts for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=receipts.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_receipt_lines on public.receipt_lines;
create policy inventory_owner_read_receipt_lines on public.receipt_lines for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=receipt_lines.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_movements on public.inventory_movements;
create policy inventory_owner_read_movements on public.inventory_movements for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=inventory_movements.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_openings on public.inventory_openings;
create policy inventory_owner_read_openings on public.inventory_openings for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=inventory_openings.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_opening_lines on public.inventory_opening_lines;
create policy inventory_owner_read_opening_lines on public.inventory_opening_lines for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=inventory_opening_lines.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_conversions on public.inventory_conversions;
create policy inventory_owner_read_conversions on public.inventory_conversions for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=inventory_conversions.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_conversion_lines on public.conversion_lines;
create policy inventory_owner_read_conversion_lines on public.conversion_lines for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=conversion_lines.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_writeoffs on public.stock_write_offs;
create policy inventory_owner_read_writeoffs on public.stock_write_offs for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=stock_write_offs.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

drop policy inventory_members_read_writeoff_lines on public.stock_write_off_lines;
create policy inventory_owner_read_writeoff_lines on public.stock_write_off_lines for select to authenticated using (
 exists(select 1 from public.shop_memberships m where m.shop_id=stock_write_off_lines.shop_id and m.user_id=(select auth.uid()) and m.role='owner'::public.shop_role and m.revoked_at is null));

-- inventory_balance_view LEFT JOINs movements: with the movement policy narrowed, a Worker would otherwise see every
-- product as expected 0 and uninitialized. The view stays security_invoker and states the Owner predicate explicitly,
-- so a Worker receives no rows; Worker stock is served by list_stock_products (narrow, safe fields).
create or replace view public.inventory_balance_view with (security_invoker=true) as
 SELECT p.id AS product_id,
    p.shop_id,
    p.name,
    p.unit_code,
    u.max_decimals AS unit_max_decimals,
    p.is_active,
    p.pricing_mode <> 'not_for_sale'::public.pricing_mode AS is_sellable,
    trunc(COALESCE(sum(m.quantity_delta), 0::numeric) * 1000::numeric)::text AS expected_quantity_thousandths,
    count(m.id) AS movement_count,
    max(m.recorded_at) AS last_movement_at,
    count(m.id) > 0 AS is_initialized,
    COALESCE(sum(m.quantity_delta), 0::numeric) < 0::numeric AS is_negative
   FROM public.products p
     JOIN public.units u ON u.code = p.unit_code
     LEFT JOIN public.inventory_movements m ON m.shop_id = p.shop_id AND m.product_id = p.id
  WHERE p.kind = 'physical'::public.product_kind
    AND exists(select 1 from public.shop_memberships om where om.shop_id=p.shop_id and om.user_id=(select auth.uid())
               and om.role='owner'::public.shop_role and om.revoked_at is null)
  GROUP BY p.id, p.shop_id, p.name, p.unit_code, u.max_decimals, p.is_active, p.pricing_mode;

commit;
