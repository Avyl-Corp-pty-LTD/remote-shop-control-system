begin;

-- Per-shop costing activation HOLD (CEO decision 2026-11-18, finding 6).
--
-- Costing is available to every shop by default once the global contract approval exists (20261117100000).
-- AVYL keeps one exceptional, auditable brake: a hold placed on a single shop for a stated reason. A hold is a
-- DENY record, not an approval, so ordinary Owners never wait for AVYL.
--
--   * private.inventory_costing_shop_holds is append-only. The only permitted change to a row is the one-time
--     release (released_* null -> set, all three together); every other column is frozen; delete and truncate
--     are refused.
--   * Placing a hold takes the SAME per-shop advisory lock cost_activate_shop holds for its whole transaction
--     (pg_advisory_xact_lock(private.cost_gate_key(shop))). A hold therefore either commits before an
--     activation reads it (activation refused with shop_activation_held) or waits until that activation has
--     committed (the placement then reports the shop as already active and records nothing).
--   * cost_activate_shop refuses while an unreleased hold exists for the shop and contract, BEFORE any
--     authorization row is read or minted, so a hold blocks direct and automatic authorizations alike and
--     leaves no authorization, consumption or activation behind.
--   * inventory_costing_status_v1 reports AWAITING_AUTHORIZATION (shop not released) while a hold exists.
--   * The activation wrapper records the accurate refusal code shop_activation_held on the operation.
--   * Maintenance only: the functions are revoked from every API role. Nothing here touches historical
--     accounting, existing activations, declarations or the irreversible-activation safeguards.

create table private.inventory_costing_shop_holds (
  hold_id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  contract_version text not null check (length(btrim(contract_version)) between 1 and 100),
  reason text not null check (length(btrim(reason)) between 1 and 500),
  placed_by text not null check (length(btrim(placed_by)) between 1 and 200),
  placed_at timestamptz not null default clock_timestamp(),
  released_at timestamptz,
  released_by text,
  release_reason text,
  check ((released_at is null and released_by is null and release_reason is null)
    or (released_at is not null
        and coalesce(length(btrim(released_by)) between 1 and 200, false)
        and coalesce(length(btrim(release_reason)) between 1 and 500, false)))
);
create index inventory_costing_shop_holds_active_idx
  on private.inventory_costing_shop_holds(shop_id, contract_version) where released_at is null;
-- At most one unreleased hold per shop and contract: a second placement replays instead of stacking.
create unique index inventory_costing_shop_holds_one_active
  on private.inventory_costing_shop_holds(shop_id, contract_version) where released_at is null;

alter table private.inventory_costing_shop_holds enable row level security;
alter table private.inventory_costing_shop_holds force row level security;
revoke all on private.inventory_costing_shop_holds from public, anon, authenticated, service_role;

create function private.guard_inventory_costing_shop_hold() returns trigger
language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op = 'INSERT' and new.released_at is null and new.released_by is null and new.release_reason is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.released_at is null and new.released_at is not null
     and (new.hold_id, new.shop_id, new.contract_version, new.reason, new.placed_by, new.placed_at)
         is not distinct from (old.hold_id, old.shop_id, old.contract_version, old.reason, old.placed_by, old.placed_at) then
    return new;
  end if;
  raise exception 'costing shop holds are append-only; the single permitted change is the one-time release' using errcode = '42501';
end $function$;
revoke all on function private.guard_inventory_costing_shop_hold() from public, anon, authenticated, service_role;
create trigger inventory_costing_shop_hold_guard before insert or update or delete on private.inventory_costing_shop_holds
  for each row execute function private.guard_inventory_costing_shop_hold();
create trigger inventory_costing_shop_hold_no_truncate before truncate on private.inventory_costing_shop_holds
  for each statement execute function private.guard_inventory_costing_shop_hold();

