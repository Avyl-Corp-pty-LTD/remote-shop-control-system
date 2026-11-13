begin;

-- First-Owner registration replaces the browser-entered setup token with a
-- deployment-approved email address held by the database. The installer approves
-- exactly one address; the public registration endpoint may only send a Supabase
-- Auth verification email to that address. Owner authority is still granted only
-- by luna_create_first_owner_shop_v1 after Auth has confirmed the same email.

alter table private.luna_first_owner_bootstrap
  drop constraint luna_first_owner_bootstrap_status_check,
  drop constraint luna_first_owner_bootstrap_check,
  add column authorized_at timestamptz;

alter table private.luna_first_owner_bootstrap
  add constraint luna_first_owner_bootstrap_status_check
    check (status in ('uninitialized', 'authorized', 'invited', 'completed', 'disabled')),
  add constraint luna_first_owner_bootstrap_check check (
    (status = 'uninitialized' and owner_email is null and owner_user_id is null and shop_id is null)
    or (status in ('authorized', 'invited') and owner_email is not null
        and invitation_expires_at is not null and shop_id is null)
    or (status = 'completed' and owner_user_id is not null and shop_id is not null
        and owner_membership_id is not null and completion_request_id is not null and shop_name is not null)
    or (status = 'disabled' and shop_id is null)
  );

alter table private.luna_shop_access_events
  drop constraint luna_shop_access_events_event_code_check,
  add constraint luna_shop_access_events_event_code_check check (event_code in (
    'bootstrap_authorization_rejected', 'bootstrap_invitation_started', 'bootstrap_invitation_failed',
    'bootstrap_shop_created', 'worker_invitation_created', 'worker_invitation_delivery',
    'worker_invitation_cancelled', 'worker_invitation_accepted', 'worker_membership_revoked',
    'first_owner_authorized', 'first_owner_registration_started', 'first_owner_registration_rejected',
    'first_owner_registration_delivery_failed'
  ));

-- Bounded counting for the public registration endpoint's rate limits.
create index luna_shop_access_events_recent_code
  on private.luna_shop_access_events(event_code, recorded_at);

-- The token-era reservation let any service-role caller choose the Owner email.
-- Eligibility now comes only from the installer's approved address.
drop function public.luna_begin_first_owner_invitation_v1(text, timestamptz);

-- Installer-only: run from the Supabase SQL editor or psql as the database owner.
-- Not exposed through PostgREST (private schema) and not executable by API roles.
create function private.luna_authorize_first_owner_v1(
  p_email text,
  p_valid_for interval default interval '72 hours'
)
returns jsonb language plpgsql set search_path = '' as $function$
declare b private.luna_first_owner_bootstrap; normalized_email text; expires_at timestamptz;
begin
  normalized_email := lower(btrim(coalesce(p_email, '')));
  if length(normalized_email) not between 3 and 254
     or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'invalid_owner_email' using errcode = '22023';
  end if;
  if p_valid_for is null or p_valid_for < interval '1 hour' or p_valid_for > interval '14 days' then
    raise exception 'invalid_authorization_window' using errcode = '22023',
      hint = 'Choose a validity period between 1 hour and 14 days.';
  end if;
  select * into b from private.luna_first_owner_bootstrap where singleton for update;
  if b.status in ('completed', 'disabled') or exists(select 1 from public.shops) then
    raise exception 'bootstrap_closed' using errcode = '55000',
      hint = 'This deployment already has a shop. First-Owner registration cannot be reopened.';
  end if;
  expires_at := clock_timestamp() + p_valid_for;
  update private.luna_first_owner_bootstrap
  set status = case when b.status = 'invited' and b.owner_email = normalized_email then 'invited' else 'authorized' end,
      owner_email = normalized_email,
      -- A different approved address must never inherit an Auth identity bound to the old one.
      owner_user_id = case when b.owner_email = normalized_email then b.owner_user_id else null end,
      invitation_expires_at = expires_at,
      authorized_at = clock_timestamp(),
      updated_at = clock_timestamp()
  where singleton;
  insert into private.luna_shop_access_events(event_code, details)
  values ('first_owner_authorized', jsonb_build_object('expiresAt', expires_at));
  return jsonb_build_object('ok', true, 'ownerEmail', normalized_email, 'expiresAt', expires_at);
end;
$function$;

