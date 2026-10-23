# Sprint 13.5 — Attention, Activity, Reporting and Cross-System Hardening: Technical Design

**STATUS: DRAFT — PENDING COO/CEO APPROVAL.** Nothing in this document is approved, accepted or implemented. It is a design proposal produced by read-only repository analysis.

**Companion documents**

| Deliverable                             | Path                                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| B. Requirement Matrix                   | `docs/decisions/SPRINT_13_5_REQUIREMENT_MATRIX.md`                                     |
| C. Reporting Metric Contract Catalog    | `docs/decisions/SPRINT_13_5_REPORTING_METRIC_CONTRACT_CATALOG.md`                      |
| D. Cross-System Hardening Risk Register | `docs/evidence/sprint-13-5-design/SPRINT_13_5_CROSS_SYSTEM_HARDENING_RISK_REGISTER.md` |
| E. Executive Decisions Required         | `docs/decisions/SPRINT_13_5_EXECUTIVE_DECISIONS_REQUIRED.md`                           |

**Evidence convention.** Every statement of existing behaviour cites repository source. Labels used throughout:

- **[A] Existing implemented behaviour** — verified in source.
- **[B] Existing accepted contract** — frozen by an accepted decision document.
- **[C] Product functionality missing** — required by the V1 spec/architecture or implied by an accepted contract, and absent in source.
- **[D] Proposed new Sprint 13.5 requirement** — this document's proposal.
- **[E] Requires executive approval** — a business/accounting policy that accepted contracts do not decide. Marked `REQUIRES EXECUTIVE APPROVAL (ED-nn)`.

Statements marked **(verify)** are inferences from reading source that no test in the repository currently demonstrates. They become Phase 0 characterization tests (§9), not assumptions.

---

## 1. Mandate, authority and limits

### 1.1 What this design is

The Sprint 13.5 roadmap exists, but its detailed design and acceptance matrix do not (`docs/evidence/sprint-13-5-baseline/SPRINT_13_5_BASELINE_AND_SCOPE_GAP.md` §2, §12). Sprint 13.4's design assigns "reporting" to Sprint 13.5 (`docs/decisions/SPRINT_13_4_WORKER_OWNER_UI_TECHNICAL_DESIGN.md` §2.3, line 146). This document is the missing specification, derived from:

- `docs/specs/V1_PRODUCT_ENGINEERING_SPEC.md` §4.2–4.9, §8 (Owner Dashboard), §9 (Reporting), §10, §11 (acceptance 16, 17, 26).
- `docs/architecture/V1_TECHNICAL_ARCHITECTURE.md` §18 (reporting and derived state), §19 (notifications), §20, §21.
- Sprint 12 locked decisions (`docs/decisions/SPRINT_12_OWNER_DASHBOARD_DECISIONS.md` §16.4, E1–E8).
- Sprint 13.3 final accepted contract and 13.4 design/amendment (`docs/decisions/SPRINT_13_3_FINAL_ACCEPTED_CONTRACT_AND_SPRINT_13_4_HANDOVER.md` §3).
- Live SQL in `supabase/migrations/` (cited per section) and the Owner client (`apps/web/src/routes/owner/`, `packages/sync-contracts/src/owner-dashboard.ts`).

### 1.2 What this design is not

- Not an implementation. No product, schema, test, migration or generated-type file was changed.
- Not an accounting policy. Where the spec and accepted contracts do not decide a policy, the item is `REQUIRES EXECUTIVE APPROVAL` and the design states the _consequence_ of each option, with a recommendation where one is defensible.
- Not Sprint 14 launch work (backup/restore drills, retention, deployment, activation, tablet acceptance). See §11.

### 1.3 Material source-evidence limits

1. **The Sprint 13 roadmap is not in the repository.** "Sprint 13.5 — Attention, Activity, Reporting and Cross-System Hardening" is taken from the assignment title. Its detailed scope is derived here and is therefore a _proposal_.
2. **Working tree is dirty.** The earlier baseline capture recorded 232 changed paths. The inspection for this correction turn records 236 `git status --short` entries (80 modified, 156 untracked entries), branch `main`, HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8`; staged path list is empty. No full 232-path inventory was preserved, so the numeric difference is four but its exact path set cannot now be reconstructed. Everything this design calls accepted 13.3/13.4 remains uncommitted. See ED-16 and XH-16.
3. **No database was contacted.** All SQL behaviour below is from reading migration text, not from execution in this session. The baseline report records an earlier read-only verified run (112 migrations) for the focused API suites.

---

## 2. Baseline (read-only)

### 2.1 Git state

| Check                           | Result                                                                                                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git log -5 --oneline`          | `0cc474b` feat: complete owner dashboard and controls; `11a674e` worker operations/offline hardening; `2423af1` offline outbox/sync; `5df9726` credit/repayments/delinquency; `b2f7951` cash/expenses/banking |
| `git status --short`            | 236 current entries (80 modified, 156 untracked), uncommitted; 232 is the earlier archived count                                                                                                              |
| `git diff --cached --name-only` | empty                                                                                                                                                                                                         |
| This task's writes              | new files only: this document set under `docs/decisions/` and `docs/evidence/sprint-13-5-design/`                                                                                                             |

### 2.2 Implemented baseline [A]/[B]

| Area                | What exists                                                                                                                                                          | Source                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Owner routes        | `/owner` → home, `attention`, `sales`, `cash`, `stock`, `credit`, `activity`, `catalogue`                                                                            | `apps/web/src/app/App.tsx:323-332`                        |
| Owner authority     | Every Owner reader calls `private.require_owner_dashboard` (active shop owner only; `42501` otherwise)                                                               | `20261030010000_sprint_12_owner_read_models.sql:36-43`    |
| Windows             | Owner windows are `TODAY`, `7_TRADING_SESSIONS`, `30_TRADING_SESSIONS` in established session order; no custom range, no calendar month **[B: Sprint 12 E5, §16.4]** | `owner_session_windows`, `owner_sales_summary`            |
| Sales read          | Gross sales, transaction count, cash/card/credit mix, unallocated tender, average basket, top products by quantity and revenue (20), recent sales (20)               | `20261102040000_...sale_correction_command.sql:1313-1426` |
| Cash/Stock/Credit   | `owner_cash_summary` (adds `cashCorrectionsNetCents`), `owner_stock_summary`, `owner_credit_summary`, `owner_freshness_summary`, `owner_home_summary`                | `20261030010000` and `20261102040000:1432-1454`           |
| Attention           | `owner_attention_page` — see §3                                                                                                                                      | §3.1                                                      |
| Activity            | `owner_activity_page` — see §4                                                                                                                                       | §4.1                                                      |
| Corrections/refunds | Sale correction command (13.0C), full refund lifecycle (13.2B: authorize → attempt → report → finalize → completion → payouts)                                       | `20261102040000`, `20261102070000`                        |
| Resolution          | Verify/acknowledge/withdraw commands, recovery claims, subject-aware observations **[B]**                                                                            | 13.3/13.4                                                 |

### 2.3 Missing mandatory capability [C]

Established from source, not assumed:

| #    | Gap                                                                                                                                                                                                                                                                                                                                                                                       | Evidence                                                            |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| C-1  | **No sale-line cost snapshot.** `public.sale_lines` has product name, kind, unit, pricing mode, quantity, unit price, line total, price id — and no cost. Spec §4.2 and §11.16 require cost basis snapshotted on the sale line.                                                                                                                                                           | `20261009010000_sales_foundation.sql:48-62`                         |
| C-2  | **No digital-service cost/markup field.** `public.products` has no cost or markup column; spec §4.9 requires the owner to record one.                                                                                                                                                                                                                                                     | `20261007010000_catalogue_foundation.sql:14-32`                     |
| C-3  | **No inventory valuation and no costing algorithm.** Only `public.purchase_line_costs(line_cost_cents)` exists; the owner stock summary reports quantities. Spec §4.1 leaves the costing algorithm to architecture. Conversion cost transfer is not implemented.                                                                                                                          | `20261010010000_inventory_foundation.sql:70`; `owner_stock_summary` |
| C-4  | **No report suite.** Spec §9 Daily/Weekly/Monthly contents are not provided beyond the operational dashboard windows. Sprint 12 explicitly deferred calendar-month reporting, estimated operating result, stock valuation, category performance and supplier spend.                                                                                                                       | `SPRINT_12_OWNER_DASHBOARD_DECISIONS.md:1012`                       |
| C-5  | **Candidate sales-summary inconsistency requiring characterization.** Source uses original sales for `grossSalesCents` and signed amendments in tender/product branches; runtime mismatch and impact must be confirmed by CH-1 (XH-01). The Owner UI's “Refunds and corrections are not supported” text is directly present and should be checked against approved scope before changing. | `20261102040000:1339-1385`; `OwnerPages.tsx:1351`                   |
| C-6  | **No sale-level drill-through reader.** Spec §11.17 requires summaries to trace to supporting records; no `owner_sale_detail`/line-level reader exists. Activity returns `canonicalRef` but the UI renders no link.                                                                                                                                                                       | `OwnerPages.tsx:936-957`                                            |
| C-7  | **Activity omits several business events** (corrections, refund financial completion, purchases, receipts, conversions, write-offs, opening balances, price changes, customer events).                                                                                                                                                                                                    | §4.2                                                                |
| C-8  | **No notification infrastructure** (architecture §19, spec §9). No notification table exists in `supabase/migrations/`.                                                                                                                                                                                                                                                                   | table inventory                                                     |
| C-9  | **No credit write-off/bad-debt workflow** exists.                                                                                                                                                                                                                                                                                                                                         | no matching table or command                                        |
| C-10 | **Earlier draft misread the refund source contract.** Canonical refund records already carry `return_disposition`, `inventory_effect_state`, and `stock_effect_ack`; keep them distinct and report actual stored values. No missing product classification should be inferred from acknowledgement alone.                                                                                 | `20261102070000:229, 282, 1471-1490`                                |

---

## 3. Attention design

### 3.1 Actual existing Attention functionality [A]

`public.owner_attention_page(p_shop_id, p_limit default 100 capped 100, p_cursor)` is assembled in three steps, not defined in one place:

1. Base definition: `20261102060000_sprint_13_2a_credit_helper_refactor.sql:653-880`.
2. `refund_items` spliced in by string replacement of `pg_get_functiondef` in `20261102070000_sprint_13_2b_refund_lifecycle.sql:2471-2506`.
3. `claim_items` (local recovery claims) spliced in the same way in `20261102160000_sprint_13_3g_capabilities.sql:415-451`.

Each splice re-pins the function's SHA-256 inside `private.assert_sprint13_2a_capabilities()`.

**Item sources (canonical record → type):**

| Source                                                                                                           | Type               | Severity                  | Category rank  | Opened-at                        |
| ---------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------- | -------------- | -------------------------------- |
| `operations` in `awaiting_dependencies` / `rejected` / `needs_attention` (excl. rejected + `NO_EXTERNAL_EFFECT`) | A1, A2, C1, W7     | by effect risk and state  | 1 or 3         | `received_at`                    |
| Unreviewed/reopened `cash_counts` variance                                                                       | A4                 | ACTION_REQUIRED           | 1              | `recorded_at`                    |
| Carried-uncounted opening basis (current session)                                                                | W6                 | WARNING                   | 1              | session `opened_at`              |
| Closing session with missing prerequisites                                                                       | A3                 | ACTION_REQUIRED           | 1              | closing transition time          |
| Negative expected stock                                                                                          | A7                 | ACTION_REQUIRED           | 2              | movement that crossed below zero |
| Unresolved stock-count discrepancy lines                                                                         | A6                 | ACTION_REQUIRED           | 2              | count `recorded_at`              |
| `receipt_excess_attention`                                                                                       | A8                 | ACTION_REQUIRED           | 2              | `recorded_at`                    |
| Deposit variance on a non-closed session                                                                         | W1                 | WARNING                   | 1              | deposit `recorded_at`            |
| Credit overdue / credit ban                                                                                      | A9 / W4            | ACTION_REQUIRED / WARNING | 4              | first overdue / ban start        |
| Low stock / out of stock                                                                                         | W2 / W3            | WARNING                   | 5              | threshold-aware opened-at        |
| Unthresholded active products (one folded item)                                                                  | I1                 | INFORMATIONAL             | 5              | min product `created_at`         |
| Worker device check-in stale/unknown/pending                                                                     | W5                 | WARNING                   | 6              | check-in time                    |
| Refund authorizations (executing / executed / revoked-authorizer)                                                | A1 + refund params | ACTION_REQUIRED           | by effect risk | authorization time               |
| Local recovery claims                                                                                            | A1/C1              | by exposure               | 3              | claim `recorded_at`              |

**Ordering:** `(severity_rank, category_rank, opened_at, attention_id)` ascending; keyset cursor of exactly those four fields; `limit` ≤ 100.

**Totals:** `openParents`, per-severity counts, `actionable` (CRITICAL + ACTION_REQUIRED), per-category counts, per-effect-risk counts.

**Lifecycle [A]:** Attention is a **derived set**. There is no stored attention row and no lifecycle column; every item has `status:'OPEN'`. An item disappears when its source condition clears, or when the 13.3 resolution chain closes the subject (design §14: closure iff the latest record `closes_subject`; acknowledgement never closes, never lowers severity) **[B]**.

**UI [A]:** master/detail with `?item=` deep-link, bounded search through paginated results, refresh/update notice, resolution panel, refund lifecycle panel, cash-variance review (`apps/web/src/routes/owner/OwnerPages.tsx:963-1315`, `ResolutionPanel.tsx`, `RefundPresentation.tsx`, `CashVarianceReview.tsx`).

**Not present [C]:** category/severity filters in the UI, per-quality (UNKNOWN/INCOMPLETE) counts, deposit-due, purchases-in-transit and credit-nearing-due items (listed in spec §8 "Owner Dashboard"), and any trail of _recently cleared_ items.

### 3.2 Boundary: what 13.5 must not touch [B]

Attention closure, acknowledgement, eligibility, `closes_subject`, effect-risk classification, the A/C/W/I type letters and their severity/category ordering are frozen by 13.3 §14 and 13.4 §2.3 ("no new attention categories, severities or ordering" in 13.4). Sprint 13.5 may _add_ categories only through the explicit executive decision ED-12, and must never re-derive closure.

### 3.3 Proposed Sprint 13.5 Attention requirements [D]

