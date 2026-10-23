# Sprint 13.5 requirement status

Status below reconciles the approved Sprint 13.5 matrix and ED-01–ED-16 with the implementation and current evidence. The manifest and approved scope are unchanged. The status distinguishes behavior from test depth; no requirement is called complete solely because a reader or page exists.

## Attention

| Requirement | Status | Evidence |
|---|---|---|
| ATN-R0 / R1 / R10 — accepted derived set, paging, resolution lifecycle | EXISTING AND VERIFIED | Existing 13.3/13.4 readers and lifecycle preserved. Quality totals derive from the existing set; no second Attention state was introduced. |
| ATN-R2 — type/problem/action/route/source taxonomy | IMPLEMENTED AND TESTED | `SPRINT_13_5_ATTENTION_TAXONOMY.md`; drift test covers 17 types and 30 reason codes. |
| ATN-R3 — category/severity counts and destination navigation | IMPLEMENTED AND INTEGRATED | Server totals and Owner navigation chips use existing destination routes. The live Owner browser run loads real totals. |
| ATN-R4 — quality totals and not-assessed count | IMPLEMENTED AND TESTED | Owner-only reader pages the canonical derived set; API asserts assessment and quality counts reconcile. |
| ATN-R5 — fail-closed all-clear | IMPLEMENTED AND TESTED | Contract and UI tests suppress all-clear for unknown, stale, offline, unavailable, partial, actionable, or truncated data. |
| ATN-R6 — stale/offline snapshot with `asOf` | IMPLEMENTED AND TESTED | UI unit tests verify last-snapshot wording while offline and unavailable quality response wording. |
| ATN-R7 — cleared-item Activity trail | IMPLEMENTED AND TESTED | Refund completion and resolution-decision source events are present; refund lifecycle API asserts one completion event and distinct payout evidence. |
| ATN-R8 — deposit due/in transit/near due | DEFERRED BY ED-12 | No optional deposit categories were added. |
| ATN-R9 — Owner-only Attention access | IMPLEMENTED AND TESTED | Full reader authority matrix includes Attention quality totals. |

## Activity v2

| Requirement | Status | Evidence |
|---|---|---|
| ACT-R0 / ACT-R12 — preserve accepted feed; additive v2 | EXISTING AND VERIFIED | `owner_activity_page` remains unchanged; v2 is additive. |
| ACT-R1 — five-class event taxonomy | IMPLEMENTED AND TESTED | SQL classifier, strict response contract, taxonomy/source drift test. |
| ACT-R2 — stable identity and provenance fields | IMPLEMENTED AND TESTED | API checks event/source identity, source id, session, server time, client time, actor role, opaque device reference, and definition version. |
| ACT-R3 — canonical source coverage and source indexes | IMPLEMENTED AND TESTED | v2 covers 27 canonical sources. Sale/correction, refunds, purchase/receipt, inventory conversion/write-off/opening, price/customer/credit, resolution/cash sources have API/integration checks; source page indexes are shop-scoped. |
| ACT-R4 — total order, tie break, filter-bound cursor | IMPLEMENTED AND TESTED | API test creates two source events with identical server time and proves event-id order and complete, non-duplicate cursor pagination under a filtered time interval. |
| ACT-R5 — server-time ordering and actor role | IMPLEMENTED AND TESTED | ED-10 fields and server-time ordering are asserted by API tests. Names and personal details are excluded. |
| ACT-R6 — source-specific historical integrity | VERIFIED NO DEFECT IN REVIEWED SOURCES | Terminal operation decisions and immutable finalized records are used; stock-count event does not filter out a later-invalidated count. Historical source characterization is recorded in the Activity taxonomy. |
| ACT-R7 — refund lifecycle honesty | IMPLEMENTED AND TESTED | Authorization/attempt/report are lifecycle steps; completion is one business event; payout facts remain separate. |
| ACT-R8 — unknown/unavailable rendering | IMPLEMENTED AND TESTED | Unknown actor is classified `INTEGRITY`; unknown event type is schema-visible and Owner detail routes use supported destinations. |
| ACT-R9 — valid detail navigation | IMPLEMENTED AND INTEGRATED | Route drift check verifies every SQL Owner destination against the real router; live browser follows sale detail. Unsupported kinds remain without inferred links. |
| ACT-R10 — class/time/session filters and cursor semantics | IMPLEMENTED AND TESTED | API tests validate class/session filters, half-open time interval, tied timestamps, and filter-bound cursor rejection. |
| ACT-R11 — authority/privacy | IMPLEMENTED AND TESTED | Full authority matrix plus source-field/strict-contract review; no customer free text, addresses, credentials, or evidence payload is returned. |

