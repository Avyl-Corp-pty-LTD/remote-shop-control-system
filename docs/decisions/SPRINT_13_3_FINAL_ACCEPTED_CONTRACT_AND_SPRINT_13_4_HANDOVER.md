# Sprint 13.3 — Final Accepted Contract and Sprint 13.4 Integration Handover

Date: 2026-10-23
Mode: documentation and handover only. No product code, migration, test, database or hosted environment was changed.

This document freezes the accepted Sprint 13.3 implementation contract and hands the shared integration files to
Sprint 13.4. It records **implementation acceptance only**. It does **not** record activation readiness. Activation
stays behind the separate gates in §7.

---

## 1. Acceptance reference

| Item                        | Value                                                                                                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sprint 13.3 status          | **ACCEPTED** (final independent implementation acceptance, as stated in the handover assignment of 2026-10-23)                                                             |
| Blockers                    | B-1 (F-2 evidence intent gate), B-2 (F-10 subject-aware observations), B-3 (final-source SQL evidence): **CLOSED**                                                         |
| Closure record              | `docs/evidence/sprint-13-3-corrections-2026-10-21/SPRINT_13_3_THREE_BLOCKER_TARGETED_CLOSURE_REPORT.md`                                                                    |
| Prior aggregate record      | `docs/evidence/sprint-13-3-corrections-2026-10-21/README.md` (48 suites, 111-migration chain, 2026-10-22; not rerun at 112)                                                |
| Authoritative design        | `docs/decisions/SPRINT_13_3_OPERATION_RESOLUTION_TECHNICAL_DESIGN.md` (Rev 4), SHA-256 `46f9d58cdb5f0957e2ac4101b0db800e936a2845095450df99c04ba3c642f9ee`                  |
| Approved amendments         | C4-PG17-1 V1 `dbf764c23e1bd4cfd8d04b4b5b0cb60d1af5da74b0e6e917a92903da91d09d24`; RC-4 Wait Semantics V1 `d1c6794e1fb9118aa6cc8cfb90c5bdb60d1aa42e62f9d764058f52a8ad38d00b` |
| Implementation dispositions | `SPRINT_13_3_L04_CLAIM_MATCH_CONSERVATIVE_DISPOSITION.md`; `SPRINT_13_3_M06_PLATFORM_STORAGE_CONSERVATION_DISPOSITION.md`                                                  |
| Sprint 13.4 design          | `docs/decisions/SPRINT_13_4_WORKER_OWNER_UI_TECHNICAL_DESIGN.md` (Rev 5), SHA-256 `c5f719aa06c34db634fcdbc99c9e23ec1012e79e3a4212dddecc61a7998098bb` (re-verified)         |
| Sprint 13.4 Phase 0A + 0B   | Accepted; intentionally unmounted (`SPRINT_13_4_PHASE_0_EARLY_PARALLEL_HANDOVER.md`)                                                                                       |

No separate acceptance-record file exists in the repository. This document is the in-repository reference for the
acceptance stated by the assignment. It is the "acceptance record" input to the G3 manifest (13.4 design §17.1).

### 1.1 Verification performed for this handover (read-only)

- `git status --short`: 66 modified, 116 untracked (before this document). `git diff --cached --name-only`: empty.
- `git log -5 --oneline`: `0cc474b`, `11a674e`, `2423af1`, `5df9726`, `b2f7951` (unchanged since the closure).
- `shasum -a 256 -c targeted-source-sha256-2026-10-23.txt`: all 19 entries **OK** (design, amendments, 13.3n,
  SQL 452, conservation fixture, and the 13 B-2 client/sync/test files).
- Every file in `supabase/migrations` and `supabase/tests/*.sql` re-hashed against
  `final-sql-source-hashes-2026-10-23.json`: **112/112 migrations and 64/64 SQL test files identical**, nothing
  missing or extra.
- Final migration count: **112** (last: `20261102230000_sprint_13_3n_f2_and_observation_identity.sql`).
- `git diff --check`: clean.
- No test suite, database command, reset, or hosted call was run.

---

## 2. Exact accepted source boundaries

### 2.1 Database (frozen; Sprint 13.4 makes no backend change)

| Range                 | Paths                                                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 13.3 migrations (14)  | `supabase/migrations/20261102100000_sprint_13_3a_refund_effect_risk.sql` … `20261102230000_sprint_13_3n_f2_and_observation_identity.sql` |
| Full chain            | 112 files, hashes in `final-sql-source-hashes-2026-10-23.json`                                                                           |
| SQL contract suites   | `supabase/tests/450`–`458_sprint_13_3_*.test.sql`, `supabase/tests/fixtures/sprint-13-3-conservation-manifest.inc`                       |
| Local replay/fixtures | `supabase/local/SPRINT_13_3_REPLAY.md`, `sprint-13-3-platform-baseline.sql`, `operation-resolution-*.setup.sql`                          |

