# SPRINT 13.3 — THREE-BLOCKER TARGETED CLOSURE REPORT

Date: 2026-10-23  
Scope: B-1, B-2 and B-3 only

## 1. Initial repository state

- HEAD was `0cc474b feat: complete owner dashboard and controls`; the five-entry history is recorded by the initial `git log -5 --oneline` inspection.
- The worktree already contained many unstaged modifications and untracked files. The index was empty. That inherited work was preserved; no files were staged during this closure.
- The frozen design and approved amendments matched their recorded SHA-256 values before and after implementation. Exact values are in [targeted-source-sha256-2026-10-23.txt](targeted-source-sha256-2026-10-23.txt).
- Existing Sprint 13.4 Phase 0A/0B files were present before this task. No accepted 13.4 design, presentation or compatibility file was edited or mounted.

## 2. Exact targeted source changes

- Added migration `20261102230000_sprint_13_3n_f2_and_observation_identity.sql` for the F-2 intent gate, claim binding lock and canonical operation identity, L-04 disposition correction, F-10 server observation contract and capability re-pins.
- Corrected the L-04 device-code fixture in `452_sprint_13_3_resolution_state_machine.test.sql` from `L04-UNKNOWN` to the valid `L04U-UNKNOWN`. Assertions were not changed.
- Updated the operation-resolution API reader/schema and its tests; local observation persistence and merge; projection input/coordinator; outbox recognition; and the sync model/projection tests.
- Expanded `scripts/operation-resolution-api.test.mjs` with F2-T* and OBS-API-T* acceptance coverage.
- Added the source hash manifest, targeted execution logs and this report. The README now points to the current targeted closure record.

## 3. B-1 — F-2 evidence intent state gate

**Root cause:** `create_evidence_upload_intent` required `accepted` for every evidence kind, while operation resolution evidence can only bind an eligible `needs_attention` or `rejected` operation. After fixing the state gate, the legacy kind-dispatch `CASE` still had no branches for the two new kinds and raised `case not found`.

**Correction:** The gate now uses `resolution_subject_eligible(shop, 'operation', operation_id)` for `operation_resolution_support`; all legacy kinds keep their accepted-state requirement. `local_recovery_claim_support` remains restricted to an accepted `recovery.claim_submit` operation. Explicit dispatch branches handle both new kinds. The claim branch locks the claim row, re-resolves the binding, and persists the resolved submit operation ID as the canonical operation subject. Existing Owner/Worker authorization, tenant scope, request idempotency, binding identity and provenance checks remain in the function. The changed intent function is re-pinned by `assert_evidence_capabilities`.

**F2-T* execution — PASS:** The guarded operation-resolution API suite passed 261 assertions. It proves an eligible `needs_attention` operation succeeds for Owner and source Worker, an accepted operation is rejected for operation-resolution evidence, a valid claim subject succeeds, an unrelated accepted operation is rejected for claim evidence, and legacy `correction_support` retains its prior rejection behavior. The claim test supplies the claim UUID and verifies the saved evidence binding uses the claim submit operation UUID.

## 4. B-2 — F-10 subject-aware observations

**Root cause:** The previous `UNION ALL` returned operation and claim observations under a shared `operationId`; records had subject-specific sequences but responses and client merge identity did not preserve that subject distinction.

**Correction:** Each server row now includes `operationId`, `subjectKind`, canonical `subjectId`, `recordId`, per-subject `resolutionSeq`, its own `tier`, classifier version and verified domain/product sets. Operation subject IDs equal `operationId`; claim subject IDs equal the local claim UUID. Results are ordered by `operationId`, `subjectKind`, `subjectId`, then sequence. No global sequence is introduced. Existing Worker device scope and Owner whole-shop scope remain enforced.

Client parsing rejects missing or invalid subject identity. Merge keys use `(subjectKind, subjectId)` and compare sequence only within that key. Exact duplicate delivery is a no-op; lower out-of-order delivery cannot regress a stored row; higher sequence updates that subject; genuine same-subject conflicts and regressions become sticky per-subject faults. Projection unions verified facts across subjects and fails closed on an integrity fault. The legacy operation-only observation is migrated only when its record identity matches the operation row.

**OBS-T*/OBS-API-T* execution — PASS:** Five targeted Vitest files passed, 78 tests total: local observation merge (6), remote schema/identity (8), projection input (3), projection coordinator (24), and sync projection (37). The guarded API suite passed 261 assertions. Its regression case creates an operation-subject observation at sequence 1 and a claim-subject observation at sequence 1 for the same `operationId`, then verifies both distinct subject identities and per-row tiers. Unauthorized device access returns 403; a second Worker device receives no rows.

## 5. B-3 — final-source SQL evidence

