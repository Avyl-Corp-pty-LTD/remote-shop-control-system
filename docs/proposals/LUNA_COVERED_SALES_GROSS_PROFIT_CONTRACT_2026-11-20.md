# Covered-sales gross profit: exact aggregation contract (decision D6)

Status: **revision 2, for independent re-review. No reporting backend has been changed.** Nothing here may be implemented until this contract is approved.

Revision 2 answers the first independent review (CHANGES REQUIRED): it versions the response instead of adding a key to a strict v1 schema, defines the group relation precisely, defines in-period membership independent of net amount, fixes the coverage ratio for non-positive revenue, and ties the integrity state to the existing quality fields.

Source of truth read for this contract: `private.profitability_period_facts(uuid,text,date)` and `public.owner_report_profitability_v1(uuid,text,date)` as deployed by the migration chain up to `20261121120000`; `docs/investigations/post-activation-costing/REPORT.md` §4 and §8; suites 476 and 481.

## 1. Problem

`profitability_period_facts` is all-or-nothing per period. If **any** required physical movement event in the period (`sale`, `correction_replace`, `correction_restore`, `refund_restore`) has no KNOWN cost entry, `availability` becomes `PARTIAL_COST_COVERAGE` and `physicalCogsCents` and `physicalProductGrossProfitCents` are null for the whole period. One unknown-cost product therefore hides profit on products that are fully costed. The CEO decision (D6) is to add a clearly labelled measure for the sales that **are** fully costed, without ever presenting it as total shop profit.

## 2. What does not change

- The existing `cost`, `grossProfit`, `revenue`, `inventoryLosses`, `reconciliation` blocks keep their exact semantics. Overall gross profit stays **unavailable** unless every required event in the period is covered (`availability = AVAILABLE`).
- No ledger table, immutable entry or sale snapshot is touched. This is a reader-only addition (D5: no re-costing of history).
- Digital services carry no cost and stay outside both measures, as today (`disclosure: "Excludes digital services"`).

## 3. Definitions

### 3.1 Canonical group relation

The unit of inclusion is the **sale group**, keyed by `(shop_id, sale_id)`. Every row that can carry revenue or cost is assigned to exactly one group through exactly one path:

| Row                                                                                               | Group (sale)                                                                                                                                                  | Product kind used                                                                                                        |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `public.sale_lines`                                                                               | `sale_lines.sale_id`                                                                                                                                          | its own `product_kind`                                                                                                   |
| `public.sale_amendment_lines` (correction or refund)                                              | `sale_amendment_lines.sale_id` (equal to its amendment's `sale_amendments.sale_id`; both columns exist and the amendment line carries its own `product_kind`) | the **line's own** `product_kind` (a correction may change composition, so it is never inherited from the original line) |
| `private.sale_refund_completions`                                                                 | via its `amendment_id` to `sale_amendments.sale_id`                                                                                                           | n/a (event timing only)                                                                                                  |
| `public.inventory_movements` of type `sale`                                                       | `sale_lines.sale_id` through `sale_line_id`                                                                                                                   | `inventory_movements.product_kind`                                                                                       |
| `public.inventory_movements` of type `correction_replace`, `correction_restore`, `refund_restore` | `sale_amendment_lines.sale_id` through `sale_amendment_line_id`                                                                                               | `inventory_movements.product_kind`                                                                                       |

`original_sale_line_id` and `original_amendment_line_id` are mutually exclusive source links used only to find the **original acquisition cost** of a restored line (§3.3 rule 3); they never decide group membership, so a correction of a replacement line, or a refund of a replacement line, stays in the same group as the original sale.

### 3.2 In-period membership (one predicate, used for revenue, counts and the partition)

A group is **in the period** iff it has at least one of:

- a physical `sale_lines` row whose `sales.shop_session_id` is in the period's sessions;
- a physical `sale_amendment_lines` row of a `correction` whose `event_session_id` is in the period;
- a physical `reversed` `sale_amendment_lines` row of a refund whose `sale_refund_completions.event_session_id` is in the period;
- a physical cost movement (`sale`, `correction_replace`, `correction_restore`, `refund_restore`) whose `shop_session_id` is in the period.

Membership is **independent of the net amount**: a group whose in-period revenue nets to zero (a correction that exactly offsets) is still in the period. `includedSaleCount + excludedSaleCount` is the number of in-period groups; the revenue partition (R-P8) uses the same groups. Digital-only rows never create membership.

### 3.3 Covered group

Physical cost events of a group are the movements above across the group's **whole lifetime** (not only the period): a refund in this period of a sale from a prior period belongs to the group, and the prior sale's cost must be known for the group to qualify, exactly as `REFUND_ORIGINAL_COST_UNKNOWN` already requires for the overall measure.

A **fully costed event** is the existing coverage predicate reused verbatim: a row in `private.inventory_cost_entries` with `entry_purpose='inventory_movement'`, `cost_state='KNOWN'`, `value_minor_numerator is not null`, and `movement.recorded_at >= activated_at`.

A group is **covered** iff all hold:

1. every physical cost event of the group is fully costed (no UNKNOWN, no PARTIAL, no missing entry, none before activation);
2. no required movement is missing for any physical sale line, correction line (replacement or reversed with a posted effect) or refund line of the group (the existing `missing_sales`, `missing_corrections`, `missing_refunds` tests evaluated per group);
3. for every refund line of the group, the original acquisition cost movement (found through `original_sale_line_id` or `original_amendment_line_id`) is KNOWN (existing `unknown_refund_originals` logic per group);
4. the group has at least one physical line (a purely digital sale is not part of this measure);
5. the **period is clean**: no reconciliation check R-P1 to R-P7 mismatches and `quality = PASS`. If any check mismatches, the whole `coveredSales` object is `INTEGRITY_ERROR`, whatever `cost.availability` says, so the covered measure never papers over a broken ledger.

Any group with an unknown, partial, pre-activation, missing or unverifiable physical event is **excluded entirely**: its known-cost lines are not counted, its revenue is not counted, nothing about it enters covered COGS. **Groups only gain inclusion if they were never partially costed:** a later resolution of unknown stock (D4) or a refund or correction attached to an old partially costed sale can never make that old group covered, because its already-recorded events stay UNKNOWN/PARTIAL (D5).

### 3.4 In-period amounts of a covered group

Exactly what the existing reader attributes to the period, restricted to the group and to physical lines:

- revenue: physical `sale_lines.line_total_cents` of sales in the period's sessions; plus physical correction lines of events in the period (`reversed` negative, `replacement` positive); minus physical `reversed` refund lines of refund events in the period;
- COGS (exact, sub-minor): `-sum(value_minor_numerator*1000000/value_minor_denominator)` over the group's physical cost events whose **movement session** is in the period, with the same movement-type sign handling as `sale_cost_subminor + correction_replace_subminor + correction_restore_subminor + refund_restore_subminor`.

Revenue and COGS come from the **same group set**, in one statement over one snapshot (the function is `STABLE`).

## 4. Output: a new versioned reader (v1 is untouched)

`ownerProfitabilityReportV1Schema` and the reconciliation schema are `.strict()` and pin exactly R-P1 to R-P7, so an added key under `definitionVersion: 1` would be rejected by deployed clients. Therefore:

- **`public.owner_report_profitability_v2(uuid,text,date)`** is added; `owner_report_profitability_v1` and its schema, route and golden are unchanged and keep working.
- v2 returns `definitionVersion: 2`: every v1 field with identical semantics, plus the `coveredSales` object and reconciliation checks **R-P8, R-P9, R-P10** (the reconciliation object lists R-P1 to R-P10).
- The web client moves to v2 together with its new schema, route pin and golden fixture in one change. The v1 schema file stays for the existing contract tests.
- The `NO_SESSIONS_IN_PERIOD` early return is defined: `coveredSales = {availability:'NO_SESSIONS_IN_PERIOD', scope, includedSaleCount:0, excludedSaleCount:0, all cents "0", coveredMarginPercent:null, coverageBasisPoints:null, excludedReasons:[]}` and R-P8 to R-P10 are `NOT_APPLICABLE`.
- `NOT_ACTIVATED` shops return `availability:'NOT_ACTIVATED'` with null figures.

`coveredSales` fields:

| Field                                     | Meaning                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `availability`                            | `AVAILABLE`, `NO_COVERED_SALES`, `NO_SESSIONS_IN_PERIOD`, `NOT_ACTIVATED`, `INTEGRITY_ERROR`                                                                                                                                                                                                                                              |
| `scope`                                   | constant `"fully_costed_sales_only"`; the client renders it, never infers it                                                                                                                                                                                                                                                              |
| `includedSaleCount` / `excludedSaleCount` | in-period groups (§3.2) that are covered / not covered                                                                                                                                                                                                                                                                                    |
| `coveredRevenueCents`                     | physical net revenue of covered groups (string cents)                                                                                                                                                                                                                                                                                     |
| `coveredCogsCents`                        | rounded half-even **once** over the summed exact sub-minor of covered groups (same rule as `rounded_cogs`)                                                                                                                                                                                                                                |
| `coveredGrossProfitCents`                 | `coveredRevenueCents - coveredCogsCents`                                                                                                                                                                                                                                                                                                  |
| `coveredMarginPercent`                    | same rule as overall margin; null unless covered revenue is positive                                                                                                                                                                                                                                                                      |
| `excludedPhysicalRevenueCents`            | physical net revenue of excluded groups (string cents)                                                                                                                                                                                                                                                                                    |
| `coverageBasisPoints`                     | `round_half_even(coveredRevenue * 10000 / (coveredRevenue + excludedRevenue))` **only when** `coveredRevenue >= 0`, `excludedRevenue >= 0` and their sum is positive; otherwise **null**. It is labelled _net-revenue coverage_; the UI shows the two rand amounts, not a percentage, whenever it is null                                 |
| `excludedReasons[]`                       | `{reason, saleCount}`; each excluded group counts once under the first applicable reason in this fixed priority: `REQUIRED_MOVEMENT_MISSING`, `MOVEMENT_COST_ENTRY_MISSING`, `PRE_ACTIVATION_EVENT`, `UNKNOWN_COST`, `PARTIAL_COST`, `REFUND_ORIGINAL_COST_UNKNOWN`, `REFUND_RESTORATION_COST_UNKNOWN`; counts sum to `excludedSaleCount` |
| `disclosure`                              | fixed text: gross profit on fully costed physical sales only; excludes digital services; not total shop profit                                                                                                                                                                                                                            |

Excluded COGS is **never** shown or estimated. No extrapolation, no "estimated total profit".

## 5. Reconciliation invariants (R-P8 to R-P10, in the v2 reconciliation block)

- **R-P8 (partition):** `coveredRevenueCents + excludedPhysicalRevenueCents = revenue.physicalNetSalesCents`. Both sides are net of corrections and refunds, so the identity holds even when the sum is zero or negative.
- **R-P9 (one-directional agreement with the overall measure):**
  - (a) when `cost.availability = 'AVAILABLE'` **and** `excludedSaleCount = 0`, the covered exact sub-minor equals `cost.exactSubminor` and covered gross profit equals overall gross profit exactly;
  - (b) when `cost.availability = 'PARTIAL_COST_COVERAGE'`, `excludedSaleCount >= 1` (an uncovered in-period event always excludes its group, so a covered figure can never claim full coverage).
  - **The converse is deliberately not asserted.** The overall measure checks only the period's own required events, while a group is covered only if its whole lifetime is. Example: a correction in this period of a sale from an earlier period, whose original sale movement is UNKNOWN. The period's own events are all known, so overall can be `AVAILABLE`, yet that group is excluded from the covered measure (`excludedSaleCount >= 1`, covered revenue below overall physical revenue). The covered measure is therefore always a subset of what the overall measure would count, never a superset, and the partition identity R-P8 still holds. Fixtures include this cross-period case.
- **R-P10 (count partition):** `includedSaleCount + excludedSaleCount` equals the number of distinct in-period groups (§3.2), and the reason counts sum to `excludedSaleCount`.
- Test 476's assertion that the profitability reader does not reference `cost_adjustment` stays true.

## 6. Authorization, shop isolation, performance

- Same gate and period resolution as today (`owner_report_profitability_v1`), exposed as `owner_report_profitability_v2`: Owner-only, shop-scoped by `p_shop_id`, the same session/period resolution (`owner_report_period_v1`), the same 10 s statement timeout. One new public signature (`owner_report_profitability_v2`) with the same grants and hardening as v1, and an internal `private` helper; the suite 130 SECURITY DEFINER manifest, the C1-C7 boundary, the web route pin and the TypeScript golden are updated together.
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

## 9. Decisions taken from the first review (for confirmation)

1. Whole-lifetime group rule: **kept** (a refund of an older sale qualifies only if the original cost and all linked physical cost events are known; pre-activation groups stay excluded and their in-period revenue is disclosed as excluded).
2. Additive key under v1: **rejected**; a versioned `owner_report_profitability_v2` and client schema are used.
3. First-reason attribution: **kept**, with the fixed priority above, counts summing to the excluded total.
4. Coverage percentage: **null** unless both revenues are non-negative with a positive sum; labelled net-revenue coverage.

## 10. Remaining questions

1. Is a single `(shop_id, sale_id)` relation through `sale_amendment_lines.sale_id` sufficient for every chain the correction and refund writers allow (correction of a correction, refund of a replacement line)? The fixtures in §8 test it; the reviewer should name any chain not covered.
2. Should the covered measure be hidden (rather than `INTEGRITY_ERROR`) when `quality != PASS`? This revision keeps it visible as an error state so the Owner is told something is wrong.

## 11. Implementation addendum (as built)

The approved aggregation contract (§3, §5) is implemented unchanged. Three delivery details differ from the wording above and are recorded here for review:

1. **Vehicle.** The approved text names `owner_report_profitability_v2`. The Owner Financial Performance screen reads `owner_financial_performance_v1` (a strict, versioned contract that composes per-day profitability facts over a date range). To avoid duplicating that read, `public.owner_financial_performance_v2` calls v1 **unchanged** and adds the `coveredGrossProfit` block (reconciliation checks R-P8 to R-P10 are in its `checks`). `owner_report_profitability_v1` and `owner_financial_performance_v1` are untouched. A separate profitability-report v2 was not built because no screen needs it.
2. **Rounding unit.** v1 Financial Performance sums per-business-date rounded COGS. The covered COGS is rounded half-even per business date and then summed, so at full coverage covered COGS equals overall COGS exactly (R-P9(a), asserted by suite 560).
3. **Sales-data status.** v1 withholds overall gross profit while the period's sales data is incomplete (for example an open session). The covered measure keeps the approved integrity gate and additionally returns `salesDataStatus` (v1's `completeness.physicalSales`) so the client can show an "in progress, may change" note. The covered figures themselves are never estimated.
4. **R-P9(b) vocabulary.** Financial Performance v1 reports uncovered-event periods as COGS availability `UNKNOWN` or `PARTIAL` (the profitability reader's `PARTIAL_COST_COVERAGE` does not appear there); R-P9(b) is asserted for those values.

Proof: pgTAP suite `560_luna_covered_sales_gross_profit` (mixed known, unknown, partial-pool and mixed-line sales; a refund of a known sale and of an unknown sale; corrections into a known and an unknown product; an independent ledger oracle for covered COGS; full coverage; no sessions; not activated; integrity error; Worker, other-shop and anonymous refusal; nothing written) and the TypeScript contract, view-model and page tests.
