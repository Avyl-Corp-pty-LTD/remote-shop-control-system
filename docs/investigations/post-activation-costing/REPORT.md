# Post-activation product costing: investigation report

Date: 2026-11-20. Branch: `investigate/luna-post-activation-costing` (read-only; from `feature/luna-owner-costing-valuation-ux`).
Scope: how LUNA costs a physical product introduced **after** shop-level costing activation (the "Sunlight bar" case).
Nothing here changes any database, migration or application code. The only artifacts are this report, `repro.sql` and `repro-output.txt`.

How the evidence was produced: effective function definitions were read from the isolated disposable database (228 migrations, empty, current). Scenarios A to E were run by `repro.sql` inside one transaction that is rolled back (verified: 0 shops and 0 activations remain). No preview, hosted or shared database was touched.

## 1. Root cause of the Sunlight bar condition

After activation, the Owner added the product and recorded **opening stock of 50** through `public.inventory_opening_balance`. That writer takes **no cost input**. When its movement is inserted, the cost trigger (`private.cost_capture_movement` → `private.cost_post_movement`) runs because the shop is activated, and for `movement_type = 'opening_balance'` the posting policy is `unknown_opening` (`private.cost_posting_policy`): the code path is literally `u := q` ("These writers carry no authoritative cost input: the quantity is classified unknown"). So 50 units enter the ledger as **UNKNOWN** cost.

Nothing can attach a cost afterwards:

- `inventory_costing_declaration_save_v1` refuses for an already-activated shop (`costing_already_active`). Its **session** rule is separate: since migration `20261120100000` it accepts an OPEN or ACTIVE session; the activation refusal is unchanged.
- `inventory_opening_balance` refuses a second opening for the product (`opening_already_initialized`).
- No writer exists for the reserved `cost_adjustment` ledger purpose, and its shape cannot reclassify units anyway (section 3).
- The Owner "emergency cost attention" list is read-only; nothing resolves it.

The screen text the CEO saw is accurate but incomplete: "Costing is active... new stock takes its cost from purchase receipts" (`ActivateCostingCard.tsx:194`) and "To record costs on future stock, add them when you record purchases in Procurement" (`ownerCostingCopy.ts:96`). That guidance is true only for stock that arrives through a purchase receipt, not for opening stock.

## 2. Current behaviour (source-grounded and reproduced)

| Question                          | Answer                                                                                                                                                                                                                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product creation after activation | `create_product` has no costing hook. A physical product has no inventory until an opening line exists. `create_sale` and `purchase_receive` refuse an uninitialized product (`inventory_not_initialized`).                                                                                                |
| How a product is initialized      | `inventory_opening_balance`: Owner-only, one opening per product (existing movements or opening lines, plus a unique constraint), allowed in the **current** session when it is OPEN or ACTIVE (a closing or non-current session is refused). A **zero** opening initializes the product with no movement. |
| Stock with a known cost           | Only `purchase_record` (Owner, current session; optional `lineCostCents` per line) followed by `purchase_receive` (Owner or Worker, **active/trading session required**). The receipt movement takes its cost share from `purchase_line_costs`. No cost on the line means UNKNOWN.                         |
| Worker emergency purchase         | `purchase_record_emergency_v2`: cost optional; unknown when omitted; surfaces in `list_emergency_cost_attention` with no resolver.                                                                                                                                                                         |
| Count-adjustment increases        | `stock_reconciliation_decide` increases are also classified unknown (`pool_issue_or_unknown_increase`).                                                                                                                                                                                                    |
| Sale cost                         | A sale draws from the product's **single pool** pro-rata (`cost_plan_issue`): known and unknown units are not distinguished by identity. The sale's frozen `sale_snapshot` records the known/unknown split.                                                                                                |

## 3. Does the financial contract already support costing a new product?

**Yes, but only through the purchase path, which is the wrong shape for the requirement.** Reproduced in `repro-output.txt`:

- **A. New product, zero stock, then a costed receipt**: works. Zero opening, `purchase_record` with `lineCostCents=25000` for 50, `purchase_receive`: a KNOWN entry of 50 units worth R250.00, and a later sale of 10 is KNOWN at R50.00 COGS. It needs three operations across two screens and a **trading session** for the receipt.
- **B. New product with opening stock 50**: UNKNOWN (the Sunlight bar). The status reader reports `ACTIVE` while `missingDeclarations` counts the new products, a readiness quirk that must not be shown as a blocker in an ACTIVE shop.
- **C. Unknown stock already recorded**: no way to attach cost. Declaration refused (`costing_already_active`); a second opening refused; recording a purchase naming the product creates only an order, so the 50 stay unknown.
- **D. Units already sold**: a sale of 20 unknown units freezes an UNKNOWN `sale_snapshot` (immutable). A declaration for the remaining 30 is refused. Past sales cannot be re-costed without amending immutable snapshots; no mechanism or contract exists for that.
- **E. Mixed**: receiving 20 units at R100.00 total beside 30 unknown units gives a pool of 20 known and 30 unknown. A sale of 10 is split pro-rata into 4 known (R20.00) and 6 unknown, recorded as a `PARTIAL` entry; the position becomes 16 known (R80.00) and 24 unknown.

Why a resolution of existing unknown units cannot be a small change: `private.inventory_cost_entries` is immutable (triggers `inventory_cost_entries_immutable` and no-truncate) and its CHECK constraints fix the only allowed shapes. A `cost_adjustment` entry must have quantity, costed and uncosted all **zero** (`inventory_cost_entries_purpose_shape_ck` and `inventory_cost_entries_quantity_direction_ck`), so it can change value but **cannot move quantity from unknown to known**. The purpose exists, is summed by `cost_position`, `owner_inventory_valuation_v1` and `owner_financial_position_v1`, and has **no writer**; test 476 even asserts the profitability reader does not reference it. Reclassification therefore needs a new entry purpose and constraint changes on an immutable financial table.

## 4. Financial Performance consequences

`private.profitability_period_facts` withholds gross profit and COGS for the **whole period** as soon as any required sale event is unknown or partial (`availability = PARTIAL_COST_COVERAGE`). In scenario E (3 sales; 1 fully costed, 1 UNKNOWN, 1 PARTIAL) revenue is shown (R1,000.00) but `physicalCogsCents` and `physicalProductGrossProfitCents` are null, with reasons `UNKNOWN_COST` and `PARTIAL_COST`. This is the correct "no false gross profit" behaviour, but it means one unknown-cost product hides profit for products that **are** fully costed. The valuation reader is honest per product (`COMPLETE` vs `PARTIAL`, known cost only for costed units).

## 5. Options

|                       | A. Cost with opening stock                                                                                                                | B. First stock through a receipt                                | C. Controlled unknown-cost resolution                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| What                  | Opening stock accepts a per-line cost (known total, or explicitly unknown). The cost is captured in the same transaction as the movement. | Zero opening, then order and receive. Exists today.             | Append-only declaration reclassifying a bounded quantity of on-hand unknown units as known.   |
| Feasibility           | High: same pattern as `purchase_line_costs` feeding the receipt movement.                                                                 | Already works.                                                  | Medium to low: new entry purpose, constraint rewrites on the immutable ledger, three readers. |
| Integrity             | Cost known **before the first unit can be sold**; nothing historical is touched; no reclassification.                                     | Same.                                                           | Future-only: sold units stay UNKNOWN forever; needs staleness and bound checks.               |
| UX                    | Matches the requirement: add product, price, quantity, cost, sell.                                                                        | Three operations; **needs trading to receive**. Poor for setup. | Corrective, not the normal path.                                                              |
| DB complexity         | One table, one payload version, one branch in `cost_post_movement`, registry and policy rows.                                             | None.                                                           | High.                                                                                         |
| Historical compat     | Existing openings and v1 payload unchanged (still unknown).                                                                               | n/a                                                             | Existing unknown units can be healed going forward.                                           |
| Financial Performance | New units are KNOWN, so no new coverage gaps.                                                                                             | Same.                                                           | Future sales covered; past sales remain a disclosed gap.                                      |

