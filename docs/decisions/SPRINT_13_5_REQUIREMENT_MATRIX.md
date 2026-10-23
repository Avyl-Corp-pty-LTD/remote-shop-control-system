# Sprint 13.5 — Requirement Matrix

**STATUS: DRAFT — PENDING COO/CEO APPROVAL.** Every row marked `[D]` or `[E]` is a proposal. No row is accepted.

Parent: `docs/decisions/SPRINT_13_5_TECHNICAL_DESIGN.md`.
Companions: Metric Catalog (`…REPORTING_METRIC_CONTRACT_CATALOG.md`), Executive Decisions (`…EXECUTIVE_DECISIONS_REQUIRED.md`), Risk Register (`docs/evidence/sprint-13-5-design/…RISK_REGISTER.md`).

**Class column:** `A` implemented behaviour · `B` accepted contract · `C` functionality missing · `D` proposed 13.5 requirement · `E` requires executive approval (the ED id is shown).
**Status column:** `Baseline` (exists, tested, preserved) · `Proposed` · `Gated` (needs ED) · `Frozen` (must not change).
**Layer:** SQL = pgTAP-style SQL test on real Postgres; API = Node integration test against local Supabase; VT = Vitest; E2E = Playwright on disposable Supabase.

---

## 1. Characterization (Phase 0)

| ID | Class | Requirement | Source | Current state | Phase | Tests | Status |
|---|---|---|---|---|---|---|---|
| CH-R1 | D | Pin current `owner_sales_summary` behaviour on corrected and refunded sales | Risk XH-01 | Unverified inference from source | 0 | CH-1 (SQL/API) | Proposed |
| CH-R2 | D | Snapshot every Attention `type`/`reasonCode` and Activity `eventType`/`summaryCode` emitted by SQL | Design §3.1, §4.1 | Documented here only | 0 | CH-2 (SQL + VT drift) | Proposed |
| CH-R3 | D | Audit mutability of each Activity source (operations state, count validity, others) | Risk XH-03 | Unverified | 0 | CH-3 (SQL) | Proposed |
| CH-R4 | D | Confirm actor columns of `product_stock_threshold_history` | Risk XH-06 | Unverified | 0 | CH-4 (SQL) | Proposed |
| CH-R5 | D | Store SHA-256 of frozen `owner_attention_page` and `owner_activity_page` definitions | Risk XH-02 | Pins exist inside capability assertion only | 0 | CH-5 (SQL) | Proposed |
| CH-R6 | D | Relation allow-list: report readers reference only canonical ledger relations | Risk XH-10 | n/a (no readers yet) | 0→1 | CH-6 (SQL) | Proposed |

## 2. Attention

| ID | Class | Requirement | Source | Current state | Phase | Tests | Status |
|---|---|---|---|---|---|---|---|
| ATN-R0 | B | Resolution/acknowledgement/closure semantics, effect-risk, type letters, severity and category ordering | 13.3 §3.1, §14; 13.4 §2.3 | Implemented | — | SQL 450–458; API `operation-resolution-api` | Frozen |
| ATN-R1 | A | Canonical derived Attention set with keyset paging, totals by severity/category/effect risk | `owner_attention_page` | Implemented via 3 patched migrations | — | `owner-dashboard-api`, VT `OwnerAttention*` | Baseline |
| ATN-R2 | D | Published exception taxonomy: type → problem → owner action → route → canonical source | Design §3.3 D1 | Not documented as one table | 5 | ATN-T1 | Proposed |
| ATN-R3 | D | Severity/category summary chips navigating to existing destination routes; no client-side filtering of loaded pages | D2 | Totals returned but not rendered as navigation | 5/6 | ATN-T2, ATN-T7, UI-T1 | Proposed |
| ATN-R4 | D | Quality counts (UNKNOWN/INCOMPLETE/NEEDS_ATTENTION/GOOD) from a **new** reader; "N could not be assessed" line | D3, Risk XH-09 | Item-level `quality` only | 5 | ATN-T4 | Proposed |
| ATN-R5 | D | "All clear" only when AVAILABLE ∧ openParents=0 ∧ response CURRENT | D4, spec §10 | Partially (verify copy) | 6 | ATN-T4, UI-T2 | Proposed |
| ATN-R6 | A/D | Server-only data; stale/offline shows last snapshot labelled with `asOf` and refresh notice | D5; Sprint 12 E1 | Refresh notice exists | 6 | ATN-T6 | Baseline+ |
| ATN-R7 | D | Cleared-item trail via Activity events, no new table | D6 | None | 4 | ACT-T1 | Proposed |
| ATN-R8 | E | Add deposit-due / in-transit / credit-near-due items; revisit E3 | D7, **ED-12** | Not present | 5 | ATN-T8 (when approved) | Gated |
| ATN-R9 | D | Owner-only authority on all Attention readers incl. new one | D8 | 9-RPC matrix exists | 5 | ATN-T5 | Baseline+ |
| ATN-R10 | D | No duplication of 13.4 resolution: no new command, state or closure path | §3.2 | — | all | ATN-T3 | Frozen |

