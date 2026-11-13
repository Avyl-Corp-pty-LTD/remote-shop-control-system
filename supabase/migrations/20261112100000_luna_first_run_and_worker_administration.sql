begin;

-- A deployment can be claimed once by an out-of-band authorized first Owner.
-- The authorization secret itself remains in the Edge Function secret store.
create table private.luna_first_owner_bootstrap (
  singleton boolean primary key default true check (singleton),
  status text not null check (status in ('uninitialized', 'invited', 'completed', 'disabled')),
  owner_email text,
  owner_user_id uuid references auth.users(id) on delete restrict,
  invitation_expires_at timestamptz,
  shop_id uuid references public.shops(id) on delete restrict,
  owner_membership_id uuid references public.shop_memberships(id) on delete restrict,
  completion_request_id uuid,
  shop_name text,
  updated_at timestamptz not null default clock_timestamp(),
  check (
    (status = 'uninitialized' and owner_email is null and owner_user_id is null and shop_id is null)
    or (status = 'invited' and owner_email is not null and shop_id is null)
    or (status = 'completed' and owner_user_id is not null and shop_id is not null and owner_membership_id is not null and completion_request_id is not null and shop_name is not null)
    or (status = 'disabled' and shop_id is null)
  )
);

insert into private.luna_first_owner_bootstrap(singleton, status)
select true, case when exists(select 1 from public.shops) then 'disabled' else 'uninitialized' end;

create table private.luna_shop_access_events (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid references public.shops(id) on delete restrict,
  actor_user_id uuid references auth.users(id) on delete restrict,
  subject_user_id uuid references auth.users(id) on delete restrict,
  event_code text not null check (event_code in (
    'bootstrap_authorization_rejected', 'bootstrap_invitation_started', 'bootstrap_invitation_failed',
  'bootstrap_shop_created', 'worker_invitation_created', 'worker_invitation_delivery',
    'worker_invitation_cancelled', 'worker_invitation_accepted', 'worker_membership_revoked'
  )),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  recorded_at timestamptz not null default clock_timestamp()
);

create function private.reject_luna_access_event_mutation()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  raise exception 'shop access audit events are immutable' using errcode = '23514';
end;
$function$;
create trigger luna_shop_access_events_immutable
  before update or delete on private.luna_shop_access_events
  for each row execute function private.reject_luna_access_event_mutation();
revoke all on private.luna_first_owner_bootstrap, private.luna_shop_access_events from public, anon, authenticated, service_role;
revoke all on function private.reject_luna_access_event_mutation() from public, anon, authenticated, service_role;

