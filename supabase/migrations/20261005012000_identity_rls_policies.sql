begin;

create policy shops_select_active_members
  on public.shops for select to authenticated
  using ((select private.is_active_shop_member(id)));

create policy memberships_select_self_or_active_owner
  on public.shop_memberships for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select private.is_active_shop_owner(shop_id))
  );

commit;