The disposable directory was synchronized with only the relevant SQL test sources, the conservation fixture and migration 13.3n, using the existing positive disposable identity guard. The final manifest records equality for all **64 repository SQL test files**, all **112 migration files**, and the associated fixture, with no extra disposable SQL files and no hash differences. See [final-sql-source-hashes-2026-10-23.json](final-sql-source-hashes-2026-10-23.json).

After a guarded disposable reset, the source-matched complete SQL matrix passed: **64 files, 3,400 assertions, zero failures**. This count includes the 11 final-source assertions absent from the prior 3,389-count run. No assertions were weakened or changed. The final log is [final-sql-matrix-source-matched-2026-10-23.log](final-sql-matrix-source-matched-2026-10-23.log).

The final matrix executed all seven L-04 assertions in SQL 452, including the two accepted-operation claim fixtures, integrity residue unresolved/non-closure checks, and unknown exposure/provenance/non-closure checks. It executed the two N-4 unbounded PostgREST statement/lock timeout rejection assertions in SQL 455 and both M-06 storage inventory/zero-delta assertions in SQL 457.

Earlier attempts are retained as superseded evidence: one disposable run accidentally included a temporary diagnostic test file (65 files/3,504 assertions); another ran with data left by targeted API work and failed unrelated database-empty baseline assertions. The final run followed a guarded disposable reset and source-hash verification. The working RCSS database was not reset.

## 6. Targeted verification results

- **PASS:** `pnpm typecheck` — domain, sync-contracts, sync and web packages.
- **PASS:** targeted Vitest — 5 files, 78 tests.
- **PASS:** guarded `operation-resolution-api` — 261 assertions, including F2-T* and OBS-API-T*.
- **PASS:** guarded PostgreSQL 17 disposable migration replay through migration 13.3n and the platform baseline.
- **PASS:** source-matched SQL contract suites, including 430 and 450–458; full matrix 64/3,400.
- **PASS:** `git diff --check`.
- The 48-suite aggregate was not rerun. No all-Vitest run was performed.

## 7. Subject identity and database/client parity

The database and client use the same record identity tuple: `(operationId, subjectKind, subjectId, resolutionSeq, recordId)`. `resolutionSeq` is local to `(shop_id, subject_kind, subject_id)`. `tier` is present on every row and reflects that row’s record status and authority. The API zod schema validates the server contract; local storage keys by subject identity; projection consumes the union of verified facts while preserving per-subject alarms. The sequence-1 operation/claim pair and the per-subject merge rules passed at both the API and device levels.

## 8. Preserved previous acceptance evidence

The independent review’s acceptance of all 48 guarded integration suites, RC-1 through RC-8, RC-4’s three execution modes, database isolation protections, financial conservation, authorization boundaries, rollback/recovery, and the PostgreSQL 17.11 environment is preserved as prior evidence in the existing closure README and logs. It was not rerun or represented as new execution in this report.

## 9. Outstanding activation prerequisites

**Deferred activation prerequisites:** the preserved working RCSS database lacks `service_role.statement_timeout`; the accepted record requires bounded platform timeout settings before activation. Hosted activation also remains gated by F-NET, F-V and P-1. This work did not change working or hosted settings.

## 10. Non-blocking follow-ups

Keep these outside the targeted source correction: working-RCSS activation settings, synthetic working-database fixture cleanup, hosted activation, F-NET/F-V/P-1 activation work, unrelated documentation refinements, root refund drift-test integration, and Sprint 13.4 live UI mounting.

## 11. Sprint 13.4 shared-file handover

Sprint 13.3 retains ownership of the B-2 shared files until independent acceptance. Later integration must preserve the F-10 subject-aware observation contract documented above and in the implementation. The relevant shared files are `apps/web/src/data/remote/operation-resolution.ts`, `apps/web/src/data/local/resolution-observation.ts`, `apps/web/src/data/local/outbox-repository.ts`, `apps/web/src/offline/projection-input-repository.ts`, `apps/web/src/offline/projection-coordinator.ts`, `packages/sync/src/model.ts` and `packages/sync/src/projection.ts`. Phase 0B components remain unmounted; resolution commands and UI integration remain out of scope.

## 12. Final Git and staging status

The final status has 66 modified unstaged entries and 116 untracked entries; the staged path list is empty. The inherited broad worktree remains unstaged. No commit, push, deployment, activation, AVYL operation or hosted RCSS operation occurred. Final `git diff --check` passed. The exact source hashes are in [targeted-source-sha256-2026-10-23.txt](targeted-source-sha256-2026-10-23.txt); the authoritative design/amendment hashes remain unchanged.

**Demonstrated PASS:** B-1, B-2, B-3 targeted checks and SQL matrix.  
**Remaining FAIL:** none identified in the targeted acceptance scope.  
**Deferred activation prerequisite:** platform timeout configuration and hosted activation gates listed above.  
**Non-blocking follow-up:** items listed above.

READY FOR TARGETED INDEPENDENT RE-REVIEW