## 3. Activity

| ID | Class | Requirement | Source | Current state | Phase | Tests | Status |
|---|---|---|---|---|---|---|---|
| ACT-R0 | B | Existing feed contract incl. refund, resolution, recovery-claim events; keyset order `(time desc, id desc)` | 13.2B, 13.3G, 13.4 §7.7 | Implemented | — | `owner-dashboard-api`, `refund-lifecycle-api`, VT `RefundPresentation` | Frozen |
| ACT-R1 | D | `eventClass` ∈ BUSINESS_EVENT / OWNER_DECISION / LIFECYCLE_STEP / EXCEPTION_SIGNAL / INTEGRITY on every item | D1 | Absent | 4 | ACT-T1, ACT-T5 | Proposed |
| ACT-R2 | D | Stable `eventId`, `source`, `sourceId`, `operationId`, `sessionId`, `recordedAt`, `clientCreatedAt`, `actorRole`, `actorRef`, `definitionVersion` | D4, D5 | `eventType, actorRole, serverTime, canonicalRef, summaryCode` only | 4 | ACT-T2, ACT-T8 | Proposed |
| ACT-R3 | D | Add only source events backed by a real canonical fact with stable source identity; characterize each candidate source (correction, refund completion, purchase, receipt, conversion, write-off, opening, price, customer) before selection; require suitable per-source paging/index proof | D2, Risk XH-05 | Some source tables exist; omission/identity/immutability must be characterized individually | 4 | CH-3, ACT-T1, ACT-T10 | Proposed |
| ACT-R4 | D | Total order preserved; ties resolved by event id; cursor bound to filter set | D3, D7 | Order exists; no filters | 4 | ACT-T3, ACT-T6 | Proposed |
| ACT-R5 | E | Ordering basis (server vs business time) and actor identity display | D3, D6, **ED-10** | Server time, role | 4 | ACT-T8 | Gated (default applies) |
| ACT-R6 | D | Preserve current accepted feed behavior; any new event's mutability/identity rule is source-specific and characterized before claiming immutable history | D9, Risk XH-03 | Unconfirmed hypothesis | 0, 4 | CH-3, ACT-T4 | Proposed |
| ACT-R7 | D | Refund honesty: authorization/attempt/report never rendered as completed; completion appears exactly once | D10; 13.4 F-V | Lifecycle rows exist; completion event unverified | 4 | ACT-T5 | Proposed |
| ACT-R8 | D | Unknown/not-recorded rendered explicitly; unrecognised event types remain fail-visible | D11 | Unrecognised path exists | 4/6 | ACT-T9 | Proposed |
| ACT-R9 | D | Drill-through navigation from `canonicalRef.kind`; no dead links | D8, Risk C-6 | Not rendered | 6 | ACT-T9, UI-T6 | Proposed |
| ACT-R10 | D | Server-side filters: event class, time range, session | D7 | None | 4/6 | ACT-T6, UI-T7 | Proposed |
| ACT-R11 | D | Owner-only; no PII/evidence paths/free text in payload | D12 | Owner-only exists | 4 | ACT-T7 | Baseline+ |
| ACT-R12 | D | Existing `owner_activity_page` left byte-identical; feed v2 is a new reader | §4.4, Risk XH-02/09 | — | 4 | CH-5 | Proposed |

## 4. Reporting