create table private.luna_worker_invitations (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  email text not null check (email = lower(btrim(email)) and length(email) between 3 and 254),
  invited_user_id uuid references auth.users(id) on delete restrict,
  invited_by uuid not null references auth.users(id) on delete restrict,
  status text not null check (status in ('pending', 'accepted', 'cancelled', 'expired')),
  delivery_status text not null check (delivery_status in ('not_sent', 'sent', 'failed', 'existing_account')),
  membership_id uuid references public.shop_memberships(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  cancelled_at timestamptz,
  check (expires_at > created_at),
  check ((status = 'accepted') = (accepted_at is not null)),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  check ((status = 'accepted') = (membership_id is not null))
);
create unique index luna_worker_invitation_one_pending_email
  on private.luna_worker_invitations(shop_id, email) where status = 'pending';
create index luna_worker_invitation_user_pending
  on private.luna_worker_invitations(invited_user_id, expires_at) where status = 'pending';
revoke all on private.luna_worker_invitations from public, anon, authenticated, service_role;

create function public.luna_first_owner_status_v1()
returns jsonb language sql stable security definer set search_path = '' as $function$
  select jsonb_build_object(
    'status', b.status,
    'invitationPending', b.status = 'invited' and b.invitation_expires_at > now(),
    'invitationExpired', b.status = 'invited' and b.invitation_expires_at <= now()
  )
  from private.luna_first_owner_bootstrap b where b.singleton
$function$;

create function public.luna_record_first_owner_attempt_v1(p_event_code text)
returns void language plpgsql security definer set search_path = '' as $function$
begin
  if auth.role() <> 'service_role' or p_event_code not in ('bootstrap_authorization_rejected','bootstrap_invitation_started','bootstrap_invitation_failed') then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  insert into private.luna_shop_access_events(event_code)
  values (p_event_code);
end;
$function$;

create function public.luna_begin_first_owner_invitation_v1(p_email text, p_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare b private.luna_first_owner_bootstrap; normalized_email text;
begin
  if auth.role() <> 'service_role' then raise exception 'not_authorized' using errcode = '42501'; end if;
  normalized_email := lower(btrim(p_email));
  if normalized_email is null or length(normalized_email) not between 3 and 254
     or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or p_expires_at <= clock_timestamp() or p_expires_at > clock_timestamp() + interval '48 hours' then
    raise exception 'invalid_bootstrap_request' using errcode = '22023';
  end if;
  select * into b from private.luna_first_owner_bootstrap where singleton for update;
  if b.status = 'disabled' or (b.status = 'completed') then raise exception 'bootstrap_closed' using errcode = '55000'; end if;
  if b.status = 'invited' and b.owner_email <> normalized_email then raise exception 'bootstrap_identity_locked' using errcode = '42501'; end if;
  if b.status = 'uninitialized' then
    update private.luna_first_owner_bootstrap
      set status = 'invited', owner_email = normalized_email, invitation_expires_at = p_expires_at, updated_at = clock_timestamp()
      where singleton;
  elsif b.invitation_expires_at <= clock_timestamp() then
    update private.luna_first_owner_bootstrap
      set invitation_expires_at = p_expires_at, updated_at = clock_timestamp()
      where singleton;
  end if;
  insert into private.luna_shop_access_events(event_code)
  values ('bootstrap_invitation_started');
  return public.luna_first_owner_status_v1();
end;
$function$;

create function public.luna_bind_first_owner_auth_user_v1(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare b private.luna_first_owner_bootstrap; user_email text;
begin
  if auth.role() <> 'service_role' then raise exception 'not_authorized' using errcode = '42501'; end if;
  select * into b from private.luna_first_owner_bootstrap where singleton for update;
  select lower(u.email) into user_email from auth.users u where u.id = p_user_id;
  if b.status <> 'invited' or user_email is distinct from b.owner_email then raise exception 'bootstrap_identity_mismatch' using errcode = '42501'; end if;
  if b.owner_user_id is not null and b.owner_user_id <> p_user_id then raise exception 'bootstrap_identity_locked' using errcode = '42501'; end if;
  update private.luna_first_owner_bootstrap set owner_user_id = p_user_id, updated_at = clock_timestamp() where singleton;
end;
$function$;

create function public.luna_create_first_owner_shop_v1(p_shop_name text, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare b private.luna_first_owner_bootstrap; actor uuid := auth.uid(); actor_email text; normalized_name text; created_shop_id uuid; created_membership_id uuid;
begin
  if actor is null or auth.role() <> 'authenticated' or p_request_id is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  normalized_name := regexp_replace(btrim(coalesce(p_shop_name, '')), '[[:space:]]+', ' ', 'g');
  if length(normalized_name) not between 1 and 120 then raise exception 'invalid_shop_name' using errcode = '22023'; end if;
  select * into b from private.luna_first_owner_bootstrap where singleton for update;
  if b.status = 'completed' then
    if b.owner_user_id = actor and b.completion_request_id = p_request_id and b.shop_name = normalized_name then
      return jsonb_build_object('ok', true, 'shopId', b.shop_id, 'membershipId', b.owner_membership_id, 'shopName', b.shop_name, 'replayed', true);
    end if;
    raise exception 'bootstrap_closed' using errcode = '55000';
  end if;
  if b.status <> 'invited' or b.invitation_expires_at <= clock_timestamp() then raise exception 'bootstrap_unavailable' using errcode = '42501'; end if;
  select lower(u.email) into actor_email from auth.users u where u.id = actor and u.email_confirmed_at is not null;
  if actor_email is null or actor_email <> b.owner_email or (b.owner_user_id is not null and b.owner_user_id <> actor) then
    raise exception 'bootstrap_identity_mismatch' using errcode = '42501';
  end if;
  if exists(select 1 from public.shops) then
    update private.luna_first_owner_bootstrap set status = 'disabled', updated_at = clock_timestamp() where singleton;
    insert into private.luna_shop_access_events(event_code, details)
    values ('bootstrap_authorization_rejected', jsonb_build_object('reason', 'shop_already_exists'));
    return jsonb_build_object('ok', false, 'reason', 'bootstrap_closed');
  end if;
  created_shop_id := gen_random_uuid();
  created_membership_id := gen_random_uuid();
  insert into public.shops(id, name) values (created_shop_id, normalized_name);
  insert into public.shop_memberships(id, shop_id, user_id, role) values (created_membership_id, created_shop_id, actor, 'owner');
  update private.luna_first_owner_bootstrap
  set status = 'completed', owner_user_id = actor, shop_id = created_shop_id,
      owner_membership_id = created_membership_id, completion_request_id = p_request_id,
      shop_name = normalized_name, updated_at = clock_timestamp()
  where singleton;
  insert into private.luna_shop_access_events(shop_id, actor_user_id, subject_user_id, event_code)
  values (created_shop_id, actor, actor, 'bootstrap_shop_created');
  return jsonb_build_object('ok', true, 'shopId', created_shop_id, 'membershipId', created_membership_id, 'shopName', normalized_name, 'replayed', false);
end;
$function$;

create function public.luna_owner_create_worker_invitation_v1(p_shop_id uuid, p_email text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid := auth.uid(); normalized_email text; existing private.luna_worker_invitations; target_user uuid; invitation_id uuid;
begin
  normalized_email := lower(btrim(p_email));
  if actor is null or auth.role() <> 'authenticated' or p_shop_id is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  if normalized_email is null or length(normalized_email) not between 3 and 254
     or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'invalid_email' using errcode = '22023'; end if;
  perform 1 from public.shops s where s.id = p_shop_id for update;
  if not found or not exists(select 1 from public.shop_memberships m where m.shop_id = p_shop_id and m.user_id = actor and m.role = 'owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select u.id into target_user from auth.users u where lower(u.email) = normalized_email limit 1;
  if target_user = actor then raise exception 'cannot_invite_self' using errcode = '22023'; end if;
  if target_user is not null and exists(select 1 from public.shop_memberships m where m.user_id = target_user and m.revoked_at is null) then
    raise exception 'user_has_active_shop_membership' using errcode = '23505';
  end if;
  update private.luna_worker_invitations i set status = 'expired'
  where i.shop_id = p_shop_id and i.email = normalized_email and i.status = 'pending' and i.expires_at <= clock_timestamp();
  select * into existing from private.luna_worker_invitations i
    where i.shop_id = p_shop_id and i.email = normalized_email and i.status = 'pending' for update;
  if found then
    return jsonb_build_object('ok', true, 'invitationId', existing.id, 'status', existing.status,
      'deliveryStatus', existing.delivery_status, 'expiresAt', existing.expires_at, 'replayed', true);
  end if;
  invitation_id := gen_random_uuid();
  insert into private.luna_worker_invitations(id, shop_id, email, invited_user_id, invited_by, status, delivery_status, expires_at)
  values (invitation_id, p_shop_id, normalized_email, target_user, actor, 'pending', case when target_user is null then 'not_sent' else 'existing_account' end, clock_timestamp() + interval '7 days');
  insert into private.luna_shop_access_events(shop_id, actor_user_id, subject_user_id, event_code, details)
  values (p_shop_id, actor, target_user, 'worker_invitation_created', jsonb_build_object('invitationId', invitation_id));
  return jsonb_build_object('ok', true, 'invitationId', invitation_id, 'status', 'pending',
    'deliveryStatus', case when target_user is null then 'not_sent' else 'existing_account' end,
    'expiresAt', clock_timestamp() + interval '7 days', 'replayed', false);
end;
$function$;

create function public.luna_owner_worker_directory_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare result jsonb;
begin
  if auth.uid() is null or not exists(select 1 from public.shop_memberships m where m.shop_id = p_shop_id and m.user_id = auth.uid() and m.role = 'owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'asOf', now(), 'shopId', p_shop_id,
    'workers', coalesce((select jsonb_agg(jsonb_build_object(
      'membershipId', m.id, 'workerUserId', m.user_id, 'email', u.email,
      'displayName', coalesce(nullif(left(btrim(u.raw_user_meta_data->>'display_name'), 80), ''), split_part(u.email, '@', 1), 'Worker'),
      'createdAt', m.created_at, 'revokedAt', m.revoked_at,
      'status', case when m.revoked_at is null then 'active' else 'revoked' end
    ) order by (m.revoked_at is not null), m.created_at, m.id)
      from public.shop_memberships m join auth.users u on u.id = m.user_id
      where m.shop_id = p_shop_id and m.role = 'worker'), '[]'::jsonb),
    'invitations', coalesce((select jsonb_agg(jsonb_build_object(
      'invitationId', i.id, 'email', i.email,
      'status', case when i.status = 'pending' and i.expires_at <= now() then 'expired' else i.status end,
      'deliveryStatus', i.delivery_status, 'createdAt', i.created_at, 'expiresAt', i.expires_at
    ) order by i.created_at desc, i.id)
      from private.luna_worker_invitations i where i.shop_id = p_shop_id), '[]'::jsonb)
  ) into result;
  return result;
end;
$function$;

create function public.luna_owner_cancel_worker_invitation_v1(p_invitation_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid := auth.uid(); invitation private.luna_worker_invitations;
begin
  if actor is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  select * into invitation from private.luna_worker_invitations i where i.id = p_invitation_id for update;
  if not found or not exists(select 1 from public.shop_memberships m where m.shop_id = invitation.shop_id and m.user_id = actor and m.role = 'owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if invitation.status = 'pending' and invitation.expires_at <= clock_timestamp() then
    update private.luna_worker_invitations set status = 'expired' where id = invitation.id;
    return jsonb_build_object('ok', true, 'status', 'expired', 'replayed', false);
  end if;
  if invitation.status <> 'pending' then return jsonb_build_object('ok', true, 'status', invitation.status, 'replayed', true); end if;
  update private.luna_worker_invitations set status = 'cancelled', cancelled_at = clock_timestamp() where id = invitation.id;
  insert into private.luna_shop_access_events(shop_id, actor_user_id, subject_user_id, event_code, details)
  values (invitation.shop_id, actor, invitation.invited_user_id, 'worker_invitation_cancelled', jsonb_build_object('invitationId', invitation.id));
  return jsonb_build_object('ok', true, 'status', 'cancelled', 'replayed', false);
end;
$function$;

create function public.luna_worker_pending_invitations_v1()
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid := auth.uid(); actor_email text; result jsonb;
begin
  if actor is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  select lower(u.email) into actor_email from auth.users u where u.id = actor and u.email_confirmed_at is not null;
  if actor_email is null then return jsonb_build_object('invitations', '[]'::jsonb); end if;
  select jsonb_build_object('invitations', coalesce(jsonb_agg(jsonb_build_object(
    'invitationId', i.id, 'shopId', i.shop_id, 'shopName', s.name,
    'invitedBy', coalesce(nullif(btrim(owner.raw_user_meta_data->>'display_name'), ''), 'Shop Owner'),
    'expiresAt', i.expires_at
  ) order by i.created_at, i.id), '[]'::jsonb)) into result
  from private.luna_worker_invitations i
  join public.shops s on s.id = i.shop_id
  join auth.users owner on owner.id = i.invited_by
  where i.status = 'pending' and i.expires_at > now()
    and i.email = actor_email and (i.invited_user_id is null or i.invited_user_id = actor);
  return result;
end;
$function$;

create function public.luna_worker_redeem_invitation_v1(p_invitation_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid := auth.uid(); actor_email text; invitation private.luna_worker_invitations; active_membership public.shop_memberships; member_id uuid;
begin
  if actor is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  select lower(u.email) into actor_email from auth.users u where u.id = actor and u.email_confirmed_at is not null;
  if actor_email is null then raise exception 'email_not_verified' using errcode = '42501'; end if;
  select * into invitation from private.luna_worker_invitations i where i.id = p_invitation_id for update;
  if not found or invitation.email <> actor_email or (invitation.invited_user_id is not null and invitation.invited_user_id <> actor) then
    raise exception 'invitation_not_found' using errcode = 'P0002';
  end if;
  if invitation.status = 'accepted' and invitation.invited_user_id = actor then
    return jsonb_build_object('ok', true, 'shopId', invitation.shop_id, 'membershipId', invitation.membership_id, 'replayed', true);
  end if;
  if invitation.status <> 'pending' then raise exception 'invitation_unavailable' using errcode = '55000'; end if;
  if invitation.expires_at <= clock_timestamp() then
    update private.luna_worker_invitations set status = 'expired' where id = invitation.id;
    raise exception 'invitation_expired' using errcode = '55000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('luna-active-membership:' || actor::text, 0));
  select * into active_membership from public.shop_memberships m where m.user_id = actor and m.revoked_at is null limit 1 for update;
  if found then
    if (select count(*) from public.shop_memberships m where m.user_id = actor and m.revoked_at is null) > 1 then
      raise exception 'ambiguous_active_membership' using errcode = '23505';
    end if;
    if active_membership.shop_id = invitation.shop_id and active_membership.role = 'worker' then
      member_id := active_membership.id;
    else
      raise exception 'user_has_active_shop_membership' using errcode = '23505';
    end if;
  else
    member_id := gen_random_uuid();
    insert into public.shop_memberships(id, shop_id, user_id, role) values (member_id, invitation.shop_id, actor, 'worker');
  end if;
  update private.luna_worker_invitations set status = 'accepted', invited_user_id = actor, membership_id = member_id, accepted_at = clock_timestamp()
  where id = invitation.id;
  insert into private.luna_shop_access_events(shop_id, actor_user_id, subject_user_id, event_code, details)
  values (invitation.shop_id, actor, actor, 'worker_invitation_accepted', jsonb_build_object('invitationId', invitation.id));
  return jsonb_build_object('ok', true, 'shopId', invitation.shop_id, 'membershipId', member_id, 'replayed', false);
end;
$function$;

create function public.luna_owner_revoke_worker_v1(p_shop_id uuid, p_membership_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid := auth.uid(); membership public.shop_memberships; revoked_time timestamptz;
begin
  if actor is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform 1 from public.shops s where s.id = p_shop_id for update;
  if not found or not exists(select 1 from public.shop_memberships o where o.shop_id = p_shop_id and o.user_id = actor and o.role = 'owner' and o.revoked_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select * into membership from public.shop_memberships m where m.id = p_membership_id and m.shop_id = p_shop_id and m.role = 'worker' for update;
  if not found then raise exception 'worker_not_found' using errcode = 'P0002'; end if;
  if membership.revoked_at is not null then return jsonb_build_object('ok', true, 'status', 'revoked', 'membershipId', membership.id, 'replayed', true); end if;
  revoked_time := clock_timestamp();
  update public.shop_memberships set revoked_at = revoked_time where id = membership.id;
  insert into private.luna_shop_access_events(shop_id, actor_user_id, subject_user_id, event_code)
  values (p_shop_id, actor, membership.user_id, 'worker_membership_revoked');
  return jsonb_build_object('ok', true, 'status', 'revoked', 'membershipId', membership.id, 'revokedAt', revoked_time, 'replayed', false);
end;
$function$;

create function public.luna_owner_setup_readiness_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare result jsonb;
begin
  if auth.uid() is null or not exists(select 1 from public.shop_memberships m where m.shop_id = p_shop_id and m.user_id = auth.uid() and m.role = 'owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'shopId', p_shop_id,
    'activeProducts', (select count(*) from public.products p where p.shop_id = p_shop_id and p.is_active),
    'fixedPriceProductsMissingPrice', (select count(*) from public.products p where p.shop_id = p_shop_id and p.is_active and p.pricing_mode = 'fixed' and not exists(select 1 from public.product_prices pp where pp.product_id = p.id and pp.superseded_at is null)),
    'productsWithOpeningStock', (select count(distinct l.product_id) from public.inventory_opening_lines l where l.shop_id = p_shop_id),
    'openingFloatRecorded', exists(select 1 from public.cash_opening_floats f where f.shop_id = p_shop_id),
    'activeWorkers', (select count(*) from public.shop_memberships m where m.shop_id = p_shop_id and m.role = 'worker' and m.revoked_at is null),
    'asOf', now()
  ) into result;
  return result;
end;
$function$;

create function public.luna_worker_invitation_delivery_context_v1(p_invitation_id uuid, p_actor_user_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare invitation private.luna_worker_invitations;
begin
  if auth.role() <> 'service_role' then raise exception 'not_authorized' using errcode = '42501'; end if;
  select * into invitation from private.luna_worker_invitations i where i.id = p_invitation_id;
  if not found or not exists(select 1 from public.shop_memberships m where m.shop_id = invitation.shop_id and m.user_id = p_actor_user_id and m.role = 'owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if invitation.status <> 'pending' or invitation.expires_at <= clock_timestamp() then raise exception 'invitation_unavailable' using errcode = '55000'; end if;
  return jsonb_build_object('invitationId', invitation.id, 'shopId', invitation.shop_id, 'email', invitation.email,
    'invitedUserId', invitation.invited_user_id, 'deliveryStatus', invitation.delivery_status, 'expiresAt', invitation.expires_at);
end;
$function$;

create function public.luna_worker_invitation_delivery_result_v1(p_invitation_id uuid, p_actor_user_id uuid, p_user_id uuid, p_delivery_status text)
returns void language plpgsql security definer set search_path = '' as $function$
declare invitation private.luna_worker_invitations; auth_email text;
begin
  if auth.role() <> 'service_role' or p_delivery_status not in ('sent','failed','existing_account') then raise exception 'not_authorized' using errcode = '42501'; end if;
  select * into invitation from private.luna_worker_invitations i where i.id = p_invitation_id for update;
  if not found or invitation.status <> 'pending' or not exists(select 1 from public.shop_memberships m where m.shop_id = invitation.shop_id and m.user_id = p_actor_user_id and m.role = 'owner' and m.revoked_at is null) then
    raise exception 'invitation_unavailable' using errcode = '42501';
  end if;
  if p_user_id is not null then
    select lower(u.email) into auth_email from auth.users u where u.id = p_user_id;
    if auth_email is distinct from invitation.email or (invitation.invited_user_id is not null and invitation.invited_user_id <> p_user_id) then
      raise exception 'invitation_identity_mismatch' using errcode = '42501';
    end if;
  end if;
  update private.luna_worker_invitations set invited_user_id = coalesce(p_user_id, invited_user_id), delivery_status = p_delivery_status
  where id = p_invitation_id;
  insert into private.luna_shop_access_events(shop_id, actor_user_id, subject_user_id, event_code, details)
  values (invitation.shop_id, p_actor_user_id, p_user_id, 'worker_invitation_delivery', jsonb_build_object('invitationId', invitation.id, 'deliveryStatus', p_delivery_status));
end;
$function$;

create function public.luna_find_auth_user_v1(p_email text)
returns uuid language plpgsql stable security definer set search_path = '' as $function$
declare found_user uuid;
begin
  if auth.role() <> 'service_role' or p_email is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  select u.id into found_user from auth.users u where lower(u.email) = lower(btrim(p_email)) limit 1;
  return found_user;
end;
$function$;

revoke all on function public.luna_first_owner_status_v1(),
  public.luna_record_first_owner_attempt_v1(text), public.luna_begin_first_owner_invitation_v1(text,timestamptz),
  public.luna_bind_first_owner_auth_user_v1(uuid), public.luna_create_first_owner_shop_v1(text,uuid),
  public.luna_owner_create_worker_invitation_v1(uuid,text), public.luna_owner_worker_directory_v1(uuid),
  public.luna_owner_cancel_worker_invitation_v1(uuid), public.luna_worker_pending_invitations_v1(),
  public.luna_worker_redeem_invitation_v1(uuid), public.luna_owner_revoke_worker_v1(uuid,uuid),
  public.luna_owner_setup_readiness_v1(uuid),
  public.luna_worker_invitation_delivery_context_v1(uuid,uuid), public.luna_worker_invitation_delivery_result_v1(uuid,uuid,uuid,text),
  public.luna_find_auth_user_v1(text)
  from public, anon, authenticated, service_role;
grant execute on function public.luna_first_owner_status_v1(), public.luna_record_first_owner_attempt_v1(text),
  public.luna_begin_first_owner_invitation_v1(text,timestamptz), public.luna_bind_first_owner_auth_user_v1(uuid)
  to service_role;
grant execute on function public.luna_create_first_owner_shop_v1(text,uuid), public.luna_owner_create_worker_invitation_v1(uuid,text),
  public.luna_owner_worker_directory_v1(uuid), public.luna_owner_cancel_worker_invitation_v1(uuid),
  public.luna_worker_pending_invitations_v1(), public.luna_worker_redeem_invitation_v1(uuid),
  public.luna_owner_revoke_worker_v1(uuid,uuid) to authenticated;
grant execute on function public.luna_owner_setup_readiness_v1(uuid) to authenticated;
grant execute on function public.luna_worker_invitation_delivery_context_v1(uuid,uuid),
  public.luna_worker_invitation_delivery_result_v1(uuid,uuid,uuid,text), public.luna_find_auth_user_v1(text) to service_role;

commit;