## Reporting metrics M-01–M-34

| Metrics | Status | Evidence / rule |
|---|---|---|
| M-01 original-sale gross; M-02 signed correction; M-03 completed refunds; M-04 net completed sales | IMPLEMENTED AND TESTED | Original gross + signed corrections − completed refund principal. API mutation checks, refund lifecycle tests and event-session attribution checks use canonical rows. |
| M-05 tender mix and unallocated legacy amounts | IMPLEMENTED AND TESTED | Signed tender effects and legacy allocation remainder are independent; refund payout is not deducted twice. Refund fixtures include mixed tenders and cash/card evidence. |
| M-06 original transaction count; M-07 net basket | IMPLEMENTED AND TESTED | Refunds do not rewrite original count; net basket uses approved net sales basis. |
| M-08 product/unit performance and truncation | IMPLEMENTED AND TESTED | Additive product performance reader and API assertions use canonical line effects and native units. |
| M-09 possible effects | IMPLEMENTED AND TESTED | Pending and unresolved canonical operations are separated from booked totals; unsupported amounts render `UNKNOWN_AMOUNT`. |
| M-10–M-13 cash, deposits, counts and expenses | IMPLEMENTED AND TESTED | Canonical movement/count/deposit sources, category flags and till/non-till expense separation; missing opening basis remains unknown. R2 mismatch mutation is verified. |
| M-14 per-session cash/stock variance trend | IMPLEMENTED AND TESTED | Trend fields are additive, session-scoped and preserve unknown variance state. |
| M-15 refund settlement detail and stock evidence | IMPLEMENTED AND TESTED — targeted correction 2026-10-23 | Additive `owner_report_refund_settlement_v1` exposes completed cash/card payout and credit reduction totals with R7 quality; `owner_sale_detail_v2` maps source payout/reduction rows to each amendment. Independent canonical SQL sums, fanout and corruption fixtures, UI test, authority checks, and disposable migration evidence are recorded in the M-15 addendum and `logs/m15-*`. Refund principal is not deducted twice; disposition, inventory effect and stock acknowledgement remain distinct. |
| M-16/M-17/M-32 expense categories | IMPLEMENTED AND TESTED | Canonical category flags are preserved; till cash is source-linked and merchandise purchase payments are not reclassified as operating expenses. |
| M-18/M-19 purchase value, payment, receipt and in-transit quantities | IMPLEMENTED AND INTEGRATED | API and Owner browser fixtures keep purchase date/session, payment session, receipt session, value, quantity received and outstanding quantity separate. |
| M-20/M-21 credit issued and repayments | IMPLEMENTED AND TESTED | Credit obligations and repayment allocations are canonical; repayments do not increase sales. |
| M-22/M-23/M-24 historical receivable, ageing and delinquency | IMPLEMENTED AND TESTED | Historical as-of reconstruction uses canonical obligation, allocation and reduction events; ageing buckets partition the ending balance; ban state remains `NOT_RECORDED`. R4 mismatch fixture fails visibly. |
| M-25–M-28 stock quantity, movement, variance and evidence | IMPLEMENTED AND TESTED | Product/unit-specific beginning + signed movement = ending; source-linked missing-movement mutation returns R3 `MISMATCH`; no valuation/COGS is calculated. |
| M-29 stock valuation | DEFERRED BY ED-03 | No costing method or stock value. |
| M-30/M-31/M-33 COGS, margin, profit/result | DEFERRED BY ED-03/ED-04/ED-14 | No cost snapshots, COGS, margin, profit or valuation. |
| M-34 freshness and data quality | IMPLEMENTED AND TESTED | Responses distinguish quality, partial/unknown/unavailable/integrity status and unresolved exposure; no all-clear is inferred from missing data. |

## Reporting requirements and reconciliations