### 2.2 Client and sync (accepted B-2 source; hashes = closure manifest)

| Path                                                                                                                                                                   | SHA-256                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `apps/web/src/data/remote/operation-resolution.ts`                                                                                                                     | `deb5ee3807bc1315a66f9637929ab9954e4fb7aead1d3f959e0991fef11d0639` |
| `apps/web/src/data/local/resolution-observation.ts`                                                                                                                    | `cf1ac9c8ed2105e87bc2fd16664b73a939f3cc84dbbf2bd5f199672da144eb2d` |
| `apps/web/src/data/local/outbox-repository.ts`                                                                                                                         | `c170c066d2bc0522c8d32c105633611c2928dc04157bccfe4ed3d33d2c9f6e74` |
| `apps/web/src/offline/projection-input-repository.ts`                                                                                                                  | `428a511be263c18e34098fd94799d6804d1a860d9bf502d16cdcdd4042de6d5e` |
| `apps/web/src/offline/projection-coordinator.ts`                                                                                                                       | `b834203f47861d2084abde9db978ba2585754f5ccdb23fa8a223e4bbec949201` |
| `packages/sync/src/model.ts`                                                                                                                                           | `38b54a324325bcfbebfabe515e6bccc101d8b0b32f57e2e793884cbf23d15371` |
| `packages/sync/src/projection.ts`                                                                                                                                      | `476f93f7e3f9e28a7711d9f958aaa16ff6fd8e213cf45bcd3f6602e2ae5dca37` |
| Tests: `operation-resolution.test.ts`, `resolution-observation.test.ts`, `projection-input-repository.test.ts`, `projection-coordinator.test.ts`, `projection.test.ts` | as in `targeted-source-sha256-2026-10-23.txt`                      |

### 2.3 Acceptance test harness (accepted evidence)

`scripts/operation-resolution-api.test.mjs` (`fa8756520ace3789606bf7d6316d739b4b417b8e5104a6037f3f7ce0fdd4e4cd`),
`scripts/operation-resolution-concurrency.run.mjs`, `scripts/operation-resolution-count-race.run.mjs`,
`scripts/sprint-13-3-conservation-manifest.test.mjs`, `scripts/fixtures/sprint-13-3-conservation-manifest.json`,
`scripts/local-recovery-claim-api.test.mjs`, `scripts/evidence-resolution-kinds.test.mjs`, the disposable guard
(`scripts/disposable-supabase-identity.mjs`, `with-disposable-supabase.mjs`, `disposable-supabase-lifecycle.mjs`,
`reset-disposable-supabase.mjs`), `scripts/run-integration-suite.mjs`, `scripts/integration-suite-manifest.json`,
`scripts/run-gated-vitest.mjs`.

---

## 3. Canonical contract summary (frozen; not reinterpreted)

Each row names where the contract is authoritative. Where the design and the final source differ because of an
approved amendment or disposition, the source column wins and the amendment is named.

