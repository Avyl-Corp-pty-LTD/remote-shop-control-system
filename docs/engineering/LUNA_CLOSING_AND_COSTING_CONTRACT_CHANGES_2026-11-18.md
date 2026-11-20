# LUNA closing and costing contract changes (2026-11-18)

Status (updated 2026-11-19): item 1 is implemented in migrations `20261118100000` and `20261119110000`. Item 6 is implemented as the per-shop hold in migration `20261119100000` (product decision approved in principle on 2026-11-18). All three exist only in the repository and on the dedicated disposable stack: none has been applied to the CEO preview, hosted development or production, and none may be until the release process applies them.

Additional rule from review: the gate version `automatic-new-shop-v1` is reserved. The begin-closing preflight ignores a gate carrying it, so `enable_closing_regime_activation` refuses that name (migration `20261119110000`).

## Item 1 — creating a shop must not change how other shops close

### Verified behaviour (before this change)

- `private.activate_closing_regime_for_new_shop_v1` (20261117110000) inserted the global, immutable `public.closing_regime_activation_gate` row as a side effect of preparing one shop.
- `begin_shop_closing_v2` and `begin_shop_closing` (20261117130000) refuse every shop without a `closing_regime_activations` row as soon as that gate exists.
- Therefore preparing one shop could switch on a deployment-wide refusal for every unactivated shop, irreversibly. The 20261117110000 header said the opposite.
- Reachability: the only caller, `luna_create_first_owner_shop_v1`, runs only while `public.shops` is empty, so it cannot reach a pre-existing shop today. It does affect every shop provisioned afterwards by another path (operator, seed, integration provisioning), and any future second-shop onboarding would turn the fault into an outage. The architecture was wrong even though the shipped trigger path was narrow.

### Contract after this change

1. The gate means exactly one thing: an operator ran `enable_closing_regime_activation`. Onboarding no longer writes it.
2. A new shop receives its two per-shop rows under a narrow token (`avyl.closing_regime_activation = 'new_shop'`). The choke accepts that token only for an INSERT with no boundary session, no closing attempt and no history sequence. Its original rule (token `trusted` and gate present) is unchanged for every other writer. Updates and deletes stay refused and the activation tables stay immutable.
3. The row carries its own provenance, `automatic-new-shop-v1`.
4. The begin-closing preflight is unchanged in meaning: with the operator gate enabled, an unactivated shop is refused before any state change. It ignores a gate row whose version is `automatic-new-shop-v1` (written only by the superseded implicit path), so a database that already carries such a row is not switched to enforcement by it.
5. Authorisation still precedes the preflight, so a stranger learns nothing about activation state.
6. Legacy cash-history integrity: no cash count, movement, float, session or anchor is read or written by the change. `activate_stock_count_regime` and `record_cash_cutover_anchor_v1` are untouched except that the anchor guard now spends its write token on first use.

### Operational consequences (decisions for the operator, not defects)

- A database that already holds an `automatic-new-shop-v1` gate row cannot have enforcement switched on, because the gate row is immutable. Only throw-away databases are known to be in that state (the CEO preview carries the operator gate `ceo-approved-universal-closing-20261117`). If a real database is found in that state it needs an engineering decision, not a quiet edit.
- In a deployment where the operator has not enabled the gate, an unactivated legacy shop that uses the new application's blind-count flow (`begin_shop_closing_v2`) still reaches the old CLOSING dead end. That behaviour existed before the first-run work and is closed by the operator enabling the gate after activating every shop, which is the order `closing_regime_rollout_status.outstanding_action` already reports.

### Evidence

pgTAP 550 (59 assertions): legacy shops L1 and L3 and a prepared shop N2 in one database. N2 is prepared while L1 and L3 are unactivated. The gate stays absent. L1 closes normally on the legacy path and N2 completes the blind stock count, blind cash count and normal close. After the operator enables the gate, L1 is refused with `closing_not_activated`, N2 still closes, and the operator activation of L1 anchors its R95 legacy count. 544 and 545 assert the new provenance and the explicit operator gate. 547 (guard) and 546 (cash cutover) are unchanged and pass.

## Item 6 — per-shop costing activation hold (IMPLEMENTED in `20261119100000`, disposable stack only)

The text below is the reviewed proposal. Differences in the implementation: the release audit constraint uses `coalesce(..., false)` so a NULL cannot satisfy it (found by pgTAP 552); the wrapper records the refusal `shop_activation_held`; the hold is checked before any authorization is read or minted; the Owner UI reports "Costing is on hold for this shop". Verification: pgTAP 552 (67 assertions), a two-session lock test (hold placement waited about 5 s on the per-shop lock an activation holds), and the manifests (`.inc`, `.json`, suite 130).

### Verified effect of `20261117100000_luna_costing_automatic_shop_release`