| Requirement | Status | Evidence |
|---|---|---|
| REP-R1 — ED-01 calendar Day/Week/Month, business timezone, Monday week | IMPLEMENTED AND TESTED | Period readers expose half-open business-date ranges, session-opening-date population, period status and empty state. Live browser verifies date selection and empty range. |
| REP-R2 — ED-02 event-session attribution | IMPLEMENTED AND TESTED | Correction/refund use event session and retain original sale identity. Refund fixtures reconcile against completion-session population. |
| REP-R3–R10 — sales metrics M-01–M-09 | IMPLEMENTED AND TESTED | Canonical Sales reader, source detail, independent tender/source checks and possible-effect exposure. |
| REP-R11 — sale detail and drill-through | IMPLEMENTED AND TESTED | Source-identified detail reproduces original gross and signed correction effects; foreign-shop references are denied without leaking record identity. |
| REP-R12–R14 — cash, expenses and purchase/receiving | IMPLEMENTED AND TESTED | Cash API and browser fixtures, R2 source mismatch, separate purchase/payment/receipt facts and variance trend. |
| REP-R15–R16 — historical credit and stock quantities | IMPLEMENTED AND TESTED | Canonical historical reconstruction, ageing, source linkage, native units and deliberate R3/R4 mismatch fixtures. |
| REP-R17–R18 — cost basis, valuation, COGS and profit | DEFERRED BY ED-03/ED-04/ED-14 | UI does not present profit or valuation. |
| REP-R19 — explicit missing-cost basis state | IMPLEMENTED AND VERIFIED | No profit or margin label; missing cost is shown as not recorded. |
| REP-R20 — R1–R7 executable reconciliations | IMPLEMENTED AND TESTED | See reconciliation matrix below; independent source mutations prove R1, R2, R3, R4 and R7 detect contradictions; R5/R6 execute closed-period additivity and detail reproduction. |
| REP-R21 — Owner-only, stable, bounded, no PII | IMPLEMENTED AND TESTED | Full reader authority matrix and reviewed SECURITY DEFINER/search-path/period limits. |
| REP-R22 — zero/unavailable/unknown/not-recorded distinctions | IMPLEMENTED AND TESTED | API schemas and Owner loading, error, unknown, empty, partial and `Not recorded` states. |
| REP-R23 — version/as-of/assumptions | IMPLEMENTED AND TESTED | Versioned report responses expose `definitionVersion`, `asOf`, and period assumptions. |
| REP-R24 — ED-15 workload benchmark | IMPLEMENTED AND TESTED | 730 sessions, 35 products, 7,300 sales and activity facts, five warm runs per reader, query plans captured; all readers remained under 10 seconds. |
| REP-R25 — no materialization/cache tables | EXISTING AND VERIFIED | Reporting uses canonical readers and adds no reporting storage tables. |
| REP-R26 — exports/notifications | DEFERRED BY ED-11/ED-13 | No exports or delivery. |

| Reconciliation | Status and evidence |
|---|---|
| R1 — independently sourced sales/tender/legacy allocation | IMPLEMENTED AND TESTED; sale-value mutation returns `MISMATCH`; refund lifecycle fixtures reconcile principal and tenders. |
| R2 — opening + movement + expected close, expense source to movement | IMPLEMENTED AND TESTED; missing opening returns `UNKNOWN`; rollback-only removal of till movement while retaining expense returns `MISMATCH`. |
| R3 — stock conservation per product/unit | IMPLEMENTED AND TESTED; missing canonical inventory movement while retaining source event returns `MISMATCH`; unit separation and watermark are asserted. |
| R4 — credit obligation conservation | IMPLEMENTED AND TESTED; credit issue/repayment/aging reconcile; over-allocated repayment mutation returns `MISMATCH`. |
| R5 — disjoint adjacent period additivity | IMPLEMENTED AND TESTED; seven closed daily periods exactly partition a Monday week by session IDs; gross, correction, refund and net values add exactly. |
| R6 — source-identified drill-through reproduction | IMPLEMENTED AND TESTED; every sale in the selected benchmark week is independently opened through the sale detail RPC; sale rows, line totals and detail totals reproduce the grouped gross; targeted correction detail also reproduces the net headline. |
| R7 — completed refund principal vs payout/reduction | IMPLEMENTED AND TESTED; payout mutation is separately detected; principal, payout and credit reduction remain distinct, and authorization alone is not completion. |