create function private.place_inventory_costing_shop_hold(p_shop_id uuid, p_contract text, p_reason text, p_placed_by text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare existing private.inventory_costing_shop_holds; created private.inventory_costing_shop_holds;
begin
  perform 1 from public.shops s where s.id = p_shop_id;
  if not found then raise exception 'COSTING_HOLD_REFUSED: UNKNOWN_SHOP' using errcode = 'CA001'; end if;
  if p_contract is null or p_contract <> private.cost_contract_version() then
    raise exception 'COSTING_HOLD_REFUSED: UNSUPPORTED_CONTRACT_VERSION' using errcode = 'CA001';
  end if;
  -- The same lock cost_activate_shop holds until its commit.
  perform pg_catalog.pg_advisory_xact_lock(private.cost_gate_key(p_shop_id));
  if exists(select 1 from private.inventory_costing_activations a where a.shop_id = p_shop_id) then
    return jsonb_build_object('held', false, 'reason', 'already_active');
  end if;
  select * into existing from private.inventory_costing_shop_holds h
    where h.shop_id = p_shop_id and h.contract_version = p_contract and h.released_at is null;
  if found then return jsonb_build_object('held', true, 'replayed', true, 'holdId', existing.hold_id); end if;
  insert into private.inventory_costing_shop_holds(shop_id, contract_version, reason, placed_by)
  values (p_shop_id, p_contract, p_reason, p_placed_by) returning * into created;
  return jsonb_build_object('held', true, 'replayed', false, 'holdId', created.hold_id);
end $function$;
revoke all on function private.place_inventory_costing_shop_hold(uuid, text, text, text) from public, anon, authenticated, service_role;

create function private.release_inventory_costing_shop_hold(p_hold_id uuid, p_release_reason text, p_released_by text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare h private.inventory_costing_shop_holds;
begin
  select * into h from private.inventory_costing_shop_holds x where x.hold_id = p_hold_id for update;
  if not found then raise exception 'COSTING_HOLD_REFUSED: UNKNOWN_HOLD' using errcode = 'CA001'; end if;
  perform pg_catalog.pg_advisory_xact_lock(private.cost_gate_key(h.shop_id));
  if h.released_at is not null then return jsonb_build_object('released', true, 'replayed', true); end if;
  update private.inventory_costing_shop_holds x
    set released_at = clock_timestamp(), released_by = p_released_by, release_reason = p_release_reason
    where x.hold_id = p_hold_id;
  return jsonb_build_object('released', true, 'replayed', false);
end $function$;
revoke all on function private.release_inventory_costing_shop_hold(uuid, text, text) from public, anon, authenticated, service_role;

do $hold$
declare
  s text; r text; anchor text; added text; n integer;
begin
  -- 1. Status: a hold withdraws the shop's release.
  s := pg_catalog.pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure);
  anchor := E'  shop_release:=global_release;\n';
  n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, anchor, ''))) / pg_catalog.length(anchor);
  if n <> 1 then raise exception 'status anchor: expected 1, found %', n using errcode = 'P0001'; end if;
  r := pg_catalog.replace(s, anchor, E'  shop_release:=global_release and not exists(select 1 from private.inventory_costing_shop_holds h\n'
    || E'    where h.shop_id=p_shop_id and h.contract_version=private.cost_contract_version() and h.released_at is null);\n');
  execute r;

  -- 2. Activation: refuse under the per-shop lock, before any authorization is read or minted.
  s := pg_catalog.pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure);
  anchor := E'  select a.* into release_auth from private.inventory_costing_shop_release_authorizations a\n';
  n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, anchor, ''))) / pg_catalog.length(anchor);
  if n <> 1 then raise exception 'activation anchor: expected 1, found %', n using errcode = 'P0001'; end if;
  added := E'  if exists(select 1 from private.inventory_costing_shop_holds h where h.shop_id=p_shop_id and h.contract_version=p_contract and h.released_at is null) then\n'
    || E'    raise exception ''COSTING_ACTIVATION_REFUSED: SHOP_ACTIVATION_HELD'' using errcode=''CA001'';\n  end if;\n';
  execute pg_catalog.replace(s, anchor, added || anchor);

  -- 3. Wrapper: record the accurate refusal code.
  s := pg_catalog.pg_get_functiondef('public.inventory_costing_activate(jsonb)'::regprocedure);
  anchor := E'      when failure like ''%RELEASE_NOT_APPROVED%'' then ''global_release_not_approved''\n';
  n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, anchor, ''))) / pg_catalog.length(anchor);
  if n <> 1 then raise exception 'wrapper anchor: expected 1, found %', n using errcode = 'P0001'; end if;
  execute pg_catalog.replace(s, anchor, E'      when failure like ''%SHOP_ACTIVATION_HELD%'' then ''shop_activation_held''\n' || anchor);
end $hold$;

commit;
