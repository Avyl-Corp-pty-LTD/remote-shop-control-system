# Sprint 13.5 — Executive Decisions Required

**STATUS: DRAFT — PENDING COO/CEO APPROVAL.** These are questions, not decisions. No option below has been chosen. Recommendations are advisory and carry no authority.

Parent: `docs/decisions/SPRINT_13_5_TECHNICAL_DESIGN.md`. Metric consequences: `docs/decisions/SPRINT_13_5_REPORTING_METRIC_CONTRACT_CATALOG.md`.

**How to read each row.** _Gates_ names the phase that cannot start (or the capability that is not shipped) until the decision exists. _Default if undecided_ is what the design does in the absence of a decision — in every case the safer, narrower behaviour. _Evidence_ names why the repository cannot answer it.

Legend: **P** = blocks a phase; **F** = blocks one feature only; **T** = timing/governance.

---

## Decisions that gate reporting (Stage R-1/R-2)

### ED-01 — Report period model [P: Phase 1]

- **Question:** Are Sprint 13.5 reports defined over shop-local `business_date` ranges (Day, Week, calendar Month, custom range), in addition to the existing rolling "trading session" windows?
- **Why it needs a decision:** Sprint 12 locked _no_ calendar-month, month selector or date-range input and deferred them to "a future reporting scope" (`SPRINT_12_OWNER_DASHBOARD_DECISIONS.md:1006-1012`, E5). Spec §9 asks for daily, weekly and monthly reports. A session can cross midnight, so "a day" must be defined as a session's opening date.
- **Options:** (a) business-date ranges with Day/Week/Month presets (design default); (b) keep only trading-session windows and call them the weekly/monthly equivalents; (c) (a) plus free custom range.
- **Sub-decisions:** first day of week (Monday proposed); whether in-progress periods are shown ("so far").
- **Recommendation:** (a). It satisfies spec §9 without breaking Sprint 12 labels.
- **Default if undecided:** Phase 1 builds nothing beyond the existing windows.

### ED-02 — Attribution of corrections and refunds [P: Phase 1]

- **Question:** Does a correction or completed refund count in the period of the session in which it was _recorded_, or does it restate the period of the _original sale_?
- **Why:** Spec §4.8 requires corrections to be linked and auditable but does not say which day's report changes. The code mixes both today (XH-01): headline gross uses the original sale session, product/tender lines use the amendment's event session.
- **Consequences:** _Event-session_: closed periods never change; cash ties to the day the cash moved. _Original-sale_: sales history is "truer" per sale but closed-day totals change after the fact and no longer reconcile to the cash ledger without a bridge.
- **Recommendation:** event-session attribution, with the sale drill-through showing the original sale and every amendment.
- **Default if undecided:** event-session (it matches cash and existing tender behaviour), flagged in every response as `assumptions: attribution=event_session`.

### ED-06 — Revenue and discount definition [F: M-04]

- **Question:** Confirm "Revenue" = net completed sales after completed refunds and recorded corrections (spec §4.9). Should price discounts (catalogue price vs actual selling price) be reported separately?
- **Evidence:** `sale_lines` stores the actual `unit_price_cents` and a price id; no discount column was found. The spec describes an "explicit discounted-sale action" with discount amount preserved; confirm whether that action exists and where the amount is stored before any discount report is designed.
- **Default:** revenue as recorded; no discount report.

### ED-08 — Transaction count and average basket basis [F: M-06, M-07]

- **Question:** Is a fully refunded sale still a "transaction"? Is average basket computed on net sales or gross?
- **Default:** count originals (refunded included, with a refunded-count shown); basket on net.

### ED-05 — Operating-expense classification [F: M-16, M-32, M-33]

- **Question:** Confirm the existing classification: merchandise `purchase_payment` is **not** an operating expense; `purchase_transport`, utilities, repairs, supplies, bank charges and other **are**.
- **Evidence:** this is already encoded in `public.expense_categories.is_operating_expense` (`20261011010000_cash_foundation.sql:38-45`), an immutable configuration. The decision is only to confirm it is the intended treatment for the estimated operating result.
- **Default:** use the existing flags.

