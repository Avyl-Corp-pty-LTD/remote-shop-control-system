# Sprint 13.5 — Reporting Metric Contract Catalog

**STATUS: DRAFT — PENDING COO/CEO APPROVAL.** Proposal only. No metric below is implemented or approved unless explicitly labelled `[A]` (already implemented) or `[B]` (accepted contract).

**Correction authority (2026-10-23):** §11 below supersedes conflicting definitions in §§0–8. It is the normative proposal for this draft. In particular, canonical refund stock fields replace any prior `NOT_RECORDED` shorthand; signed independent reconciliations replace formula-to-formula checks; Phase 3 is deferred.

Parent: `docs/decisions/SPRINT_13_5_TECHNICAL_DESIGN.md` §5. Decisions: `docs/decisions/SPRINT_13_5_EXECUTIVE_DECISIONS_REQUIRED.md`.

Labels: `[A]` implemented · `[B]` accepted contract · `[C]` missing · `[D]` proposed · `[E]` `REQUIRES EXECUTIVE APPROVAL (ED-nn)`.

---

## 0. Global rules (apply to every metric unless a metric overrides them)

### G1 Period `P` and session set `S(P)` — `[E] ED-01`

`P = [from, toExclusive)` of shop-local business dates. `S(P) = { s ∈ shop_sessions : s.shop_id = shop ∧ from ≤ s.business_date < toExclusive }`. `business_date` is the Africa/Johannesburg date of `opened_at` (trigger-enforced, `20261006010000_business_session_foundation.sql:65`) `[B]`. A session crossing midnight belongs wholly to its opening date (spec §4.10) `[B]`. Existing dashboard windows (`TODAY`, `7_TRADING_SESSIONS`, `30_TRADING_SESSIONS`) are unchanged `[B: Sprint 12 E5]` and must never be labelled week/month. This period contract is a proposal pending ED-01.

### G2 Time zone

Bucketing uses `business_date` only. Raw timestamps are converted with `AT TIME ZONE 'Africa/Johannesburg'` for display. No metric buckets by `recorded_at::date` in UTC. `operations.timezone` is constrained to `Africa/Johannesburg` (`20261008010000_operation_foundation.sql:31`).

### G3 Record attribution

A fact belongs to the period of the session recorded on the fact itself: originals by `shop_session_id` (sales, expenses, cash movements, deposits, counts, repayments); amendments (corrections, refund completions) by `event_session_id` — the **event-session rule**, `[E] ED-02`. Under the alternative (original-sale rule) amendment effects of metrics M-02, M-03, M-04, M-05, M-08, M-15 move to the original sale's session; every formula states the delta in its "ED-02 alternative" line where it matters.

### G4 Which records count

Only canonical committed rows of accepted operations. A row exists in a source table only if its operation was accepted. Operations in `claimed`, `awaiting_dependencies`, `rejected`, `needs_attention` have no ledger rows and therefore contribute nothing to a total; they are **disclosed** (G6) not estimated.

### G5 Corrections and refunds

Corrections: signed effect from `sale_amendment_lines` (`line_role='replacement'` = +, `'reversed'` = −) `[B]` and `sale_amendment_tenders.direction` `[B]`. Refunds: only **completed** refunds create a `kind='refund'` amendment (completion record `private.sale_refund_completions`, `20261102070000:375`); authorizations, attempts and attempt _reports_ are provisional and never enter any total `[B: 13.4 F-V]`.

### G6 Pending, unknown and at-risk

- Server pending (operations not yet accepted): never added to totals; counted and disclosed with effect risk (`private.owner_operation_effect_risk`), producing `quality ∈ {INCOMPLETE, NEEDS_ATTENTION}` exactly as `owner_sales_summary` does today `[A]`.
- Worker-local pending (unsynced on a tablet): invisible to the server by construction; represented only by the existing check-in head (`worker_sync_checkin_heads.pending_count`) and freshness `[A]`. No report reads a client projection.
- Unknown outcomes (refund attempt `unresolved`/`uncertain`, `POSSIBLE_*` effect risks): shown as a separate **exposure line** with the known authorized amount where one exists; never netted against revenue or cash.

### G7 Credit

Credit sales are revenue when sold (accrual at sale, spec §4.2: "Credit increases the selected customer's receivable"); repayments are not revenue; a credit-funded refund reduces the obligation, creating no cash (spec §4.8) `[B]`. Bad-debt/write-off treatment does not exist `[C-9]`.

### G8 Authorization

Owner-only: `perform private.require_owner_dashboard(p_shop_id)` as first statement `[A pattern]`. `SECURITY DEFINER`, `SET search_path=''`, `STABLE`, `revoke all … from public, anon, service_role; grant execute … to authenticated`. No new table, view or grant is exposed to API roles. Worker, non-member, other-shop Owner, revoked Owner and anon obtain `42501`.

### G9 Query design

Bounded session set (hard cap; over-cap → `invalid_period`, never silent truncation). Single `STABLE` function ⇒ one snapshot ⇒ consistent totals across metrics. Aggregates group on `(shop_id, shop_session_id)` using existing Sprint 12 indexes. No materialized view unless the §5.4(8) performance protocol fails.

