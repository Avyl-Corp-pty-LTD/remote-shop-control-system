begin;

create schema private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create function private.is_active_shop_member(target_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.shop_memberships as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = (select auth.uid())
      and membership.revoked_at is null
  );
$function$;

create function private.is_active_shop_owner(target_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.shop_memberships as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = (select auth.uid())
      and membership.role = 'owner'::public.shop_role
      and membership.revoked_at is null
  );
$function$;

revoke all on function private.is_active_shop_member(uuid) from public, anon, authenticated;
revoke all on function private.is_active_shop_owner(uuid) from public, anon, authenticated;
grant execute on function private.is_active_shop_member(uuid) to authenticated;
grant execute on function private.is_active_shop_owner(uuid) to authenticated;

commit;
