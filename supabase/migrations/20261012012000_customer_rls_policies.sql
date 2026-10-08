begin;

create policy customers_member_read on public.customers for select to authenticated
 using ((select private.is_active_shop_member(shop_id)));
create policy customer_profiles_member_read on public.customer_profile_versions for select to authenticated
 using ((select private.is_active_shop_member(shop_id)));

-- The API exposes safe projections only; private identity and audit tables stay
-- inaccessible to all API roles, including service_role.
drop view public.customer_directory;
create view public.customer_directory as
 select c.shop_id,c.id as customer_id,p.name,p.surname,p.phone_e164,
        true as identity_verified,i.verified_at
 from public.customers c
 join lateral(select p0.* from public.customer_profile_versions p0 where p0.shop_id=c.shop_id and p0.customer_id=c.id order by p0.version_no desc limit 1)p on true
 join lateral(select i0.verified_at from private.customer_identity_versions i0 where i0.shop_id=c.shop_id and i0.customer_id=c.id order by i0.version_no desc limit 1)i on true
 where exists(select 1 from public.shop_memberships m where m.shop_id=c.shop_id and m.user_id=auth.uid() and m.revoked_at is null);
drop view public.customer_identity_reveal_audit_view;
create view public.customer_identity_reveal_audit_view as
 select a.shop_id,a.customer_id,a.actor_user_id,a.actor_role,a.revealed_at,a.reveal_context,a.outcome
 from private.customer_identity_reveal_audit a
 where exists(select 1 from public.shop_memberships m where m.shop_id=a.shop_id and m.user_id=auth.uid() and m.role='owner' and m.revoked_at is null);

alter table public.customers force row level security;
alter table public.customer_profile_versions force row level security;

revoke all on public.customers,public.customer_profile_versions from public,anon,authenticated,service_role;
revoke all on public.customer_directory,public.customer_identity_reveal_audit_view from public,anon,authenticated,service_role;
grant select on public.customer_directory,public.customer_identity_reveal_audit_view to authenticated;
revoke all on private.customer_identity_versions,private.customer_identity_reservations,private.customer_identity_reveal_audit from public,anon,authenticated,service_role;

commit;