- `inventory_costing_status_v1` now sets `shop_release := global_release`, so `AWAITING_AUTHORIZATION` can no longer be returned. The Owner UI's "Waiting for release" banner, the "Activation authorization" readiness row and the stubbed e2e state are unreachable against a real backend.
- `cost_activate_shop` mints a per-shop authorization row (`automatic:global-release:<contract>`) inside the activation transaction and consumes it in the same transaction. Provenance still records the Owner, session, operation and contract. (Superseded 2026-11-20 by migration `20261120120000`: the Owner's device-check attestation is no longer required for activation.)
- What was removed: AVYL's ability to hold back one shop after the global approval exists. Any Owner whose shop satisfies the technical preconditions can activate an irreversible costing regime. The only remaining control is the global contract approval.

### Smallest safe correction: an explicit per-shop HOLD (default allow, auditable deny)

This keeps the Owner self-service the CEO wants and restores the brake without a daily AVYL step:

```sql
-- private, maintenance-only; never granted to an API role
create table private.inventory_costing_shop_holds (
  hold_id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  contract_version text not null,
  reason text not null check (length(btrim(reason)) between 1 and 500),
  placed_by text not null check (length(btrim(placed_by)) between 1 and 200),
  placed_at timestamptz not null default clock_timestamp(),
  released_at timestamptz,
  released_by text,
  release_reason text,
  check ((released_at is null and released_by is null and release_reason is null)
    or (released_at is not null and length(btrim(released_by)) between 1 and 200
        and length(btrim(release_reason)) between 1 and 500))
);
alter table private.inventory_costing_shop_holds enable row level security;
alter table private.inventory_costing_shop_holds force row level security;
revoke all on private.inventory_costing_shop_holds from public, anon, authenticated, service_role;

-- Enforced, not merely described: the only permitted change to a row is the one-time release (released_* null -> set),
-- every other column is frozen, and delete and truncate are refused.
create function private.guard_inventory_costing_shop_hold() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.released_at is null and new.released_at is not null
     and (new.hold_id, new.shop_id, new.contract_version, new.reason, new.placed_by, new.placed_at)
         is not distinct from (old.hold_id, old.shop_id, old.contract_version, old.reason, old.placed_by, old.placed_at) then
    return new;
  end if;
  if tg_op = 'INSERT' and new.released_at is null and new.released_by is null and new.release_reason is null then
    return new;
  end if;
  raise exception 'costing shop holds are append-only; the single permitted change is the one-time release' using errcode = '42501';
end $$;
create trigger inventory_costing_shop_hold_guard before insert or update or delete on private.inventory_costing_shop_holds
  for each row execute function private.guard_inventory_costing_shop_hold();
create trigger inventory_costing_shop_hold_no_truncate before truncate on private.inventory_costing_shop_holds
  for each statement execute function private.guard_inventory_costing_shop_hold();
```

- Serialization: placing a hold takes the same per-shop costing advisory lock that `cost_activate_shop` holds (`pg_advisory_xact_lock(private.cost_gate_key(shop))`) for the whole transaction, so a hold either commits before an activation reads it (activation refused) or waits until that activation has committed (the hold then reports the shop as already active and changes nothing). A hold can never be placed "during" an activation and be silently ignored.
- `private.place_inventory_costing_shop_hold(shop, contract, reason, placed_by)` and `private.release_inventory_costing_shop_hold(hold_id, release_reason, released_by)`: SECURITY DEFINER, `search_path=''`, revoked from `public, anon, authenticated, service_role`, run only from a trusted maintenance session (same posture as `issue_inventory_costing_shop_authorization`).
- `inventory_costing_status_v1`: `shop_release := global_release and not exists(unreleased hold for the shop and contract)`. `AWAITING_AUTHORIZATION` becomes reachable again with accurate meaning ("held for this shop").
- `cost_activate_shop`: before the lookup and before any automatic mint, an unreleased hold for the shop and contract raises the existing `COSTING_ACTIVATION_REFUSED: SHOP_AUTHORIZATION_MISSING_EXPIRED_OR_CONSUMED` (CA001). A hold blocks both a direct authorization and the automatic one.
- No Owner-visible change for shops without a hold. The activation record already names the authorising path, the Owner, the session and the operation, so the "explicit, auditable shop activation authorization" is the minted row, its consumption record and the provenance row, plus the new hold ledger for denials.

### Alternatives considered

| Option                               | Effect                           | Why not first choice                                                                                |
| ------------------------------------ | -------------------------------- | --------------------------------------------------------------------------------------------------- |
| Per-shop positive allow-list (waves) | Strongest control                | Reintroduces a per-shop AVYL ticket for every new customer shop, the exact friction the CEO removed |
| Time-boxed global approval           | Control by contract version only | Cannot stop one shop                                                                                |
| Do nothing                           | Simplest                         | Leaves no way to stop a single shop; UI and e2e keep describing an unreachable state                |

### Required before any application

- pgTAP: hold blocks activation and status `AWAITING_AUTHORIZATION`; release restores; a hold on another shop or contract has no effect; hold rows are append-only; API roles cannot read, write or execute anything new; 472/476/543 expectations unchanged for shops without a hold.
- Classification: new private table in the conservation manifest (`.json` and `.inc`), new SECURITY DEFINER functions in suite 130's manifest.
- Independent review of the exact SQL, then application first to a disposable stack only.