### ED-07 — Credit recognition and bad debt [F: M-20…M-24, M-33]

- **Question:** Confirm credit sales are revenue when sold (accrual), repayments are not revenue. What happens to credit that is never repaid — is a write-off workflow wanted?
- **Evidence:** no write-off, bad-debt or forgiveness command exists in `supabase/migrations/`. A write-off would be a new financial command and is outside a _reporting_ sprint.
- **Default:** accrual at sale; no write-off; overdue amounts reported as overdue receivables.

### ED-09 — Refund stock evidence in reports [F: M-15, M-27, M-30]

- **Question:** The accepted refund source already records `return_disposition`, `inventory_effect_state`, and `stock_effect_ack` separately. ED-09 asks how the report should present those existing facts; it does not ask to create classification or effect data.
- **Default:** report the existing canonical `return_disposition`, `inventory_effect_state`, and `stock_effect_ack` as separate fields; show unknown only when a canonical legacy source genuinely lacks a field. No invented stock movement, valuation, or `NOT_RECORDED` replacement.

---

## Decisions that gate profit and valuation (Stage R-3)

### ED-03 — Costing method for stock valuation and COGS [P: Phase 3]

- **Question:** Weighted average, FIFO layers, or latest purchase cost?
- **Why:** Spec §4.1: "the exact costing algorithm is an architecture decision"; none is recorded. Cost exists only on `purchase_line_costs(line_cost_cents)` (nullable). Conversion/repacking cost transfer is specified (spec §4.1) but not implemented.
- **Consequences:** Changes valuation and gross profit, can't be re-derived silently later without restating history; FIFO needs layer tracking; weighted average is the simplest to explain to the shop.
- **Recommendation:** weighted average per product, with explicit "Estimated" labelling and missing-cost disclosure. (Advisory.)
- **Default:** profit and valuation not shipped.

### ED-04 — Cost snapshot on sale and digital-service cost [P: Phase 3]

- **Question:** (a) Approve adding a server-derived cost snapshot to sale lines at acceptance time (touches the accepted sale tables and writers). (b) How is the underlying cost or markup of airtime/electricity/betting vouchers captured — a catalogue field set by the Owner, or per-sale entry by the Worker?
- **Why:** Spec §4.2 and §11.16 require snapshotted cost; `sale_lines` and `products` have no cost field (`20261009010000:48-62`, `20261007010000:14-32`). Historical sales cannot be back-filled truthfully.
- **Consequence of "no":** estimated gross profit and operating result are permanently unavailable for past data and shown as unavailable.
- **Note:** changing sale tables/writers modifies frozen 13.0 financial code and needs its own design and conservation-class review. This ED authorises _designing_ it, not building it.
- **Default:** no profit figures; UI states "Cost basis not recorded".

### ED-14 — Phase 3 go / no-go [P: Phase 3]

- **Question:** After ED-03/04, authorise a separate Phase 3 technical design, or defer profit and valuation beyond Sprint 13.5.
- **Recommendation:** treat Phase 3 as a distinct sprint slice; 13.5 can be accepted without it provided the unavailable state is explicit.

---

## Decisions that gate Activity and Attention

### ED-10 — Activity ordering basis and actor identity [F: Activity v2]

- **Question:** (a) Order the feed by _server record time_ (proposed, stable, total) or by _business time_ (client creation time)? (b) Show only the actor _role_ (today), or an actor name?
- **Why:** Offline-created operations sync late. Client time is clock-dependent and not append-stable; server time is stable. Names are personal identifiers; the spec limits sensitive data exposure (spec §10).
- **Recommendation:** order by server time and display "performed offline at <client time>" as extra information; show role plus an opaque device label; no personal names in 13.5.
- **Default:** as recommended.