-- Trusted-server gate for one public registration attempt. The row lock serializes
-- concurrent attempts. Only the approved address is ever reported as eligible.
create function public.luna_begin_first_owner_registration_v1(p_email text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare b private.luna_first_owner_bootstrap; normalized_email text; recent integer; reason text;
  last_started timestamptz; last_failed timestamptz;
begin
  if auth.role() <> 'service_role' then raise exception 'not_authorized' using errcode = '42501'; end if;
  normalized_email := lower(btrim(coalesce(p_email, '')));
  select * into b from private.luna_first_owner_bootstrap where singleton for update;
  if b.status in ('completed', 'disabled') or exists(select 1 from public.shops) then
    return jsonb_build_object('outcome', 'closed');
  end if;
  if b.status in ('authorized', 'invited') and b.invitation_expires_at > clock_timestamp()
     and normalized_email = b.owner_email then
    -- A second request within a minute of an accepted one (double submit, two tabs)
    -- would make Auth rotate the code the Owner was just sent. Refuse it unless the
    -- previous delivery is known to have failed.
    select max(e.recorded_at) filter (where e.event_code = 'first_owner_registration_started'),
           max(e.recorded_at) filter (where e.event_code = 'first_owner_registration_delivery_failed')
      into last_started, last_failed
    from private.luna_shop_access_events e
    where e.event_code in ('first_owner_registration_started', 'first_owner_registration_delivery_failed')
      and e.recorded_at > clock_timestamp() - interval '1 minute';
    if last_started is not null and (last_failed is null or last_failed < last_started) then
      return jsonb_build_object('outcome', 'recently_sent');
    end if;
    -- The approved address has its own budget so unrelated noise cannot lock it out.
    select count(*) into recent from private.luna_shop_access_events e
    where e.event_code = 'first_owner_registration_started' and e.recorded_at > clock_timestamp() - interval '1 hour';
    if recent >= 6 then return jsonb_build_object('outcome', 'rate_limited'); end if;
    update private.luna_first_owner_bootstrap set status = 'invited', updated_at = clock_timestamp() where singleton;
    insert into private.luna_shop_access_events(event_code) values ('first_owner_registration_started');
    return jsonb_build_object('outcome', 'eligible');
  end if;
  select count(*) into recent from private.luna_shop_access_events e
  where e.event_code = 'first_owner_registration_rejected' and e.recorded_at > clock_timestamp() - interval '15 minutes';
  -- Rejections stop being recorded once over budget, which bounds audit growth.
  if recent >= 30 then return jsonb_build_object('outcome', 'rate_limited'); end if;
  reason := case
    when b.status = 'uninitialized' then 'not_configured'
    when b.invitation_expires_at <= clock_timestamp() then 'authorization_expired'
    else 'not_eligible' end;
  insert into private.luna_shop_access_events(event_code, details)
  values ('first_owner_registration_rejected', jsonb_build_object('reason', reason));
  return jsonb_build_object('outcome', 'not_eligible');
end;
$function$;

create or replace function public.luna_record_first_owner_attempt_v1(p_event_code text)
returns void language plpgsql security definer set search_path = '' as $function$
begin
  if auth.role() <> 'service_role' or p_event_code not in ('first_owner_registration_delivery_failed') then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  insert into private.luna_shop_access_events(event_code)
  values (p_event_code);
end;
$function$;

-- Lets a signed-in account learn only whether it may continue first-shop setup.
-- It reveals nothing about the approved address to any other account.
create function public.luna_first_owner_setup_state_v1()
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid := auth.uid(); b private.luna_first_owner_bootstrap; actor_email text;
begin
  if actor is null then raise exception 'not_authorized' using errcode = '42501'; end if;
  select * into b from private.luna_first_owner_bootstrap where singleton;
  select lower(u.email) into actor_email from auth.users u where u.id = actor and u.email_confirmed_at is not null;
  if actor_email is null or b.status <> 'invited' or actor_email <> b.owner_email
     or (b.owner_user_id is not null and b.owner_user_id <> actor) then
    return jsonb_build_object('state', 'none');
  end if;
  if b.invitation_expires_at <= now() then return jsonb_build_object('state', 'expired'); end if;
  return jsonb_build_object('state', 'create_shop');
end;
$function$;

revoke all on function private.luna_authorize_first_owner_v1(text, interval),
  public.luna_begin_first_owner_registration_v1(text),
  public.luna_record_first_owner_attempt_v1(text),
  public.luna_first_owner_setup_state_v1()
  from public, anon, authenticated, service_role;
grant execute on function public.luna_begin_first_owner_registration_v1(text),
  public.luna_record_first_owner_attempt_v1(text) to service_role;
grant execute on function public.luna_first_owner_setup_state_v1() to authenticated;

commit;