| ID     | Requirement                                                                                                                                                                                                                                                                               | Notes                                                                                                                                                                           |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ATN-D1 | **Exception taxonomy document.** Publish one table mapping every existing attention type → business problem → owner action → destination route → canonical source. §3.1 is the starting point.                                                                                            | Documentation + drift test (ATN-T1). No behaviour change.                                                                                                                       |
| ATN-D2 | **Counts and grouping in the UI.** Show the server `totals` (severity and category) as non-interactive summary chips that navigate to the _existing_ destination pages by `actionRoute` (cash, stock, credit, refund, attention, system). No client-side filtering over loaded pages.     | A client-side filter over only the loaded pages would hide items on unloaded pages; rejected.                                                                                   |
| ATN-D3 | **Quality visibility.** Expose `UNKNOWN`/`INCOMPLETE`/`NEEDS_ATTENTION`/`GOOD` counts in `totals` and show "N items could not be fully assessed". Unknown never renders as zero or as "all clear".                                                                                        | Needs an additive server change (§3.4). Spec §10: zero must be distinct from unavailable.                                                                                       |
| ATN-D4 | **All-clear semantics.** "Nothing needs attention" is shown only when `status=AVAILABLE`, `openParents=0` and the reader response is CURRENT per Sprint 12 E1. A failed/stale/partial read shows unavailable, never all-clear.                                                            | UI + contract test.                                                                                                                                                             |
| ATN-D5 | **Refresh/offline.** Attention is server-only and never served from a client projection; offline or stale shows last server snapshot labelled stale with its `asOf`. Retain the existing refresh notice.                                                                                  | Already largely true **[A]**; becomes a test (ATN-T6).                                                                                                                          |
| ATN-D6 | **Cleared-item trail through Activity, not a new table.** When an attention subject closes through an existing canonical fact (resolution record, cash review, reconciliation decision, refund completion), the corresponding Activity event is the trail. No new stored attention state. | Avoids duplicating 13.4 and a new conservation class (§3.4).                                                                                                                    |
| ATN-D7 | **Optional new categories** — _deposit due (Wed/Sat) with no actual deposit_, _paid-but-unreceived purchases in transit_, _credit nearing due date_.                                                                                                                                      | **REQUIRES EXECUTIVE APPROVAL (ED-12).** Spec §8 lists them; Sprint 12 E4 closed near-limit alerts and E3 closed deposit-evidence tracking. Default if not approved: not built. |
| ATN-D8 | **Security.** Owner-only; no new table access; any new reader follows §3.4 and the authority matrix test pattern in `scripts/owner-dashboard-api.test.mjs` (9-RPC matrix).                                                                                                                |                                                                                                                                                                                 |

### 3.4 Implementation constraints for Attention changes

1. **Do not edit `owner_attention_page` in place.** Its body is the product of two source patches with SHA-256 pins asserted in `private.assert_sprint13_2a_capabilities()` (13.2A:1322, repinned in 13.2B:2508-2511 and 13.3G:471-473). A third in-place change would need a third repin and re-opens accepted capability manifests (XH-02).
2. Shape for ATN-D3: a **new reader** `public.owner_attention_quality_totals(p_shop_id)` computed from the _same_ canonical item set via a shared private function. Wrapping the existing function (the rename-and-wrap pattern of `20261102040000:1311-1319`) is **ruled out** for this change because it would add keys to the existing response, and the Owner Zod contract is `.strict()` throughout (`owner-dashboard.ts:399-452`), so already-deployed clients would fail to parse the Attention page (risk XH-09).
3. A new reader that reads credit ledger helpers must be registered in `private.credit_consumer_registry` (13.2A:1051-1079) or the 13.2A capability assertion fails.
4. No new table in `public`/`private`/`rcss_resolution`: SQL 457 requires every table to carry a conservation class (`SPRINT_13_3_FINAL_ACCEPTED_CONTRACT...` §3.9). A new table would reopen the conservation manifest.

### 3.5 Attention acceptance tests (summary; full IDs in the Requirement Matrix)

ATN-T1 taxonomy drift test: every `type` and `reasonCode` emitted by SQL is in the documented table and in the Zod enum.
ATN-T2 totals conservation: `openParents = Σ severity = Σ category`, with and without cursor.
ATN-T3 no duplication of 13.4: resolution command results, closure and acknowledgement behaviour unchanged (SQL 452, API `operation-resolution-api.test.mjs`).
ATN-T4 unknown visibility: a fixture with an UNKNOWN device and an INCOMPLETE session never produces "all clear".
ATN-T5 authority: Worker, non-member, other-shop Owner, anon → `42501`/no data on every new reader.
ATN-T6 stale/offline rendering and refresh notice.
ATN-T7 navigation: every `actionRoute` resolves to a real route; `?item=` bounded search regression (RV-06) unchanged.

---

## 4. Activity design

### 4.1 Actual existing Activity functionality [A]

`public.owner_activity_page(p_shop_id, p_limit, p_cursor{serverTime,eventId})` is a union of per-source, cursor-aware, index-backed walks (`20261030010000:830-...`), extended by 13.2B (refund transitions/attempts/reports, `20261102070000:2448-2468`) and 13.3G (resolution records, recovery claims, `20261102160000:454-467`).

| Event type prefix                                                           | Source                                                  | Time column      | Actor                     |
| --------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------- | ------------------------- |
| `session.<state>`                                                           | `shop_session_state_history`                            | `changed_at`     | `actor_role` or `unknown` |
| `sale.recorded`                                                             | `sales` ⋈ `operations`                                  | `recorded_at`    | `operations.actor_role`   |
| `expense.recorded`, `deposit.recorded`, `cash.counted`                      | `expenses`, `bank_deposits`, `cash_counts`              | `recorded_at`    | role                      |
| `stock.count_submitted` (valid counts only), `stock.reconciliation_decided` | `stock_counts`, `stock_reconciliation_decisions`        | `recorded_at`    | role                      |
| `credit.repayment_recorded`                                                 | `credit_repayments`                                     | `recorded_at`    | role                      |
| `stock.threshold_changed`                                                   | `product_stock_threshold_history`                       | `effective_at`   | **`unknown`**             |
| `session.closed` / `session.exception_closed`                               | `shop_session_closes`                                   | `created_at`     | role from history         |
| `cash_variance.<disposition>`                                               | `owner_cash_variance_reviews`                           | `recorded_at`    | role                      |
| `operation.rejected` / `operation.needs_attention`                          | `operations` where state in (needs_attention, rejected) | `received_at`    | role                      |
| `sale.refund.<state>`, `.attempt_started`, `.attempt_reported`              | refund authorization transitions, attempts, reports     | respective times | role                      |
| `operation_resolution.<kind>`, `local_recovery.claim_registered`            | `rcss_resolution.*`                                     | `recorded_at`    | role                      |

**Ordering and paging [A]:** `(at desc, id desc)` where `id` is a source-prefixed text key (`sale:<uuid>`, `refund_transition:<auth>:<seq>`…). Cursor is `{serverTime,eventId}`. Each source returns at most `lim+1` rows, so a global first `lim+1` is guaranteed. UI shows page size 50, "Show older", and a "New activity — refresh" notice; it renders label, actor _role_ and time only (`OwnerPages.tsx:936-1724`). Index coverage and cursor `EXPLAIN` were verified for thresholds in the baseline run (`session-api-verified.log`).

