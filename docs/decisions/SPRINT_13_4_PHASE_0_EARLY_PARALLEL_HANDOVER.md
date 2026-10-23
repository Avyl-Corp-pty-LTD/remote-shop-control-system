# Sprint 13.4 Phase 0 — early parallel ownership and handover

Status: implementation complete for the authorised early parallel Phase 0 slice.

## Baseline

- Frozen design: `docs/decisions/SPRINT_13_4_WORKER_OWNER_UI_TECHNICAL_DESIGN.md`
- Expected and observed SHA-256: `c5f719aa06c34db634fcdbc99c9e23ec1012e79e3a4212dddecc61a7998098bb`
- Initial staged file count: 0; `git diff --cached --name-only` was empty.
- Original Phase 0A baseline record: 170 modified/untracked entries, as recorded during that earlier assignment. For the current Phase 0A review-correction / Phase 0B assignment, the pre-edit status was 179 modified/untracked entries. At this current baseline, the Phase 0A files and the already-modified shared package `src/index.ts` and `package.json` were present. The original 13.4 implementation added only its identified refund export lines in those two package files; this correction pass leaves them untouched and does not claim their unrelated existing changes.
- Initial `git log -5 --oneline`: `0cc474b feat: complete owner dashboard and controls`; `11a674e feat: complete worker operations and offline hardening`; `2423af1 feat: establish offline outbox and sync foundation`; `5df9726 feat: establish customer credit, repayments and delinquency engine`; `b2f7951 feat: establish cash expenses and banking foundation`.

## Ownership matrix

| Class | Paths / ownership | Action in this assignment |
|---|---|---|
| A — Sprint 13.3 modified or untracked before this assignment | Every path reported by the initial `git status --short`, including `apps/web/src/routes/owner/OwnerPages.tsx`, `packages/sync-contracts/src/owner-dashboard.ts`, operation resolution and observation modules, projection and sync modules, all Sprint 13.3 migrations, SQL tests, test guards/runners, test identity fixtures, evidence logs, and Sprint 13.3 design/evidence documents | Protected; no edits, staging, restoration, or cleanup |
| B — read or exercised by active Sprint 13.3 validation / acceptance | Modified or untracked test and runner files from A; production modules imported by those tests, in particular `OwnerPages.tsx`, `owner-dashboard.ts`, `operation-resolution.ts`, `resolution-observation.ts`, `projection-coordinator.ts`, shared sync/projection code, identity guards, and database/evidence infrastructure | Protected even where the design lists a later integration target |
| C — independent source contracts | `supabase/migrations/20261102070000_sprint_13_2b_refund_lifecycle.sql` (read-only source contract) | Read-only; used for literals and check domains in drift tests |
| C — implementation whitelist | `packages/sync-contracts/src/owner-refund-compat.ts`; `packages/sync-contracts/src/owner-refund-compat.test.ts`; `packages/sync-contracts/src/index.ts` (refund export line only); `packages/sync-contracts/package.json` (refund subpath export only); `apps/web/src/routes/owner/RefundPresentation.helpers.ts`; `apps/web/src/routes/owner/RefundPresentation.tsx`; `apps/web/src/routes/owner/RefundPresentation.test.tsx`; `scripts/refund-contract-drift.test.mjs`; this handover document | May create or modify only these paths |

## Whitelist rationale and integration handover

The existing shared dashboard contract and Owner page are Sprint 13.3-owned. The new contract module therefore exports separate strict parsers and typed compatibility values; it does not replace or alter the protected shared schema. The package index and export map expose only the independent compatibility module. The standalone React presentation components are intentionally unmounted. A later integration owner must merge the canonical schemas and per-item parsing into `owner-dashboard.ts`, then mount the tested components from `OwnerPages.tsx` and the Home page after Sprint 13.3 acceptance and file handover.

The migration listed above is read by a static drift test, never changed or executed. All new tests are pure contract, presentation, or source-text checks; no database or hosted environment is used.

