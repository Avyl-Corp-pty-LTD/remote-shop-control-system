begin;

-- An opening line is the initialization record. A valid zero opening creates no movement,
-- so movement_count cannot distinguish an unopened product from an explicitly opened-at-zero one.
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
    exists(
      select 1
      from public.inventory_opening_lines l
      where l.shop_id = p.shop_id and l.product_id = p.id
    ) AS is_initialized,
    COALESCE(sum(m.quantity_delta), 0::numeric) < 0::numeric AS is_negative
   FROM public.products p
     JOIN public.units u ON u.code = p.unit_code
     LEFT JOIN public.inventory_movements m ON m.shop_id = p.shop_id AND m.product_id = p.id
  WHERE p.kind = 'physical'::public.product_kind
    AND exists(select 1 from public.shop_memberships om where om.shop_id=p.shop_id and om.user_id=(select auth.uid())
               and om.role='owner'::public.shop_role and om.revoked_at is null)
  GROUP BY p.id, p.shop_id, p.name, p.unit_code, u.max_decimals, p.is_active, p.pricing_mode;

-- This Owner RPC locks the active membership through private.require_catalogue_owner(...)
-- to keep revocation and reads serialized. PostgREST executes STABLE functions in a read-only
-- transaction, where SELECT FOR SHARE is rejected (SQLSTATE 25006). VOLATILE permits the
-- authorization lock; this function still performs no writes and retains its Owner-only grant.
alter function public.list_excess_delivery_attention(uuid, integer, jsonb) volatile;

commit;