**Output shape [A]:** `{eventType, actorRole, serverTime, canonicalRef{kind,id}, summaryCode}`. There is no event id, no source table, no client creation time, no session id, no amounts.

### 4.2 Gaps against the spec and accepted contracts [C]

| #      | Gap                                                                                                                                                                                                                                                                                              | Evidence / consequence                                           |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| ACT-G1 | **No sale-correction event.** `sale_amendments` (kind `correction`) produce cash/tender/line effects (`20261102020000`) but no Activity row; only refund _lifecycle_ rows exist.                                                                                                                 | Spec §10: "financially meaningful actions" need audit history.   |
| ACT-G2 | **No refund financial-completion event.** Lifecycle transitions are present; the finalization fact (`sale_refund_completions`, `sale_refund_payouts`) is not directly represented. `completed` transition may stand in for it (**verify**).                                                      | Spec §4.8; 13.4 F-V honesty requires report ≠ payout.            |
| ACT-G3 | **Missing sources:** `purchases`, `receipts`/`receipt_lines`, `inventory_conversions`, `stock_write_offs`, `inventory_openings`, `product_prices`, customer registration/limit changes, credit sales as credit events.                                                                           | Not in the union.                                                |
| ACT-G4 | **Actor is role only** and `unknown` for threshold changes. No user/device.                                                                                                                                                                                                                      | Spec §10 audit: actor required.                                  |
| ACT-G5 | **Event time is server-recorded only.** `operations.client_created_at` and `shop_session_id` are not exposed, so a late-synced offline sale appears at sync time with no "performed offline at" marker.                                                                                          | Spec §4.10: operation keeps its local creation time and session. |
| ACT-G6 | **Mutable-source events (verify).** `operation.*` rows read `operations.state`; `stock.count_submitted` filters `validity='valid'` (partial index `stock_counts_owner_activity_idx`). If a row's state/validity can change after first being shown, the historical feed would drop or retype it. | XH-03. Requires a state-transition audit.                        |
| ACT-G7 | **No drill-through navigation** from `canonicalRef`; no sale-detail reader.                                                                                                                                                                                                                      | C-6.                                                             |
| ACT-G8 | **No filtering or search** by type, session, date or actor.                                                                                                                                                                                                                                      | UI.                                                              |
| ACT-G9 | **Provisional vs business not distinguished.** `operation.*` signals, refund _authorizations_, _attempts_, and _reports_ sit in the same list as completed business events, differing only by label.                                                                                             | 13.4 §7.7 copy distinguishes them in text; no structural field.  |

### 4.3 Proposed Sprint 13.5 Activity requirements [D]

**ACT-D1 Event taxonomy.** Every event carries an `eventClass`:

| Class              | Meaning                                                                             | Examples                                                                                                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BUSINESS_EVENT`   | A committed fact that changed a financial, stock, cash, credit or session ledger    | sale recorded, sale corrected, refund **completed**, expense, deposit, cash count, stock count, reconciliation decided, repayment, purchase, receipt, conversion, write-off, opening balance, session open/close |
| `OWNER_DECISION`   | An Owner command recorded as an immutable decision that changes no financial ledger | cash-variance review, operation resolution (verify/acknowledge/withdraw), threshold/price change                                                                                                                 |
| `LIFECYCLE_STEP`   | Progress of a multi-step workflow that is _not_ itself the financial outcome        | refund authorized / cancelled / attempt started / attempt reported                                                                                                                                               |
| `EXCEPTION_SIGNAL` | The system flagged something                                                        | operation rejected / needs attention, recovery claim registered                                                                                                                                                  |
| `INTEGRITY`        | Presented as unknown or integrity-affected                                          | events whose source cannot be fully resolved                                                                                                                                                                     |

This is a **presentation classification added to the reader output**, derived from the event type; it does not change source tables.

**ACT-D2 Canonical sources.** Add, each as a `UNION ALL` branch with the same per-source `lim+1` index-walk pattern: sale amendments (correction), refund completion/payout, purchases, receipts, conversions, write-offs, inventory openings, product price versions, customer registration. Each requires a supporting index of the form `(shop_id, <time> desc, '<prefix>:'||id desc)` like the Sprint 12 indexes. Sources and index definitions are listed in Requirement ACT-R3.

**ACT-D3 Ordering.** Keep `(server_time desc, event_id desc)` with a source-prefixed text id as the total order [B-style, unchanged]. Event time _basis_ for business events is the server `recorded_at`. Add `clientCreatedAt` and `sessionId` as informational fields. **Order by client time is not proposed** (not total, clock-dependent, not append-stable). Whether to order by business time instead is **REQUIRES EXECUTIVE APPROVAL (ED-10)**.

**ACT-D4 Deduplication and identity.** One canonical source row ⇒ exactly one event id, stable across reads. Add an explicit `eventId` and `source` (`table` name constant) to each item, so the UI never builds React keys from type+time+index (`OwnerPages.tsx:944`). An operation that appears both as a business row (e.g. `sale:<id>`) and as an exception signal (`operation:<id>`) is **two events with different classes**, linked by `canonicalRef`/`operationId`; the UI groups them on the detail view, it does not merge or delete either.

**ACT-D5 Provenance.** Each item exposes `source` (constant string), `sourceId`, `operationId` where applicable, `sessionId`, `recordedAt`, `clientCreatedAt` (nullable), `actorRole`, `actorRef` (opaque device/membership id, no personal data), and `definitionVersion`.

**ACT-D6 Actor attribution.** Replace `unknown` with the recorded actor where a source column exists; keep `unknown` only where the source truly lacks one (`product_stock_threshold_history` — **verify** whether a `changed_by` column exists). Display name resolution **REQUIRES EXECUTIVE APPROVAL (ED-10)** because it touches personal identifiers.

**ACT-D7 Pagination.** Keep keyset cursors; keep `limit ≤ 100`; add optional server-side filters `p_event_classes text[]`, `p_from timestamptz`, `p_to timestamptz`, `p_session_id uuid` applied _inside every source branch_ so paging stays correct. Filters change the cursor domain; a cursor is only valid with the filter set that produced it (bound into the cursor payload and validated).

**ACT-D8 Detail navigation.** Map `canonicalRef.kind` → route: `sale` → sale detail (new reader, §5.9), `cash_count` → cash, `stock_count`/`product` → stock, `customer` → credit, `shop_session` → session detail, `operation`/`operation_resolution`/`local_recovery_claim` → `/owner/attention?item=`, `refund_authorization` → refund panel. Kinds with no destination render as text, not as dead links.

**ACT-D9 Historical immutability.** An event, once emitted, must not change type, time, actor or disappear, with the single exception of an explicit _reversal event_ that is a new row. Where a source can mutate (ACT-G6), either (a) read an append-only history table instead of the mutable row, or (b) emit both the original and a supersession event. The Phase 0 audit enumerates every source's mutability and selects (a) or (b) per source.

**ACT-D10 Refund and correction events.** `sale.correction.recorded` (`BUSINESS_EVENT`, new), `sale.refund.completed` (`BUSINESS_EVENT`, from `sale_refund_completions`), while authorization/attempt/report remain `LIFECYCLE_STEP`. Copy continues to state that an attempt _report_ is not a payout (13.4 F-V). A refund attempt in `unresolved`/`uncertain` is shown with the exposure wording already accepted, never as completed.

**ACT-D11 Unknown / integrity presentation.** Events whose actor, session or source link cannot be resolved render with an explicit "not recorded" label and `INTEGRITY` class — never a blank or a guessed value. Fail-visible parsing of unrecognised event types is retained **[A]** (`kind:'unrecognised'` path).

**ACT-D12 Security.** Owner-only; the reader returns no ID numbers, phone numbers, evidence paths or free text; references are ids only. Cross-tenant: every branch filters `shop_id = p_shop_id` and joins operations on `(shop_id, operation_id)`.

### 4.4 Implementation constraints for Activity changes

As for Attention (§3.4): do not extend the existing function by a fourth source patch. Preferred shape is a **new reader `owner_activity_feed_page`** that is the single canonical definition of the full feed (written once, in one migration, with its own definition test), while `owner_activity_page` is left byte-identical and deprecated by documentation only. This avoids re-pinning accepted capability manifests and lets Phase 4 run in parallel with Phase 1 after Phase 0. The decision between "new reader" and "wrap" is recorded in Phase 0 once the definition-snapshot test exists.

### 4.5 Activity acceptance tests (summary)

ACT-T1 completeness: for each business source table, inserting one canonical row produces exactly one feed event (table-driven test over §4.1 + ACT-D2).
ACT-T2 no duplicates and stable ids across two reads and across a page boundary.
ACT-T3 total order under equal timestamps (extend the 653-event equal-timestamp case).
ACT-T4 historical immutability: after state changes in `operations` and `stock_counts.validity`, previously emitted events are unchanged (ACT-D9).
ACT-T5 refund honesty: authorized/attempted/reported/unresolved never yield `sale.refund.completed`; completion yields exactly one.
ACT-T6 filters: filtered paging returns exactly the filter-matching subsequence of the unfiltered order.
ACT-T7 authority matrix (Owner / Worker / other-shop Owner / anon / revoked Owner).
ACT-T8 late sync: an offline sale synced after session close appears with `clientCreatedAt` and original `sessionId`.
ACT-T9 UI: drill-through for each `canonicalRef.kind`; no dead link; unknown renders as unknown.
ACT-T10 performance: `EXPLAIN` uses the per-source index for first page and deep cursor on seeded data (§8.4).

---

## 5. Reporting design

The full metric-by-metric contract is in `SPRINT_13_5_REPORTING_METRIC_CONTRACT_CATALOG.md`. This section states the architecture.

### 5.1 Principles [B]

- Reports derive from source ledgers; no separately edited totals (spec §9; architecture §18).
- PostgreSQL views/functions and indexed queries; **no materialized view, Redis or warehouse** unless measured latency demonstrates need and a refresh strategy exists (architecture §18).
- Server-authoritative; Worker local projections are never an input (architecture §18).
- Money is `bigint` cents, transported as strings; no floating point (spec §4.2; contracts already use `*Cents: string`).
- Never label the estimate "net profit" (spec §4.9; architecture §18).
- Zero ≠ unavailable ≠ incomplete ≠ stale ≠ estimated (spec §10).
- Owner-only; Worker has no report reader.

### 5.2 Report period model **REQUIRES EXECUTIVE APPROVAL (ED-01)**

Sprint 12 locked "no calendar month, no date-range input" **for the Sprint 12 dashboard** and deferred calendar-month reporting to "a future reporting scope" (`SPRINT_12_OWNER_DASHBOARD_DECISIONS.md:1012`). Sprint 13.5 is that scope per 13.4 §2.3. Proposed model, pending ED-01:

- A **report period** is a half-open interval of shop-local `business_date` values `[from, toExclusive)`, resolved to the set of sessions with `from ≤ shop_sessions.business_date < toExclusive`. `business_date` is the Africa/Johannesburg date of the session's `opened_at`, enforced by trigger (`20261006010000_business_session_foundation.sql:65`). This is a proposal pending ED-01.
- A session that crosses midnight belongs wholly to its opening date. Midnight never reassigns transactions (spec §4.10).
- Named presets: `DAY` (one business date), `WEEK` (Mon–Sun, shop-local), `MONTH` (calendar month, shop-local). Weeks start on Monday is itself a convention to confirm in ED-01.
- The existing `TODAY`/`7_TRADING_SESSIONS`/`30_TRADING_SESSIONS` dashboard windows are **unchanged** and remain labelled "trading sessions", never "month".
- Sessions in `OPEN/ACTIVE/CLOSING` are included and the period is marked `inProgress=true`; totals for in-progress periods are labelled "so far".
- A period with zero sessions returns `status='NO_SESSIONS_IN_PERIOD'`, with `null` totals, not zeros.

### 5.3 Attribution of corrections and refunds **REQUIRES EXECUTIVE APPROVAL (ED-02)**

Two defensible rules exist. The current query branches source different populations; whether this creates the suspected runtime mismatch is pending CH-1 (XH-01):

- **Event-session attribution (proposed default):** an amendment affects the period of the session in which it was _recorded_ (`sale_amendments.event_session_id`). Closed periods never restate; cash movements already post in the event session.
- **Original-sale attribution:** the amendment restates the original sale's period. Closed days change retroactively; cash would no longer tie to the period's cash ledger.

The catalog states every formula under the default and flags where the alternative changes the result.

### 5.4 Query and aggregation design

1. **Readers, not tables.** New `public.owner_report_*` SQL functions: `STABLE`, `SECURITY DEFINER`, `SET search_path=''`, first statement `perform private.require_owner_dashboard(p_shop_id)`, `statement_timeout` set like `owner_home_summary` (`20261101010000:135`, 10 s), `revoke … from public,anon,service_role; grant … to authenticated`.
2. **Single snapshot.** Declared `STABLE` so every statement inside shares the calling query's snapshot; a test asserts `provolatile='s'` for every report function (XH-12).
3. **Period resolution first.** One CTE resolves `p_from/p_to` (or a preset) to a bounded session-id set (hard cap, e.g. 400 sessions; larger ranges rejected with `invalid_period`, never silently truncated).
4. **Aggregates join on `(shop_id, shop_session_id)`** using the existing indexes `sales_shop_session_recorded_idx`, `expenses_owner_activity_idx` etc. (`20261030010000:4-17`).
5. **Net-of-amendment** uses `sale_amendment_lines` (signed by `line_role`) and `sale_amendment_tenders` (signed by `direction`) joined to `sale_amendments` on `event_session_id`; per-sale effective tender reuse `private.effective_sale_tenders` semantics (`20261102020000:161-175`).
6. **Drill-through readers** return paged supporting rows with the same keyset pattern as Activity, and each headline metric names the drill reader and filter that reproduces it exactly.
7. **No new tables.** Avoids a new conservation class (SQL 457) and the closed-day restatement problem.
8. **Performance gate.** Before any materialization is considered: seed ≥ 730 sessions, ~35 products, a stated per-day sale volume (to be confirmed with the business), capture `EXPLAIN (ANALYZE, BUFFERS)` and p95 latency per report; the 10 s timeout is a hard ceiling, the target is set in ED-15's measurement protocol. Materialization stays out unless that evidence fails.

### 5.5 Contract and versioning

- Zod schemas in `packages/sync-contracts/src/owner-dashboard.ts` (strict, unknown keys rejected, as for the existing readers) and typed wrappers in `apps/web/src/data/remote/owner-dashboard.ts`; generated `database.types.ts` updated by the repo's existing guard (`scripts/database-types-guard`).
- Every report returns `definitionVersion` (integer), `period`, `asOf`, `status`, `quality`, `assumptions[]` (machine codes), and per-metric `{value|null, availability}`.
- A **drift test** (same pattern as DRIFT-T1/T2) compares SQL-emitted codes with Zod enums.

### 5.6 Reconciliation expectations (summary; detailed in the catalog)

R1 independently compares sale/line-derived net value with payment/tender-derived allocations and the separately sourced legacy residual.
R2 independently reconciles opening cash and signed movements to expected close, then cross-checks till-cash expense sources against movement source ids.
R3 per product/unit/watermark: beginning stock + signed movements = ending position; source facts are not added a second time.
R4 same-population historical credit balance change = obligations issued − allocated repayments − canonical obligation reductions, checked against canonical ledger at both exact as-of boundaries.
R5 independently recomputed additive facts for adjacent disjoint closed periods equal the union, with exact half-open boundaries.
R6 source-identified drill-through independently reproduces its headline without missing or duplicate rows.
R7 completed refund principal counted once; payout and credit reductions separately reconcile to their own consequence sources.

### 5.7 Reporting scope staging

| Stage                                                   | Reports                                                                                                                                                                          | Blocked by                                                               |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| R-1 (sales & payments)                                  | Net sales, payment mix, transactions, products, refunds & corrections, pending/at-risk disclosure                                                                                | ED-01, ED-02, ED-06, ED-08, ED-09                                        |
| R-2 (cash, expenses, purchases, credit, stock quantity) | Daily/weekly/monthly cash, deposits, variance trend, expenses by category, purchases & in-transit, credit issued/repaid/outstanding/ageing, stock quantities & losses (quantity) | ED-01, ED-05, ED-07                                                      |
| R-3 (deferred valuation & profit)                       | No valuation/profit in Sprint 13.5; future separate design may cover valuation, COGS, gross profit, operating result, category performance, supplier spend                       | Separate approval of ED-03/04/14 and accepted-writer amendment; deferred |

R-3 is deferred from Sprint 13.5. Until a separate Phase 3 design and approvals, the Owner UI reports `UNAVAILABLE_COST_BASIS`/“Cost basis not recorded” and shows no profit or margin figure.

### 5.8 Empty / unavailable behaviour

`NO_SESSIONS_IN_PERIOD`, `UNAVAILABLE_COST_BASIS`, `PARTIAL` (some inputs unknown), `AVAILABLE`; metric-level availability distinguishes true zero, unknown and genuinely absent legacy inputs. A missing canonical refund stock field is never represented by replacing an existing value. The UI never renders `null` as `R0.00`.

### 5.9 New readers (inventory)

| Reader                                                  | Purpose                                                | Stage      |
| ------------------------------------------------------- | ------------------------------------------------------ | ---------- |
| `owner_report_sales(p_shop_id,p_from,p_to)`             | M-01…M-09, M-15                                        | R-1        |
| `owner_report_sales_lines_page(…)`                      | drill-through of sale/amendment lines                  | R-1        |
| `owner_sale_detail(p_shop_id,p_sale_id)`                | one sale + lines + tenders + amendments + refund state | R-1        |
| `owner_report_cash(p_shop_id,p_from,p_to)`              | M-10…M-14                                              | R-2        |
| `owner_report_expenses(…)`, `owner_report_purchases(…)` | M-16…M-19                                              | R-2        |
| `owner_report_credit(…)`                                | M-20…M-24                                              | R-2        |
| `owner_report_stock_movement(…)`                        | M-25…M-28 (quantity)                                   | R-2        |
| `owner_report_profit(…)`                                | M-29…M-33                                              | R-3, gated |

---

## 6. Owner UI design

- **Navigation:** add `/owner/reports` (period selector, report tabs) and `/owner/reports/sale/:saleId` (sale detail). Existing pages keep their routes. `OwnerShell.tsx` gains one nav entry.
- **Components:** reuse the existing read-state, freshness and quality components (`use-owner-read.ts`, `owner-formatters.ts`); one shared `MetricValue` component renders `{value, availability}` so null/unknown/zero are always visually distinct.
- **Stale/offline:** every report shows `asOf`, uses the Sprint 12 E1 age labels and shows "Showing last loaded data" when offline (no recomputation on the client).
- **Remove false disclosure:** replace "Refunds and corrections are not supported." (`OwnerPages.tsx:1351`) once XH-01 is fixed.
- **Accessibility/responsive:** existing E2E patterns (keyboard, narrow viewport) apply; tables degrade to stacked rows ≤ 640 px.
- **No dark theme, no new component library** (13.4 §2.3).
- **No client-side financial arithmetic** beyond formatting and display of server-provided strings.

---

## 7. Cross-system hardening (summary)

Detailed register: `docs/evidence/sprint-13-5-design/SPRINT_13_5_CROSS_SYSTEM_HARDENING_RISK_REGISTER.md`. Summary (17 items, XH-01…XH-17): XH-01 sales summary gross vs tender/line inconsistency and stale disclosure; XH-02 patched-function pin fragility; XH-03 mutable-source Activity events (verify); XH-04 time-basis/late-sync; XH-05 audit-event coverage; XH-06 actor attribution; XH-07 missing cost snapshot; XH-08 Activity list identity; XH-09 strict-contract deployment skew; XH-10 pending/committed separation; XH-11 unknown outcomes never netted; XH-12 report snapshot consistency; XH-13 capability/consumer registry for new readers; XH-14 conservation manifest; XH-15 disposable-DB guard staleness; XH-16 uncommitted accepted baseline; XH-17 report authorisation and tenant isolation. Corrections are the minimum needed and none refactors accepted Sprint 13.3/13.4 code.

---

## 8. Protection of accepted 13.3/13.4 contracts

### 8.1 Frozen (no edit permitted in 13.5)

- All existing migrations (new work is **new** migration files only, ≥ `20261103…`).
- `rcss_resolution.*` schema, resolution commands, observation reader, evidence-intent gates, RC-4 wait semantics, L-04 dispositions, boundary manifest and conservation manifest fixture.
- Client: `packages/sync/src/projection.ts`, `model.ts`, settlement classifier, `apps/web/src/offline/projection-*`, Dexie resolution journal and observation sequencing.
- Frozen enums: `EFFECT_RISK`, attention type letters/severity/category ordering, refund reason codes.

### 8.2 Regression gate for every 13.5 phase

A phase may not merge unless these still pass unchanged: SQL 450–458, `operation-resolution-api`, `local-recovery-claim-api`, `evidence-resolution-kinds`, `refund-lifecycle-api`, `refund-security-matrix`, `owner-dashboard-api`, `sale-correction-api`, `cash-api`, the 13.4 Vitest/E2E set listed in the baseline report §11, and the DRIFT tests.

### 8.3 Migration discipline

New objects only; additive columns allowed solely where an ED approves them (cost snapshot). No `ALTER` of frozen functions, triggers or constraints. Any change to an object listed in a capability manifest is out of scope without an explicit amendment document.

---

## 9. Execution design

Phases are dependency-ordered. Complexity is **relative** (S < M < L < XL); no calendar estimates are given.

```
Phase 0 ─┬─► Phase 1 ─► Phase 2 ─► Phase 3 (gated)
         ├─► Phase 4 ──────────────┐
         └─► Phase 5 ──────────────┤
                                   ▼
                         Phase 6 (UI) ─► Phase 7 (verification & evidence)