## Delivered and handover

- The strict refund compatibility schemas cover authorization states, attempt and report outcomes, Activity events, refund Attention references/reasons and the four-key `refundLifecycle` summary. A static Node test compares the client allow-lists with the actual 13.2B SQL checks and emitted values.
- Attention page metadata and server totals are parsed once; individual records are independently parsed and retained as supported or safe unresolved fallbacks. Unsupported items carry no mutation action or destination. Refund status, Activity copy and Home lifecycle display are read-only.
- Standalone Owner components are intentionally unmounted. Handover after Sprint 13.3 acceptance is required for `packages/sync-contracts/src/owner-dashboard.ts`, `apps/web/src/routes/owner/OwnerPages.tsx`, and the Home page (`apps/web/src/routes/owner/OwnerHomePage.tsx`). No change to those protected files is included here.
- Root test-gate wiring remains a protected-file handover: do not edit root `package.json` during this slice. Add the static drift test to the approved root gate only after Sprint 13.3 acceptance and ownership handover.
- Static SQL source scanning does not replace DRIFT-T1 or DRIFT-T2. Those disposable/live function-definition acceptance tests remain pending until the Sprint 13.3 validation boundary is released.
- Verification recorded for the original Phase 0A pass: 11 targeted Vitest tests passed; 1 server/client drift test passed; sync-contracts and web typechecks passed; targeted ESLint and `git diff --check` passed. Current review-correction verification is reported separately in the current assignment report.
- Final repository remains unstaged. Existing Sprint 13.3 work remains present, and no database, migration, hosted RCSS, or AVYL environment was modified.

## Phase 0A review corrections and Phase 0B parallel slice

- Corrected the baseline statement above: 170 is the earlier Phase 0A baseline; the start of this correction / Phase 0B assignment had 179 entries and included the already-existing Phase 0A files and package index/export-map changes. This pass added no status paths, left the package files untouched, and changed only the other whitelisted contract, presentation, test, drift-scan and handover files; unrelated pre-existing content remains outside this work's ownership.
- Tightened refund Attention reason, effect-risk, reference-kind, severity, route, cross-field, amount and timestamp validation to the 13.2B SQL contract. Refund Activity validates the complete canonical event with SQL-specific Owner-only role constraints. The independent `refundLifecycle` schema remains explicit and strict.
- Attention envelope parsing is non-throwing. Invalid metadata or totals hide all count claims; independently valid items remain visible. A loaded-empty page is called empty only when `openParents` is zero. Unrecognised or malformed records remain visible with generic copy, no unsafe instruction text, mutation action, or destination.
- Delivered isolated read-only `RefundDetailPanel`, `AttentionDetailFallback`, `AttentionPagePresentation`, `RefundActivityFeed`, and `RefundLifecycleTile` with regression tests. They remain unmounted pending handover of `packages/sync-contracts/src/owner-dashboard.ts`, `apps/web/src/data/remote/owner-dashboard.ts`, `apps/web/src/routes/owner/OwnerPages.tsx`, and `apps/web/src/routes/owner/OwnerHomePage.tsx`.
- Static SQL drift scan uses script-relative paths, extracts server declarations/emissions, checks exact client/server sets, verifies the dynamic attempt-event naming expression, and exercises removed/added-value drift mutations. It is independent of database access. DRIFT-T1 and DRIFT-T2 remain pending; this source scan does not replace them.
- Current verification: 21 targeted Vitest tests passed (6 contract and 15 presentation); 2 standalone Node drift tests passed; sync-contracts and web typechecks passed; targeted ESLint and `git diff --check` passed. No integration or database test was run.
- Root `package.json` test-gate wiring is deferred to protected-file handover after Sprint 13.3 acceptance. The initial/final staged-file count is 0; the working tree retains the same 179 modified/untracked entries recorded at this assignment's baseline.