| ID | Class | Requirement | Source | Current state | Phase | Tests | Status |
|---|---|---|---|---|---|---|---|
| REP-R0 | B | Windows TODAY / 7 / 30 trading sessions; no month label | Sprint 12 E5, §16.4 | Implemented | — | `owner-dashboard-api` | Frozen |
| REP-R1 | E | Business-date period model (Day/Week/Month/custom) | **ED-01**; spec §9 | Absent | 1 | REP-T1, REP-T6 | Gated |
| REP-R2 | E | Correction/refund attribution rule | **ED-02** | Mixed (XH-01) | 1 | REP-T2, REP-T7 | Gated |
| REP-R3 | D | M-01 gross sales | Catalog | `[A]` window; `[D]` period | 1 | REP-T1 | Proposed |
| REP-R4 | D | M-02 correction net | Catalog | Only inside product/tender lists | 1 | REP-T2 | Proposed |
| REP-R5 | D | M-03 refunds completed (completed only) | Catalog; 13.4 F-V | Absent from sales summary | 1 | REP-T3, REP-T8 | Proposed |
| REP-R6 | E | M-04 net sales / revenue | Catalog; spec §4.9; **ED-06** | Absent | 1 | REP-T4, REP-T9 | Gated |
| REP-R7 | D | M-05 payment mix net of amendments; `unallocated` retained | Catalog | Gross-based mix | 1 | REP-T5, REP-T9 | Proposed |
| REP-R8 | E | M-06 / M-07 transaction count and average basket | **ED-08** | Gross basket | 1 | REP-T10 | Gated |
| REP-R9 | D | M-08 product performance net, truncation flag | Catalog | Top-20 exists | 1 | REP-T11 | Proposed |
| REP-R10 | D | M-09 pending/at-risk disclosure; M-15 refund report | Catalog; XH-11 | Partial quality flag | 1 | REP-T8, REP-T12 | Proposed |
| REP-R11 | D | Sale detail reader and line-level drill-through | Spec §11.17; Risk C-6 | Absent | 1 | REP-T1 (R6), UI-T5 | Proposed |
| REP-R12 | D | M-10…M-14 cash, deposits, variance trend per session | Catalog | Current-session summary only | 2 | REP-T13…T16 | Proposed |
| REP-R13 | E | M-16/M-17/M-32 expenses; operating classification | **ED-05** | `is_operating_expense` flag exists | 2 | REP-T17 | Gated (default applies) |
| REP-R14 | D | M-18/M-19 purchases and in-transit | Catalog | In-transit quantity exists | 2 | REP-T18, REP-T19 | Proposed |
| REP-R15 | E | M-20…M-24 credit issued, repaid, outstanding, ageing | **ED-07** | Current summary only | 2 | REP-T20…T24 | Gated |
| REP-R16 | D | M-25…M-28 stock quantities dimensioned by product and unit; beginning + signed movements = ending; source facts not double-counted | Catalog §11.5 | Quantity summary exists; historical boundary/movement reconciliation absent | 2 | REP-T19, REP-T25 (quantity variant), R3 | Proposed |
| REP-R17 | E | M-29 stock valuation | **ED-03** | No approved method or opening cost basis | Deferred Phase 3 | REP-T25 only after separate design | Deferred |
| REP-R18 | E | M-30…M-33 COGS, gross profit, operating result | **ED-03, ED-04, ED-14**; canonical refund fields inform but do not value stock | No sale cost snapshots or digital costs | Deferred Phase 3 | REP-T26…T30 only after separate design | Deferred |
| REP-R19 | D | When R18 not approved, UI states "Cost basis not recorded"; no profit/margin/"net profit" text anywhere | Spec §4.9, §10; XH-07 | Sprint 12 E7 excluded profit | 6 | REP-T26, UI-T12 | Proposed |
| REP-R20 | D | Reconciliations R1–R7 as executable assertions | Catalog §8 | None | 1,2,7 | REP-T6, T9, T14, T24 | Proposed |
| REP-R21 | D | Owner-only, STABLE, SECURITY DEFINER, `search_path=''`, no PII, bounded period | Catalog G8–G9 | Pattern exists | 1,2 | REP-S1…S11 | Proposed |
| REP-R22 | D | Zero vs unavailable vs unknown vs not-recorded visually and structurally distinct | Spec §10 | Partially (`status`, `quality`) | 1,6 | REP-T4, UI-T3 | Proposed |
| REP-R23 | D | `definitionVersion`, assumptions list, `asOf` on every report | Catalog G11 | Absent | 1 | REP-T4 | Proposed |
| REP-R24 | E | Performance targets and measurement protocol | **ED-15**; arch §18 | Index set exists | 7 | PERF-1 | Gated (default applies) |
| REP-R25 | D | No materialization, cache table or new table | Arch §18; Risk XH-14 | — | all | SQL 457 unchanged | Frozen |
| REP-R26 | E | Exports and notifications excluded unless approved | **ED-11, ED-13** | Absent | — | — | Excluded by default |

