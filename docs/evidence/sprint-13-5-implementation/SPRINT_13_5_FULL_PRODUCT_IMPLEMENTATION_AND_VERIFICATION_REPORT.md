# SPRINT 13.5 — FULL PRODUCT IMPLEMENTATION AND VERIFICATION REPORT

**Status:** Ready for independent implementation acceptance review. This report records the completed authorized scope and its evidence; it does not claim Sprint 14 production readiness.

## 1. Repository baseline and preservation

- Branch `main`; HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8` (unchanged).
- At the start of this continuation, the recorded tree had 573 expanded dirty paths, 254 collapsed `git status --short` entries, and no staged paths. These are observations only; no existing work was reset, discarded, staged, committed, pushed, deployed, or activated.
- Sprint 13.3/13.4 accepted sources and uncommitted work were preserved. Sprint 13.5 implementation edits are additive to the report/UI/API surface; frozen transaction writers, financial authority, and accepted resolution/offline contracts were not changed.
- The final exact worktree counts and staging state are recorded in section 16 below.

## 2. Executive decisions

The user-authorized ED-01–ED-16 record remains in [SPRINT_13_5_EXECUTIVE_APPROVAL_RECORD.md](SPRINT_13_5_EXECUTIVE_APPROVAL_RECORD.md). Calendar Day/Week/Month periods, shop timezone, Monday weeks, event-session attribution, net-sales treatment, existing expense flags, and ED-15’s 10-second engineering ceiling are implemented as approved. Costing, cost capture, valuation/profit, notifications, optional deposit Attention categories, exports, custom ranges, and credit write-offs remain explicitly excluded/deferred; no substitute policy was introduced.

## 3. Protected baseline

The immutable 605-path ED-16 manifest is unchanged (SHA-256 `d0436aec94f1d32d4338e3261dec6978354fb67bfc353eabdc722c46df09772e`). All 605 protected paths are present. Seven paths differ from the original content hashes; each is itemized with current hash and an additive change rationale in [ED16_CONTINUATION_COMPARISON.json](ED16_CONTINUATION_COMPARISON.json). The differences are typed report RPCs/wrappers, Owner Reports/Attention UI, additive Attention tests, Activity v2 assertions in the existing inventory API suite, and reconciliation mutation assertions in refund lifecycle tests. No protected baseline hash or historical lineage record was rewritten. No accepted transaction writer or offline contract is among the changed paths.

## 4. Previously completed and continued scope

The previously implemented Sales, Cash, historical Credit, historical Stock, procurement/receiving, Owner Reports integration, Activity v2 foundation, and Attention quality totals were retained. This continuation completed the remaining R5/R6 evidence, R3/R4 fail-visible source-integrity mutations, refund/R1/R2/R7 contradiction mutations, taxonomy/source coverage, full reader authority matrix, real-backend browser verification, and the ED-15 workload measurement. The full ongoing item-by-item status is in [SPRINT_13_5_REQUIREMENT_STATUS.md](SPRINT_13_5_REQUIREMENT_STATUS.md).

## 5. Reporting architecture and metric status

Reporting uses bounded, versioned Owner RPC readers over canonical PostgreSQL data. It does not use Worker-local Dexie projections for financial totals and adds no report materialization tables. Report envelopes include definition version, `asOf`, period assumptions, period state, quality and explicit unavailable/partial/unknown/integrity states. Session populations follow opening business dates; correction/refund facts follow their canonical event sessions. Credit and inventory balances are reconstructed using their own canonical history and as-of rules.

- **M-01–M-09:** original gross, signed corrections, completed refund principal, net completed sales, independently sourced signed tender/legacy allocation, original transaction count, net basket, supported product/unit performance, and possible/unresolved effects are implemented. Pending effects are not booked; unsupported amounts say `UNKNOWN_AMOUNT`; refund payout is not deducted twice.
- **M-10–M-17 and M-32:** cash movements, expected balances, physical counts, variance, deposits, expense categories, and cash/expense distinction are implemented. Missing opening cash stays unknown; existing category flags are preserved and merchandise purchase payments are not reclassified as operating expenses.
- **M-18–M-19:** purchase date/session, payment session, receipt session, purchase value, payment amount, received quantities, and outstanding quantities retain separate canonical identities and are exposed in Owner reporting.
- **M-20–M-24:** issued credit, repayment allocations, refund credit reductions, historical beginning/ending outstanding, supported ageing and overdue metrics are implemented. Repayments are not revenue; no opening receivable is fabricated and no write-off workflow exists.
- **M-25–M-28:** historical quantity position and count variance are reported per product/unit using beginning + signed movements = ending, with source-linked integrity and watermark behavior. Source events and resulting movements are not counted twice.
- **M-29–M-31 and M-33:** deferred by ED-03/04/14. No costing, inventory valuation, COGS, margin, profit, or operating result was added.
- **M-34:** freshness/quality and missing, partial, unresolved, and integrity-conflict states are exposed; missing data cannot become a green all-clear.

## 6. Reconciliation R1–R7

All seven approved checks are implemented as executable comparisons. R1/R2/R3/R4/R7 have independent contradiction fixtures that prove mismatch detection; R5/R6 are exercised by closed-period benchmark fixtures. Missing evidence remains unknown or partial rather than being marked pass.

| Check | Result and evidence |
|---|---|
| R1 | Sales and independent tender/legacy effects reconcile. Deliberately corrupted sale value returns `MISMATCH`; canonical refund/tender consequences are checked separately. |
| R2 | Cash opening/movement/count/close and source expense movement reconcile. Removing a canonical till movement while retaining its expense returns `MISMATCH`; an unavailable opening basis remains `UNKNOWN`. |
| R3 | Historical quantity conservation by product and unit. Removing a source-linked movement while retaining its source record returns `MISMATCH`; distinct units and stock watermark semantics are checked. |
| R4 | Historical receivable conservation from obligations, repayments, and reductions. Over-allocated repayment returns `MISMATCH`; incomplete historical source data is fail-visible. |
| R5 | Seven adjacent closed daily periods exactly partition the Monday-based week: boundaries are half-open, session IDs have no gap/overlap, and gross, corrections, refunds, net sales, and session counts add to the weekly reader. |
| R6 | For every sale in the selected closed week, independently sourced sale rows and line rows reproduce report original gross/count through source-identified detail; correction detail also reproduces the relevant net headline. |
| R7 | Completed refund principal is checked against separate payout and credit-reduction facts. Deliberate payout corruption returns `MISMATCH`; authorization alone is not completion. |

## 7. Refund, correction, and stock-effect verification

The guarded refund lifecycle suite passed **739 assertions**. Coverage includes partial/full and mixed-tender refunds, completed versus authorized/incomplete states, cash/card payout evidence, credit reimbursement/reductions, correction/reversal behavior, replay/duplicate protection, payout conservation, and uncertainty/cancellation. Refund disposition, `inventory_effect_state`, and `stock_effect_ack` remain distinct; no stock movement is inferred from disposition. Activity emits the completion event once and does not convert payout evidence into another revenue effect. R1/R2/R3/R4/R7 API mutations independently detect contradictory fixtures. No accepted refund or correction writer was changed.

## 8. Activity v2

Activity v2 remains additive to the accepted v1 reader and retains stable keyset paging. It has a five-class taxonomy and source identity/provenance contract covering 27 canonical sources, including sales/corrections, refund completion, purchases/receipts, stock conversion/write-off/opening, price and customer/credit events, cash events, resolution decisions, and terminal operations. API coverage checks stable source IDs, server-time ordering, actor role, source/session linkage, equal-time ordering, class/time/session filters, cursor/filter binding, cross-tenant denial, and supported detail destinations. The Activity taxonomy drift test checks all source classifications and routes. No synthetic events, actors, timestamps, or new write-off actions were added.

XH-03 characterization found no demonstrated historical mutation defect in reviewed source families: terminal decisions and finalized facts are immutable, and count Activity retains the submitted event even if current validity later changes. That conclusion is limited to the reviewed canonical sources and is recorded as such in the taxonomy/status matrix.

## 9. Attention

Attention remains a derived view; no second persisted lifecycle was created. Taxonomy documentation and drift checks cover 17 types and 30 reason codes. Owner category/severity totals and navigation chips use the canonical derived set. UI tests prove stale, offline, partial, unavailable, unknown, integrity-conflict, actionable, truncated, or unassessed states cannot display “All clear.” Acknowledgement does not close unresolved subjects; resolved-item Activity remains sourced from canonical resolution/completion events. Deferred deposit categories and notifications were not added.

## 10. Owner UI, browser, and accessibility

The real Owner application exposes Reports, Sales detail, Cash/Expenses, Purchases/Receiving, historical Credit, Stock quantities/variance, Activity v2 filters/details, and Attention totals/navigation. The guarded real-backend Chromium scenario used the disposable RCSS API and canonical records (not stubbed readers). It exercised report navigation and period selection; Sales, Cash, Procurement, Credit and Stock totals; an empty Sales period; Activity filter/detail; and Attention quality totals. Rendered totals were compared with live reader responses. Keyboard focus/Enter activated Reports; responsive layouts at 390, 768, and 1280 px were checked; Axe reported zero violations. Result: **1 Playwright test passed, exit 0**. Stubbed tests remain only for targeted UI edge-state coverage.

## 11. Authorization and privacy

The report API authority matrix passed for Owner in own shop and denied Worker, non-member, other-shop Owner, revoked membership, anonymous caller, and service role. Missing shop context is checked on every new report reader. A foreign sale reference under another authorized shop context does not return success or expose the foreign identity. Activity and Attention readers are included in authority checks. Database guards remain authoritative; related detail RPCs are shop-scoped. Payload contracts omit personal names, addresses, customer free text, evidence credentials, and evidence payloads. No SECURITY DEFINER guard or RLS policy was weakened.

## 12. ED-15 performance benchmark

The reproducible benchmark used one disposable shop, 730 closed sessions, 35 products, 7,300 accepted synthetic cash sales, and 7,300 Activity facts spanning 2024-10-23 through 2026-10-22. Seven readers were measured five consecutive warm times each in a PostgreSQL transaction; the canonical fixture was rolled back after measurement. The benchmark used `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` and records all timing samples in `logs/ed15-workload-benchmark.json`. Full plan trees were not retained because all readers passed the stated ceiling and no plan-driven optimization was needed.

| Reader | Maximum of 5 warm runs |
|---|---:|
| Sales month | 592.101 ms |
| Cash month | 17.262 ms |
| Procurement month | 5.385 ms |
| Credit month | 4.187 ms |
| Stock month | 5,305.113 ms |
| Attention totals | 168.535 ms |
| Activity page | 2,029.795 ms |

All seven readers passed the approved initial 10-second verification ceiling. This is an engineering acceptance threshold, not a production SLA. The stock reader was slowest but remained below the threshold; no unsubstantiated optimization was made.

## 13. Cross-system hardening XH-01–XH-17

| Risk | Disposition |
|---|---|
| XH-01 | Confirmed Sales headline inconsistency corrected through the additive canonical report; R1 mutation detects mismatch. |
| XH-02 | Accepted reader/hash-pin behavior preserved; v1 Activity and Attention contracts remain intact. |
| XH-03 | No defect demonstrated in reviewed immutable/terminal source families; characterization and limitations recorded. |
| XH-04 | Existing late-sync provenance retained; canonical event session and server/client timestamps stay distinct. |
| XH-05 | Activity source coverage gap completed with 27 canonical sources and source-based identity. |
| XH-06 | Canonical actor role/provenance preserved; no personal names fabricated or exposed. |
| XH-07 | Deferred costing and missing cost snapshots; no cost data invented. |
| XH-08 | Stable Activity event identity used for rendering and pagination. |
| XH-09 | Additive versioned report readers and strict contracts address schema skew. |
| XH-10 | Reporting uses canonical PostgreSQL sources, not Worker-local financial projections. |
| XH-11 | Unresolved possible effects stay separate from booked totals and expose unknown amounts. |
| XH-12 | Readers use statement-consistent snapshots; workload evidence is archived. |
| XH-13 | Reader/capability registrations are additive; accepted consumers remain unchanged. |
| XH-14 | Financial/inventory conservation classes and frozen writer behavior preserved. |
| XH-15 | Mutating suites and benchmark ran through the fail-closed disposable identity guard. |
| XH-16 | Original ED-16 manifest preserved; current differences are separately itemized. |
| XH-17 | Full Owner/shop authority and foreign-reference checks passed; no cross-tenant payload leaked. |

## 14. Test commands and outcomes

The exact UTC timestamps, command strings, stdout/stderr paths and SHA-256 hashes for the focused run are archived in [continuation-verification.json](logs/continuation-verification.json). Results: Attention taxonomy PASS; Activity taxonomy PASS; contracts/UI **14 tests passed**; Owner TypeScript typecheck PASS; targeted ESLint PASS; reporting API/authority/reconciliation PASS; refund lifecycle **739 assertions PASS**; real-backend Playwright **1 passed**. The focused inventory regression rerun passed (Sprint 11.4b API flow and Inventory API scenarios); details and hashes are in [inventory-api-recheck.json](logs/inventory-api-recheck.json). The earlier natural plan assertion failure was rerun without weakening the check and passed. No test is counted as passing if it was skipped or unrun.

## 15. Database and incident safety

All database-mutating verification and benchmark fixtures used the guard-verified disposable project `rcss-sprint133-replay-20261021`, workdir `/tmp/rcss-sprint133-replay-20261021-2`, API `http://127.0.0.1:54441`, PostgreSQL `127.0.0.1:54442/postgres`, system identifier `7699717563723075621`. The guard revalidated identity before each run. New report integrity/index/assumptions migrations were applied only there; benchmark fixture rows were rolled back. No working RCSS reset, hosted target, AVYL target, or incident cleanup occurred. **INC-13.4-1 remains open, contained, and untouched.**