## Owner integration and authorization

Owner Reports exposes Sales/detail, Cash/expenses, Purchases/receiving, historical Credit and Stock; Activity v2 has class/time/session filters and detail navigation; Attention exposes quality and category totals. The live disposable Chromium test validates canonical API responses against rendered totals, Sales empty period, unknown Cash basis, purchase receipt quantities, Activity filter/detail, and Attention totals. Axe returned zero violations. Keyboard activation of Reports and 390 px / 768 px / 1280 px layouts are exercised.

The API authority matrix tests an Owner in the authorized shop; Worker, non-member, other-shop Owner, revoked Owner, anonymous and service-role denial; missing shop context for each new reader; and a foreign sale detail reference under another shop scope. No foreign sale identity is returned. Role checks remain in database functions; UI hiding is supplementary.

## Cross-system hardening XH-01–XH-17

| Risk | Disposition |
|---|---|
| XH-01 mixed Sales headline | CONFIRMED SOURCE DEFECT; corrected through additive Sales reader. R1 source/tender mutation and UI disclosure tests pass. Frozen legacy reader retained. |
| XH-02 chained accepted readers/hash pins | ACCEPTED EXISTING BEHAVIOR; new readers are additive; accepted Activity v1 and Attention reader were not changed. |
| XH-03 historical Activity mutation | VERIFIED NO DEFECT IN REVIEWED SOURCES; terminal operation decisions are immutable, Activity v2 retains submitted count events when validity changes, and finalized source facts are immutable. |
| XH-04 late offline sync | ACCEPTED EXISTING BEHAVIOR; event session and server/client times are separate; server time orders events. No threshold-based “late” label was invented. |
| XH-05 Activity coverage | CONFIRMED GAP; closed with 27 canonical sources and source-based event identities. |
| XH-06 actor attribution | ACCEPTED EXISTING BEHAVIOR; actor role is preserved; opaque device reference appears only where canonical operation provenance exists; personal names are excluded. |
| XH-07 missing cost snapshots | DEFERRED BY ED-03/ED-04/ED-14. |
| XH-08 list identity | IMPLEMENTED AND TESTED; Activity React key is stable canonical `eventId`; equal-time pagination test passes. |
| XH-09 schema/deployment skew | IMPLEMENTED AND VERIFIED; new readers use versioned additive contracts and strict schemas. |
| XH-10 Worker-local data in reports | IMPLEMENTED AND VERIFIED; reports read canonical PostgreSQL records only. |
| XH-11 unresolved outcomes netted into totals | IMPLEMENTED AND TESTED; M-09 separates possible effects and unknown amounts from booked figures. |
| XH-12 inconsistent report snapshot | IMPLEMENTED AND VERIFIED; each SQL report is a stable reader under one statement snapshot; performance/contract fixtures pass. |
| XH-13 capability/consumer registrations | IMPLEMENTED AND VERIFIED; new financial readers are registered additively; accepted boundaries remain unchanged. |
| XH-14 conservation classes | ACCEPTED EXISTING BEHAVIOR; no report table/materialization added and frozen conservation manifest was not modified. |
| XH-15 disposable guard identity | VERIFIED; all mutating suites and benchmark ran through the guard with the recorded disposable project and PostgreSQL system identifier. |
| XH-16 protected baseline | VERIFIED; immutable 605-path manifest retained; comparison is recorded separately. |
| XH-17 authorization/tenant privacy | IMPLEMENTED AND TESTED; full reader matrix and foreign detail-reference test pass. |

## Verification recovery

An earlier guarded `inventory-api` run reached a natural query-plan assertion for the accepted stock reconciliation reader. The suite was rerun without changing the assertion or accepted reader, and passed on 2026-10-23 15:43:55 UTC (exit 0). It reported the Sprint 11.4b API flow and Inventory API scenarios passed, including conversion/write-off Activity assertions. The exact command, disposable identity, output hashes, and exit status are in `logs/inventory-api-recheck.json`. No remaining known verification failure is being represented as a pass.

INC-13.4-1 remains open, contained and untouched. No incident records were deleted or disabled. No working, AVYL or hosted database was used. Costing, valuation, profit, notifications, exports, custom ranges, credit write-offs and ED-12 attention categories remain deferred/excluded.