### G10 Empty and unavailable

`status`: `AVAILABLE` · `NO_SESSIONS_IN_PERIOD` · `PARTIAL` · `UNAVAILABLE_COST_BASIS`. Metric `availability`: `AVAILABLE` · `EMPTY` (true zero by definition) · `UNKNOWN` (cannot be assessed) · `NOT_RECORDED` (input missing). Value is `null` unless `AVAILABLE` or `EMPTY`; `EMPTY` is the only state that may render a zero. Money is a decimal-integer string of cents.

### G11 Versioning

Every report response carries `definitionVersion` (starts at 1). A formula change increments it; the Zod schema and drift test change in the same commit.

### G12 Reconciliation labels

R1…R7 as defined in the Technical Design §5.6.

---

## 1. Sales and payments (Stage R-1)

### M-01 Gross sales — `[A]` for session windows, `[D]` for period

- **Business meaning:** Value of all sales recorded in the period before corrections and refunds.
- **Sources:** `public.sales(total_cents, shop_session_id)`.
- **Formula:** `M01(P) = Σ_{x ∈ sales, x.shop_session_id ∈ S(P)} x.total_cents`
- **Include:** every committed sale. **Exclude:** nothing; `total_cents > 0` is a table check.
- **Corrections/refunds/credit:** not applied (that is the definition). Credit-funded sales are included.
- **Unknown/pending:** G6.
- **Reconciliation:** R6 (drill-through of sale rows), R5.
- **Empty:** `NO_SESSIONS_IN_PERIOD` ⇒ null; sessions but no sales ⇒ `EMPTY` (`"0"`).
- **Tests:** REP-T1 (seeded fixture equals hand-computed), REP-T6 (additivity).

### M-02 Correction net — `[D]`

- **Meaning:** Net value change caused by sale corrections recorded in the period.
- **Sources:** `sale_amendments(kind='correction', event_session_id)`, `sale_amendment_lines(line_role, line_total_cents)`.
- **Formula:** `M02(P) = Σ_{a: kind='correction', a.event_session_id ∈ S(P)} ( Σ replacement.line_total − Σ reversed.line_total )`
- **ED-02 alternative:** key on the original sale's session (`sales.shop_session_id`) instead of `event_session_id`.
- **Tests:** REP-T2 (change price, quantity, product, tender-only correction ⇒ M-02 = 0 for tender-only), REP-T7.
- **Note (verify):** that Σ line deltas equals Σ signed tender deltas for every amendment is a 13.0B/13.0C invariant; REP-T2 asserts it rather than assuming it.

### M-03 Refunds completed — `[D]`

- **Meaning:** Value returned to customers (or removed from receivables) through completed refunds recorded in the period.
- **Sources:** `sale_amendments(kind='refund')` joined to `private.sale_refund_completions` ; value from `private.sale_refund_authorizations.refund_value_cents` and the amendment's reversed lines.
- **Formula:** `M03(P) = Σ completion-linked refund authorization.refund_value_cents` for completed refunds attributed to the accepted refund event session. Independently assert per refund that this positive principal equals `Σ reversed.line_total − Σ replacement.line_total`; count the principal once in M-04, never add both representations.
- **Exclude:** authorizations in `authorized/executing/executed`, attempts, reports, `cancelled`. **Include:** only `completed` (completion row exists).
- **Credit:** credit-funded portion included in value (it is revenue reversal) but split out in M-15 as obligation reduction rather than cash/card.
- **Reconciliation:** R7: `M03 = Σ payouts(cash+card) + Σ credit_reversal` for completions in `S(P)`.
- **Tests:** REP-T3 (cash-only, card-only, credit-only, mixed refund), REP-T8 (authorized-but-not-completed contributes 0 to M-03, appears in M-09 exposure).

### M-04 Net sales (Revenue) — `[D]`, `[E] ED-06`

- **Meaning:** "Revenue" in the spec §4.9 sense: net completed sales after relevant refunds, with assumptions stated.
- **Formula:** `M04(P) = M01(P) + M02(P) − M03(P)`
- **Assumptions emitted:** `attribution=event_session` (or `original_sale`), `refunds=completed_only`, `discounts=as_recorded`.
- **Discounts:** sale line `unit_price_cents` is the actual selling price; no separate discount column was found in `sale_lines`. Whether catalogue-price-vs-actual discount is reported is `[E] ED-06`; default: not reported, price is as recorded.
- **Credit:** included (G7). **Tax/VAT:** none modelled; not reported.
- **Reconciliation:** R1 (`M04 = cash + card + credit + unallocated`), R6.
- **Empty:** as M-01.
- **Tests:** REP-T4 (formula), REP-T9 (R1 over mixed dataset), mutation: drop `− M03` ⇒ fail.
- **Existing behaviour to supersede (XH-01):** `owner_sales_summary.grossSalesCents` equals M-01 only; it ignores M-02/M-03 while its tender mix includes them.

### M-05 Payment-method mix — `[A]` partial, `[D]` net

