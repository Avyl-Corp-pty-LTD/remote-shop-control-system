# SPRINT 13.4 — EXECUTION EVIDENCE RECOVERY AND ACCEPTANCE CLOSURE REPORT

**Recorded:** 2026-10-23  
**Disposition:** ready for targeted independent evidence acceptance.  
**Scope:** recover archived execution evidence, rerun only missing evidence on the verified disposable target, and record source integrity. No implementation was reopened.

## 1. Baseline and Git state

- `HEAD`: `0cc474b feat: complete owner dashboard and controls`; previous commits include `11a674e`, `2423af1`, `5df9726`, and `b2f7951`.
- The worktree was already extensively modified and untracked before this evidence task. `git diff --cached --name-only` was empty at the start. No implementation source was changed for this task; new files are evidence documentation and archived run output.
- No file was staged, committed, pushed, deployed, or activated. Final status is recorded at the end of this report.
- The independent review report named in the assignment was not found in the repository or available task scratchpad. Its supplied verdict, **FAIL — ONE EVIDENCE BLOCKER**, was used as context. The review body and its hashes remain unavailable.
- The handover’s opening closure note explicitly labels its §2/§4 `BLOCKED` state as the earlier state. The current status is this report’s disposition; the handover’s historical text is not a current blocker list.

## 2. Frozen source and historical file integrity

| Source | SHA-256 | Verification |
|---|---|---|
| Frozen 13.4 design | `c5f719aa06c34db634fcdbc99c9e23ec1012e79e3a4212dddecc61a7998098bb` | Unchanged, matches pinned value |
| Three-contradiction amendment | `dcaac8c840434b66aeeeda9ddcdf8d9387960f646bbb3da78696c23640c5568f` | Current separate amendment |
| Frozen-contract manifest | `38e414903c1cec1293e904fe9185ee2f818586fd07a31f3d20365f59075b733c` | Unchanged, matches prior edit log |
| Projection oracle | `7fae64a4fbb1e384ddbac428af2cd9c809689298c7250d30359fc29ae7630bf3` | Matches manifest and edit log |
| Full implementation edit log | `9e9eefc116da877927aeff33a1b2b20c6a1f7cba12a0f938deff2dee4ad4a09c` | Read; preserved unchanged |

The read-only comparison against the 2026-10-22 final working-tree hash record found that the current hashes for `supabase/config.toml`, the fault setup SQL, identity foundation migration, and older modified SQL tests match that recorded source state. `20261005010000_identity_foundation.sql` also matches both the accepted 108-migration replay manifest and the 2026-10-23 final SQL source hash manifest.

The disposable replay’s `supabase/config.toml` is a separate project profile: project ID and ports differ from working RCSS, and analytics is disabled there. Its profile is not a canonical SQL source. The replay copy of `supabase/local/inventory-faults.setup.sql` lacks one line present in the recorded working-tree source hash: an `application_name` label for the local inventory lock holder. This is test instrumentation only; no migration or financial writer differs. The complete file hashes and comparison are in [`execution-recovery/source-integrity-review.md`](execution-recovery/source-integrity-review.md). Historical files were not altered to force equality.

## 3. Evidence recovered and execution evidence gaps

The raw full Vitest output was recovered and copied without changing its content. It reports **2,567 passed and 12 skipped**, from 102 passing files and 4 intentionally gated files. Its output records Vitest `4.0.15`, start time 11:58:50 SAST on 2026-10-23, and duration 52.53 seconds. The exact command, observed process exit code, and exact source snapshot were not retained; these remain **UNRECOVERABLE**. The current 13.4 client-stack test was modified after this output and was gated out of that offline run; it was rerun separately below.

The 12 skips are deliberate `RUN_LOCAL_SUPABASE_INTEGRATION=1` gates, not passes: eight client-stack tests; DRIFT-T1/T2; one expense-policy matrix test; and one sync-pull/rebase test. The source-derived test titles and limits of the old output are recorded in [`execution-recovery/EVIDENCE_INDEX.md`](execution-recovery/EVIDENCE_INDEX.md). No unexpected skip appears in the captured counts.

