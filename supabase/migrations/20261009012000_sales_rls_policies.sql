begin;

create policy sales_select_active_owner_or_self on public.sales for select to authenticated
using (
  exists (
    select 1 from public.shop_memberships m
    where m.shop_id=sales.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null
      and (m.role='owner'::public.shop_role or sales.actor_user_id=(select auth.uid()))
  )
);
create policy sale_lines_select_active_owner_or_self on public.sale_lines for select to authenticated
using (
  exists (
    select 1 from public.sales s
    join public.shop_memberships m on m.shop_id=s.shop_id
    where s.shop_id=sale_lines.shop_id and s.id=sale_lines.sale_id
      and m.user_id=(select auth.uid()) and m.revoked_at is null
      and (m.role='owner'::public.shop_role or s.actor_user_id=(select auth.uid()))
  )
);

create view public.sale_read_view with (security_invoker=true) as
select s.id as sale_id, s.shop_id, s.operation_id, s.shop_session_id, s.actor_user_id,
       s.total_cents::text as total_cents, s.recorded_at
from public.sales s;

create view public.sale_line_read_view with (security_invoker=true) as
select l.id as line_id, l.shop_id, l.sale_id, l.line_number, l.product_id, l.product_name,
       l.product_kind, l.unit_code, l.pricing_mode,
       (l.quantity * 1000)::numeric(17,0)::text as quantity_thousandths,
       l.unit_price_cents::text as unit_price_cents,
       l.line_total_cents::text as line_total_cents, l.product_price_id
from public.sale_lines l;

revoke all on table public.sales, public.sale_lines from public, anon, authenticated;
grant select on table public.sales, public.sale_lines to authenticated;
revoke all on table public.sale_read_view, public.sale_line_read_view from public, anon;
grant select on table public.sale_read_view, public.sale_line_read_view to authenticated;
grant select on table public.sale_read_view, public.sale_line_read_view to service_role;
revoke insert, update, delete, truncate, references, trigger on table public.sales, public.sale_lines from authenticated, anon, service_role;
grant select on table public.sales, public.sale_lines to service_role;

commit;
