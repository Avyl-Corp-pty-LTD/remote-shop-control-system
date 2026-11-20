# Resolve unknown stock cost: bounded, immutable operation (decision D4)

Status: **design proposal for independent approval. Not implemented.** Per D4 nothing is built until the exact contract below is approved. Per D5 the operation is prospective only and re-costs nothing historical.

Source of truth read: `private.inventory_cost_entries` constraints and triggers; `private.cost_position`, `cost_plan_issue`, `cost_post_movement`; `private.inventory_cost_registered_writers`; the activation migrations; `docs/investigations/post-activation-costing/REPORT.md` §3, §6 (Option C), §8; suites 470 to 476.

## 1. Problem

After activation a product can hold units whose cost is UNKNOWN: opening stock entered before this branch's cost-aware opening (v1), Worker emergency purchases without a cost, and count-adjustment increases. There is no way to attach a cost to them later: a declaration is refused after activation (`costing_already_active`), a second opening is refused, and the only reserved purpose that could carry value, `cost_adjustment`, is constrained to zero quantity and **cannot reclassify** unknown to known (`inventory_cost_entries_purpose_shape_ck`, `..._quantity_direction_ck`). The Owner can learn the real cost (an invoice turns up) and has nowhere to record it.

## 2. The operation (exact contract)

**Operation type** `inventory.cost_resolution`, payload version 1. Owner-only, one product per operation, online-only (like opening stock and costing activation: `missingSession = terminal_needs_attention`, `dependencies = require_empty`, `membershipProvenance = required`).

Payload (strict keys, no extras):

```
{
  resolutionId:            uuid,
  productId:               uuid,
  expectedPosition: {                       // stale-check: what the Owner saw
    costedThousandths:     string,          // current costed units
    uncostedThousandths:   string,          // current unknown units
    valueSubminor:         string           // current known value, sub-minor
  },
  resolveQuantityThousandths: string,       // k, 1 .. uncosted
  totalCostCents:            string,        // v: total paid for these k units; "0" only with basis known_zero
  basis:                     "known" | "known_zero",
  evidence:                  string         // trimmed, 1..500 chars, no control characters
}
```

There is no "unknown" basis (an unknown resolution is a no-op) and no per-unit price: the Owner states the total paid for the k units, same as D3.

**Server rules, in order, all inside one transaction:**
1. Owner of the shop; shop is costing-**activated** (otherwise `costing_not_active`); not under an active shop hold / closing isolation (reuse the existing gate the cost writers use).
2. Lock the product row and the product's cost position in the same order every other cost writer uses (see §5).
3. Recompute the current `cost_position(shop, product)` under the lock. If it differs from `expectedPosition` in any of the three fields, refuse `position_changed` (the Owner re-reads and decides again). This is the optimistic-concurrency guard; it also makes the result exactly what the Owner approved.
4. Require `0 < k <= current uncosted_milli`. Anything larger is `exceeds_unknown_stock`. `k` and `v` are bounded by the existing ranges (`quantityThousandths` 14 digits; `totalCostCents` at most 11 digits).
5. Insert exactly one immutable fact row (see §3) and exactly one immutable cost entry (see §4). Nothing else changes.

## 3. Fact table

`public.inventory_cost_resolutions` (immutable, guarded by `guard_inventory_fact`, no-truncate, RLS Owner-read, no write grants), one row per accepted operation:

`shop_id, resolution_id, product_id, operation_id, shop_session_id, actor_user_id, basis, resolved_quantity_milli, total_cost_cents, evidence, position_before (costed, uncosted, value), cost_entry_id, recorded_at`.

Keys: `(shop_id, resolution_id)`, FK to `operations(shop_id, operation_id)`. A deferred `assert_inventory_source` branch proves the row, the cost entry, the payload and the actor agree (same pattern as the opening cost fact, including lineage: payload resolution id, product, actor, entry linkage).

