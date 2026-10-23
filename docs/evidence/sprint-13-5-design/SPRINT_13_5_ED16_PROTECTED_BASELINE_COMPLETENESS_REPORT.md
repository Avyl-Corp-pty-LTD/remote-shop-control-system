# Sprint 13.5 — ED-16 Protected Baseline Completeness Report

**Status:** DRAFT — for executive approval  
**Baseline time:** 2026-10-23 14:16:24 Africa/Johannesburg (SAST, UTC+02:00)  
**Branch / HEAD:** `main` / `0cc474bd5a717545cf06a97dae6e310bf0237bb8`

## 1. Initial Git status

The initial baseline inspection recorded:

- `git status --porcelain=v1 -uall`: 537 file-level entries.
- `git status --short`: 236 collapsed status entries.
- `git diff --cached --name-only`: empty; nothing was staged.
- Branch: `main`; HEAD: `0cc474b` (`feat: complete owner dashboard and controls`).
- The previous four commits were `11a674e`, `2423af1`, `5df9726`, and `b2f7951`, as recorded by `git log -5 --oneline`.

The expanded initial inventory is preserved in [ED16_WORKTREE_INVENTORY.txt](ED16_WORKTREE_INVENTORY.txt). The 537-versus-236 difference is the expected distinction between individual untracked/modified files and Git's collapsed directory display. The inventory is a status snapshot, not a source-content baseline.

## 2. Existing manifest coverage

The pre-existing ED-16 records were retained and checked against their source files:

| Existing record | Paths | Current hash mismatches |
|---|---:|---:|
| Migration SHA-256 manifest | 112 | 0 |
| SQL acceptance-test SHA-256 manifest | 64 | 0 |
| Sprint 13.4 frozen-contract manifest paths | 39 | 0 |
| Existing acceptance/execution evidence manifest | 278 | 0 |
| Selected Sprint 13.5 source manifest | 19 | 0 |
| Prior selected-source evidence manifest | 19 | 0 |

These historical records remain unchanged. No historic evidence was rewritten to make a current hash match.

## 3. Protected-path correction

The protected set now contains **605 unique file paths** in [ED16_PROTECTED_BASELINE_MANIFEST.json](ED16_PROTECTED_BASELINE_MANIFEST.json). Each entry records its exact repository-relative path, current SHA-256, source/contract category, acceptance provenance, baseline timestamp, branch, and HEAD.

The set includes:

- The six required authoritative files: Sprint 13.3 final accepted contract and Sprint 13.4 handover; Sprint 13.3 operation-resolution design; Sprint 13.4 Worker/Owner UI design; Sprint 13.4 three-contradiction acceptance amendment; the V1 product engineering specification; and the V1 technical architecture.
- The other Sprint 13.3/13.4 decision, contract, handover, and amendment records, including proposals whose status remains unapproved. Earlier Sprint 13.1, Sprint 13.2B, and refunds/corrections decision records are retained. A Sprint 12.1 decision present in the accepted source inventory is also retained.
- The four current Sprint 13.5 decision documents and the cross-system risk register and corrected design/approval report. These are labeled draft evidence and are not represented as executive-approved.
- All 112 database migrations, 64 SQL acceptance tests, all 39 frozen Sprint 13.4 contract-source paths, accepted Sprint 13.3 harnesses/replay/conservation fixtures, the 179-path accepted working-tree source inventory, and 278 existing acceptance or execution evidence files.

The four Sprint 13.3/13.4 proposal records remain proposals. The Sprint 13.4 closure evidence says final independent Sprint 13.4 acceptance was still pending; this baseline preserves that distinction. The independent Sprint 13.5 technical review is reported as accepting the seven corrections, but this report does not convert any Sprint 13.5 executive decision to APPROVED.

Generated build output, dependencies, and secrets were not swept into the set. The manifest and this completeness report are not self-hashed; the manifest file itself is intentionally excluded from its own entry list.

## 4. Hash verification