## 5. Cross-system hardening

| ID | Class | Requirement | Risk | Phase | Tests | Status |
|---|---|---|---|---|---|---|
| XH-R1 | D | Characterize XH-01 with independent sales/line and tender calculations; propose a new reader only if runtime mismatch is reproduced and approved | XH-01 | 0, then 1 if approved | CH-1, REP-T9, UI-T4 | Proposed |
| XH-R2 | D | Frozen readers unchanged; new work only in new readers | XH-02, XH-09 | all | CH-5, golden payload fixtures | Proposed |
| XH-R3 | D | Activity source mutability resolved per source | XH-03 | 4 | ACT-T4 | Proposed |
| XH-R4 | D | Late-sync fields visible; session identity unchanged | XH-04 | 4 | ACT-T8 | Proposed |
| XH-R5 | D | Audit coverage complete for committed financial/stock facts | XH-05 | 4 | ACT-T1 | Proposed |
| XH-R6 | D | Actor shown when recorded, "not recorded" otherwise | XH-06 | 4 | CH-4, ACT-T9 | Proposed |
| XH-R7 | E | Cost snapshot (separate design; not built under this document) | XH-07 | 3 | REP-T26 | Gated |
| XH-R8 | D | Stable event-id list keys | XH-08 | 6 | UI-T9 | Proposed |
| XH-R9 | D | Deployment-skew: golden fixtures; migration-before-client; clean "unavailable" on parse failure | XH-09 | all | contract tests | Proposed |
| XH-R10 | D | Reports never include unsynced/unaccepted amounts | XH-10 | 1 | CH-6, REP-T12 | Proposed |
| XH-R11 | D | Unknown outcomes shown as exposure, never netted | XH-11 | 1 | REP-T8 | Proposed |
| XH-R12 | D | `provolatile='s'`; one snapshot per response | XH-12 | 1, 2 | REP-S9, concurrency test | Proposed |
| XH-R13 | D | Register readers in capability/consumer registries; boundary suites unchanged | XH-13 | 2 | SQL 444, 453–455 | Proposed |
| XH-R14 | D | No unclassified tables | XH-14 | all | SQL 457 | Frozen |
| XH-R15 | D | Disposable-guard identity from recorded profile (separate tooling change) | XH-15 | outside product phases | guard tests | Proposed |
| XH-R16 | E | Frozen-file manifest / base commit before implementation | XH-16, **ED-16** | 0 | manifest diff | Gated |
| XH-R17 | D | Authority matrix extended to every new reader; payload PII scan | XH-17 | 1, 2, 4, 5 | REP-S1…S8 | Proposed |

## 6. UI acceptance tests (Phase 6)

| ID | Test |
|---|---|
| UI-T1 | Attention summary chips show server totals and navigate to the correct route |
| UI-T2 | "All clear" absent when stale, failed, partial or UNKNOWN items exist |
| UI-T3 | Metric component renders zero, unavailable, unknown and not-recorded distinctly |
| UI-T4 | Sales page no longer says refunds/corrections are unsupported; shows assumptions |
| UI-T5 | Sale detail shows original, every amendment, tenders and refund state; sums match headline |
| UI-T6 | Activity drill-through for each `canonicalRef.kind`; unknown kinds not linked |
| UI-T7 | Activity filters preserve paging and show "filtered" state |
| UI-T8 | Report period selector: Day/Week/Month, in-progress label, empty period message |
| UI-T9 | Activity rows keep identity across refresh |
| UI-T10 | Keyboard and screen-reader paths for reports, tables degrade at narrow widths |
| UI-T11 | Offline/stale: last snapshot with `asOf`, no client recomputation |
| UI-T12 | Structural scan: no "net profit", margin or profit text unless Phase 3 delivered |
| UI-T13 | Sign-out clears report query cache (Owner generation-scoped keys) |
| UI-T14 | Worker routes expose no report or Activity-v2 surface |

