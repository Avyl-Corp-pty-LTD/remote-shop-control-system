begin;

-- Owner Settings: rename the shop's display name. Only public.shops.name changes; the shop id,
-- memberships, sessions, ledgers and transaction history are untouched. The first-Owner bootstrap
-- record keeps the name the shop was created with, as the creation receipt.

alter table private.luna_shop_access_events
  drop constraint luna_shop_access_events_event_code_check,
  add constraint luna_shop_access_events_event_code_check check (event_code in (
    'bootstrap_authorization_rejected', 'bootstrap_invitation_started', 'bootstrap_invitation_failed',
    'bootstrap_shop_created', 'worker_invitation_created', 'worker_invitation_delivery',
    'worker_invitation_cancelled', 'worker_invitation_accepted', 'worker_membership_revoked',
    'first_owner_authorized', 'first_owner_registration_started', 'first_owner_registration_rejected',
    'first_owner_registration_delivery_failed', 'shop_name_changed'
  ));

-- p_expected_name is the name the Owner saw when they started editing. A different stored name
-- means someone else renamed the shop in the meantime: nothing is changed and the current name is
-- returned so the Owner can decide again. Re-sending a save that already succeeded (lost response,
-- double submit) finds the requested name in place and reports success without a second event.
create function public.luna_owner_rename_shop_v1(p_shop_id uuid, p_name text, p_expected_name text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid := auth.uid(); normalized_name text; current_name text;
begin
  if actor is null or auth.role() <> 'authenticated' or p_shop_id is null then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  normalized_name := regexp_replace(btrim(coalesce(p_name, '')), '[[:space:]]+', ' ', 'g');
  if length(normalized_name) not between 1 and 120 or normalized_name ~ '[[:cntrl:]]' then
    raise exception 'invalid_shop_name' using errcode = '22023';
  end if;
  select s.name into current_name from public.shops s where s.id = p_shop_id for update;
  -- An unknown shop and a shop the caller does not own are indistinguishable to the caller.
  if not found or not exists(
    select 1 from public.shop_memberships m
    where m.shop_id = p_shop_id and m.user_id = actor and m.role = 'owner' and m.revoked_at is null
  ) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if current_name = normalized_name then
    return jsonb_build_object('ok', true, 'shopId', p_shop_id, 'shopName', current_name, 'changed', false);
  end if;
  if p_expected_name is null or current_name <> p_expected_name then
    return jsonb_build_object('ok', false, 'reason', 'stale', 'shopId', p_shop_id, 'shopName', current_name);
  end if;
  update public.shops set name = normalized_name where id = p_shop_id;
  insert into private.luna_shop_access_events(shop_id, actor_user_id, event_code, details)
  values (p_shop_id, actor, 'shop_name_changed',
    jsonb_build_object('previousName', current_name, 'newName', normalized_name));
  return jsonb_build_object('ok', true, 'shopId', p_shop_id, 'shopName', normalized_name, 'changed', true);
end;
$function$;

revoke all on function public.luna_owner_rename_shop_v1(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.luna_owner_rename_shop_v1(uuid, text, text) to authenticated;

commit;