- **Meaning:** How net sales were funded.
- **Formula:** for tender `t ∈ {cash, card, credit}`: `M05_t(P) = Σ_{sale∈Sales(P)} Σ sale_payments(method=t) + Σ_{a: event_session ∈ S(P)} Σ amendment_tenders(tender_type=t)·direction`. Independently sourced `unallocated(P) = Σ (sales.total_cents − Σ original sale_payments.amount_cents)` only for committed original sales whose canonical operation payload version is 1, attributed to their original sale session. Do not calculate this field as `M04 − Σ_t M05_t`.
- **Legacy:** operations with `payload_version=1` have no credit split; their remainder is `unallocated`, not guessed as credit `[A: owner_sales_summary]`.
- **Invariant:** the independently sourced legacy residual is nonnegative and matches the accepted v1 legacy population. Canonical amendments must conserve signed line and tender effects; they do not create a new legacy remainder. Any unexplained R1 delta is an integrity defect and raises `quality=NEEDS_ATTENTION`.
- **Tests:** REP-T5, REP-T9.

### M-06 Transaction count — `[A]`, `[E] ED-08`

- **Formula:** `M06(P) = |{ sales : shop_session_id ∈ S(P) }|` (original sales; corrections add 0).
- **Open question:** whether a fully refunded sale still counts as a transaction (default: yes, and `fullyRefundedCount` is shown beside it).
- **Tests:** REP-T10.

### M-07 Average basket — `[A]` numerator/denominator, `[E] ED-08`

- **Formula:** numerator `M04(P)`, denominator `M06(P)`; delivered as two strings (as today) so the client does not divide; display rounds half-up to cents. Null when `M06=0`.
- **Note:** today the numerator is gross (M-01). The net definition changes the figure when corrections/refunds exist; flagged for ED-08.

### M-08 Product performance — `[A]` top-20, `[D]` net

- **Formula:** per `(product_id, unit_code)`: `qty = Σ sale_lines.quantity + Σ amendment replacement qty − Σ amendment reversed qty`; `value` likewise on `line_total_cents`; keep groups with `qty<>0 or value<>0`; order by qty desc (or value desc), tie-break `product_id`; limit 20 plus `truncated=true` if more exist.
- **Digital services:** included (revenue/payment totals), no stock effect (spec §4.9).
- **Tests:** REP-T11 (ties, truncation flag, refund of one of two lines).

### M-09 Pending and at-risk disclosure — `[A]` partial, `[D]`

- **Meaning:** What the totals do _not_ include.
- **Fields:** counts by operation category and canonical effect-risk for non-accepted operations whose source session is in P; separately show monetary exposure only when a canonical amount exists. `operations`/payloads may classify and disclose risk, but never supply booked totals.
- **Rule:** disclosed, never added or subtracted. Sets `quality`.
- **Tests:** REP-T8, REP-T12.

### M-15 Refund report — `[D]`

- **Fields:** completed refund amount/count and payout by cash/card, credit obligation reduction, plus each reversed line's `return_disposition` and `inventory_effect_state`, product and unit. Show the linked authorization/amendment's `stock_effect_ack` separately at event level. These are distinct facts. Amounts follow authorization/completion and payout/reduction sources; do not infer stock quantities or valuation from a refund amount.
- **Canonical stock fields:** `return_disposition ∈ {returned_sellable, returned_damaged, returned_expired, not_returned, digital}` on refund plan/amendment line; `inventory_effect_state ∈ {restore_posted, absorbed_by_count, deferred_to_count, not_restored, not_applicable}`; `stock_effect_ack ∈ {none, defer_to_count}` on the authorization/amendment. A null/absent classification is unknown only if the actual canonical record lacks it (for example, a legacy row); do not synthesize `NOT_RECORDED` as a replacement value.
- **Decision:** ED-09 is a proposal on whether/how to present the existing canonical classification. It cannot change writer semantics or invent a classification.
- **Tests:** REP-T3, REP-T8.

---

## 2. Cash and deposits (Stage R-2)

Sources: `cash_movements(movement_type, delta_cents, shop_session_id)` `[A]` with types `cash_sale`, `cash_expense`, `bank_deposit`, `cash_repayment`, `cash_correction` (`20261102040000:106`); refund cash payouts post through `cash_correction` (`20261102070000:1870`); `cash_counts`, `bank_deposits`, `cash_policies`, `cash_opening_floats`, `cash_position_view`.

### M-10 Opening physical cash per session — `[A]`

Opening = first-period float, or prior session's counted cash, plus explicit intervening movements (spec §4.5). Read from `cash_position_view` (`basis_source`). A `carried_uncounted` basis yields `availability=UNKNOWN`, not a number presented as counted (matches attention W6 `[A]`).

### M-11 Cash movements by type and expected closing — `[A]` current session, `[D]` per period

- **Formula:** `Expected(s) = Opening(s) + Σ_{m ∈ cash_movements, session=s} m.delta_cents`; period flows `In_t(P)`, `Out_t(P)` by `movement_type`.
- **Excludes:** card receipts, expected (unrecorded) deposits (spec §4.5).
- **Refunds:** cash refund payouts appear as negative `cash_correction`; correction tender changes likewise.
- **Reconciliation:** R2.
- **Tests:** REP-T13, REP-T14.

