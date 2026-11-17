begin;

-- A Worker must be able to close a trading day (blind cash count, then close) in a shop that was set up
-- through normal onboarding, without an AVYL engineer activating hidden rows by hand.
--
-- Part 1: a genuinely new shop is created already in the closing regime.
--   * private.activate_closing_regime_for_new_shop_v1 writes the same two activation rows that the
--     operator path (public.activate_stock_count_regime) writes, with no boundary session, because a new
--     shop has no history to grandfather. It refuses any shop that already has a session, an operation
--     or a prior stock-count activation, so it can never reach an existing shop.
--   * It is idempotent, callable by no API role, and is invoked only from the first-Owner shop creation
--     transaction. Existing shops are NOT touched and stay on the operator path.
--   * The global deployment gate (public.closing_regime_activation_gate) is only read by the activation
--     machinery (the insert choke, enable_closing_regime_activation, activate_stock_count_regime and a
--     check assertion). Per-shop behaviour is driven by the per-shop rows, so recording the gate does not
--     change how any existing shop behaves. If the gate is not yet recorded it is recorded by the first
--     new-shop activation, with the same capability assertion enable_closing_regime_activation requires.
--
-- (The begin_shop_closing_v2 preflight is deliberately NOT part of this migration: see the implementation
-- report. As specified it breaks existing database fixtures and needs a decision before it can ship.)

create or replace function private.activate_closing_regime_for_new_shop_v1(p_shop_id uuid, p_owner_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
begin
  perform 1 from public.shops s where s.id = p_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  if p_owner_id is null or not exists(select 1 from public.shop_memberships m
      where m.shop_id = p_shop_id and m.user_id = p_owner_id and m.role = 'owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if exists(select 1 from public.closing_regime_activations a where a.shop_id = p_shop_id) then
    return jsonb_build_object('activated', true, 'replayed', true, 'closingRegime', true);
  end if;
  -- Only a shop with no history may be prepared this way. Anything else needs the operator path,
  -- which records the boundary session that protects its history.
  if exists(select 1 from public.shop_sessions s where s.shop_id = p_shop_id)
     or exists(select 1 from public.operations o where o.shop_id = p_shop_id)
     or exists(select 1 from public.stock_count_regime_activations a where a.shop_id = p_shop_id) then
    raise exception 'shop_has_history' using errcode = 'P0001';
  end if;
  perform private.assert_closing_regime_capabilities();
  insert into public.closing_regime_activation_gate(id, enabled_by, capability_version)
  values (true, p_owner_id, 'automatic-new-shop-v1')
  on conflict (id) do nothing;
  perform set_config('avyl.closing_regime_activation', 'trusted', true);
  perform set_config('avyl.stock_count_write', 'trusted', true);
  insert into public.stock_count_regime_activations(shop_id, boundary_session_id, boundary_history_seq, activated_by)
  values (p_shop_id, null, null, p_owner_id);
  perform set_config('avyl.stock_count_write', '', true);
  insert into public.closing_regime_activations(shop_id, boundary_session_id, boundary_closing_attempt_seq,
    boundary_history_seq, activated_by, capability_version)
  values (p_shop_id, null, null, null, p_owner_id,
    (select g.capability_version from public.closing_regime_activation_gate g where g.id));
  perform set_config('avyl.closing_regime_activation', '', true);
  return jsonb_build_object('activated', true, 'replayed', false, 'closingRegime', true);
end;
$function$;
revoke all on function private.activate_closing_regime_for_new_shop_v1(uuid, uuid)
  from public, anon, authenticated, service_role;

do $new_shop_closing_regime$
declare
  create_source text;
  create_anchor text;
  create_rewritten text;
begin
  -- 1. First-Owner shop creation prepares the new shop for closing in the same transaction.
  create_source := pg_catalog.pg_get_functiondef('public.luna_create_first_owner_shop_v1(text,uuid)'::regprocedure);
  create_anchor := $anchor$
  insert into public.shop_memberships(id, shop_id, user_id, role) values (created_membership_id, created_shop_id, actor, 'owner');
$anchor$;
  if pg_catalog.strpos(create_source, 'activate_closing_regime_for_new_shop_v1') > 0 then
    -- Already applied: the rewrite is repeatable and never adds the call twice.
    return;
  end if;
  if pg_catalog.strpos(create_source, create_anchor) = 0
     or (pg_catalog.length(create_source) - pg_catalog.length(pg_catalog.replace(create_source, create_anchor, '')))
        <> pg_catalog.length(create_anchor) then
    raise exception 'first-owner shop creation anchor missing or not unique' using errcode = 'P0001';
  end if;
  create_rewritten := pg_catalog.replace(create_source, create_anchor,
    create_anchor || $added$  perform private.activate_closing_regime_for_new_shop_v1(created_shop_id, actor);
$added$);
  if create_rewritten = create_source then
    raise exception 'first-owner shop creation rewrite failed' using errcode = 'P0001';
  end if;
  execute create_rewritten;
end;
$new_shop_closing_regime$;

commit;