### ED-12 — Attention additions and E3 revisit [F: ATN-D7]

- **Question:** Add Owner Attention items for (i) Wednesday/Saturday deposit due with no actual deposit, (ii) paid-but-unreceived purchases in transit, (iii) credit nearing due date? Reopen Sprint 12 E3 ("deposit-slip evidence not tracked") now that the evidence foundation exists (13.1)?
- **Why:** Spec §8 lists them as surfaced exceptions; Sprint 12 closed E3/E4 for that sprint; 13.4 forbids new attention categories _in 13.4_, not in 13.5. Each addition changes severity/ordering tables that were frozen by 13.3 §14 and requires deterministic rules and dedup identities.
- **Default:** none added; taxonomy documented only (ATN-D1).

### ED-11 — Notifications [F: out of Sprint 13.5 unless approved]

- **Question:** Are notifications (open/close, cash discrepancy, low stock, deposit, credit activity) part of 13.5?
- **Evidence:** architecture §19 specifies origin and deduplication; no notification table or delivery mechanism exists. Delivery (email/push) involves external services and is closer to launch readiness.
- **Recommendation:** not in 13.5; dashboard exceptions (Attention) already cover V1's "visible dashboard exceptions".
- **Default:** excluded.

### ED-13 — Exports (CSV/PDF) and scheduled reports [F]

- **Question:** Are report exports needed in 13.5?
- **Evidence:** Sprint 12 excluded monthly exports. Exports are outbound data egress of financial records.
- **Default:** excluded.

---

## Governance and measurement decisions

### ED-15 — Performance targets and data-volume assumptions [T]

- **Question:** What query-latency target and data volume define "acceptable" before any materialization is considered? Needed inputs: sessions/year, sales/day, peak concurrent Owner readers, history horizon (e.g. 2 years).
- **Evidence:** architecture §18 forbids materialization until measured latency demonstrates need. The existing reader ceiling is `statement_timeout = 10 s` (`20261101010000:135`).
- **Default:** p95 ≤ 2 s on a seeded 730-session dataset at the stated volume; hard ceiling 10 s.

### ED-16 — Commit/staging boundary of the accepted-but-uncommitted baseline [T]