## 4. Ledger effect and conservation

New entry purpose `cost_resolution` on `private.inventory_cost_entries`: **quantity 0**, `costed +k`, `uncosted -k`, `value +v` (known). Quantity on hand does not change; units only move between the two pools of the same product.

Ledger objects that must change (this is why the change is not small):
- `inventory_cost_entries_entry_purpose_check`, `..._purpose_shape_ck`, `..._quantity_direction_ck`, `..._cost_state_shape_ck`, `..._value_direction_ck` rewritten to admit the one new shape (costed and uncosted non-zero with opposite signs, quantity zero, value non-negative);
- `quantity_conservation_ck` already holds (`quantity = costed + uncosted`: `0 = k + (-k)`);
- `validate_inventory_cost_entry_provenance` gains a `cost_resolution` branch (today it validates only `inventory_movement` and `sale_snapshot`);
- `private.cost_position`, `owner_inventory_valuation_v1` (1d) and `owner_financial_position_v1` (4c) must sum the new purpose (they already sum `cost_adjustment`; the new purpose is added beside it);
- a new registered cost writer row in `private.inventory_cost_registered_writers` for `public.inventory_cost_resolve(jsonb)`; the registry is immutable, so this is a migration that adds the row through its documented path;
- conservation manifest and fixture, operation-type registry (append-only, version 1), execution policy and its pinned fingerprint, no-external-effect classifier, C1-C7 fingerprint repin if a pinned function is patched, TypeScript `OPERATION_TYPE_REGISTRY` and payload schema.

**Cost-ledger conservation invariants** (asserted in the deferred check and in tests):
- per product, `costed + uncosted = quantity on hand` before and after;
- `sum(value)` of the known pool rises by exactly `v` and nothing else changes;
- the product's total on-hand quantity from the movement ledger is unchanged;
- no existing entry, movement, sale snapshot or sale cost row is read-modify-written.

## 5. Concurrency and locking

The resolution consumes and produces the same per-product pool that `cost_plan_issue` (sales, write-offs) and `cost_post_movement` read and extend under the product lock. It must take the **same lock, in the same order** as those writers (product row `FOR UPDATE`, then the cost-position read) so it serializes with concurrent sales, receipts, write-offs and counts; the lock-audit suite 471 enumerates writers and must be extended to include it. Two concurrent resolutions for the same product serialize; the second sees a different position and gets `position_changed` unless it was prepared against the new state. A sale committing between the Owner's read and the write changes the pool and is caught by the stale check, never silently merged.

## 6. Units already sold, known and unknown pools

The pools are anonymous: a sale draws pro-rata from the product's single pool (`cost_plan_issue`), recording its known and unknown parts in an immutable `sale_snapshot`. Therefore:
- **Units already sold are never touched.** Their snapshots stay UNKNOWN or PARTIAL forever (D5). A period that contains them keeps `PARTIAL_COST_COVERAGE`, and the covered-sales measure (D6) keeps excluding those sales and discloses the gap.
- Only units **currently on hand and currently unknown** can be resolved (`k <= uncosted`). The Owner cannot resolve more than exists, and cannot resolve negative or sold units.
- Because the pool is pro-rata, resolving `k` unknown units raises the known fraction of the pool; **future** sales draw cost from the new composition. This is a prospective effect only. The Owner is told so in the UI: "This does not change past sales or past profit."
- Modelling caveat for reviewers: pool membership has no unit identity, so "which" unknown units are resolved is an accounting convention (the remaining unknown pool), not a physical claim. The evidence text is the audit trail for why the cost applies to the stock on hand.

## 7. Provenance and evidence

Evidence is mandatory text (the same rule as opening cost: 1 to 500 characters, trimmed, no control characters). The fact row records who (`actor_user_id`), when, in which session, the exact position the Owner approved, and the resulting cost entry. A future extension may attach a document reference; it is out of scope here and not needed for the first version. The Owner UI shows a read-only history per product: quantity, total paid, evidence, who and when.