### M-12 Counted cash and variance — `[A]`

- **Formula:** `Variance(s) = counted − expected` from the non-superseded `cash_counts` row (`variance_cents` stored). Owner review dispositions (REVIEWED/REOPENED) are shown but **never alter** the variance `[B: Sprint 12 E2]`.
- **Empty:** no count ⇒ `NOT_RECORDED`.

### M-13 Deposits: expected, actual, variance — `[A]`

- **Formula:** per deposit: `expected = max(available_before − petty_cash_target, 0)` (constraint on `bank_deposits`, `20261011010000:80`); `variance = amount − expected` as stored.
- **Period:** `Σ amount`, `Σ expected`, `Σ variance`, count; Wed/Sat expectation without an actual deposit is _not_ a deposit and is not reported as one. Deposit-slip evidence status is `Not tracked` unless ED-12 revises E3 `[B: Sprint 12 E3]`.
- **Tests:** REP-T15 (R2000 expected / R1950 actual ⇒ R1950 outflow and R50 variance, spec §11.11).

### M-14 Cash and stock variance trend — `[D]`

- **Formula:** ordered series, one point per **session** (not per calendar day) of `Variance(s)` and total absolute stock-count variance quantity per session; gaps are gaps, not zeros ("A missing session is not a zero day", `SPRINT_12...:1000`).
- **Tests:** REP-T16.

---

## 3. Expenses and purchases (Stage R-2)

### M-16 Expenses by category — `[D]`

- **Sources:** `expenses(amount_cents, category_code, payment_source, shop_session_id)`, `expense_categories(is_operating_expense)` `[B]`.
- **Formula:** `M16_c(P) = Σ expenses.amount_cents, category c, session ∈ S(P)`; `OperatingExpenses(P) = Σ over categories with is_operating_expense=true`.
- **Key fact (source):** `purchase_payment` has `is_operating_expense=false`; `purchase_transport`, `utilities`, `repairs_maintenance`, `supplies`, `bank_charges`, `other` are operating. This already encodes "merchandise purchase cost is not an operating expense; transport is" (spec §4.6). ED-05 only asks the executive to confirm this classification is the intended P&L treatment.
- **Corrections:** expenses have no amendment mechanism in the repository (no correction command found); none applied.
- **Tests:** REP-T17.

### M-17 Expenses by payment source — `[D]`

`till_cash` vs `non_till`; `till_cash` total must equal the `cash_expense` movements for the same sessions (R2 cross-check). REP-T17.

### M-18 Purchases — `[D]`

- **Sources:** `purchases(purchase_date, origin)`, `purchase_lines`, `purchase_line_costs(line_cost_cents)`, supplier.
- **Attribution:** purchase event and purchase lines use the recorded `shop_session_id` for event reporting; `purchase_date` is a separate source business date and is not silently substituted for the event session. Costed line amounts use `line_cost_cents`; this is purchase spend evidence, not inventory valuation. Null line cost makes the costed subtotal partial and missing cost explicitly unavailable.
- **Payment vs receipt:** reported separately: payment is the `purchase_payment` expense; receipt is `receipt_lines` (spec §4.6: payment date distinct from receipt date).
- **Tests:** REP-T18.

### M-19 In-transit purchases — `[A]` partial, `[D]`

`inTransitQty(line) = purchase_lines.quantity − Σ receipt_lines.quantity` for `origin='owner_procurement'` (`owner_stock_summary`); shown as quantity, with value only if costed. Paid-but-unreceived stock is never available inventory (spec §4.3). REP-T19.

---

## 4. Credit (Stage R-2)

Sources: `credit_obligations`, `credit_repayments`, `credit_repayment_allocations`, `private.credit_obligation_reductions`, `private.checked_credit_obligation_ledger`, `private.credit_delinquency_state_now` — consumed only through the registered helpers (`private.credit_consumer_registry`).

### M-20 Credit issued — `[D]`

`M20(P)` is gross receivable issuance: original committed-sale credit tenders plus signed credit tender effects from `correction` amendments in their event sessions. Exclude `refund` amendments; completed refund credit reductions are reported separately in M-15 and deducted once in R4. This is not equal to net credit tender mix M-05 when refunds occur.

### M-21 Repayments — `[D]`

`M21(P) = Σ accepted credit_repayments.amount_cents, session ∈ S(P)` as collection evidence; split cash/other by method. For the receivable roll-forward use only canonical `credit_repayment_allocations.amount_cents` allocated to obligations in the same event sessions. Expose any collected-but-unallocated remainder separately; do not deduct a repayment request or unallocated collection from receivables. Not revenue (G7).

### M-22 Outstanding receivable — `[A]` current, `[D]` as-of

