begin;

-- Creating a shop must never change how any OTHER shop closes.
--
-- Problem (review finding 1, verified against 20261117110000 and 20261117130000):
--   * private.activate_closing_regime_for_new_shop_v1 recorded the GLOBAL, immutable
--     public.closing_regime_activation_gate as a side effect of preparing one new shop.
--   * begin_shop_closing_v2 / begin_shop_closing refuse every shop that has no closing_regime_activations row
--     as soon as that gate exists.
--   Together, preparing one shop could switch on a deployment-wide refusal for every shop that had not been
--   activated, and the gate row cannot be undone. The header of 20261117110000 said the opposite.
--   Today the only caller (luna_create_first_owner_shop_v1) runs only while public.shops is empty, so no
--   pre-existing shop can be hit through it; but any shop provisioned afterwards by another path (operator,
--   seed, integration provisioning) would silently lose the ability to close, and any future second-shop
--   onboarding would turn the latent fault into an outage.
--
-- Correction (architecture, not a bypass):
--   1. The gate keeps exactly one meaning: "an operator has enabled the closing regime for this deployment".
--      The automatic new-shop path no longer writes it. It writes only the two per-shop rows, under its own
--      narrow trusted token, and records its own provenance string on the row.
--   2. The activation choke (reject_closing_regime_activation_write) keeps its original rule unchanged for
--      every other writer (trusted token + gate present). It gains ONE additional allowed shape: token
--      'new_shop' AND no boundary session, closing attempt or history sequence (a shop with no history has
--      nothing to grandfather). Updates, deletes and any other shape are still refused.
--   3. The begin-closing preflight is NOT removed or weakened. It still refuses an unactivated shop whenever
--      an operator has enabled the gate. It simply ignores a gate row that carries the automatic provenance
--      'automatic-new-shop-v1', because that value can only have been written by the superseded implicit
--      path and never meant "an operator turned enforcement on".
--   4. Legacy cash-history integrity is untouched: no cash anchor, count, movement, session or float is read or
--      written here, and activate_stock_count_regime (the only path that anchors legacy cash) is not changed.
--
-- Finding 8 (trusted-write flag): PostgreSQL reverts a transaction-local set_config made inside a rolled-back
-- subtransaction, so a handled exception cannot leave avyl.cash_cutover_write elevated (proved by pgTAP 550).
-- The anchor guard is additionally made single-use, so the flag no longer depends on any caller's cleanup.

-- 1. The choke: one extra, narrow, history-free shape. -----------------------------------------------------
create or replace function private.reject_closing_regime_activation_write()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare
  token text := current_setting('avyl.closing_regime_activation', true);
  row_json jsonb := to_jsonb(new);
begin
  if tg_op = 'INSERT' and token = 'trusted'
     and exists (select 1 from public.closing_regime_activation_gate g where g.id) then
    return new;
  end if;
  if tg_op = 'INSERT' and token = 'new_shop'
     and row_json->>'boundary_session_id' is null
     and row_json->>'boundary_history_seq' is null
     and row_json->>'boundary_closing_attempt_seq' is null then
    return new;
  end if;
  raise exception 'closing_regime_activation_not_enabled' using errcode = 'P0001';
end;
$function$;

-- 2. The new-shop helper no longer touches the global gate. ------------------------------------------------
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
  -- Per-shop rows only. The deployment gate is an operator decision and is deliberately not written here.
  perform set_config('avyl.closing_regime_activation', 'new_shop', true);
  perform set_config('avyl.stock_count_write', 'trusted', true);
  insert into public.stock_count_regime_activations(shop_id, boundary_session_id, boundary_history_seq, activated_by)
  values (p_shop_id, null, null, p_owner_id);
  perform set_config('avyl.stock_count_write', '', true);
  insert into public.closing_regime_activations(shop_id, boundary_session_id, boundary_closing_attempt_seq,
    boundary_history_seq, activated_by, capability_version)
  values (p_shop_id, null, null, null, p_owner_id, 'automatic-new-shop-v1');
  perform set_config('avyl.closing_regime_activation', '', true);
  return jsonb_build_object('activated', true, 'replayed', false, 'closingRegime', true);
end;
$function$;
revoke all on function private.activate_closing_regime_for_new_shop_v1(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 3. The preflight keys on an OPERATOR-enabled gate only. ---------------------------------------------------
do $guard$
declare
  old_cond constant text := 'exists(select 1 from public.closing_regime_activation_gate g where g.id)';
  new_cond constant text := 'exists(select 1 from public.closing_regime_activation_gate g where g.id and g.capability_version <> ''automatic-new-shop-v1'')';
  s text; n integer; fn regprocedure;
begin
  foreach fn in array array['public.begin_shop_closing_v2(uuid,integer)'::regprocedure, 'public.begin_shop_closing(uuid)'::regprocedure] loop
    s := pg_catalog.pg_get_functiondef(fn);
    if pg_catalog.strpos(s, 'automatic-new-shop-v1') > 0 then continue; end if;
    n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, old_cond, ''))) / pg_catalog.length(old_cond);
    if n <> 1 then raise exception '% gate condition: expected 1, found %', fn, n using errcode = 'P0001'; end if;
    execute pg_catalog.replace(s, old_cond, new_cond);
  end loop;
end $guard$;

-- 4. Single-use trusted flag for the cash cutover anchor (finding 8). ----------------------------------------
create or replace function private.guard_cash_cutover_anchor() returns trigger
language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.cash_cutover_write', true) is distinct from 'trusted' then
    raise exception 'cash cutover anchors are immutable and written only at activation' using errcode = '42501';
  end if;
  -- The token authorises exactly one row; it is spent here, whatever happens next.
  perform set_config('avyl.cash_cutover_write', '', true);
  if not exists(select 1 from public.cash_counts c where c.id = new.anchor_count_id and c.shop_id = new.shop_id
      and c.shop_session_id = new.anchor_session_id and c.count_regime = 1 and c.counted_cents = new.anchor_counted_cents) then
    raise exception 'cash cutover anchor must match an existing legacy count' using errcode = '23514';
  end if;
  return new;
end $function$;
revoke all on function private.guard_cash_cutover_anchor() from public, anon, authenticated, service_role;

commit;
