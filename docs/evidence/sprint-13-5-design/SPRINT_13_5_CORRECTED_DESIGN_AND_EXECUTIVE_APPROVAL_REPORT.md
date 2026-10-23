# SPRINT 13.5 — CORRECTED TECHNICAL DESIGN AND EXECUTIVE APPROVAL REPORT

**Disposition: CORRECTED DRAFT; pending executive decisions. No decision is approved by this report.** This is a documentation-only correction. No product, financial-writer, database, migration, or test code was changed.

## 1. Seven independent-review findings corrected

1. **Refund stock source:** M-15 and related requirements now use the canonical `return_disposition`, `inventory_effect_state`, and `stock_effect_ack` as three distinct facts. No generic `NOT_RECORDED` value replaces existing data. An unknown/absent field is allowed only where a canonical legacy source genuinely lacks it. Refund reports do not invent inventory effects or valuation.
2. **Financial reconciliation:** money signs are explicit; original-sale and event-session identities remain separate. R1 derives net sales from committed sales and signed line amendments, tenders independently from persisted payment/tender facts, and legacy/unallocated only from the original-sale residual for committed payload-version-1 sales, attributed to their original sale session. Later signed amendments do not create a new legacy residual. Any other residual is a mismatch. Completed refund principal reduces revenue once; payout and credit-reduction evidence are separate checks. Repayments are not revenue; authorization/submission is not proof of financial success.
3. **Possible-effect exposure:** M-09 covers every canonical class (`POSSIBLE_CASH_CUSTODY`, `POSSIBLE_EXTERNAL_PAYMENT`, `POSSIBLE_PHYSICAL_GOODS`, `POSSIBLE_COMBINED`, plus `UNKNOWN_EFFECT` and `NO_EXTERNAL_EFFECT`). The catalog now maps operation category, canonical source, known/unknown amount, permitted disclosure, resolution relationship, exclusion from booked totals, and acceptance coverage. Unknown amounts stay explicitly unknown; fresh sync does not resolve exposure.
4. **Period attribution:** M-18, M-22–M-24 and R4 now distinguish opening business date, event recording session, original sale session, purchase date, payment session, receipt session and historical as-of boundary. Credit balances reconstruct from the same obligation population and canonical entries at exclusive session-close boundaries, with one response `asOf` for in-progress periods. Missing history fails visibly. ED-01/02 are expressly pending.
5. **Stock dimensions/balances:** stock is keyed by product and native unit; unlike units cannot be added. R3 is beginning position + signed in-period movement = ending position at a consistent ledger watermark. Canonical source facts explain resulting movement rows and are not counted again. Losses are not duplicated; no valuation formula is added.
6. **Costing/profit:** M-29–M-33 no longer treat partial covered revenue as gross profit or rely on an incomplete weighted-average formula. Historical missing cost is explicit and `UNAVAILABLE_COST_BASIS` is retained. Phase 3 is deferred pending separate approval of costing method, opening basis, conversions, adjustments, sale-line snapshots, digital-service costs, historical treatment and accepted-writer amendments.
7. **Hardening evidence:** XH-01 remains a finding requiring runtime characterization; XH-03 remains unconfirmed. XH-02/04/06/08/09 are no longer presented as proven implementation failures without evidence. The register separates demonstrated facts, unconfirmed hypotheses, accepted hardening contracts, architectural risks and optional improvements. No speculative refactoring is proposed.

## 2. Revised metric and reconciliation contracts

The corrected normative definitions are in [the metric catalog](../../decisions/SPRINT_13_5_REPORTING_METRIC_CONTRACT_CATALOG.md) §11. Original sale and original tender are positive; amendment replacement lines are positive and reversed lines negative; amendment tender effects use canonical direction. M-04 uses sale/line effects; payment mix uses persisted payment/tender effects. Refund principal comes from completion-linked canonical refund facts and is subtracted once; payout amounts and credit reductions do not define revenue.

R1–R7 now specify source-independent assertions: R1 sales vs tender and legacy residual, R2 cash movement and expense-source cross-check, R3 product/unit movement conservation, R4 historical credit ledger reconstruction, R5 adjacent closed-period additivity with exact boundaries, R6 source-identifiable drill-through, and R7 separate refund principal/payout/credit-reduction checks. Required mutations must fail (including wrong sign, omitted row, wrong boundary, duplicated refund, invalid legacy residual, incompatible unit, or missing historical entry). These are proposed executable acceptance tests, not completed test results.

## 3. Reporting attribution and canonical refund treatment

The period proposal uses shop-local business dates resolved to session opening date and half-open `[from, toExclusive)` boundaries. Existing trading-session windows retain their existing labels. Event effects use the recorded event session under recommended ED-02; original sale identity is retained for drill-through. Purchase, payment and receipt sessions remain distinct from purchase date and original sale session.

Refund stock presentation carries the canonical disposition (`returned_sellable`, `returned_damaged`, `returned_expired`, `not_returned`, `digital`), inventory effect state (`restore_posted`, `absorbed_by_count`, `deferred_to_count`, `not_restored`, `not_applicable`) and acknowledgement (`none`, `defer_to_count`) independently. These values are not interchangeable and do not authorize a new movement.