- **Current:** `Σ remaining_cents` over `checked_credit_obligation_ledger` per customer `[A: owner_credit_summary]`.
- **Historical as-of rule:** for a non-empty period, `T_start` is the `opened_at` instant of its first included session and `T_end` is the exclusive instant immediately after the last included closed session's `closed_at`. For an in-progress last session, use one response-level captured `asOf` as `T_end` and mark the period in progress. Select the same canonical obligation population at both boundaries. For each obligation issued by a boundary, subtract repayment allocations and `private.credit_obligation_reductions` whose canonical `recorded_at` is strictly before that boundary. A closed boundary is anchored by its session; timestamps only reconstruct the ledger at that session boundary and are not mixed with a separate business-date or ordinal cutoff. If required history is absent, fail visible as unavailable, not zero.
- **R4:** change in independently reconstructed outstanding equals gross credit issuance (M-20, excluding refunds) less repayment allocations (not collections) and completed refund credit reductions (M-15) over the exact same event-session population and boundary pair.

### M-23 Ageing — `[D]`, as-of

For the exact M-22 closing boundary, bucket each obligation's positive remaining amount using its canonical `due_on` and the `business_date` of the last included session (the in-progress session for an open period): not yet due, 1–30, 31–60, 61–90, >90 calendar days overdue. Reconstruct remaining amount per obligation using the same obligation population, allocations and reductions as M-22. Do not age an aggregate customer balance or use report-generation date for a historical period. If due-date or ledger history is missing, return unknown/unavailable, not zero.

### M-24 Delinquency summary — `[A]` current baseline, `[D]` period

For a historical period, derive overdue customer count and amount from M-23's positive overdue obligation balances at the same closing boundary and last-session business date; derive banned state only if a canonical historical ban boundary exists. `private.credit_delinquency_state_now` is current-state evidence and may be shown only in a separately labelled current summary, never attributed to a historical period. Preserve Attention A9/W4 as the current operational baseline.

Customer ID numbers, phone numbers and names are **not** selected by any report reader; customers are identified by an opaque id and a display label already permitted for Owner (`owner_credit_summary` rules). Tests: REP-T20…T24.

---

## 5. Stock (Stage R-2 quantity; Stage R-3 value)

### M-25 Stock quantity position — `[A]`

`inventory_balance_view.expected_quantity_thousandths` per product; negative quantities remain negative and flagged (spec §4.3). Quantities only.

### M-26 Stock movements by type — `[D]`

`Σ inventory_movements.quantity_delta`, grouped by product and canonical `unit_code`, in its source event session. Do not combine unlike units or product dimensions. Source facts (receipt, sale, count decision, write-off, conversion) explain a movement; they are not additional movement quantities. R3 is beginning position + signed movements = ending position for the identical product/unit population.

### M-27 Losses (quantity) — `[D]`

Show canonical loss source facts by product/unit: approved count adjustments, write-off lines, and conversion loss records, each with its source identity and signed source quantity. These explain/reclassify the corresponding `inventory_movements`; do not add source fact quantity to movement quantity or count a loss twice. Refund return disposition and inventory-effect state are reported as refund facts; a refund is not itself a loss. No incompatible quantities or monetary valuation are combined.

### M-28 Variance and reconciliation counts — `[A]`

Unresolved discrepancy lines, products flagged negative; consistent with Attention A6/A7.

### M-29 Stock valuation — `[D]`, `[E] ED-03`, gated

- **Meaning:** Estimated value of stock on hand.
- **Why blocked:** no costing method is decided (spec §4.1), and cost exists only as `purchase_line_costs`, nullable. Conversion cost transfer is unimplemented.
- **Formula:** none proposed until separate Phase 3 approval. The existing weighted-average sentence is insufficient to define treatment of opening inventory, conversions, adjustments, missing costs, returns, or historical restatement and is withdrawn as an executable costing contract.
- **Disclosure:** always labelled **"Estimated"**; lists `costMissingProducts`; if any active product with stock has no cost, `status=PARTIAL` (spec §4.3: "labeled as an estimate when costs are incomplete"). Never shown as a single exact number when costs are missing.
- **Tests:** REP-T25 (three methods on one fixture, each hand-computed), mutation per method.

---

## 6. Profit (Stage R-3, gated by ED-03, ED-04, ED-05, ED-09)

### M-30 Cost of goods and services sold — `[D]`, `[C-1,C-2]`

- **Spec rule:** cost is snapshotted at sale; later catalogue edits do not alter historical margin (§4.2).
- **Source gap:** `sale_lines` has no cost; digital-service cost has no field.
- **Formula:** unavailable in Sprint 13.5. No accepted sale-line cost snapshot or digital-service cost exists. Refund inventory treatment uses canonical disposition/effect fields; it does not imply a COGS reversal or a valuation. Any later COGS method must define sale-line snapshots, amendment/reversal behavior, refund disposition, conversions, adjustments, and digital services in a separate approved design.
- **If not approved:** `status=UNAVAILABLE_COST_BASIS`; UI states "Cost basis not recorded"; **no margin or profit figure is shown**.

### M-31 Estimated gross profit — `[D]`, gated

Not reportable in Sprint 13.5. A cost-covered revenue subtotal is not total gross profit. Missing historical cost is not imputed and revenue is not removed to make an incomplete figure look complete. Return `UNAVAILABLE_COST_BASIS` and `value=null`.