**A combination is required to cover both prevention and the existing condition.** There is no other supported way to attach cost to units already opened as unknown: a purchase receipt adds stock (and the pool then issues pro-rata), and a write-off or adjustment used to mimic reclassification would misstate inventory events and loss reporting. Option C is therefore the only supported way to reclassify the existing 50 units **in place**; a genuine write-off followed by a replacement receipt at a known cost would produce known-cost stock, but it replaces the units instead of attaching cost to the ones already recorded. A prevents new unknowns for products introduced after activation (the requirement), B remains the restock path, and C is the only way to heal the Sunlight bar's 50 units already recorded (and emergency-purchase or count-increase unknowns). A alone does not fix existing data, because a second opening is refused.

## 6. Proposed smallest compatible change: Option A

Not implemented. Exact contract for approval:

1. **Table** `public.inventory_opening_line_costs` (shop_id, opening_line_id, `cost_basis` `known|unknown`, `line_cost_cents bigint` null when unknown, `evidence text` 1 to 500 chars, `recorded_at`), append-only (the same update/delete/truncate guards as `purchase_line_costs`), Owner-read RLS, no direct write grants.
2. **Payload v2** for `inventory.opening_balance`: each line with quantity > 0 carries `cost` = `{ basis:'known', totalCostCents, evidence }` or `{ basis:'unknown' }`. Cost is refused on a zero-quantity line and refused **before activation** (the declaration flow owns pre-activation costs, so there is never a second cost source). The parser `private.inventory_payload_valid` has no payload-version argument and requires exactly three keys per opening line today, so the RPC must **branch on the claimed operation's payload version** and fail closed: a v1 request that carries a `cost` field is rejected (never silently ignored), and a v2 request that omits `cost` on a stocked line is rejected. v1 without cost keeps today's behaviour (unknown).
3. **Trigger**: `cost_post_movement` for `opening_balance` reads the line cost: known gives `k=q, v=cost*10^6` (the same scale as receipts); unknown or absent gives `u=q`. Entry shape, atomicity, `cost_capture_verify` and immutability are unchanged. No reclassification, no historical rewrite.
4. **Source-integrity plumbing for the new fact table** (all required, none optional):
   - `guard_inventory_fact` integration (migration `20261010010000`): a source mapping, an allowed-operation case and a guard trigger so the table can only be written by the claimed `inventory.opening_balance` operation inside its execute token.
   - Deferred `assert_inventory_source` (migration `20261028011000`): extend its opening-completeness and movement-linkage validation to the cost rows, including zero-quantity openings and the v1/v2 rules.
   - Explicit RLS, grants (no direct writes), append-only and no-truncate triggers, and foreign keys to the opening line.
5. **Operation-version registration and policy**: register `inventory.opening_balance` payload v2 in the operation-type registry (currently v1-only, `20261010012000`); add the Sprint 13.3c no-external-effect classification for v2 (`20261102120000`); add `('inventory.opening_balance', 2)` to `private.operation_execution_policy` with membership required, dependencies `require_empty`, missingSession `terminal_needs_attention`, and **repin the policy and capability fingerprints** (the policy is fingerprinted; see the pin/repin contract in `20261106180000`).
6. **Guards that carry over unchanged**: Owner-only; one opening per product (so cost cannot be changed afterwards); OPEN or ACTIVE current session, **no trading and no new session required**; lock order session then products (the lock audit asserts sorted product locking and must be rerun against the new body); operation idempotency; shop isolation.
7. **Writer registry**: `public.inventory_opening_balance(jsonb)` is **already registered** in `private.inventory_cost_registered_writers` (primary key is the signature; the table rejects UPDATE and DELETE; tests 470 and 472 assert the exact ten-writer list). Because the signature is unchanged, **no registry change is needed**; do not add a second row. Whether the existing registration suffices, or a versioned review mechanism is wanted, is a design question for the review.

Patch style: patch-from-live-definition with fail-closed anchors (as used for activation), forward-only, no edit of applied migrations.

### Option C (only if approved): required objects

