begin;

-- This grants an active same-shop Owner permission to classify a stranded
-- revoked actor head locally. It creates no operation, result, or business fact.
create function public.authorize_revoked_local_recovery(
  p_shop_id uuid,
  p_device_id uuid,
  p_revoked_actor_user_id uuid,
  p_actor_membership_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  caller uuid := (select auth.uid());
  target public.shop_memberships;
  enrolled_at timestamptz;
  candidate_count bigint;
  candidate_membership_id uuid;
begin
  if caller is null or p_shop_id is null or p_device_id is null
     or p_revoked_actor_user_id is null
     or caller = p_revoked_actor_user_id then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.shop_memberships owner_membership
    where owner_membership.shop_id = p_shop_id
      and owner_membership.user_id = caller
      and owner_membership.role = 'owner'::public.shop_role
      and owner_membership.revoked_at is null
  ) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.shop_memberships current_membership
    where current_membership.shop_id = p_shop_id
      and current_membership.user_id = p_revoked_actor_user_id
      and current_membership.revoked_at is null
  ) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  if p_actor_membership_id is not null then
    select membership.* into target
    from public.shop_memberships membership
    where membership.id = p_actor_membership_id
      and membership.shop_id = p_shop_id
      and membership.user_id = p_revoked_actor_user_id
      and membership.revoked_at is not null
    for share;
    if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
    select count(*) into candidate_count
    from public.device_actors enrollment
    where enrollment.shop_id = p_shop_id
      and enrollment.actor_user_id = p_revoked_actor_user_id
      and enrollment.membership_id = target.id;
    if candidate_count > 0 then
      select enrollment.first_seen_at into enrolled_at
      from public.device_actors enrollment
      where enrollment.shop_id = p_shop_id
        and enrollment.device_id = p_device_id
        and enrollment.actor_user_id = p_revoked_actor_user_id
        and enrollment.membership_id = target.id;
      if not found or enrolled_at > target.revoked_at then
        raise exception 'not_authorized' using errcode = '42501';
      end if;
    end if;
  else
    -- Legacy envelopes have no membership provenance. They may be authorized only
    -- when server enrollment uniquely proves the historical membership/device pair.
    select count(*), (array_agg(candidate.id order by candidate.revoked_at desc, candidate.id desc))[1]
      into candidate_count, candidate_membership_id
    from public.shop_memberships candidate
    where candidate.shop_id = p_shop_id
      and candidate.user_id = p_revoked_actor_user_id
      and candidate.revoked_at is not null
      and exists (
        select 1 from public.device_actors matching_enrollment
        where matching_enrollment.shop_id = candidate.shop_id
          and matching_enrollment.device_id = p_device_id
          and matching_enrollment.actor_user_id = candidate.user_id
          and matching_enrollment.membership_id = candidate.id
          and matching_enrollment.first_seen_at <= candidate.revoked_at
      );
    if candidate_count <> 1 then
      raise exception 'not_authorized' using errcode = '42501';
    end if;
    select membership.* into target
    from public.shop_memberships membership
    where membership.id = candidate_membership_id
    for share;
  end if;

  select enrollment.first_seen_at into enrolled_at
  from public.device_actors enrollment
  where enrollment.shop_id = p_shop_id
    and enrollment.device_id = p_device_id
    and enrollment.actor_user_id = p_revoked_actor_user_id
    and enrollment.membership_id = target.id;
  if found and enrolled_at > target.revoked_at then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'authorized', true,
    'shopId', p_shop_id,
    'deviceId', p_device_id,
    'actorId', p_revoked_actor_user_id,
    'membershipId', target.id
  );
end;
$function$;

revoke all on function public.authorize_revoked_local_recovery(uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.authorize_revoked_local_recovery(uuid, uuid, uuid, uuid)
  to authenticated;

commit;