### M-32 Recorded operating expenses — `[D]`

`OperatingExpenses(P)` from M-16 (`is_operating_expense=true`, includes transport).

### M-33 Estimated operating result — `[D]`, gated

Not reportable in Sprint 13.5. It depends on complete gross profit, a costing method, opening basis, conversions, adjustments, sale-line snapshots, digital-service costs and approved historical treatment. Do not subtract unvalued quantities as money or label a partial calculation as total operating result.

Tests: REP-T26…T30, each with a "missing cost" variant asserting `PARTIAL` and no silent zero.

---

## 7. Freshness and quality — `[A]`

### M-34 Sync freshness and report quality

Last successful shop sync and response-age labels use the locked thresholds (CURRENT ≤ 60 s, RECENT ≤ 5 min, STALE otherwise; worker check-in 15/60 min) `[B: Sprint 12 E1]`. `quality ∈ {GOOD, INCOMPLETE, NEEDS_ATTENTION, UNKNOWN}` follows `owner_sales_summary` rules: any `needs_attention` sale operation, or rejected with effect risk ⇒ `NEEDS_ATTENTION`; any `awaiting_dependencies` ⇒ `INCOMPLETE`; unallocated tender > 0 ⇒ `INCOMPLETE`. A report's `quality` is the worst of its constituent metrics' qualities.

---

## 8. Reconciliation expectations (executable)

| Id  | Assertion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Tolerance                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| R1  | Independently compute net sale value from committed `sales.total_cents` + signed correction line deltas − completed refund value; independently compute allocated tender effect from `sale_payments` + signed `sale_amendment_tenders`; compare net sale value to cash + card + credit + the independently computed legacy/unallocated balance. Legacy/unallocated is the signed residual `original sale total − recorded original tender total` for canonical legacy payload-version-1 sales only, carried forward with signed amendment tender effects. Any residual difference after that explicit legacy balance is integrity failure. | exact integer cents               |
| R2  | Per session: independently sourced opening position + `Σ cash_movements.delta_cents` = expected closing. Separately compare till-cash expense source rows to `cash_expense` movement rows by source id and signed amount. Period figures equal the sum of the same sessions.                                                                                                                                                                                                                                                                                                                                                               | exact integer cents               |
| R3  | Per `(shop_id, product_id, product_kind, unit_code)`: beginning position + signed `inventory_movements.quantity_delta` = ending position. Independently compare the movement ledger result to the balance projection at the corresponding ledger watermark. Loss-source facts are explanatory and are not added again.                                                                                                                                                                                                                                                                                                                     | exact in canonical unit precision |
| R4  | For one same as-of population and boundaries: closing receivable − opening receivable = gross credit obligations issued (excluding refund reductions) − repayment allocations − canonical completed-refund credit obligation reductions. Compare reconstructed ledger result with `checked_credit_obligation_ledger` at each boundary; missing history fails visibly.                                                                                                                                                                                                                                                                      | exact integer cents               |
| R5  | For adjacent disjoint closed periods, independently recomputed additive source facts for A plus B equal source facts for A∪B. Boundary tests prove no overlap/gap; non-additive snapshots excluded.                                                                                                                                                                                                                                                                                                                                                                                                                                        | exact                             |
| R6  | Each drill-through row has source identity; grouped rows independently reproduce the relevant headline from the same canonical source population and attribution rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | exact                             |
| R7  | Completed refund principal from completion-linked authorization/amendment is counted once as revenue reduction. Separately reconcile completed payout obligation to `sale_refund_payouts` (cash/card), and credit obligation reduction to canonical reduction ledger. These are separate consequence checks; their sum must not define the refund principal, and no payment-method mix is inferred from authorization/submission.                                                                                                                                                                                                          | exact integer cents               |

Money is integer cents; no tolerance exists for rounding because no rounding is applied inside aggregation (line totals are already rounded at capture, `sale_amendment_lines_exact_amount_ck`).

---

## 9. Authorization and security tests (every reader)

REP-S1 Owner (active) succeeds. REP-S2 Worker → `42501`. REP-S3 non-member → `42501`. REP-S4 Owner of another shop → `42501`/no rows. REP-S5 revoked Owner → `42501`. REP-S6 anon → denied. REP-S7 `service_role` has no execute. REP-S8 no report column or payload contains customer ID number, phone, evidence object path or signed URL. REP-S9 reader `provolatile = 's'` and `prosecdef = true` and `proconfig` contains `search_path=`. REP-S10 over-cap period rejected with `invalid_period`. REP-S11 report functions are registered in the capability/consumer registries where applicable.

---

## 10. Items requiring executive approval (index)