New entry purpose `cost_resolution` (quantity 0, costed +k, uncosted -k, value +v); rewrite `inventory_cost_entries_purpose_shape_ck`, `..._quantity_direction_ck` and `..._cost_state_shape_ck`, and add a validation branch to the provenance trigger `validate_inventory_cost_entry_provenance` (today it validates only `inventory_movement` and `sale_snapshot` sources); add the purpose to `cost_position`, `owner_inventory_valuation_v1` (1d) and `owner_financial_position_v1` (4c); a declaration table with product, quantity, total cost, evidence, the expected position (stale check) and operation; Owner-only writer registered as a cost writer; bound `k <= current uncosted on hand`; no change to any sale snapshot; the profitability reader unchanged. Also required (as for Option A): bounded-position and conservation checks, operation-source validation, RLS and grants, immutability and truncate controls, operation-version and policy classification with fingerprint repin. Suites to rerun: 130, 470 to 476, 481, 491, 496, 549 to 552, 457 and the sprint 13.3 conservation manifest.

## 7. Affected objects (Option A)

- Migration (new, forward-only): fact table with its guards, `guard_inventory_fact` and `assert_inventory_source` extensions, trigger patch, operation-version registration, execution-policy row with fingerprint repin, Sprint 13.3c classification.
- RPC: `public.inventory_opening_balance(jsonb)` (version-branching); `private.inventory_payload_valid` (opening v2 shape); `private.cost_post_movement`; `private.operation_execution_policy`; `private.guard_inventory_fact`; `private.assert_inventory_source`. The writer registry is **unchanged** (already registered).
- Readers: stock reader that lists opening lines (to show the cost basis); no change to `cost_position`, valuation, profitability or financial-position math.
- Tests: new pgTAP (known and unknown opening after activation; v1 compatibility and v1-with-cost rejected; v2-missing-cost rejected; pre-activation cost refused; zero-quantity cost refused; Worker refused; second opening refused; replay idempotent; closing session refused; concurrent openings; immutability and source-guard bypass attempts; sale COGS and coverage) plus suites 130 (only if a new SECURITY DEFINER signature is added), 180, 457 (Sprint 13.3 conservation manifest and fixture: the new table must be added), 470 to 476 (including the 471 lock audit), 481, 491, 496, 549, 555 to 557, and the operation-version and execution-policy capability checks.

## 8. Financial Performance (reader-only proposal, separate decision; needs design)

Keep `physicalProductGrossProfitCents` withheld while any required event lacks cost. A **covered-sales** figure is possible without a ledger change, but it must be defined carefully so it can never produce a false profit:

- The cohort is **whole sale events**, not lines: include a sale only if **every** eligible physical line of that sale is fully KNOWN. A sale with one known line and one UNKNOWN or PARTIAL line is excluded entirely (its revenue is never counted against only the known COGS). Revenue and COGS must come from the **same cohort**.
- Corrections and refunds linked to a sale follow that sale: if the original or any linked correction/refund involves an unknown or partial cost, the whole sale is excluded.
- Label it as "gross profit on fully costed sales" with the uncovered count and uncovered revenue, never as the period's gross profit.
  No ledger change; update test 476 (which asserts today's all-or-nothing behaviour) and the Financial Performance copy. Mixed `PARTIAL` events are always excluded.

## 9. UI changes (after approval)

1. Owner Stock opening-stock form: when costing is active, each row with a quantity gets **Total cost paid (R)** and a **Cost unknown** choice with a source field (reuse the declaration entry components); pre-activation keeps the existing declaration flow.
2. Add-product journey: price, quantity, cost, then sell, without a new session, a closing count or a second activation.
3. Costing workspace: replace "new stock takes its cost from purchase receipts" with wording that matches the supported paths; show per-product "Add cost" **only** where a safe declaration exists (Option C approved).
4. Do not present `missingDeclarations` as a blocker in an ACTIVE shop.
5. Financial Performance: show the covered-sales figure and the gap honestly.

## 10. Decisions needed from the CEO

1. Approve Option A (opening stock with cost, payload v2) as the smallest change.
2. Allow a known cost of **R0.00** (free stock), or require a positive cost?
3. Cost entry as **total paid for the quantity** (consistent with declarations and purchases) or per unit?
4. Build Option C now to heal the Sunlight bar and emergency or count-increase unknowns, accepting future-only coverage and a disclosed history gap?
5. Confirm there will be **no** retroactive re-costing of sales already made.
6. Approve the covered-sales Financial Performance reader change.
