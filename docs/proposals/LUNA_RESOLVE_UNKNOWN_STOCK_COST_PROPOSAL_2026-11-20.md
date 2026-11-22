# Resolve unknown stock cost: bounded, immutable operation (decision D4)

Status: **revision 2, for independent re-review. Not implemented.** Per D4 nothing is built until the exact contract below is approved. Per D5 the operation is prospective only and re-costs nothing historical.

Revision 2 answers the first independent review (CHANGES REQUIRED): a monotonic position version replaces reliance on the value triple, the exact lock order and re-checks are specified, the ledger entry shape is defined against every CHECK constraint, provenance is bound by a deferred cross-check, the quantity bound is the ledger's 12 digits, the effect on whole sale groups is stated, and the writer-registry row is dropped.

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
  expectedPosition: {                       // what the Owner saw
    entryCount:            string,          // number of cost entries of this product: strictly increases with every append
    costedThousandths:     string,          // current costed units
    uncostedThousandths:   string,          // current unknown units
    valueSubminor:         string           // current known value, sub-minor
  },
  resolveQuantityThousandths: string,       // k, 1 .. uncosted, at most 999999999999
  totalCostCents:            string,        // v: total paid for these k units, 1..99999999999; "0" only with basis known_zero
  basis:                     "known" | "known_zero",
  evidence:                  string         // trimmed (spaces), 1..500 characters, no control characters
}
```

`entryCount` is the monotonic position version: `private.inventory_cost_entries` is append-only and immutable, so the count of a product's entries can only grow. A sale and a receipt that return the three pool values to the same triple still advance `entryCount`, so the Owner's approval is never accepted against a state that changed in between (no ABA). The three values stay in the payload so the screen the Owner approved is exactly what is verified. There is no "unknown" basis (that would be a no-op) and no per-unit price: the Owner states the total paid for the k units, as in D3.

**Server rules, in this exact order, inside one transaction** (the same order as every existing cost writer; `cost_capture_movement` takes only the shared gate, and the writers take the session and product locks before it):

1. Operation claim, then Owner membership check (not_authorized otherwise).
2. Lock the **current shop session** `FOR KEY SHARE`.
3. Lock the **product row `FOR UPDATE`** (single product, so no ascending-order hazard; if a later version allows several products they are locked in ascending id order).
4. Take the **shared cost-gate advisory lock** `pg_advisory_xact_lock_shared(private.cost_gate_key(shop_id))`. Activation holds this exclusively, so a resolution can never interleave with activation.
5. **Re-check after the locks**, never before: shop is costing-activated (`costing_not_active`); the current session is OPEN or ACTIVE and not closing, and no closing isolation applies; no shop hold is placed (`shop_on_hold`). This removes any time-of-check/time-of-use gap.
6. Read `cost_position` and the product's cost-entry count **fresh in this statement**. If `entryCount` or any of the three position values differs from `expectedPosition`, refuse `position_changed`.
7. Require `0 < k <= uncosted_milli` and `k <= 999999999999` (`exceeds_unknown_stock`); `v` within range; basis rules; evidence rules.
8. Insert exactly one immutable fact row (§3) and exactly one immutable cost entry (§4). Nothing else changes.

A sale that commits first changes `entryCount`, so the approval goes stale; a sale that waits at step 3 runs after the resolution and draws the new composition. The lock-audit suite 471 is extended to assert this order for the new writer.

## 3. Fact table

`public.inventory_cost_resolutions` (immutable, guarded by `guard_inventory_fact`, no-truncate, RLS Owner-read, no write grants), one row per accepted operation:

`shop_id, resolution_id, product_id, operation_id, shop_session_id, actor_user_id, basis, resolved_quantity_milli, total_cost_cents, evidence, position_before (entry_count, costed, uncosted, value), cost_entry_id, recorded_at`.

Keys: `(shop_id, resolution_id)`, FK to `operations(shop_id, operation_id)`. A dedicated `cost_resolution` branch in `validate_inventory_cost_entry_provenance` (its fallback today only checks `source_id = operation_id`, which would not prove the entry matches the fact) and a **deferred cross-check** in `assert_inventory_source` verify that the cost entry, the fact row and the accepted operation payload agree on shop, product, actor, operation, session, resolved quantity, basis, amount and `cost_entry_id`, and that `position_before` equals the position implied by the entries before this one (same lineage pattern as the opening cost fact).

## 4. Ledger effect and conservation

New entry purpose `cost_resolution`. **Exact representation** of one entry (all denominators 1, `value_minor_denominator` 1000000 as for the existing sub-minor scale):

| Column                                               | Value                                                                                          |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `entry_purpose`                                      | `cost_resolution`                                                                              |
| `quantity_numerator`                                 | `0` (units on hand do not change)                                                              |
| `costed_quantity_numerator`                          | `+k`                                                                                           |
| `uncosted_quantity_numerator`                        | `-k`                                                                                           |
| `cost_state`                                         | `PARTIAL` (the entry moves units between pools; it is neither wholly known nor wholly unknown) |
| `value_minor_numerator`                              | `+v * 1000000` (value added to the known pool)                                                 |
| `movement_id`, `movement_ledger_seq`, `sale_line_id` | null                                                                                           |
| `source_kind`, `source_id`                           | `cost_resolution`, the resolution id                                                           |
| `operation_id`, `shop_session_id`, `actor_user_id`   | the accepted operation's                                                                       |

Against the existing CHECK constraints, which today reject this shape (`quantity_direction_ck` requires both pool deltas to be zero when quantity is zero, and `value_direction_ck` rejects a positive value when quantity is zero), these are rewritten to admit **only** this shape in addition to what they admit now:

- `inventory_cost_entries_entry_purpose_check` (inline domain) and `..._purpose_shape_ck`: add `cost_resolution` with the column pattern above (no movement, no sale line, source kind fixed, `activation_id` present);
- `..._quantity_direction_ck`: for `cost_resolution` only, `quantity = 0`, `costed > 0`, `uncosted < 0`, `costed = -uncosted`;
- `..._cost_state_shape_ck`: `cost_resolution` must be `PARTIAL` with a non-null value;
- `..._value_direction_ck`: for `cost_resolution` only, a non-negative value with zero quantity;
- `..._quantity_conservation_ck` already holds (`0 = k + (-k)`); `exact_integer_ck` and `value_pair_ck` hold.

Other objects that change (this is why the change is not small):

- `validate_inventory_cost_entry_provenance` gains the `cost_resolution` branch (§3);
- **Reader inclusion rule (exact).** `private.cost_position`, `private.cost_report_positions` (used by `owner_inventory_valuation_v1`, 1d) and the position sums behind `owner_financial_position_v1` (4c) currently sum quantity and value over `entry_purpose in ('inventory_movement','cost_adjustment')`. Each is changed to `in ('inventory_movement','cost_adjustment','cost_resolution')`, so a `cost_resolution` entry is included **exactly once** in the costed-quantity, uncosted-quantity and value sums, and in no other sum. Because the entry has zero net quantity, `quantity = costed + uncosted` still holds per product and nothing is double counted. **Purpose filters elsewhere are retained:** profitability keeps reading only `entry_purpose = 'inventory_movement'`, and sale-cost planning keeps its own filters. A conservation test shows one resolution changes the costed pool by `+k`, the uncosted pool by `-k`, total on-hand stock by `0` and the known value by `+v`, in every position reader;
- operation-type registry (append-only, version 1), execution policy and its pinned fingerprint, no-external-effect classifier, conservation manifest and fixture, TypeScript `OPERATION_TYPE_REGISTRY` and payload schema, and the sync-contracts golden vectors;
- the C1-C7 boundary fingerprint is repinned for **every** pinned function the migration patches (derived from the migration and the capability checks, not assumed: at least `operation_execution_policy`, `assert_inventory_source`, and any other member of the pinned list that is edited);
- **No row is added to `private.inventory_cost_registered_writers`.** That registry is read only by `cost_activation_preflight` to audit functions that insert `inventory_movements` before activation; the resolution writer inserts no movement and runs only after activation, so a row would claim an invariant that does not apply. Source and provenance validation (§3) is the control instead.

**Cost-ledger conservation invariants** (asserted in the deferred check and in tests):

- per product, `costed + uncosted = quantity on hand` before and after;
- the known pool's value rises by exactly `v`, nothing else changes;
- the product's on-hand quantity from the movement ledger is unchanged;
- no existing entry, movement, sale snapshot or sale cost row is touched.

## 5. Concurrency and locking

Specified exactly in the numbered server rules of §2 (operation claim, session `FOR KEY SHARE`, product `FOR UPDATE`, shared cost gate, re-checks after the locks, fresh position read). It serializes with concurrent sales, receipts, write-offs, counts and activation. Two concurrent resolutions for the same product serialize; the second sees a changed `entryCount` and gets `position_changed`. There is no shop-wide quiescence requirement: the product lock, the shared gate and the monotonic version make the interleaving safe. Concurrency tests (committed-race fixtures, cleaned afterwards) cover: resolution versus sale (both orders), versus receipt, versus write-off, versus another resolution, and versus activation (impossible after activation; asserted).

## 6. Units already sold, known and unknown pools

The pools are anonymous: a sale draws pro-rata from the product's single pool (`cost_plan_issue`), recording its known and unknown parts in an immutable `sale_snapshot`. Therefore:

- **Units already sold are never touched.** Their snapshots stay UNKNOWN or PARTIAL forever (D5). A period that contains them keeps `PARTIAL_COST_COVERAGE`, and the covered-sales measure (D6) keeps excluding those sales and discloses the gap.
- Only units **currently on hand and currently unknown** can be resolved (`k <= uncosted`). The Owner cannot resolve more than exists, and cannot resolve negative or sold units.
- Because the pool is pro-rata, resolving `k` unknown units raises the known fraction of the pool; **future** sales draw cost from the new composition. This is a prospective effect only. The Owner is told so in the UI: "This does not change past sales or past profit."
- **Whole sale groups (D6):** a sale group already containing an UNKNOWN or PARTIAL event stays excluded from the covered-sales measure forever, even if a later refund or correction attaches to it after a resolution. Only **new** sale groups whose events are all fully costed gain inclusion. Overall period gross profit stays unavailable while any required event in the period remains uncovered.
- Modelling caveat for reviewers: pool membership has no unit identity, so "which" unknown units are resolved is an accounting convention (the remaining unknown pool), not a physical claim. The evidence text is the audit trail for why the cost applies to the stock on hand.

## 7. Provenance and evidence

Evidence is mandatory text (the same rule as opening cost: 1 to 500 characters, trimmed, no control characters). The fact row records who (`actor_user_id`), when, in which session, the exact position the Owner approved, and the resulting cost entry. Evidence is the Owner's **assertion**, stored immutably with actor, time, session, quantity and amount; the UI labels it as such and never presents it as verified documentary evidence. A future extension may attach a document reference; it is out of scope for the first version. The Owner UI shows a read-only history per product: quantity, total paid, evidence, who and when.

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

## 14. Decisions taken from the first review (for confirmation)

1. Stale-check: the three-value position **plus** a monotonic `entryCount`.
2. No shop-wide quiescence; serialization is at the product lock and the shared gate, with re-checks after the locks.
3. Free-text evidence is the Owner's assertion and is sufficient for version 1; documents are a later extension.
4. C1-C7 pins are derived from the actual migration and capability checks.

## 15. Remaining questions

1. Is `cost_state = PARTIAL` the right classification for a pool-moving entry, or should the shape constraint introduce a dedicated state? `PARTIAL` is proposed because every reader already treats it as "not wholly known" and none maps it to a sale-cost semantic for a zero-quantity entry; the reviewer should confirm no reader joins `PARTIAL` to movements for this purpose (readers key on `entry_purpose='inventory_movement'` for profitability).
2. Does any existing reader sum `costed_quantity_numerator` across all purposes in a way that would double count a pool-moving entry (they must count `quantity = costed + uncosted` per entry, and this entry nets to zero)?
