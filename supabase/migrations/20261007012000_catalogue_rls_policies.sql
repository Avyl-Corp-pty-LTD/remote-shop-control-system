begin;

create policy units_read_authenticated on public.units for select to authenticated using (true);
create policy products_owner_read on public.products for select to authenticated
  using (exists(select 1 from public.shop_memberships m where m.shop_id=products.shop_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null));
create policy products_worker_active_read on public.products for select to authenticated
  using (is_active and exists(select 1 from public.shop_memberships m where m.shop_id=products.shop_id and m.user_id=(select auth.uid()) and m.role='worker' and m.revoked_at is null));
create policy prices_owner_history_read on public.product_prices for select to authenticated
  using (exists(select 1 from public.shop_memberships m where m.shop_id=product_prices.shop_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null));
create policy prices_worker_current_read on public.product_prices for select to authenticated
  using (superseded_at is null and exists(
    select 1 from public.products p join public.shop_memberships m on m.shop_id=p.shop_id
    where p.id=product_prices.product_id and p.is_active and m.user_id=(select auth.uid()) and m.role='worker' and m.revoked_at is null
  ));

create view public.shop_catalogue_current with (security_invoker=true) as
select p.id as product_id,p.shop_id,p.name,p.kind,u.code as unit_code,u.name as unit_name,
       u.max_decimals as unit_max_decimals,p.pricing_mode,p.is_active,
       price.id as price_id,price.price_cents::text as price_cents,price.effective_from as price_effective_from,p.updated_at
from public.products p
join public.units u on u.code=p.unit_code
left join public.product_prices price on price.product_id=p.id and price.superseded_at is null;

create view public.shop_product_price_history with (security_invoker=true) as
select pp.id,pp.product_id,pp.shop_id,pp.price_cents::text as price_cents,
       pp.effective_from,pp.superseded_at,pp.created_by,pp.created_at
from public.product_prices pp;

grant select on public.products,public.product_prices,public.units,public.shop_catalogue_current to authenticated;
grant select on public.shop_product_price_history to authenticated;
revoke all on public.shop_catalogue_current,public.shop_product_price_history from public,anon;

commit;