| ED                                         | Affects metrics                          |
| ------------------------------------------ | ---------------------------------------- |
| ED-01 period model                         | all                                      |
| ED-02 attribution                          | M-02, M-03, M-04, M-05, M-08, M-15, M-20 |
| ED-03 costing method                       | M-27 (value), M-29, M-30, M-31, M-33     |
| ED-04 cost snapshot + digital-service cost | M-30, M-31, M-33                         |
| ED-05 operating-expense classification     | M-16, M-32, M-33                         |
| ED-06 revenue/discount definition          | M-04                                     |
| ED-07 credit recognition / bad debt        | M-20…M-24, M-33                          |
| ED-08 transaction-count / basket basis     | M-06, M-07                               |
| ED-09 refund stock classification          | M-15, M-27, M-30                         |

## 11. Targeted correction contract (normative over earlier conflicting text)

### 11.1 Exact signs and identity

All money is integer cents. A sale's original `sales.total_cents` and original `sale_payments` are positive. For each `sale_amendment_lines` row, `replacement` contributes `+line_total_cents`; `reversed` contributes `−line_total_cents`. For each `sale_amendment_tenders` row, use its canonical `direction` sign (credit/cash/card retained as distinct tender types). A correction's net revenue effect is its signed line sum; a refund's completed principal is positive in M-03 and is subtracted once in M-04. Preserve `sale_id` as original-sale identity and `event_session_id` as the amendment's event identity on every row. Never treat `operation_id` as a substitute for either.

R1's independently sourced legacy/unallocated amount is the difference for each legacy payload-version-1 original sale between `sales.total_cents` and the actually persisted original tender rows, attributed once to the original sale session. Do not define it from M04 or payment mix. Later canonical amendments have their own signed line/tender effects and must conserve them; they do not create new legacy residual. Any non-legacy residual or mismatch fails R1. Test a deliberate wrong `sales.total_cents`, omitted tender row, wrong sign, and double-counted completed refund; each must fail.

### 11.2 Refund stock evidence

The accepted refund writer records line-level `return_disposition`, `inventory_effect_state`, and authorization/amendment-level `stock_effect_ack`. Preserve each source value separately and expose it as canonical evidence. Do not collapse them into a made-up `stockEffect` field. `returned_sellable` can correspond to `restore_posted`, `absorbed_by_count`, or a deferred/not-yet-posted state according to the accepted overlap contract; damaged, expired, and not-returned physical goods use the recorded `not_restored` state; digital lines use `not_applicable`. The report is not allowed to create a stock movement, change an acknowledgement, infer a return, or value inventory. If a legacy source truly lacks a classification, mark only that field unknown/unavailable with its source identity; never write `NOT_RECORDED` into canonical data.

### 11.3 Possible-effect exposure matrix for M-09

Exposure rows come from `operations` plus `private.owner_operation_effect_risk` and their canonical operation payload solely for classification/amount disclosure. Operation and payload rows never enter booked totals. Preserve original sale/session identifiers where resolvable; otherwise present the canonical operation reference and source session, marking absent identity unknown. Amount is `known` only from a validated amount field tied to that operation; it is `unknown` otherwise. Never derive an estimate from an effect-risk class. A fresh sync/check-in state is not resolution evidence.

| Operation category / effect risk                                                                                   | Canonical source and amount rule                                                                                                                                                  | Permitted disclosure                                                                                        | Resolution and booked-total rule                                                                                                         | Required acceptance check                                                                                          |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Sale create — `POSSIBLE_CASH_CUSTODY`, `POSSIBLE_EXTERNAL_PAYMENT`, `POSSIBLE_PHYSICAL_GOODS`, `POSSIBLE_COMBINED` | `sale.create` operation + payload; amount known only if canonical payload total parses and agrees with accepted sale semantics; otherwise unknown                                 | risk category, operation id, source session, known amount or literal “amount unknown”                       | link to accepted `sales.id` only when canonical; remain excluded from M-01…M-08 until committed sale exists; resolution does not book it | REP-T12: rejected/awaiting/needs-attention state changes no booked amount; known and unknown cases remain separate |
| Sale correction — `POSSIBLE_COMBINED` or `POSSIBLE_CASH_CUSTODY`                                                   | `sale.correct` operation + `sale_id`/line corrections; amount known only from validated signed lines; do not infer from a tender object                                           | category, original sale id if present, event session, amount known/unknown                                  | exclude until accepted `sale_amendments` exists; after acceptance count amendment exactly once                                           | REP-T2/T12: line-vs-tender mismatch fails, provisional operation excluded                                          |
| Expense — cash custody / external payment / unknown                                                                | `expense.record` operation; amount known only from validated `amountCents`                                                                                                        | operation category and amount known/unknown                                                                 | exclude until canonical `expenses` row; resolution is not a posting                                                                      | REP-T12                                                                                                            |
| Credit repayment — cash custody / external payment / unknown                                                       | `credit.repayment.record`; amount known only from validated requested amount; allocation is unknown until canonical repayment/allocation rows                                     | requested amount may be shown as exposure, separately from allocated repayment                              | exclude from M-21 until committed repayment and allocations; never revenue                                                               | REP-T21/T12                                                                                                        |
| Bank deposit — cash custody                                                                                        | `bank_deposit.record`; amount known only if valid canonical requested amount is present                                                                                           | amount known/unknown                                                                                        | exclude from actual deposits until `bank_deposits` row; no expected deposit is fabricated                                                | REP-T15/T12                                                                                                        |
| Emergency purchase — combined / unknown                                                                            | `purchase.record_emergency`; split or total amount only if canonical payload gives an independently valid amount                                                                  | amount known/unknown; disclose cash and non-cash consequence separately only when amounts exist             | exclude from expenses/purchases/inventory until their accepted ledger rows exist                                                         | REP-T18/T12                                                                                                        |
| Purchase receipt, conversion, write-off — physical goods                                                           | `purchase.receive`, `inventory.convert`, `inventory.write_off`; quantity known only from validated product+unit quantity; monetary exposure unknown absent an accepted cost basis | product/unit and known quantity, else explicit unknown; no currency estimate                                | exclude from movement/position until canonical movement row; resolution doesn't create one                                               | REP-T19/T25/T12                                                                                                    |
| Refund attempt start — cash custody / external payment / unknown                                                   | `sale.refund.attempt_start`; attempt and authorization sources; refund amount known from canonical authorization only, payout amount unknown until payout fact                    | authorized/refund principal known or unknown; payout outcome/status separate                                | exclude from M-03 and tender/cash totals until completion and canonical consequences; report/authorization is not payout                 | REP-T3/T8; unresolved/uncertain→resolved with no totals change until completion                                    |
| `NO_EXTERNAL_EFFECT`, `NO_EXTERNAL_EFFECT` control operations                                                      | canonical classifier result                                                                                                                                                       | optional count only; no monetary exposure                                                                   | always excluded from financial totals                                                                                                    | REP-T12 classifier-domain test                                                                                     |
| `UNKNOWN_EFFECT` / unrecognized operation type                                                                     | canonical operation classifier and source record                                                                                                                                  | operation category plus amount “unknown” unless independently validated; never assign a guessed risk amount | excluded from all totals; resolution record is status evidence only                                                                      | REP-T12 and fail-visible unknown-domain test                                                                       |