## 4. Attention, Activity, and hardening boundaries

The matrix retains ten Attention requirements (ATN-R1–R10) and twelve Activity requirements (ACT-R1–R12), with current Sprint 13.4 behavior identified separately from proposed deltas. Attention remains a canonical derived set and existing resolution lifecycle; no duplicate stored Attention state is introduced. ED-12 gates optional categories. No notifications or new write-off workflow are in scope without approval. Activity additions require a confirmed canonical source row and stable identity; unsupported source suggestions remain characterization candidates.

The corrected register classifies XH-01–XH-17 and keeps accepted 13.3/13.4 contracts intact. XH-02 and XH-09 are compatibility/design risks, not proof of breakage; XH-04/06/08 require characterization; XH-03 remains unconfirmed. Exposure uses operation data for disclosure only, never for booked totals.

## 5. Phase 3 and executive decisions

All ED-01 through ED-16 are **PENDING EXECUTIVE APPROVAL**. The executive packet now records each decision's exact options, recommended default, business consequence, engineering consequence, blocking/deferred classification, scope effect and status.

Minimum decisions before implementation:

- **Core reporting:** ED-01 period model, ED-02 attribution, ED-05 expense classification, ED-06 revenue definition, ED-07 credit recognition, ED-08 transaction/basket basis, ED-09 refund evidence presentation, and ED-16 source baseline. The defaults must be explicitly adopted before the affected metric contracts are treated as approved.
- **Activity/Attention:** ED-10 before changing time/actor display and ED-12 before adding optional categories. Existing baselines remain preserved.
- **Deferred Phase 3:** ED-03, ED-04 and ED-14 require separate decisions before a costing/profit design. Profit and valuation remain unavailable pending approval and complete cost basis.
- **Performance governance:** ED-15 sets workload and latency targets before performance acceptance; it does not determine metric definitions. ED-11 and ED-13 remain excluded by proposed defaults.
- **ED-16:** a complete SHA-256 manifest is only an interim identity check; an authorized base commit is preferred before implementation.

## 6. ED-16 source baseline proposal

Captured Git identity: branch `main`; HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8` (`feat: complete owner dashboard and controls`). The earlier baseline report recorded 232 changed paths; this correction inspection records 236 `git status --short` entries (80 modified, 156 untracked entries) and 537 file-level entries with `--untracked-files=all`. The 232 count is the prior dated snapshot. The repository did not contain a full 232-path inventory, so the exact four-path historical set difference cannot be reconstructed from the archived count alone. The newly captured full inventory is the comparison starting point; do not infer the four paths or assign them to this task without evidence.

Baseline artifacts prepared:

- [Full worktree inventory](ED16_WORKTREE_INVENTORY.txt): porcelain status with untracked files expanded.
- [Current migration hashes](ED16_MIGRATION_SHA256SUMS.txt): every SQL migration file present at capture.
- [Current SQL test hashes](ED16_SQL_TEST_SHA256SUMS.txt): every SQL test file present at capture, including accepted conservation and boundary suites.
- [Current accepted contract-path hashes](ED16_CONTRACT_SHA256SUMS.txt): current bytes of paths listed by the Sprint 13.4 frozen-contract manifest.
- [Existing evidence hashes](ED16_EXISTING_EVIDENCE_SHA256SUMS.txt): current files in the 13.3/13.4 evidence and existing 13.5 baseline directories.
- Existing reference manifests inspected: [Sprint 13.4 frozen contract manifest](../sprint-13-4-g3-handover/frozen-contract-manifest.json), [Sprint 13.5 selected-source hashes](../sprint-13-5-baseline/SHA256SUMS.txt), and [baseline run manifest](../sprint-13-5-baseline/RUN_MANIFEST.md). The selected-source manifest does not cover every frozen source path.

Proposed frozen accepted paths are the class-A files and immutable contract portions identified by the Sprint 13.3 handover, plus all class-B accepted 13.4 paths and constraints in the frozen-contract manifest. Comparison procedure: record branch/HEAD and complete status; regenerate path inventory and SHA-256 for every frozen path, contract and migration; hash existing evidence; compare frozen path set and digests; separately report added, removed, unreadable and changed paths plus staged and unstaged names; fail closed on any unexplained difference. A digest demonstrates byte identity relative to a manifest, not that the work is reviewed, approved, or safely versioned. Accepted work remains uncommitted and can be changed or lost; a manifest cannot provide commit history or cleanly isolate later edits.

## 7. Git and scope confirmation

The required baseline checks were captured: `git status --short`, `git log -5 --oneline`, and `git diff --cached --name-only`. HEAD and branch remain as above; no staged paths were present. Only the five named design documents and this report/ED-16 documentation artifacts were edited or created for this task. Existing application, test, migration, database, and financial-writer worktree changes were preserved. No stage, commit, push, database mutation/reset, deployment, activation, incident cleanup, or AVYL access occurred. No tests were run; acceptance tests remain design contracts.

**Verdict: CORRECTED DRAFT READY FOR EXECUTIVE APPROVAL**