The 605 manifest entries were rehashed from the current working-tree contents. Result: **605 checked, 0 missing paths, 0 hash mismatches**. The six required authoritative files are present and hashed. The 39 current Sprint 13.4 edit-log hashes also match the recorded `currentSha256` values.

Existing migration, SQL-test, frozen-contract, evidence, and selected-source hash records all verify with zero current mismatches, as shown above. The final protected manifest SHA-256 is `d0436aec94f1d32d4338e3261dec6978354fb67bfc353eabdc722c46df09772e`.

Older Sprint 13.3 source manifests are historical comparisons, not replaced baselines:

- The 2026-10-22 179-path source inventory has 21 content hashes that differ from current contents. Nineteen current hashes are corroborated by the Sprint 13.4 full implementation edit log; the other two (`scripts/operation-resolution-api.test.mjs` and `supabase/tests/452_sprint_13_3_resolution_state_machine.test.sql`) match the later 2026-10-23 targeted-source hash record. All 179 paths are present in the new protected manifest.
- The 2026-10-23 targeted-source manifest has seven historic hashes that differ from current contents. Those seven current values are recorded in the Sprint 13.4 edit log, including its explicit reissue records where applicable.
- The 2026-10-22 final-tested-source manifest has nine historic hashes that differ from current contents. Two (`package.json` and `scripts/integration-suite-manifest.json`) have explicit Sprint 13.4 reissue records. The other seven are now protected at their observed current values, but the inspected edit-log/reissue records do not independently explain their transition from the older tested snapshot: `scripts/disposable-supabase-identity.mjs`, `scripts/local-supabase-env.mjs`, `scripts/integration-suites-guard.mjs`, `scripts/integration-suites-guard.test.mjs`, `scripts/run-integration-suite.mjs`, `scripts/run-integration-suites.mjs`, and `scripts/owner-dashboard-api.test.mjs`.

This last group is historical hash-lineage uncertainty, not missing current paths: each has a current SHA-256 in the new manifest. A hash snapshot alone does not prove when or why its content changed.

## 5. Accepted-contract coverage check

The 179 paths in the accepted Sprint 13.3 working-tree source inventory were compared by exact path against the protected manifest: **179 covered, 0 unmatched**. The frozen Sprint 13.4 contract inventory was checked separately: **39 covered, 0 unmatched**. The required authoritative design/contract documents, full migration and SQL-test sets, decision records, and identified accepted fixtures/harnesses are also present.

No additional critical accepted source path was found without a current content hash. The new ED-16 manifest records no unmatched critical path. This is a path-coverage result; it does not resolve the historical hash-lineage uncertainty above or certify the uncommitted state as safely versioned.

## 6. Limitations and remaining risk

- This is an **uncommitted working-tree content snapshot** at the stated timestamp and HEAD. A later content change requires a new reviewed baseline comparison.
- Hashes detect content changes when compared with this snapshot; they do not restore lost content.
- The 537-entry worktree inventory records Git status only. It does not replace accepted-contract or source-content hashes.
- Git remains at existing HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8` on `main`. No base commit is authorized by ED-16.
- Accepted work remains uncommitted. If this working tree is lost, the baseline does not provide recovery; the current code is not safely versioned merely because its hashes are recorded.
- This manifest does not hash itself or this report. The report records the finalized manifest hash above.
- No tests were run for this documentation and hash-manifest correction.

## 7. Final Git and staging status

Final inspection recorded:

- `git status --porcelain=v1 -uall`: 539 file-level entries (the original 537 plus the new manifest and report files).
- `git status --short`: 236 collapsed entries.
- `git diff --cached --name-only`: empty; nothing is staged.
- Branch and HEAD remain `main` / `0cc474bd5a717545cf06a97dae6e310bf0237bb8`.
- No tests were run. No commit, push, reset, deployment, activation, or product implementation occurred.

**Verdict: ED-16 BASELINE READY FOR EXECUTIVE APPROVAL**