Applicable enum coverage must be kept in lockstep with `private.owner_operation_effect_risk`: `NO_EXTERNAL_EFFECT`, `POSSIBLE_CASH_CUSTODY`, `POSSIBLE_EXTERNAL_PAYMENT`, `POSSIBLE_PHYSICAL_GOODS`, `POSSIBLE_COMBINED`, `UNKNOWN_EFFECT`. A newly added canonical classification requires an explicit matrix row and a failing-until-covered drift test.

### 11.4 Period attribution and reproducible credit as-of

ED-01 and ED-02 are **PENDING EXECUTIVE APPROVAL**. The proposed common report period is a half-open local business-date range `[from, toExclusive)` resolved to sessions whose `business_date` falls inside it. Week proposal is Monday through next Monday; month is first of month through first of next month. Existing trading-session windows retain their labels and behavior. “Session opening business date” means `shop_sessions.business_date` derived from opening; “event recording session” is the source row's own session id; “original sale session” is `sales.shop_session_id`; purchase date remains `purchase_date`; payment session comes from the payment/movement event; receipt session comes from receipt event; historical as-of boundary means exclusive `closed_at` of the last included closed session (or one response-level captured `asOf` for an in-progress period). Never substitute one for another or mix session ordinal and a different timestamp cutoff.

For credit, derive opening balance at `T_start` and closing balance at `T_end` from the same canonical obligation population and same sorted ledger events. Each event is included iff its `recorded_at` is strictly before that boundary; issue population is fixed by the obligation's canonical source identity and issue time; repayments use `credit_repayment_allocations`, not repayment request totals; refunds use `credit_obligation_reductions`. At each boundary independently compare reconstructed balance with the canonical checked ledger balance. Missing history, legacy opening balance without a reproducible source, or a mismatch returns unavailable/unknown and fails R4; it is not coerced to zero. M-23 ageing and M-24 overdue counts use this same `T_end` and population.

### 11.5 Stock dimensions and sources

Every quantity is keyed by shop, product, product kind, and `unit_code`, at its native precision. M-25/M-26 must never sum values across units. For a common historical boundary, `BeginningStock(product, unit) + Σ signed canonical inventory movements during P = EndingStock(product, unit)`. Beginning and ending use the same ledger sequence watermark and source population. Receipt, sale, conversion, write-off, refund, and approved reconciliation are source facts; `inventory_movements` are resulting signed stock movements. Show source facts as detail/reason only. Avoid adding both a count/write-off fact and its resulting movement. No monetary valuation formula is authorized.

### 11.6 Deferred Phase 3

M-29 through M-33 are **DEFERRED pending separate executive approval**, including approval of costing method, opening inventory basis, conversions, adjustments, sale-line cost snapshots, digital-service costs, historical treatment and amendments by accepted writers. Sprint 13.5 reports `UNAVAILABLE_COST_BASIS` with `value=null` wherever appropriate. Do not present cost-covered revenue as total gross profit. ED-03, ED-04 and ED-14 are proposals only; their approval would authorize a separate design decision, not implementation under this draft.

**DRAFT — PENDING COO/CEO APPROVAL**

**DRAFT — PENDING COO/CEO APPROVAL**