```

### Phase 0 — Approval gate and characterization baseline (S–M)

- **Scope:** (a) obtain ED-01…ED-16 decisions that gate later phases; (b) add **characterization tests only** that pin current behaviour: `owner_sales_summary` with a corrected sale and a refunded sale (confirms/refutes XH-01); Activity source mutability audit (XH-03: can `operations.state` leave `needs_attention/rejected`? can `stock_counts.validity` change after submission?); a SHA-256 definition snapshot of `owner_attention_page`/`owner_activity_page` consistent with the existing pins; table-driven inventory of every attention type and event type; (c) record the commit/staging boundary for the dirty tree (ED-16).
- **Dependencies:** none.
- **Files:** `supabase/tests/46x_sprint_13_5_characterization.test.sql`, `scripts/owner-report-baseline.test.mjs`, docs.
- **Schema/API:** none.
- **Security:** read-only fixtures on the disposable DB only; no AVYL, no hosted, no working-DB reset.
- **Acceptance tests:** CH-1…CH-6 (Requirement Matrix).
- **Exit criteria:** ED-01/02/16 decided; characterization suite green and committed as evidence; XH-01/XH-03 confirmed or refuted in writing.

### Phase 1 — Sales, payments, refunds and corrections report + sale drill-through (M–L)

- **Scope:** `owner_report_sales`, `owner_report_sales_lines_page`, `owner_sale_detail`; fix XH-01 by making the _new_ reader the canonical net-sales source and (if ED approves) re-pointing the Sales screen to it, leaving `owner_sales_summary` untouched.
- **Dependencies:** Phase 0; ED-01, ED-02, ED-06, ED-08, ED-09.
- **Files:** new migration; `packages/sync-contracts/src/owner-dashboard.ts`; `apps/web/src/data/remote/owner-dashboard.ts` and `database.types.ts`; `scripts/owner-report-sales-api.test.mjs`; `supabase/tests/47x_*`; integration-suite registration (`scripts/integration-suites-guard.mjs`).
- **Schema/API:** three new `SECURITY DEFINER` readers; indexes only if EXPLAIN demands.
- **Security:** Owner-only; 9-role matrix pattern; no table grants.
- **Acceptance:** REP-T1…T12.
- **Exit:** R1, R5, R6, R7 reconciliation suites green; no frozen suite changed.
- **Complexity:** L.

### Phase 2 — Cash, expenses, purchases, credit, stock-quantity reports (L)

- **Scope:** R-2 readers per §5.9; deposits expected/actual/variance; variance trend series; expense by category with `purchase_payment` handled per ED-05; purchases & in-transit; credit issued/repaid/outstanding/ageing; stock movements and losses in quantity.
- **Dependencies:** Phase 1 (period resolver, contract pattern); ED-05, ED-07.
- **Files:** new migration(s); contracts; API tests; SQL tests; credit-consumer registry rows.
- **Security:** credit readers registered in `private.credit_consumer_registry`; ID numbers never selected.
- **Acceptance:** REP-T13…T25 quantity-only; valuation variants of REP-T25 and REP-T26…T30 are deferred and are not Sprint 13.5 acceptance.
- **Exit:** R2, R3 (quantity), R4 reconciliations green.
- **Complexity:** L.

### Phase 3 — Costing, valuation and estimated profit (XL, **gated**)

- **Scope:** deferred from 13.5. Any later Phase 3 requires separate approval and design for costing method, opening inventory basis, conversions, adjustments, sale-line snapshots, digital-service costs, historical treatment, and accepted-writer amendments before valuation or profit implementation.
- **Dependencies:** separately approved Phase 3 design; ED-03, ED-04, ED-05, ED-09, ED-14; **a schema change to accepted sale tables**, which requires an explicit amendment to the 13.0 sale foundation contract and conservation-class review.
- **Risk:** changes to `create_sale`-path functions touch frozen financial writers; this phase therefore requires its own technical design and executive approval and **must not start on the authority of this document**.
- **Exit:** every profit figure reproducible from records and discloses assumptions (spec §11.16).
- **Complexity:** XL.

### Phase 4 — Activity feed v2 (M–L)

- **Scope:** ACT-D1…D12 via a new `owner_activity_feed_page`; indexes for new sources; mutability corrections per Phase 0 audit.
- **Dependencies:** Phase 0 only (parallel with Phase 1). Drill targets for sale detail depend on Phase 1.
- **Security:** ACT-D12; Owner-only.
- **Acceptance:** ACT-T1…T10.
- **Exit:** completeness table green; immutability test green; 13.3/13.4 Activity tests unchanged.
- **Complexity:** L.

### Phase 5 — Attention enhancements (S–M)

- **Scope:** ATN-D1…D6, optional D7 per ED-12; quality totals reader.
- **Dependencies:** Phase 0.
- **Acceptance:** ATN-T1…T7.
- **Exit:** taxonomy drift test, totals conservation, 13.3/13.4 attention suites unchanged.
- **Complexity:** M.

### Phase 6 — Owner UI (L)

- **Scope:** reports routes, period selector, metric component, sale detail, Activity filters/drill-through, Attention summary chips/quality line; removal of the stale disclosure.
- **Dependencies:** Phases 1, 2, 4, 5 readers and contracts (Phase 3 optional).
- **Files:** `apps/web/src/routes/owner/*`, `OwnerShell.tsx`, `App.tsx`, `global.css`, tests.
- **Security:** no client-side arithmetic; no caching of report data across sign-out (existing Owner query-key generation scoping, `ownerQueryKey(shopId, authGeneration, …)`).
- **Acceptance:** UI-T1…T14; E2E on disposable Supabase.
- **Exit:** a11y/keyboard/responsive checks pass; offline/stale states shown.
- **Complexity:** L.

### Phase 7 — Cross-system verification and evidence (M)

- **Scope:** reconciliation suite on seeded multi-week data; concurrency (report during writes → single-snapshot); security matrix; performance protocol; full frozen-suite regression; evidence pack with hashes and run manifest in the established `docs/evidence/` convention.
- **Dependencies:** all previous phases that shipped.
- **Exit:** every Requirement Matrix row `Accepted` or explicitly `Deferred by ED`; known-gaps list; independent review.
- **Complexity:** M.

---

## 10. Acceptance strategy

1. **Requirement-traced:** every requirement ID in the matrix names ≥ 1 test ID; every test ID names the layer (SQL, API, Vitest, Playwright).
2. **Real Postgres for anything numeric or security-relevant** (architecture §21: mocks cannot stand in for SQL behaviour, RLS or atomicity).
3. **Reconciliation-first:** R1–R7 are executable assertions over a seeded multi-session, multi-tender, corrected, refunded, credit and offline-synced dataset.
4. **Mutation tests** (existing 12.x practice, `*_MUTATION_TRACE.md`): break each formula and confirm a test fails.
5. **Independent review before acceptance;** this design does not self-accept.
6. **Evidence pack** under `docs/evidence/sprint-13-5-<phase>/` with command, target, timestamp, exit status, SHA-256 of sources, as in `docs/evidence/sprint-13-5-baseline/RUN_MANIFEST.md`.

---

## 11. Exclusions (Sprint 14 launch work not in 13.5)

Backup/restore and evidence-recovery drills; retention policy implementation; privacy/legal confirmation; production/staging deployment, activation and rollout; target-tablet acceptance; email/push notification delivery (see ED-11); hosted-environment changes; incident cleanup (INC-13.4-1 remains open/contained); AVYL integration; data migration of real shop data.

---

## 12. Restrictions observed in producing this document

No product implementation; no database mutation; no working-RCSS reset; no incident cleanup; no AVYL access; no hosted database change; no staging; no commit; no push; no deployment; no activation.

**DRAFT — PENDING COO/CEO APPROVAL**

## 13. Targeted design corrections for independent review (normative)

This section and the corrected metric catalog supersede conflicting earlier prose in this draft. They do not approve any proposal, reopen accepted 13.3/13.4 contracts, or authorize product changes.

### 12.1 Refund stock evidence and effects

The canonical refund data are distinct: refund line `return_disposition`; line `inventory_effect_state`; and authorization/amendment `stock_effect_ack`. Preserve source values and identities independently. The accepted domains include `returned_sellable`, `returned_damaged`, `returned_expired`, `not_returned`, `digital`; inventory outcomes `restore_posted`, `absorbed_by_count`, `deferred_to_count`, `not_restored`, `not_applicable`; and acknowledgement `none`/`defer_to_count`. Do not replace these with a generic `NOT_RECORDED` value or imply that an authorization means stock moved. Unknown/absent is permitted only for a canonical legacy source that genuinely lacks that field. Reporting may describe evidence; it may not create refund, inventory, or valuation effects. ED-09 remains a proposal about reporting presentation.

### 12.2 Financial reconciliation and signed conventions

The catalog's §11.1 and R1–R7 are normative. In particular, original sales/recorded original tenders are positive; amendment replacement lines are positive and reversed lines negative; amendment tender sign follows canonical `direction`; completed refund principal reduces revenue once. Original-sale `sale_id` and amendment `event_session_id` remain separately available. M-04 is calculated from sales and line effects; tender mix is independently calculated from payment/tender facts. R1's legacy residual is the original-sale `sales.total_cents` less persisted original tender rows only for committed payload-version-1 sales, attributed to the original sale session; it is never derived from report totals. Later amendments have independent signed line/tender effects and do not create a new legacy residual. Non-legacy unexplained residual is a mismatch.

Refund completion principal, payout evidence, and credit obligation reduction are separate checks. Payout/cash/card and credit reduction are not substitute definitions of revenue. An authorization, attempt, submission, report, or successful client response is not proof of financial completion. Repayments remain collections of receivables, never revenue. Each reconciliation test must use seeded source records and include a deliberate mutation expected to fail (wrong sign, omitted source row, wrong session, or double-counted refund as applicable); self-derived equality alone is not acceptance.

### 12.3 Period identity and historical balances

ED-01 and ED-02 explicitly remain **PENDING EXECUTIVE APPROVAL**. The proposal uses shop-local business-date half-open periods resolved by session opening date; a session crossing midnight belongs to its opening business date. Keep distinct: session opening business date; event recording session; original sale session; purchase date; payment session; receipt session; and historical as-of boundary. Every event uses its own canonical session field. For correction/refund effects, event-session is the recommended attribution, with original sale id retained for drill-through; the original-sale rule is an explicit alternative and changes historical closed periods. Never mix session selection with unrelated raw timestamp cutoff.

Credit opening/change/closing balances use one canonical obligation population. The historical boundary is the exclusive `closed_at` of the last included closed session; in-progress reports use one captured response-level `asOf`. Reconstruct from obligations, `credit_repayment_allocations` and `private.credit_obligation_reductions`, applying recorded ledger facts strictly before the same boundary timestamp. Compare each reconstructed boundary with canonical checked ledger state. If history is incomplete or the comparison fails, expose unknown/unavailable and fail R4; do not approximate.

### 12.4 Stock dimensions and movement conservation

No aggregation crosses product, product kind, or unit. At each `(shop_id, product_id, product_kind, unit_code)` and matching ledger watermark: beginning position + signed in-period `inventory_movements.quantity_delta` = ending position. Canonical receipts, sales, conversions, approved count decisions, write-offs, and refund disposition are source facts; inventory movements are resulting effects. List source facts as provenance/reason, not as extra movements. Count each loss once. No stock valuation or conversion valuation formula is proposed in this sprint.

### 12.5 Phase 3 costing/profit deferral

M-29 through M-33 are deferred from Sprint 13.5. Profit/valuation is `UNAVAILABLE_COST_BASIS` (`value=null`) until separately approved costing method, opening inventory basis, conversions, adjustments, sale-line cost snapshots, digital-service costs, historical treatment, and amendments by accepted writers. Missing historical cost is explicit; a cost-covered revenue subtotal is never presented as total gross profit. ED-03/04/14 approval would only commission a separate design unless implementation is separately authorized.

### 12.6 Attention and Activity scope boundaries

The matrix retains exactly ten Attention requirements ATN-R1–R10 and twelve Activity requirements ACT-R1–R12; the existing 13.4 baseline is separately identified from each proposed delta. Attention stays a canonical derived set: no duplicate stored state, new closure state, command, or resolution lifecycle. Optional deposit-due, in-transit purchase, and credit-near-due categories remain ED-12 pending approval. No notifications or new write-off workflow are authorized.

Activity additions require a real canonical source row, stable source identity, shop/session identity when present, and a source-level acceptance case. Existing 13.4 records/events remain frozen. A proposed event type lacking a confirmed canonical source is a characterization item, not a requirement to fabricate a source. Event actor/time remains what the canonical record supports; unknowns stay visibly unknown. ED-10 is pending approval, with existing server-time/role presentation as the narrow default.

### 12.7 ED-16 baseline proposal

ED-16 proposes a SHA-256 freeze manifest as an immediate review aid and a later authorized base commit as the preferred implementation boundary. Proposed manifest inventory: branch and full HEAD; `git status --porcelain=v1 -uall` snapshot (236 collapsed status entries; 537 file-level entries at correction inspection); exact frozen accepted 13.0–13.4 source paths selected from the accepted handovers; hashes for contract files and all migration SQL; hashes of existing execution evidence; and explicit path/status/hash for each pre-existing dirty/untracked item. Comparison procedure: regenerate the full inventory; require identical frozen-path set and digest; report additions/removals/changed hashes separately; compare staged and unstaged diff names; fail closed on missing/unreadable files. Existing `SHA256SUMS.txt` covers selected focused UI/API/source files only and is not a complete frozen-source manifest. A hash proves byte identity relative to a recorded list, not review, approval, or safe versioning. The uncommitted accepted work can still be accidentally altered or lost and cannot be cleanly distinguished from later edits until its authorized owner establishes a fixed base. ED-16 is **PENDING EXECUTIVE APPROVAL**; no stage/commit/push is authorized here.

**DRAFT — PENDING COO/CEO APPROVAL**