- **Question:** The accepted Sprint 13.0–13.4 work is uncommitted. Earlier captured status was 232 paths; current correction inspection is 236 paths (80 modified, 156 untracked), branch `main`, HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8`. The former is a historical snapshot; the latter is current. Should the authorized owner commit the accepted baseline before implementation, or approve a complete manifest comparison procedure as an interim guard?
- **Why:** Without a fixed base, "protect accepted contracts" cannot be verified by diff; a stray edit to a frozen file can be hidden among existing uncommitted changes. The earlier 232-path snapshot has no full inventory; current complete inventory is captured for comparison.
- **This design did not stage, commit or push anything.**
- **Default:** implementation does not start until a fixed authorized base commit or a complete frozen-path manifest plus comparison procedure is approved and captured. The existing selected-file manifest is not complete. A manifest proves byte identity only; uncommitted accepted work remains at risk of accidental change or loss and is not safely versioned.

---

## Summary table

| ED  | Topic                              | Blocks      | Default if undecided                       |
| --- | ---------------------------------- | ----------- | ------------------------------------------ |
| 01  | Period model                       | Phase 1     | existing windows only                      |
| 02  | Correction/refund attribution      | Phase 1     | event-session, disclosed                   |
| 03  | Costing method                     | Phase 3     | no valuation/profit                        |
| 04  | Cost snapshot, digital cost        | Phase 3     | no profit; "Cost basis not recorded"       |
| 05  | Operating-expense classification   | M-16/32/33  | existing flags                             |
| 06  | Revenue / discount definition      | M-04        | as recorded; no discount report            |
| 07  | Credit recognition / bad debt      | M-20…24     | accrual; no write-off                      |
| 08  | Transaction count / basket         | M-06/07     | originals; net basket                      |
| 09  | Refund stock evidence presentation | M-15/27/30  | Existing canonical fields shown separately |
| 10  | Activity order and actor identity  | Activity v2 | server time; role + device label           |
| 11  | Notifications                      | —           | excluded                                   |
| 12  | Attention additions / E3           | ATN-D7      | none added                                 |
| 13  | Exports                            | —           | excluded                                   |
| 14  | Phase 3 go/no-go                   | Phase 3     | deferred                                   |
| 15  | Performance targets                | Phase 7     | p95 ≤ 2 s / 10 s ceiling                   |
| 16  | Baseline commit boundary           | Phase 1+    | do not start without frozen base           |

**Approval record (to be completed by the approver; intentionally blank):**

| Field              | Value |
| ------------------ | ----- |
| Approved by        |       |
| Date               |       |
| Decisions approved |       |
| Decisions amended  |       |

**DRAFT — PENDING COO/CEO APPROVAL**

## Executive decision register — complete approval record

Every recommendation below is a proposal. **Approval status for ED-01 through ED-16: PENDING EXECUTIVE APPROVAL.** No ED is approved by this packet. “Default” applies only if an executive explicitly adopts it; no report behavior is authorized by silence.

| ED                               | Exact options                                                                                                                                                                               | Recommended default                                                         | Business consequence                                                           | Engineering consequence                                                                           | Gate / scope effect                                            | Status  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------- |
| 01 Period model                  | A business-date Day/Mon–Sun Week/calendar Month; B existing trading-session windows only; C A plus custom ranges                                                                            | A, with Monday week start; in-progress shown “so far”                       | Defines reproducible day/week/month totals                                     | New bounded session resolver; existing windows unchanged                                          | Core reporting blocker; C expands selector only                | Pending |
| 02 Correction/refund attribution | A event recording session; B original sale session                                                                                                                                          | A, preserve original sale identity in detail                                | A keeps closed periods stable; B restates past reports                         | Apply one attribution across lines, tender, refund, product and drill rows                        | Core reporting blocker                                         | Pending |
| 03 Costing method                | Weighted average; FIFO layers; latest cost; defer                                                                                                                                           | Defer                                                                       | No valuation/profit now                                                        | Separate cost-layer/design work required for any method                                           | Phase 3 deferred                                               | Pending |
| 04 Cost capture                  | Server sale-line cost snapshot plus digital-service cost/markup; no new capture                                                                                                             | No new capture in 13.5                                                      | Historical profit remains unavailable                                          | Any capture change alters accepted writers/schema; separate design/amendment                      | Phase 3 deferred                                               | Pending |
| 05 Operating expense             | Confirm existing `is_operating_expense` flags; redefine categories                                                                                                                          | Confirm existing flags                                                      | Determines estimated operating result convention                               | Reader follows canonical flag; no writer change                                                   | Non-blocking if default adopted; Phase 3 only for result       | Pending |
| 06 Revenue/discount              | Revenue as committed sale value after corrections and completed refunds; separately report discounts only if canonical discount source is confirmed; alternatively no revenue label / defer | Net recorded value; no discount metric absent source                        | Defines reported sales value without inventing discounts                       | Independent line/tender calculation and exact refund-once rule                                    | Core M-04 reporting decision                                   | Pending |
| 07 Credit/bad debt               | Accrual at sale, repayments collections, no write-off; or authorize a separate write-off policy/workflow design                                                                             | Accrual; no write-off workflow                                              | Receivable shown outstanding/overdue; no fabricated bad debt                   | Repayments never revenue; new write-off command is separate scope                                 | Credit reporting policy; write-off deferred                    | Pending |
| 08 Transaction/basket            | Count original transactions including refunded with separate refunded count; or exclude fully refunded; basket on net or gross                                                              | Count originals; refunded separate; average uses net revenue/original count | Makes count/average interpretable after refund                                 | Define numerator/denominator and zero behavior                                                    | R-1 decision                                                   | Pending |
| 09 Refund stock reporting        | Display three canonical facts separately; or restrict to canonical disposition only; no derived stock effect                                                                                | Display disposition, effect state, acknowledgement separately               | Shows what was classified and what inventory effect is recorded                | Reader consumes canonical fields, no mutation or valuation                                        | Refund report feature; no change to accepted writer            | Pending |
| 10 Activity time/actor           | Server record time + role/opaque ref; business/client time; role only vs name                                                                                                               | Keep server order and role/opaque ref; no names                             | Stable chronology; limits personal details                                     | No reordering on device clock; names require separate privacy choice                              | Activity presentation feature                                  | Pending |
| 11 Notifications                 | Include notifications; or exclude                                                                                                                                                           | Exclude                                                                     | No outbound alerts in 13.5                                                     | Avoid delivery infrastructure/external service                                                    | Out of scope                                                   | Pending |
| 12 Attention additions/E3        | Add deposit due, in-transit purchase, credit-near-due; select subset; or none/revisit later                                                                                                 | None until explicit category rules and E3 revisit approval                  | Existing Attention remains stable                                              | No duplicate state; any approved category needs canonical source, severity/identity/test          | Attention feature gate                                         | Pending |
| 13 Exports/scheduled reports     | CSV/PDF and/or scheduled delivery; or exclude                                                                                                                                               | Exclude                                                                     | Reports remain on-screen                                                       | No export or data-egress path                                                                     | Out of scope                                                   | Pending |
| 14 Phase 3                       | Authorize separate Phase 3 design; defer beyond 13.5; authorize implementation separately                                                                                                   | Defer Phase 3; require separate approval for design and implementation      | Profit/valuation remain unavailable                                            | M-29…M-33 cannot ship without cost decisions and accepted-writer amendment                        | Explicitly deferred                                            | Pending |
| 15 Performance                   | Adopt p95 ≤2s on stated 730-session dataset and 10s hard ceiling; or set targets after business volume provided                                                                             | Collect workload inputs, then approve benchmark                             | Sets acceptable report responsiveness                                          | No materialization before measured need                                                           | Does not block definition design; gates performance acceptance | Pending |
| 16 Source baseline               | Authorized base commit; complete SHA-256 freeze manifest + comparison; or pause implementation                                                                                              | Complete manifest immediately and authorized commit before implementation   | Makes accepted work reviewable but does not protect against loss like a commit | Hash frozen source/contracts/migrations/evidence; compare full worktree and staged/unstaged state | Governance blocker to implementation                           | Pending |

### Minimum executive decisions before implementation

- **Core reporting blockers:** ED-01 period model, ED-02 attribution, ED-05 expense classification, ED-06 revenue definition, ED-07 credit recognition, ED-08 transaction/basket basis, ED-09 refund evidence presentation, and ED-16 source baseline. The recommended defaults must be explicitly adopted before the affected metric contracts are treated as approved.
- **Activity/Attention:** ED-10 for any changed ordering or actor display; ED-12 before optional categories. Existing derived Attention/resolution and canonical Activity behavior remain the baseline. ED-11 and ED-13 can remain excluded by explicit adoption of their defaults.
- **Deferred Phase 3:** ED-03, ED-04 and ED-14 must be separately decided before any costing/profit design; ED-05 and ED-09 also affect that scope. Default proposal is defer with `UNAVAILABLE_COST_BASIS`.
- **Performance governance:** ED-15 sets workload assumptions and target before performance acceptance (PERF-1); it does not decide report formulas. ED-11 notifications and ED-13 exports remain excluded by proposed defaults.
- **ED-16 baseline:** approval of a manifest procedure does not make dirty accepted work versioned or safe from loss. Prefer an authorized base commit before product implementation.

All decisions remain pending. This executive register records proposals and impact only; it is not an approval record.

**DRAFT — PENDING COO/CEO APPROVAL**