## 8. Idempotency

Standard operation envelope: unique `(shop_id, operation_id)`, semantic hash replay, and `(shop_id, resolution_id)` unique. An exact replay returns the original result and writes nothing. The same `resolutionId` with a different payload is a conflict. A retry after an unclear network result is safe because the stale-check position either still matches (applies once) or has moved because the first attempt already applied (replay returns the original).

## 9. Financial Performance effects

- **Past periods:** unchanged. No sale, correction or refund is re-costed; `profitability_period_facts` for past periods returns the same figures after a resolution as before it (a property test asserts it, in the style of the opening-cost history test).
- **Current and future periods:** sales after the resolution draw a higher known fraction, so more future sales are fully costed and the covered-sales measure (D6) rises prospectively. Overall gross profit becomes available again only for periods whose every required event is covered.
- **Valuation and financial position:** known value increases by `v` and the unknown quantity falls by `k`; the valuation reader's `PARTIAL` to `COMPLETE` transition happens when `uncosted` reaches zero.
- **Inventory losses and write-offs:** unaffected for past movements; future write-offs of resolved units are costed.
- `profitability_period_facts` is **not edited** by this operation; test 476's "reader does not reference `cost_adjustment`" stays valid because the new purpose is a different one that the profitability reader also does not read.

## 10. Authorization and shop isolation

Owner role only (membership checked inside the RPC, same as the cost writers); Workers refused. `search_path=''`, SECURITY DEFINER, `authenticated` execute only; trusted-execution tokens identical to the other inventory writers; every read and write keyed by `shop_id`; RLS on the fact table limits reads to the shop's Owner. The operation cannot be issued for another shop's product (the product row lookup is shop-scoped and a miss is `product_not_found`).

## 11. Refusals

`not_authorized`, `costing_not_active`, `product_not_found`, `product_not_physical`, `invalid_payload`, `position_changed`, `exceeds_unknown_stock`, `shop_on_hold`, `session_not_current` (reuse the existing session rule: current OPEN or ACTIVE session, not closing).

## 12. Required tests

New pgTAP suite: happy path per basis; exact conservation per §4; stale position; `k` bounds (zero, equal to, above uncosted); mixed pools; units already sold unchanged and past profitability byte-identical; subsequent sale draws the new composition; concurrent resolution versus concurrent sale and versus another resolution (separate committed-race fixture that is cleaned afterwards); replay and conflicting replay; Worker refusal; cross-shop attempt; every immutability and source-guard bypass; deferred-check tamper cases. Regression: suites 130, 457, 470 to 476, 481, 491, 496, 549 to 557, and the operation-version and execution-policy capability checks.

## 13. Alternatives considered

- **Option A only (this branch's cost-aware opening):** fixes new stock, leaves existing unknown stock unresolvable. Adequate for products introduced from now on; insufficient for the stock already recorded unknown (the Sunlight bar case).
- **Re-costing history or editing snapshots:** rejected by D5; would break immutability and every previously reported figure.
- **Re-using `cost_adjustment`:** impossible by design (zero quantity, cannot reclassify) and would blur a value-only purpose with a pool-moving one; a separate purpose keeps readers and constraints explicit.

## 14. Questions for the reviewer

1. Is the stale-check on the full position (costed, uncosted, value) the right granularity, or should it be a monotonically increasing per-product position version?
2. Should `k` be allowed to resolve units while a sale/correction/refund for the product is still in flight in another session, or must the shop be quiescent (no non-terminal inventory operations for the product)? The proposal relies on the product lock plus the stale check.
3. Is mandatory free-text evidence enough provenance for the first version, or must a document/attachment reference be required before an amount is accepted?
4. Does the C1-C7 boundary require pinning any additional function that this change patches (`cost_position`, the provenance trigger)?