The Vitest discovery configuration was inspected: `vitest.config.ts` includes `apps/web/**/*.test.{ts,tsx}` and the shared package tests, and excludes browser E2E files. A source scan found only the four gated files above use direct Supabase/DB integration helpers; each selects `describe.skip` unless `RUN_LOCAL_SUPABASE_INTEGRATION=1`. This supports classifying the captured offline run as non-database-mutating. This source inspection does not replace execution evidence, and the original full-run command remains unavailable.

Historical browser output was recovered for a 9-test Worker/Owner/refund/two-tab run and a separate 6-test two-tab run. Their raw output does not include exact invocation, execution timestamp, source snapshot, or disposable target identity, so those facts are marked unavailable. The prior Owner regression output—59 passed, one failed, two skipped—was preserved as a historical incident failure, not represented as a pass. The separate historical broad `eslint .` failure (21 errors) was also preserved. Earlier browser diagnostics remain in `original/playwright-early-{1..5}-2026-10-23.txt`.

The independent reviewer’s complete report and archived traces for the earlier failed browser run were not found. The failure log itself and the unchanged incident evidence remain available. No trace was produced by the current passing reruns.

## 4. Disposable identity and migration baseline

The wrapper-pinned, read-only identity preflight positively verified:

- Supabase project `rcss-sprint133-replay-20261021` and workdir `/tmp/rcss-sprint133-replay-20261021-2`;
- API `http://127.0.0.1:54441` and DB `127.0.0.1:54442/postgres`;
- Docker project/workdir labels and published API/database ports;
- PostgreSQL 17.11 and live system identifier `7699717563723075621`.

A second guarded, read-only query returned 112 migration records, minimum version `20261005000000`, maximum `20261102230000`. This matches the accepted 112-migration Sprint 13.3 baseline. The identity JSON and migration query result are archived under `execution-recovery/`. Each mutating integration or browser run below revalidated the identity via the pinned wrapper. No bare default-project `supabase status` was used as a target discovery mechanism.

## 5. Suites rerun to close missing archived evidence

| Check | Result | Evidence |
|---|---|---|
| Resolution client-stack, including amended RES-T2, RES-T5, and RC-T1 | **8/8 passed**, exit 0. RC-T1 logs one canonical record committed during timeout; explicit same-envelope resend returned `ACCEPTED`, `replayed: true`, and final record count 1. RES-T2 reports count-backed goods, unresolved unknown/money, no sale stock/cash posting, and `closesSubject false`. RES-T5 rejects a Worker non-till expense with `not_authorized`; residue stays unresolved. | [`resolution-client-stack-rerun.log`](execution-recovery/resolution-client-stack-rerun.log) |
| Refund contract drift | **2/2 passed**, exit 0 (DRIFT-T1 and DRIFT-T2). | [`refund-contract-drift-rerun.log`](execution-recovery/refund-contract-drift-rerun.log) |
| Worker, Owner resolution, refund visibility, accessibility/responsive and all two-tab scenarios J-T44/46/49/52/56 | **12/12 passed**, exit 0. | [`playwright-required-suites-rerun.log`](execution-recovery/playwright-required-suites-rerun.log) |
| Corrected Owner real-Supabase smoke | **1/1 passed**, exit 0 on the verified disposable target. | [`playwright-owner-smoke-rerun.log`](execution-recovery/playwright-owner-smoke-rerun.log) |
| Focused closure and isolation guard | **203/203 passed**, exit 0 across six files; per-file counts are 57, 73, 4, 24, 8, and 37. | [`focused-closure-203-rerun.log`](execution-recovery/focused-closure-203-rerun.log) |
| Changed-file ESLint | No diagnostics, exit 0. | [`changed-file-eslint-rerun.log`](execution-recovery/changed-file-eslint-rerun.log) |
| Workspace typecheck | Four configured packages passed, exit 0. | [`typecheck-rerun.log`](execution-recovery/typecheck-rerun.log) |

The commands, timestamps, source hashes, result totals, target identity, exit status, and skip notes are itemized in [`execution-recovery/EVIDENCE_INDEX.md`](execution-recovery/EVIDENCE_INDEX.md). The refund and client-stack suites write test fixtures only to the approved disposable project. The corrected smoke creates its test user/shop/membership only on that disposable project.