## 16. Files, source integrity, final repository state

Implementation source and migration hashes are archived in the continuation verification record; the ED-16 comparison lists every changed protected path and hash. New report migrations in this continuation add stock/credit fail-visible source checks, Activity source-page indexes, and assumption metadata on normal and empty report responses. New taxonomy docs/tests, targeted API/UI/browser tests, benchmark and verification evidence are listed in the requirement status/edit log.

Final inspection: branch `main`; HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8`; **644** expanded porcelain entries and **285** collapsed `git status --short` entries; `git diff --cached --name-only` empty. All pre-existing uncommitted work remains present. No stage, commit, push, deployment, or activation occurred.

## 17. Remaining mandatory items and known defects

No Sprint 13.5 mandatory requirement remains identified as unimplemented in the approved matrix. Deferred items are only those expressly excluded by ED-03/04/11/12/13/14. No material Sprint 13.5 defect is known. The focused legacy inventory regression rerun passed, including the unchanged query-plan assertion. Accepted Sprint 13.3/13.4 baselines remain intact.

The requirement-level reconciliation is maintained in [SPRINT_13_5_REQUIREMENT_STATUS.md](SPRINT_13_5_REQUIREMENT_STATUS.md). The review evidence supports independent implementation acceptance; it does not replace the independent acceptance decision.

The report above records the consolidated Sprint 13.5 implementation state before the independent review identified the remaining M-15 settlement-detail gap. The following targeted correction supersedes the earlier M-15 status and records its closure; other accepted implementation evidence remains unchanged.

## 18. M-15 targeted correction and verification — 2026-10-23

### Correction

The independent review identified three missing M-15 reporting views: completed cash/card payouts, credit-obligation reductions as report metrics, and per-amendment settlement detail. Additive migration `20261103380000_sprint_13_5_m15_refund_settlement_reporting.sql` adds two authenticated, shop-scoped readers without changing Sales v1, Sale Detail v1, refund writers, or the R7 revenue rule:

- `owner_report_refund_settlement_v1(shop, period, anchor)` returns typed `*_cents` totals for completed refund principal, cash payout, card payout, credit reduction, and total settlement evidence, with reconciliation quality and source-supported period metadata. It derives payout and credit reductions in separate per-amendment aggregates, so multiple payout rows cannot multiply a reduction or principal.
- `owner_sale_detail_v2(shop, sale)` returns each amendment’s identity and completion state/time, refund principal, cash/card payout amounts, credit reduction, total settlement evidence, reconciliation state, and source-linked payout/reduction records (source identity/table, recorded method, amount, and event session/time). Incomplete settlement remains not completed; inconsistent completed settlement is marked mismatch. No personal customer or evidence payload is exposed.

The report UI presents principal, cash payout, card payout, credit reduction, and total evidence separately, plus R7 quality and the explicit rule that settlement evidence is not deducted again from net sales. Sale detail presents amendment settlement alongside separately labeled inventory disposition, inventory-effect state, and stock acknowledgement. It does not infer restocking from a sellable disposition. Empty, loading, unavailable, and mismatch states remain visible.

### Independent reconciliation and tests

The guarded refund API fixture records one completed principal of 1,200 cents, split across two payout rows (cash 300, card 400) plus a 500-cent credit reduction. A separate SQL query sums the canonical payout and reduction tables directly, then compares those independently sourced sums and source-row mappings with the report totals and amendment detail. This detects accidental fanout. A rollback-only contradictory payout mutation produces R7/detail `MISMATCH` and report quality `NEEDS_ATTENTION`; an authorization without completion does not become completed settlement. The test also asserts the existing net-sales result is not reduced by the payout/reduction evidence a second time, and keeps disposition, actual inventory effect (`restore_posted`), and stock acknowledgement distinct.

| Verification | Result |
|---|---|
| `pnpm exec vitest run packages/sync-contracts/src/owner-reports.test.ts` | PASS, 11 tests; strict M-15 totals/detail schemas and inconsistent-settlement rejection. Output: `logs/m15-contracts.log` (SHA-256 `c2bdb9d750dee6c4d4d811d67f3f08c6f8d9864fb333e63d7aec3a6c1d0876ba`). |
| `pnpm --filter @avyl/web typecheck` | PASS. Output: `logs/m15-typecheck.log` (SHA-256 `70685b4df7789c854b9e1ceab7d78a6d0f9a0831c11eb0010b7b5fdbe0e50c39`). |
| Targeted ESLint on modified TypeScript/JavaScript | PASS, zero errors; two expected warnings because SQL paths were passed to ESLint and ignored. Output: `logs/m15-eslint.log` (SHA-256 `204f58336b870932f96dedc333c9248d80e6973a738ebc05468ae88905d7f17c`). |
| Guarded `scripts/sprint-13-5-sales-report-api.test.mjs` | PASS, including Owner/Worker/other-shop/revoked/anonymous/service-role and missing-shop authority cases for new readers, plus empty-period behavior. Output: `logs/m15-report-api.log` (SHA-256 `92cbc992aeaefc2bef76b333796a45bbfb40984ae8e7289d78e7f0a08e454a78`). |
| Guarded `scripts/refund-lifecycle-api.test.mjs` | PASS, 783 assertions. M-15 independent canonical sums, amendment mapping, multiple payout rows, no fanout, incomplete state, deliberate R7 mutation, and no double revenue deduction pass. Expected error text in the log is emitted by negative integrity probes; process exit is 0. Output SHA-256 `904746f32e58ccf2d89f6ff455e44b7b9c5f83aadc31e0a5f985723e02d6e2b1`. |
| `pnpm exec playwright test tests/e2e/sprint-13-5-owner-reporting-activity.spec.ts --reporter=line` | PASS, 1 Chromium test; Owner settlement summary/detail rendering, accessible labels, and disposition/effect separation. This test uses stubbed reader responses and is UI presentation evidence only; the guarded API test above is the canonical database integration evidence. Build/typecheck passed as part of the run; Vite emitted the existing large-chunk advisory. Output SHA-256 `b0fe86faee43a26c79923ec03f090423d3443db380ef3743ea1eb045c3cdcf16`. |

R7’s principal-versus-payout/reduction relationship is preserved and now has the missing separate method and credit-reduction views. The implementation does not create another refund principal effect and does not add settlement evidence as another net-revenue deduction. Existing R7 reconciliation behavior remains exercised by the report API and refund lifecycle mutation cases.

### Migration, source integrity, and safety

Migration 0338 was applied and verified only on the fail-closed disposable RCSS stack: project `rcss-sprint133-replay-20261021`, workdir `/tmp/rcss-sprint133-replay-20261021-2`, API port 54441, PostgreSQL port 54442, PostgreSQL 17.11, system identifier `7699717563723075621`, with the recorded migration baseline. The default guard first refused a stale pinned ID before connecting; the explicit expected disposable ID was then supplied to the existing guard, which revalidated the live project, Docker labels, workdir, ports, database identity and migration state. Final guarded inspection confirmed migration 0338 and both readers’ definer/registry bindings. A narrowly idempotent metadata guard in existing migration 0336 allowed the disposable replay to continue when that exact metadata was already present; it does not alter report formula or writer behavior. The additive migration also registered the already-existing Attention quality reader that the disposable registry guard identified as absent, and registered the two new report readers as financial/ledger consumers. No database reset or incident cleanup occurred; INC-13.4-1 remains open, contained and untouched. No working, hosted, or AVYL database was mutated.

The immutable ED-16 manifest remains SHA-256 `d0436aec94f1d32d4338e3261dec6978354fb67bfc353eabdc722c46df09772e` and still contains 605/605 present paths. It was not edited. The current comparison has no missing paths and seven protected-path hash differences, the same seven paths already itemized in the prior continuation comparison. Four M-15 source files among those paths have new current hashes: `database.types.ts` (`48b71f558295a6c447d622e7ccc3b9e02d43251fdd82c1259b2652ad48a692eb`), `owner-dashboard.ts` (`43fa8f4a9e2d884e8677e3566d79b28525fe189d78b8eff65f153be08116cc8f`), `OwnerPages.tsx` (`76e51fa05b5adc4b75f0d9019b1aa78cd26c1c16f8f51c5f6f3605f1d13706c2`), and `refund-lifecycle-api.test.mjs` (`c67e9038a7b9d10cf36225545eac1d5e4ae8d4a6f633322af84482a795509ba0`). Their changes are additive RPC typing/wrappers, settlement presentation, and targeted regression coverage. New schema/test/migration files and the non-protected report API/browser tests are separately itemized in `M15_SOURCE_HASH_COMPARISON.json`; historical hashes and comparison files were not rewritten.

Accepted 13.3/13.4 transaction writers, refund lifecycle, role authority, and offline contracts were not changed. Final Git inspection: branch `main`, HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8`; 653 expanded and 286 collapsed status entries, reflecting existing uncommitted Sprint 13 work plus these additive M-15 artifacts; staged paths: zero. Nothing was committed, pushed, deployed, or activated.

M-15 CORRECTED — READY FOR TARGETED INDEPENDENT SPRINT 13.5 ACCEPTANCE