## 7. Acceptance gates per phase

| Phase | Entry | Exit |
|---|---|---|
| 0 | none | CH-1…CH-6 green; ED-01, ED-02, ED-16 decided; XH-01/03 confirmed or refuted in writing |
| 1 | Phase 0; ED-01, 02, 06, 08 | REP-T1…T12, REP-S1…S11 (Phase 1 readers), R1/R5/R6/R7 green; frozen suites unchanged |
| 2 | Phase 1; ED-05, 07 | REP-T13…T25 quantity-only; R2/R3(quantity)/R4 green; XH-13 suites unchanged |
| 3 | **Deferred; not in Sprint 13.5** | No Phase 3 exit in this sprint. Separate design, explicit decisions ED-03/04/05/09/14 and accepted-writer amendment required before new acceptance suite is approved. |
| 4 | Phase 0 | ACT-T1…T10 green; CH-3/5 green |
| 5 | Phase 0 | ATN-T1…T7 (+T8 if ED-12) green |
| 6 | Phases 1, 2, 4, 5 | UI-T1…T14; E2E on disposable Supabase |
| 7 | all shipped phases | Full reconciliation, concurrency, security, performance (PERF-1), regression of all frozen suites; evidence pack; independent review |

REP-T25 is quantity-only in Phase 2. Valuation variants and REP-T26…T30 remain deferred until Phase 3 is separately approved.

**DRAFT — PENDING COO/CEO APPROVAL**

## 8. Corrected executable acceptance mapping (normative)

The IDs below define required checks, not test results. Existing baseline suites are regression evidence only; all proposed checks remain unimplemented and unapproved. Any check must fail on an intentionally incorrect sign/source/identity and must not be weakened to match a faulty formula.