| #    | Contract                                  | Canonical statement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Authoritative source                                                                           |
| ---- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 3.1  | **Operation resolution**                  | Subject = `(shop_id, subject_kind ∈ {operation, local_claim}, subject_id)`. Operation eligibility: `state ∈ {needs_attention, rejected}` and not (`rejected` ∧ `NO_EXTERNAL_EFFECT`). Commands `resolution_verify`/`acknowledge`/`withdraw` append a linear, gapless, immutable record chain fenced by `expectedResolutionSeq`; derived states UNRESOLVED → CLASSIFIED / ACKNOWLEDGED → CLOSED_VERIFIED (terminal). Closure iff ≥1 row and every row `verified`. Acknowledgement never closes. Monotonicity: a verified row stays verified.                                                                                                                                                                                                                                                         | Design §3.1, §4, §7; migrations 13.3b, 13.3c, 13.3i; SQL 450, 452                              |
| 3.2  | **Evidence-intent state gates (F-2)**     | `create_evidence_upload_intent`: `operation_resolution_support` requires `rcss_resolution.resolution_subject_eligible(shop,'operation',operation_id)`; `local_recovery_claim_support` requires an `accepted` operation of an allowed type (`recovery.claim_submit`); every 13.1 kind keeps `state='accepted'`. Explicit dispatch branches exist for both new kinds. Re-pinned in `private.assert_evidence_capabilities()`.                                                                                                                                                                                                                                                                                                                                                                          | 13.3n lines 3–68; design 13.4 §10.5                                                            |
| 3.3  | **Evidence binding identity**             | For an operation-typed canonical subject the persisted subject id is `binding.operation_id` (the resolved canonical operation), not the caller's `p_subject_id`. For claim evidence the claim row is locked `FOR SHARE` (`evidence_subject_binding_changed` if absent) and the resolved submit operation id is stored. Owner/Worker authority, tenant derivation, request-id idempotency and provenance checks are unchanged.                                                                                                                                                                                                                                                                                                                                                                       | 13.3n lines 24–47                                                                              |
| 3.4  | **Subject-aware observation (F-10)**      | `worker_resolution_observations(shop, device, operation_ids ≤ 200)` returns one latest row per subject: `{operationId, subjectKind, subjectId, recordId, resolutionSeq, tier, classifierVersion, verifiedDomains, verifiedProducts}`. Operation subject: `subjectId = operationId`. Claim subject: `subjectId = claim id`, `operationId = original_operation_id`. Scope: active Owner = whole shop; active Worker = own operations/claims on a registered, owned device; otherwise `42501 not_authorized`. Client schema rejects missing/invalid subject identity and operation subjects whose `subjectId ≠ operationId`.                                                                                                                                                                           | 13.3n lines 137–198; `operation-resolution.ts:57-76`                                           |
| 3.5  | **Observation sequencing and merge**      | `resolutionSeq` is scoped to `(shop_id, subject_kind, subject_id)`. There is no global sequence; sequences of different subjects are never compared. Ordering: `operationId, subjectKind, subjectId, seq`. Local key: `${shopId}:${operationId}` row → `resolutionObservations[${subjectKind}:${subjectId}]`. Per subject: none stored → store; lower seq → ignore; equal seq + equal record → no-op; equal seq + different record → `resolution_observation_conflict`; higher seq dropping a verified domain/product → `resolution_regression_observed`; otherwise replace. Faults are sticky per subject (`resolutionObservationFaults`); a faulted subject ignores further input. Writes run in one Dexie `rw` transaction fenced by auth context, account binding, generation, shop and device. | Design §13 M1–M6; `operation-resolution.ts:195-216`; `resolution-observation.ts:12-68`         |
| 3.6  | **Resolution projection semantics**       | Clearing removes a projected effect only; it never mutates envelope, transport history or the row. Effects clear only from `verified` rows (all products for goods). The union of verified sets across subjects is used, and the projection fails closed on any integrity fault. `acknowledged`/`unresolved` rows and claim registration (`claimRegisteredId`) clear nothing. `observedPhysicalDomains` remains union-only.                                                                                                                                                                                                                                                                                                                                                                         | Design §13; `packages/sync/src/projection.ts`, `model.ts`; `projection-coordinator.ts:561-607` |
| 3.7  | **Security and role authority**           | Decisions: active Owner only; Worker → `not_authorized` with no record. Claim submit: holding device, own claims. Owner readers: Owner only. Records, claims and acknowledgements are immutable and survive revocation. Membership is read `FOR SHARE` (revocation serialises with commands). Writer role `rcss_resolution_writer`, schema `rcss_resolution`, effective-privilege contract C-1…C-7, pinned call graph and boundary manifest (last re-pin `cd6f48d115599f8bc4ba9f893e48365650dc89f0527fdc58155e7f95da1c381f` in 13.3n).                                                                                                                                                                                                                                                              | Design §8, §12.2–§12.5; 13.3g, 13.3l, 13.3m, 13.3n; SQL 453, 454, 455                          |
| 3.8  | **Unknown/integrity dispositions (L-04)** | `unknown` and `integrity` exposure rows never verify in v1. An accepted canonical match may be retained as `proof_operation_id` provenance, but the row code is `exposure_unknown` / `canonical_residue_present` regardless of claim code. Canonical residue on the matched operation produces a distinct unresolved `integrity` row, and claim-match verification is prevented. No device claim, hash match, Owner review or count variance manufactures a physical-event fact.                                                                                                                                                                                                                                                                                                                    | L-04 disposition; 13.3k (lines 114+); 13.3n lines 70–135; SQL 452 (7 L-04 assertions)          |
| 3.9  | **Financial conservation**                | Resolution commands create, alter, reverse or delete no canonical financial, inventory, count or physical-event fact (D2). Every table in `public`, `private`, `storage`, `rcss_resolution` has a conservation class. F/C classes have zero delta. K/R deltas follow §12.8 per outcome. The eight supplemental Storage relations are class F, with zero delta (M-06).                                                                                                                                                                                                                                                                                                                                                                                                                               | Design §12.6–§12.10; M-06 disposition; SQL 457, 458; conservation manifest fixture             |
| 3.10 | **RC-4 wait / cancellation / timeout**    | `resolution_verify` may wait behind `stock_reconciliation_decide`; the Sprint 11 `FOR UPDATE` writer is unchanged; no uncommitted count proof. Fingerprint change → SQLSTATE `40001` `resolution_concurrent_canonical_state_changed`, complete rollback, same-envelope retry after the transaction ends. `57014` = cancellation/timeout: check status before a same-envelope retry. `55P03` = lock-wait deadline. Expected-sequence conflict = fresh read plus a new command. No automatic resubmission of any financial or inventory command. Bounded DB and request timeouts are mandatory; client command timeout `RESOLUTION_COMMAND_TIMEOUT_MS = 7_000`.                                                                                                                                       | RC-4 Wait Semantics V1; 13.3j, 13.3k; `operation-resolution.ts:96-157`                         |

