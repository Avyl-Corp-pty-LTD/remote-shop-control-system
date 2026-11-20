# Covered-sales gross profit: exact aggregation contract (decision D6)

Status: **proposal for independent review. No reporting backend has been changed.** Nothing here may be implemented until the contract below is approved.

Source of truth read for this contract: `private.profitability_period_facts(uuid,text,date)` and `public.owner_report_profitability_v1(uuid,text,date)` as deployed by the migration chain up to `20261121120000`; `docs/investigations/post-activation-costing/REPORT.md` §4 and §8; suites 476 and 481.

## 1. Problem

`profitability_period_facts` is all-or-nothing per period. If **any** required physical movement event in the period (`sale`, `correction_replace`, `correction_restore`, `refund_restore`) has no KNOWN cost entry, `availability` becomes `PARTIAL_COST_COVERAGE` and `physicalCogsCents` and `physicalProductGrossProfitCents` are null for the whole period. One unknown-cost product therefore hides profit on products that are fully costed. The CEO decision (D6) is to add a clearly labelled measure for the sales that **are** fully costed, without ever presenting it as total shop profit.

## 2. What does not change

- The existing `cost`, `grossProfit`, `revenue`, `inventoryLosses`, `reconciliation` blocks keep their exact semantics. Overall gross profit stays **unavailable** unless every required event in the period is covered (`availability = AVAILABLE`).
- No ledger table, immutable entry or sale snapshot is touched. This is a reader-only addition (D5: no re-costing of history).
- Digital services carry no cost and stay outside both measures, as today (`disclosure: "Excludes digital services"`).

## 3. Definitions

**Sale group.** The unit of inclusion is the **original sale** (`public.sales.id`) together with everything linked to it: its `sale_lines`, every `correction` amendment against it (`sale_amendments.amendment_kind='correction'`, via `sale_amendment_lines.original_sale_line_id` / `original_amendment_line_id` chains), and every refund (`private.sale_refund_completions` joined to `sale_amendments.amendment_kind='refund'`). Never a line, never a single event.

**Physical cost events of a group** are all `public.inventory_movements` rows of `movement_type` in (`sale`, `correction_replace`, `correction_restore`, `refund_restore`) with `product_kind='physical'` that belong to the group through `sale_line_id` or `sale_amendment_line_id`, **across the group's whole lifetime, not only the reporting period**. (A refund in this period of a sale from a prior period belongs to the group; the prior sale's cost must be known for the group to qualify, exactly as `REFUND_ORIGINAL_COST_UNKNOWN` already requires for the overall measure.)

**Fully costed event.** The event has a row in `private.inventory_cost_entries` with `entry_purpose='inventory_movement'`, `cost_state='KNOWN'`, `value_minor_numerator is not null`, **and** `movement.recorded_at >= activated_at`. This is the existing coverage predicate (`covered_count`) reused verbatim.

**Covered group.** A group is covered if and only if **all** of the following hold:
1. every physical cost event of the group is fully costed (no UNKNOWN, no PARTIAL, no missing entry, none before activation);
2. no required movement is missing (the existing `missing_sales` / `missing_corrections` / `missing_refunds` tests, evaluated per group, are all zero);
3. for every refund line in the group, the original acquisition cost movement is KNOWN (`unknown_refund_originals` evaluated per group is zero);
4. the group has at least one physical sale line (a purely digital sale is not part of this measure);
5. no integrity check R-P1 to R-P7 is in mismatch for the period (if the period is in `INTEGRITY_ERROR`, the covered measure is `INTEGRITY_ERROR` too: it never papers over a broken ledger).

A group with **any** unknown, partial, pre-activation, missing or unverifiable physical event is **excluded entirely**. Its known-cost lines are not counted, its revenue is not counted, and nothing about it contributes to covered COGS.

**In-period contribution of a covered group.** Exactly the amounts the existing reader already attributes to the period, restricted to the group:
- revenue: `sale_lines.line_total_cents` of physical lines of sales whose `shop_session_id` is in the period, plus `sale_amendment_lines` of correction events whose `event_session_id` is in the period (`reversed` negative, replacement positive), minus refund `reversed` lines whose `sale_refund_completions.event_session_id` is in the period. Physical lines only.
- COGS (exact, sub-minor): `-sum(value_minor_numerator*1000000/value_minor_denominator)` over the group's physical cost events whose **movement session** is in the period, by `movement_type`, with the same sign handling as `sale_cost_subminor + correction_replace_subminor + correction_restore_subminor + refund_restore_subminor`.

Revenue and COGS for the group are therefore computed from the **same group set** by one query over one snapshot (the function is `STABLE`; one statement snapshot).

## 4. Output (additive; nothing existing is renamed)

New object `coveredSales` on the profitability response:

| Field | Meaning |
|---|---|
| `availability` | `AVAILABLE`, `NO_COVERED_SALES`, `NOT_ACTIVATED`, `INTEGRITY_ERROR` |
| `scope` | constant `"fully_costed_sales_only"` (the client must render this, never infer it) |
| `includedSaleCount` / `excludedSaleCount` | whole sale groups with at least one in-period physical contribution |
| `coveredRevenueCents` | physical net revenue of covered groups, in cents (string) |
| `coveredCogsCents` | rounded half-even once over the summed exact sub-minor of covered groups (same rounding as `rounded_cogs`) |
| `coveredGrossProfitCents` | `coveredRevenueCents - coveredCogsCents` |
| `coveredMarginPercent` | same rule as overall margin: null when covered revenue is zero or negative |
| `excludedPhysicalRevenueCents` | physical net revenue of excluded groups, in cents |
| `coverageRevenueBasisPoints` | covered revenue / (covered + excluded revenue), integer basis points, null when the denominator is zero |
| `excludedReasons[]` | `{reason, saleCount}` using the existing reason codes (`UNKNOWN_COST`, `PARTIAL_COST`, `MOVEMENT_COST_ENTRY_MISSING`, `PRE_ACTIVATION_EVENT`, `REQUIRED_MOVEMENT_MISSING`, `REFUND_ORIGINAL_COST_UNKNOWN`, `REFUND_RESTORATION_COST_UNKNOWN`); a group counts once under its first reason in that fixed order, so counts sum to `excludedSaleCount` |
| `disclosure` | fixed text: gross profit on fully costed physical sales only; excludes digital services; not total shop profit |

Excluded COGS is **never** shown or estimated. There is no extrapolation and no "estimated total profit".

## 5. Reconciliation invariants (new checks, added to the reconciliation block)

- **R-P8 (partition):** `coveredRevenueCents + excludedPhysicalRevenueCents = revenue.physicalNetSalesCents`. Every physical rand of revenue is in exactly one of the two groups.
- **R-P9 (equality at full coverage):** when the overall `cost.availability = 'AVAILABLE'`, `coveredRevenueCents = physicalNetSalesCents`, `excludedSaleCount = 0`, and the exact covered sub-minor equals `cost.exactSubminor`, so covered gross profit equals overall gross profit exactly.
- **R-P10 (subset):** `includedSaleCount + excludedSaleCount` equals the number of distinct sale groups with an in-period physical contribution.
- Test 476's assertion that the reader does not reference `cost_adjustment` stays true.

## 6. Authorization, shop isolation, performance

- Same entry point and same gate as today (`owner_report_profitability_v1`): Owner-only, shop-scoped by `p_shop_id`, the same session/period resolution (`owner_report_period_v1`), the same 10 s statement timeout. No new grant, no new SECURITY DEFINER signature beyond an internal `private` helper (suite 130 manifest to be checked).
- Every join is keyed by `shop_id`. The group key is `(shop_id, original sale id)`.
- If the covered query cannot finish inside the timeout the whole report fails as it does today; it never returns a partial covered figure.

## 7. Client rules

- Label: "Gross profit on fully costed sales". Subtitle states the coverage ("X of Y sales; Z% of sales value") and the excluded revenue in rand.
- Shown only beside, never instead of, the overall figure. When overall gross profit is unavailable the page says so first, then offers the covered measure.
- Never titled "Gross profit", "Profit" or "Shop profit"; never summed with another measure; no chart of totals built from it.
- The reasons list is shown in plain language with the count, and links the Owner to where cost can be supplied for new stock (Stock, opening stock) or explains that older unknown stock cannot be re-costed (D5).

## 8. Test plan (pgTAP on a disposable stack, plus Vitest)

1. Mixed period: A fully known, B unknown, C partial (pool split), D mixed lines (one known, one unknown). Covered = A only; D excluded entirely; covered revenue and COGS are A's; excluded revenue = B + C + D; R-P8 holds.
2. All known: covered equals overall (R-P9), including margin and rounding residual.
3. Linked events: refund and correction of a known sale stay in the group; refund of a sale with an unknown original excludes the group; a refund in the period of a prior-period known sale is included in this period's covered figures.
4. Pre-activation sale excluded (`PRE_ACTIVATION_EVENT`); missing movement excluded; integrity mismatch yields `INTEGRITY_ERROR` for covered too.
5. Digital-only sale not counted; mixed physical and digital sale counts only its physical lines.
6. Rounding: group sums with sub-cent exact values round once over the covered sum.
7. Shop isolation (another shop's sale never enters) and Worker refusal.
8. Property check: for random fixtures, covered + excluded revenue always equals physical net revenue.
9. Existing suites 476, 481, 496 unchanged except where they assert the response key set (additive key).

## 9. Questions for the reviewer

1. Is the **whole-lifetime** group rule (a refund of an old sale needs the old sale's cost known) correct, or should an in-period refund of an out-of-period group be excluded from the period's covered figure instead? This proposal chooses inclusion with the lifetime rule because it matches `REFUND_ORIGINAL_COST_UNKNOWN`.
2. Is an additive `coveredSales` key acceptable under `definitionVersion = 1`, or must the reader version bump (the TypeScript golden `owner-financial-performance-golden.ts` and the web schema pin the key set)?
3. Is "first reason in a fixed order" an acceptable exclusion-reason attribution, or should a group count under every reason it has (counts then do not sum to the excluded count)?