| Mandatory requirement | Executable check and failure condition |
|---|---|
| ATN-R0, ATN-R1, ATN-R6, ATN-R9, ATN-R10 | ATN-T1 drift test enumerates every canonical emitted type/reason; ATN-T2 pages through canonical derived items and reconciles server totals independently; ATN-T3 runs accepted resolution lifecycle regression; ATN-T5 verifies Owner/Worker/non-member/other-shop/revoked/anon authority; ATN-T6 tests offline/stale and `asOf`; no test may persist duplicate Attention state. |
| ATN-R2, ATN-R3, ATN-R4, ATN-R5, ATN-R7 | ATN-T1 taxonomy/source drift; ATN-T2 totals by severity/category; ATN-T4 stale, unavailable and unknown never render all-clear; UI-T1 verifies server totals navigate to real existing routes; ATN-T7 verifies bounded `?item=` search. Any quality aggregate must be derived from the same canonical set, with no alternate stored lifecycle. |
| ATN-R8 | ATN-T8 is gated by ED-12; for each approved category, fixture canonical source, stable dedup identity, exact open/close condition, severity and authority. No approval means no category test or implementation requirement. |
| ACT-R0, ACT-R1, ACT-R2, ACT-R4, ACT-R5, ACT-R8, ACT-R11 | ACT-T2 checks stable source id/provenance; ACT-T3 checks total keyset order including equal timestamps and cursor/filter binding; ACT-T7 checks owner-only/no PII; ACT-T8 checks server order and actor choice per ED-10; ACT-T9 checks unknown/fail-visible contract. Existing feed regression remains frozen. |
| ACT-R3, ACT-R6, ACT-R7, ACT-R12 | CH-3 characterizes per-source mutability; ACT-T1 inserts each selected canonical fact and proves exactly one stable event; ACT-T4 tests only source behaviors established by CH-3; ACT-T5 proves an authorization/attempt/report never appears as completion and completed refund appears once; CH-5 ensures accepted reader hash remains unchanged. |
| ACT-R9, ACT-R10 | ACT-T6 proves exact `from` inclusive / `to` exclusive time boundaries and source-session filtering under keyset pagination; ACT-T9/UI-T6 prove every rendered link maps to a valid existing route and unsupported refs stay text. |
| REP-R1, REP-R2, REP-R3…REP-R10, REP-R20, REP-R23 | REP-T1…T12 with R1/R5/R6/R7: hand-computed source fixtures, half-open business-date selection, event-session/original-sale identity, signed replacement/reversal rules, completed refund exactly once, tender-vs-line independent source checks, legacy-only unallocated remainder, unknown exposure excluded from totals, and deliberate wrong-sign/missing-source mutations that must fail. REP-T8 also proves unresolved-to-resolved status alone does not book a financial effect. |
| REP-R11 | REP-T1/R6: page all detail rows; reproduce headline by source identity; reject duplicate, missing, cross-shop, wrong-session or wrong-sale row. UI-T5 verifies source drill-through. |
| REP-R12, REP-R13, REP-R14 | REP-T13…T19 and R2: exact session set; cash opening + signed movements; compare expense source to cash movement by source id; purchase event session distinct from purchase date; payment and receipt sessions distinct; preserve product/unit quantity. |
| REP-R15, REP-R20 | REP-T20…T24 and R4: reconstruct opening/closing from identical canonical obligations, allocations and reductions strictly before each exclusive boundary; compare checked ledger at both boundaries; repayment is never revenue; remove one historical event or introduce wrong cutoff and require visible failure. |
| REP-R16, REP-R20 | REP-T25 quantity variant and R3: per product/unit/watermark beginning + signed movement = ending; source fact versus movement is identity-linked and counted once; mix units or duplicate a loss in a mutation and require failure. |
| REP-R17…REP-R19 | Deferred Phase 3 checks only after separate approval: REP-T25 valuation, REP-T26…T30 cost completeness and historical/amendment treatment. Until then, UI-T3/REP-T26 assert `UNAVAILABLE_COST_BASIS`, null value, explicit missing historical cost, and no partial-covered revenue presented as total profit. |
| REP-R21, REP-R22, REP-R23 | REP-S1…S11 authority, tenant isolation, payload scan, `STABLE`/`SECURITY DEFINER`/empty search path, cap rejection; UI-T3 distinguishes zero/unknown/unavailable/not-recorded; REP-T4 checks one response `asOf`, definition version and assumptions. |
| XH-R1, XH-R10, XH-R11, XH-R12, XH-R13, XH-R17 | CH-1 runtime characterization; CH-6 relation/source audit; REP-T12 exposure separation; concurrency check for one snapshot; accepted 13.2A–13.3 boundary suites unchanged; REP-S1…S11 authority tests. These are gates for the affected design, not evidence that failure already occurred. |
| ED-16 | BASE-1 regenerates `git status --porcelain=v1 -uall`, branch/HEAD, frozen path set, contract/migration/evidence SHA-256; compares missing/added/changed files and staged/unstaged names, fails on any unexplained diff. A manifest is not proof of safe versioning. |

### R1–R7 test contracts

- **R1:** compute net from sale rows and signed line effects; independently compute tender effects from original payment rows plus signed tender amendments; derive legacy balance only from eligible committed payload-version-1 original-sale residuals, attributed to original sale session. Amendments do not create a new legacy residual. Assert exact equality. Mutations: omitted payment row, sign flip, wrong legacy eligibility, double refund, or non-legacy residual.
- **R2:** compare opening and movement ledger to expected close per session; independently join till-cash expense rows to movement source ids. Period aggregation must equal the same session population.
- **R3:** compare product/unit/watermark beginning plus signed movements to ending projection; mutation of unit or duplicated source effect must fail.
- **R4:** compare same-population historical as-of reconstruction to checked ledger at both boundaries and its independently sourced issue/repayment-allocation/refund-reduction delta; missing history is fail-visible.
- **R5:** test adjacent, disjoint closed periods at exact half-open boundaries; compare independently recomputed source facts. Snapshots are excluded.
- **R6:** prove complete, nonduplicated canonical drill rows reproduce the headline and preserve both event session and original sale.
- **R7:** reconcile completed refund principal to completion-linked source once; separately reconcile payouts and credit reductions to their own canonical records. Mutations that use authorization/submission as payment success or derive principal from payout sum must fail.

**DRAFT — PENDING COO/CEO APPROVAL**