---

## 4. Shared-file ownership table

Classes: **A** accepted 13.3 contract, must be preserved. **B** shared integration surface, released to 13.4.
**C** coordinated ownership, needing an explicit narrow window. **D** accepted 13.4 Phase 0A + 0B standalone files.
"Git" is the current working-tree status (M = modified tracked, ?? = untracked, — = tracked unchanged).

| Path                                                                                                                              | Git  | Class                       | 13.4 owner / window                            | Constraint                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------- | ---- | --------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supabase/migrations/*` (112), `supabase/tests/*.sql` (64), conservation fixtures                                                 | M/?? | **A**                       | none                                           | Frozen. Any change reopens 13.3                                                                                                                                                                                                                                        |
| `docs/decisions/SPRINT_13_3_*`, `docs/evidence/sprint-13-3-corrections-2026-10-21/*`                                              | ??   | **A**                       | none                                           | Hash-pinned records; corrections only via §6 of this document                                                                                                                                                                                                          |
| `scripts/operation-resolution-api.test.mjs` and the other §2.3 harness files                                                      | ??   | **A**                       | none                                           | Accepted evidence. New coverage (§6) goes in a coordinated addition; existing assertions stay unchanged                                                                                                                                                                |
| `apps/web/src/data/remote/operation-resolution.ts`                                                                                | ??   | **B** (contract part **A**) | Phases 5, 7                                    | May add frozen-envelope transports, abort and provenance capture (F-12, F-15). Must keep §3.4 schema, `resolutionSubjectKey`, merge M1–M6 and RC-4 classification                                                                                                      |
| `apps/web/src/data/local/resolution-observation.ts`                                                                               | ??   | **B** (contract part **A**) | Phases 3, 5                                    | May add the single merge result and registration guard (F-13). Must keep subject keying, sticky per-subject faults and the identity fence                                                                                                                              |
| `apps/web/src/offline/projection-coordinator.ts`                                                                                  | M    | **B**                       | Phase 3                                        | Same-refresh single merge (F-14). Must not re-key by `operationId` alone                                                                                                                                                                                               |
| `apps/web/src/offline/projection-input-repository.ts`                                                                             | M    | **B**                       | Phase 3                                        | `selectEffectiveObservation`. Union of verified sets; fail-closed on faults                                                                                                                                                                                            |
| `packages/sync/src/model.ts`, `packages/sync/src/projection.ts`                                                                   | M    | **B**                       | Phase 3                                        | Classifier refactor behind the CLS-T6 oracle. Keep `ResolutionSubjectKey` maps                                                                                                                                                                                         |
| `apps/web/src/data/remote/sync-pull.ts`                                                                                           | M    | **B**                       | Phase 3                                        | Reader adapter must keep the subject-aware rows                                                                                                                                                                                                                        |
| `packages/sync-contracts/src/owner-dashboard.ts` (+ `.test.ts`)                                                                   | M    | **B**                       | Phase 0 (exclusive)                            | F-1 merge (§5.1). Keep the 13.3 additions (`owner_acknowledged`, `partially_verified`, `device_claim_registered`; `operation_resolution`/`local_recovery_claim` refs; `cashCorrectionsNetCents`, `cashRefundsNetCents`, `openRefundLifecycleItems`, `refundLifecycle`) |
| `apps/web/src/routes/owner/OwnerPages.tsx`                                                                                        | M    | **B**                       | Phases 0, 6, 7 (serial)                        | Mount, copy (F-4), link suppression (F-17), panel hosts, `?item=`                                                                                                                                                                                                      |
| `apps/web/src/routes/owner/OwnerHomePage.tsx`                                                                                     | —    | **B**                       | Phases 0, 6                                    | Mount `RefundLifecycleTile`                                                                                                                                                                                                                                            |
| `apps/web/src/data/remote/owner-dashboard.ts`                                                                                     | —    | **B**                       | Phases 0, 6                                    | Per-item fail-visible parsing; refund task reader (§5.9)                                                                                                                                                                                                               |
| `apps/web/src/data/local/database.ts`                                                                                             | —    | **B**                       | Phase 2                                        | Dexie v16 journal tables (§5.5). Not a 13.3 file                                                                                                                                                                                                                       |
| `apps/web/src/data/local/outbox-repository.ts`                                                                                    | M    | **C**                       | No 13.4 window in design §17.2                 | Holds the 13.3 outbox recognition change. Phase 2 (sequence allocator / integrity union) may edit only after an explicit window is recorded in the G3 manifest                                                                                                         |
| `apps/web/src/data/remote/database.types.ts`                                                                                      | M    | **C**                       | Current owner only                             | Regenerate only via `pnpm supabase:types` against the disposable stack; never edit by hand                                                                                                                                                                             |
| Root `package.json`                                                                                                               | M    | **C**                       | Phase 0, `scripts.test` line only              | Append the refund drift test (§5.8). Do not alter the 13.3 disposable-guarded scripts or the conservation-manifest step                                                                                                                                                |
| `scripts/run-gated-vitest.mjs`, `scripts/integration-suite-manifest.json`                                                         | ??   | **C**                       | Phase 0, allowlist/manifest entry only         | Add DRIFT-T1 (§5.7). Keep the guard and the existing entries byte-identical                                                                                                                                                                                            |
| 13.3-modified tests: `App.test.tsx`, `WorkerSalePage.test.tsx`, `test/support/enqueue.ts`, `sync-pull-rebase.integration.test.ts` | M    | **C**                       | Phase 3 if the projection refactor requires it | CLS-T5: existing assertions are not weakened                                                                                                                                                                                                                           |
| `packages/sync-contracts/src/index.ts`, `packages/sync-contracts/package.json`                                                    | M    | **C**                       | Phase 0                                        | 13.3 edits plus the 13.4 refund export line/subpath. 13.4 may change only its own export lines                                                                                                                                                                         |
| `packages/sync-contracts/src/owner-refund-compat.ts` (+ `.test.ts`)                                                               | ??   | **D**                       | Phase 0                                        | Source of the F-1 merge                                                                                                                                                                                                                                                |
| `apps/web/src/routes/owner/RefundPresentation.tsx`, `RefundPresentation.helpers.ts`, `RefundPresentation.test.tsx`                | ??   | **D**                       | Phases 0, 6                                    | Remain **unmounted** until 13.4 Phase 0 integration. Verified: no import from `OwnerPages.tsx` or `OwnerHomePage.tsx`                                                                                                                                                  |
| `scripts/refund-contract-drift.test.mjs`                                                                                          | ??   | **D**                       | Phase 0                                        | Static source scan; not wired to any gate yet                                                                                                                                                                                                                          |
| `docs/decisions/SPRINT_13_4_PHASE_0_EARLY_PARALLEL_HANDOVER.md`                                                                   | ??   | **D**                       | —                                              | Record                                                                                                                                                                                                                                                                 |

Current SHA-256 of the class B/C/D files at handover (the G3 `files[]` input):

```
f02a5a38dfae6ed23f4148ffc73d42aa1918de54592e4fb19df94025d814a949  packages/sync-contracts/src/owner-dashboard.ts
a03169a461682ad61f15c56c0733741a473f95854f91639c016e4f2227e12a77  packages/sync-contracts/src/owner-dashboard.test.ts
449501d02379214f99d644859d313803cc4a9f911d1e6148982db5787b6c7b7c  packages/sync-contracts/src/index.ts
c0c1f99afb39ef0c523d9a69897bf2503c2461828a29c1cac4a8b0bb66cdb1da  packages/sync-contracts/package.json
0ef9c2e5914d31240cd1bf719832b0c2c3d00c5623302e58a402cde4ada2739c  apps/web/src/routes/owner/OwnerPages.tsx
6fdcf95a4b01c7dc2b04b7cc48d5fad39c332cdb2accbef3eda557ddc802ecbd  apps/web/src/routes/owner/OwnerHomePage.tsx
1c6ef68f5f7ac9753b3bc57786e9508abf3bca43ae6e19151bba7465d0a9079a  apps/web/src/data/remote/owner-dashboard.ts
deb5ee3807bc1315a66f9637929ab9954e4fb7aead1d3f959e0991fef11d0639  apps/web/src/data/remote/operation-resolution.ts
cf1ac9c8ed2105e87bc2fd16664b73a939f3cc84dbbf2bd5f199672da144eb2d  apps/web/src/data/local/resolution-observation.ts
c170c066d2bc0522c8d32c105633611c2928dc04157bccfe4ed3d33d2c9f6e74  apps/web/src/data/local/outbox-repository.ts
f1e88b1e81e414ac193c1f97f3ea6a77c9a5e2448fecf82cb94b7186d5799c1e  apps/web/src/data/local/database.ts
b834203f47861d2084abde9db978ba2585754f5ccdb23fa8a223e4bbec949201  apps/web/src/offline/projection-coordinator.ts
428a511be263c18e34098fd94799d6804d1a860d9bf502d16cdcdd4042de6d5e  apps/web/src/offline/projection-input-repository.ts
64c78c04538f0f16a366a4ae7dddec4075198e42b5fd8f078b76ffb5233daa60  apps/web/src/data/remote/sync-pull.ts
61dc21a2d32788d702b2ef5528ae78746cb668ee06851e06c9c266c29a72b797  apps/web/src/data/remote/database.types.ts
38b54a324325bcfbebfabe515e6bccc101d8b0b32f57e2e793884cbf23d15371  packages/sync/src/model.ts
476f93f7e3f9e28a7711d9f958aaa16ff6fd8e213cf45bcd3f6602e2ae5dca37  packages/sync/src/projection.ts
d0c1e15ce8f856d1934c4d5fc775e15e6f1352ff8b90f07d4fe30e4b12ac0f11  package.json
0b8dfa4cc776bc806ef6f10b5fdbd0203495fd1ec4bcf576dd51fd5aa8db65df  scripts/run-gated-vitest.mjs
bf58c2fa25543810add9713be1a8d776bee6dec79fc4f4e520ae00852bf8f534  scripts/integration-suite-manifest.json
4c7879a5c065acaed8c98af881e7bb70500d65a7fd25b36305bf70d0b45d730a  packages/sync-contracts/src/owner-refund-compat.ts
de3118a51b11c9a6dd34a072395beac00018992453321ca3cd39c7a2a619707d  packages/sync-contracts/src/owner-refund-compat.test.ts
acbf19ad11fd7edbcf61606d6b4d6fad6ac45ce337380a43649a0ee69b5161e2  apps/web/src/routes/owner/RefundPresentation.helpers.ts
27886fb2c4648726737e91c3458b6fe940c421373960cc80104a3750972db596  apps/web/src/routes/owner/RefundPresentation.tsx
907a9f8b92fe9ae4368a9cba33f5a568d980b91eea67c78c7fe83f97be94fb86  apps/web/src/routes/owner/RefundPresentation.test.tsx
b91dfac0d5fc9c70f3e569565756e9723f90993d4825e58550a42fc08825734b  scripts/refund-contract-drift.test.mjs
```

Ownership was assigned from the 13.4 design §17.2 table, the Phase 0 handover whitelist and the observed git status
of each path. It was not inferred from file names.

---

## 5. Integration dependencies and conditions

### 5.1 F-1 shared refund schema merge (Phase 0)

Merge the strict enums and per-item parsers from `owner-refund-compat.ts` into `owner-dashboard.ts` (design §12.1):
`actionRoute 'refund'`, canonical ref kinds `refund_authorization`/`refund_attempt` + optional `saleId`, the refund
reason codes the 13.2B CHECK domain allows, and Activity `refund_authorization`. The page envelope stays strict, and
items fail visible. The existing 13.3 additions (§4 row) are preserved. After the merge, `index.ts` must not
double-export conflicting names. Decide in Phase 0 whether `owner-refund-compat` remains a re-export shim or is
retired. Either way, the subpath export may change only with the merge.

### 5.2 Owner refund component mounting (Phase 0 → 6)

Mount `AttentionPagePresentation`/`AttentionDetailFallback`/`RefundDetailPanel` in `OwnerPages.tsx`,
`RefundActivityFeed` in Activity and `RefundLifecycleTile` in `OwnerHomePage.tsx`, only inside the 13.4 Phase 0
window. **This handover mounts nothing.**

### 5.3 Owner Attention/Activity/Home integration

Server `totals` stay the source of counts. Closure is never inferred from page absence. Suppress the `/owner/refund`
link (F-17). Replace `reasonCopy.owner_acknowledged` ("evidence is still pending", `OwnerPages.tsx:112`) under F-4 /
COPY-T1 (§7.8). This is a 13.4-owned copy change and not a 13.3 contract change.

### 5.4 Resolution command integration (Phases 5, 7)

Consume `submitOwnerResolution` / `submitWorkerRecoveryClaim` through the durable journal. Do not auto-resend. Honour
the §3.10 classification exactly. Only class-C rollback sites (§8.5.3) close an attempt.

### 5.5 Dexie journal integration (Phase 2)

Dexie v16 tables in `database.ts`. Atomic device-sequence coordination across the outbox and both journals
(§11.2.1). If the allocator needs `outbox-repository.ts`, record that class C window first (§4).

### 5.6 F-10 subject-aware projections (Phase 3)

Build on §3.4–§3.6 as-is. **Never revert to `operationId`-only observation keys, sequence comparison across
subjects, or a global sequence.** Capture the projection oracle (`packages/sync/src/__fixtures__/projection-oracle-v1.ts`)
from the hashes in §4 before the first Phase 3 edit, and record `projectionOracle.sha256` in the G3 manifest.

### 5.7 DRIFT-T1 and DRIFT-T2

Both remain **pending**. The static `refund-contract-drift.test.mjs` does not replace them. DRIFT-T1:
`apps/web/src/data/remote/owner-dashboard-refund-contract.integration.test.ts`, added to the `run-gated-vitest.mjs`
allowlist and the integration manifest (class C window). DRIFT-T2: a read-only `pg_get_functiondef` literal scan on
the **disposable** stack only.

### 5.8 Root test-gate wiring

Append `node --test scripts/refund-contract-drift.test.mjs` to the root `scripts.test` chain. The Phase 0A/0B Vitest
files are already collected by `vitest.config.ts` (`apps/web/**` and `packages/sync-contracts/**` projects), so they
need no wiring.

### 5.9 Task-reader integration

No client reader or strict schema exists for `refund_execution_tasks(p_shop_id)` (13.2B, `…070000…:2346`). It is
present only in `database.types.ts`. `RefundDetailPanel` currently renders from the Attention item alone. Phase 6
adds the strict reader. On failure it shows "Refund steps are unavailable." and keeps the Attention data (design §7.6).

### 5.10 Relevant final-source regression gates

For any edit to a class B/C file:

1. Re-hash the file against §4 before the edit session (G4).
2. Run the five B-2 Vitest files (78 tests at acceptance) and the Phase 0 tests (21 Vitest + 2 Node drift).
3. Run `pnpm typecheck`.
4. Re-verify `final-sql-source-hashes-2026-10-23.json`: migrations and SQL tests must remain 112/64 identical.
5. At the Phase 3 exit, run `operation-resolution-api` (disposable, guarded) for OBS-API-T2.

The SQL matrix (64/3,400) is rerun only if a class A database file changes, and that is not permitted.

---

## 6. Deferred test and documentation items (non-blocking; not implemented)

### 6.1 Follow-ups

| ID   | Item                                                      | Observed fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FU-1 | **Resolution API provenance gap (F-15)**                  | `operation-resolution.ts:134,147` labels every supabase error object `provenance: 'database'` and falls back to `request_failed`. Gateway, `PGRST…` and fetch failures are not distinguished from trusted SQLSTATEs (design §8.5.2). `submitWorkerRecoveryClaim` has no abort/timeout (F-12). Owner: 13.4 Phases 5/7                                                                                                                                                                                                                                                                          |
| FU-2 | **Eligible `rejected` state coverage**                    | The F-2 API cases cover `needs_attention` (positive) and `accepted` (negative) only. No API case covers an eligible `rejected` operation (positive), or `rejected` + `NO_EXTERNAL_EFFECT` (negative, design F2-T2)                                                                                                                                                                                                                                                                                                                                                                            |
| FU-3 | **Non-source Worker denial test**                         | No API case shows a Worker who is not the operation's actor receiving `not_authorized` with no row for `operation_resolution_support` (design F2-T3)                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| FU-4 | **Worker-token two-subject reader**                       | The OBS-API-T1 dual-subject read (`operation-resolution-api.test.mjs:312-324`) uses the **Owner** token. The Worker-scoped path returning both an operation and a claim subject on the holding device is not exercised at API level                                                                                                                                                                                                                                                                                                                                                           |
| FU-5 | **Legacy single-subject local data migration assumption** | `resolution-observation.ts:42-63` re-keys a legacy `resolutionObservation` only when the row has no keyed data **and** the first incoming observation is an operation subject with an equal `recordId`. Otherwise the legacy value is dropped on the next stored write. This assumes pre-F-10 legacy values originated from the operation subject. A legacy value that came from a claim record is discarded, not migrated. Legacy `resolutionObservationFault` values persist until a stored write and may be false (design R-5). Accepted as conservative; record the assumption for OBS-T6 |

### 6.2 Documentation corrections (errata)

These correct earlier claims. The original records are hash-pinned evidence (for example the L-04 disposition in
`final-working-tree-source-sha256-2026-10-22.txt`), so they are left unchanged. This section supersedes them.

| Claim                                                                                                                       | Where                                                                                                                     | Correction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F2-T3 binding verification**: "The claim test … verifies the saved evidence binding uses the claim submit operation UUID" | Closure report §3                                                                                                         | **Inaccurate.** `operation-resolution-api.test.mjs:336-339` asserts only HTTP 200 for a claim-evidence intent. No assertion reads the saved binding. The binding identity (§3.3) is implemented in 13.3n:41-47 but is **not test-evidenced**. Also, the executed IDs F2-T3/T4/T5 do not match the 13.4 design definitions. Executed: claim evidence succeeds / unrelated accepted op rejected for claim evidence / legacy `correction_support` rejected. Design: cross-actor Worker denied / cross-shop denied / no fabricated proof after COMMITTED evidence. The design's F2-T3…T5 are not evidenced. That is non-blocking for 13.4 mandatory scope, but the evidence-slice entry criterion §10.4(1) is **not yet met** |
| **OBS-API-T2 device revocation**                                                                                            | Test label/variable `revokedObservations`; any reading of OBS-API-T2 as revocation coverage                               | **Inaccurate.** The 403 case (`:332-335`) uses a random, never-registered device id. No device or membership is revoked. Evidenced: same Worker / second registered device → `[]`; unregistered device → 403. **Not evidenced:** revoked device, another Worker, another shop (design §9.4 OBS-API-T2). Revocation of the **Owner membership** is evidenced separately for `resolution_verify` (`:394-406`)                                                                                                                                                                                                                                                                                                               |
| **L-04 correction provenance**: "enforced by the 13.3k migration plus the state-machine/API regressions"                    | L-04 disposition                                                                                                          | **Incomplete.** 13.3k (`20261102200000`) added residue precedence for claim matches. 13.3n (`20261102230000`, lines 70–135) corrected the code precedence for `unknown`/`integrity` rows, appended the distinct `canonical_residue_present` integrity row, relaxed `resolution_dispositions_check7` so `exposure_unknown` keeps `proof_operation_id`, and re-pinned the boundary manifest. The fixture code in SQL 452 was corrected from `L04-UNKNOWN` to `L04U-UNKNOWN`. Regression evidence is **SQL 452 only** (7 L-04 assertions in the 64/3,400 run). No Node API suite asserts L-04                                                                                                                                |
| **Final migration count**                                                                                                   | Evidence README (111-migration chain/replay/ledger), 13.4 design §3.1 ("111 migrations"), replay/RC-4 notes (106/107/108) | **Final repository count is 112.** The 48-suite aggregate, migration-stop restoration and the working-database parity check all describe the **111**-migration state of 2026-10-22 and were **not rerun at 112**. 13.3n was validated by the guarded disposable replay, the 64/3,400 SQL matrix and the 261-assertion API suite. Lower counts are historical                                                                                                                                                                                                                                                                                                                                                              |

---

## 7. Activation-only prerequisites (separate gates; none authorised)

| Gate                              | State at handover                                                                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Working `service_role` timeout    | Working RCSS database reports no `service_role` `statement_timeout`. The disposable replay has `8s`. Required before activation                                                                         |
| Synthetic test fixture cleanup    | Synthetic API-test fixtures (for example the deliberately revoked Owner membership) remain for auditability. Cleanup is an activation-time action                                                       |
| Working database migration parity | Last read-only check (2026-10-22): working = **111** ledger rows, max `20261102220000` (13.3m). Repository = **112**. **13.3n is not applied to the working database.** Not re-checked in this handover |
| F-NET                             | Production-activation security gate, design §21.1–§21.3 (FN-E1…E7, FN-N1…N3)                                                                                                                            |
| F-V                               | Visibility disposition for rejected credit-only/service-only sales, design §21                                                                                                                          |
| P-1                               | Hosted privilege-model parity, design §21                                                                                                                                                               |
| Hosted activation                 | Not authorised. No hosted RCSS or AVYL action                                                                                                                                                           |

Implementation acceptance ≠ activation readiness. Sprint 13.4 integration does not depend on any of these gates,
and it does not satisfy any of them.

---

## 8. Sprint 13.4 starting conditions

1. **G1** — 13.4 integration expressly authorised (this handover's verdict).
2. **G2** — satisfied by §1.
3. **G3** — before the first edit to any class B/C file, 13.4 issues
   `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json` (design §17.1 schema). It uses §1 as
   `sprint13_3Acceptance`, §3 as the contract source and §4 hashes as `files[]`. `projectionOracle` is captured
   before Phase 3. This handover does not create that manifest or the oracle, because both are 13.4 artifacts.
4. **G4** — re-hash before each edit session. A mismatch stops the phase.
5. Phase 0B components stay unmounted until the Phase 0 window opens under G3/G4.
6. No backend, migration or SQL-test change. Any 13.3 defect found later is a serialised change by the current
   file owner, re-pinned in the manifest. It is not a silent fix.
7. Repository policy is unchanged: no stage, commit, push, deploy or activation without express authorisation.

---

## 9. Final Git and staging confirmation

- Before this document: 66 modified + 116 untracked; staged list empty.
- This handover added exactly one untracked file:
  `docs/decisions/SPRINT_13_3_FINAL_ACCEPTED_CONTRACT_AND_SPRINT_13_4_HANDOVER.md`. After it: 66 modified +
  117 untracked; staged list empty.
- No product code, migration, test, fixture, evidence record or design document was modified.
- No test suite, database reset, migration, Supabase command or hosted call was executed.
- Observation: the root contains empty directories `130/`, `421/`, `430/` and `440-443/` (dated 2026-10-20/21).
  Git does not track them. They predate this handover and were left untouched.

---

**HANDOVER READY — SPRINT 13.4 INTEGRATION AUTHORISED**

No two parties claim concurrent ownership of any file. Each shared file has exactly one designated 13.4 window
(class B), or an explicit narrow coordinated window recorded above (class C).