No full Vitest rerun, 48-suite aggregate, full SQL matrix, database reset, or unrelated suite was run. Full Vitest’s recovered output is retained with its original command/exit metadata gaps disclosed.

## 6. Phase 0–9 coverage references

The frozen design’s phase table is in §17.1; the complete implementation file/window record is `full-implementation-edit-log.json`. These targeted evidence references are not a claim that each phase’s entire original suite was rerun:

| Phase | Design coverage area | Evidence in this archive |
|---|---|---|
| 0 | F-1 refund contract alignment, fail-visible parsing, drift | DRIFT-T1/T2 in refund run; recovered full Vitest output; implementation edit log |
| 1 | Outcome classifier, reference/copy presentation | Focused `outcome.test.ts` (57) |
| 2 | Durable journal and terminal evidence | Focused `resolution-journal.test.ts` (73); client-stack resend case |
| 3 | Observation faults, settlement, projection | Focused settlement (4), coordinator (24), sync projection (37); archived full Vitest output |
| 4 | Worker saved-item list/detail | Worker saved-item Playwright cases and client-stack |
| 5 | Worker claim submission/security | CLM-API-T1/T2/T3 and SEC-T2 in client-stack; RES-T5 corrected branch |
| 6 | Owner read panel, refund, Home/Activity | DRIFT-T1/T2; Owner resolution and refund visibility Playwright cases |
| 7 | Owner journal commands, RC-4 and replay | Client-stack RC-T1, RES-T2, J-T52; two-tab browser cases |
| 8 | Accessibility and responsive QA | A11Y-T1/T2 and RESP-T1 in the 12-test guarded Playwright run |
| 9 | Security and disposable end-to-end | SEC-T5, full two-tab scenarios, disposable smoke, 8-case target-guard regression |

## 7. Optional scope and incident status

O-9 (“Find by tablet reference,” the optional Attention secondary section) remains **excluded** under DQ-8, which is marked proposed/awaiting approval in the frozen design. It was not implemented or counted as delivered functionality.

INC-13.4-1 remains **contained; records preserved; cleanup not authorized or executed**. The corrected guard is in place and its eight regression tests passed within the focused 203-test run. No membership revocation, user disablement, deletion, working database write, or cleanup occurred. Cleanup remains a separate database-maintenance decision.

## 8. Outstanding acceptance gaps and activation-only prerequisites

No implementation acceptance blocker remains among RES-T2, RES-T5, or RC-T1 under the separate amendment. Clean verified-match remains inapplicable to the authorized Worker workflow and is not claimed as tested. O-9 remains optional and unapproved.

Historical evidence limitations disclosed for independent review:

- the recovered full Vitest output lacks its exact invocation, exit code, and source snapshot;
- the complete independent reviewer report was not available;
- historical browser logs lack target/source metadata and the earlier failure trace was not found. Current required browser runs and corrected smoke were rerun with the verified disposable identity and archived output.

Production activation remains a later gate. The design’s F-V, P-1, and F-NET prerequisites, final independent acceptance, and normal release authorization must be satisfied before activation. This report does not authorize activation.

## 9. Evidence archive

The full index is [`execution-recovery/EVIDENCE_INDEX.md`](execution-recovery/EVIDENCE_INDEX.md). Recovered raw logs are in `execution-recovery/original/`; current guarded reruns and read-only identity evidence are in `execution-recovery/`. The archive checksums are in [`execution-recovery/SHA256SUMS.txt`](execution-recovery/SHA256SUMS.txt). Original scratchpad copies were byte-compared to their archived counterparts. The incident proposal and prior amendment closure report remain unchanged.

## 10. Final Git and staging state

After the evidence archive and report were added, `HEAD` remains `0cc474b`. The working tree remains dirty and uncommitted as it was before this task, with new untracked evidence files. No paths are staged; `git diff --cached --name-only` is empty. No implementation source or frozen design was changed. No commit, push, deploy, activation, working database write, AVYL access, hosted database access, broad aggregate, SQL matrix, or reset occurred.

READY FOR TARGETED INDEPENDENT EVIDENCE ACCEPTANCE
