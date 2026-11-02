# SPRINT 3C FINAL BASELINE EQUIVALENCE REPORT

**Disposition:** Recommend conditional development acceptance; retain SEC-14 as OPEN. This report captures the pre-commit regression results; merge, deployment, costing activation, and Sprint 3D work were not performed.

## Repository and sensitive dump protection

- Worktree: `~/Documents/rcss-sprint-3c-off-session-expenses`, branch `feature/phase-2-s3c-off-session-expenses`, base `0abb461e6f0848b18fe9622b4508e0a2814f3e86`.
- The evidence dump was moved outside all Git worktrees to `/Users/siyazingcaqithi/Library/Application Support/AVYL/Restricted Maintenance/Sprint 3C/sprint2-certified-163-migration-schema.dump`. Its containing directory is mode `0700`, file mode `0600`. SHA-256 preserved: `67f14d9675b8f079ce3c47e4a2e26b6627fc4a5160e2942c386f91d08ad87db2`.
- Its provenance and new location are recorded in `../sprint-3c-corrections-2026-11-02/restricted-dump-reference.txt`. Git local excludes cover dump extensions; `git check-ignore` confirmed protection. Index is empty. No database dump is staged.
- The current worktree contains the intended uncommitted Sprint 3C files and durable evidence only. Main and Sprint 3B worktrees were not modified.

## Trusted baseline inputs and A/B databases

The accepted source hashes were verified against the accepted evidence manifests; both checks exited 0:

- Schema dump: `0462a013c81d3a99aa385d645455ffac068ea806739986b033b73c3083194203`.
- Static-registry dump: `caf808b75d72642e51fb69f2a5c43816a0cbc43f78e60f25e6e9f523b6ddc700`.

Two isolated logical databases were restored from the accepted PG17.11 baseline and given matching deterministic fixtures:

- A `luna_s3a_c1c7_clean_s3c_base_20261102`: migration ledger 171, max `20261106080000`.
- B `luna_s3a_c1c7_clean_s3c_candidate_20261102`: migration ledger 175, max `20261106120000`.
- Both used PostgreSQL 17.11.0.003, database system identifier `7703535277774598203`, and identical baseline user/shop/session/expense fixtures. The earlier invalid “pre-3C” database was not used, and protected certification databases were not modified.
- The accepted migration source hashes and target migration hashes are recorded in `accepted-sprint3a-migration-source-hashes.txt`, `accepted-sprint3b-migration-source-hashes.txt`, and `final-migration-source-hashes.txt`.

**Reproducibility limitation:** migrations 165–171, and candidate migrations 172–175, were applied as SQL with ledger version/name records inserted with empty `statements` arrays. The migration effects and ledger boundaries were checked, and the exact source files are hash-recorded, but these databases do not prove a canonical Supabase CLI replay with populated statement arrays. This is disclosed rather than represented as fresh replay certification.

## Parser correction and security fingerprints

- `parse_operation_envelope` now requires the existing `shopSessionId` field. A missing value is rejected. Explicit null is accepted only for `owner.expense.record_off_session` v1; all other session-bound operation types remain session-bound. Supplied UUIDs retain strict version/variant validation. Suite 491 covers missing/null behavior and previously rejected UUID shapes, including `sale.create` V3.
- Static C1–C7 reconstruction independently returned 69 functions and manifest intact on both databases. A: `d73656bab2d49a406c1bc67a105a4759c70a056f49e7fb3875869220fec27198`; B: `cb497c5c203c60459c11b3b73f0fc9c21f4474101b9430571d7015c3d595622a`.
- Candidate operation-policy fingerprint: `4d1f7fabcbf63aeb86445e1fb38a4a2bd55962cf94cd0b80821150faaeb4540b`; baseline policy: `344ea612e48656e1028cdd74ebe390bc069526ea01e2c9a153456faeca452367`. Updated Suite 421 verifies the candidate fingerprint and policy postconditions.
- Candidate writer, V2 expense register and cash V3 readers were independently checked as postgres-owned SECURITY DEFINER functions with empty search path and authenticated-only execution (no anon or service_role execution). Writer membership shape and C1–C7 fingerprints are recorded in the final identity and fingerprint logs.
- A separate redundant direct call to the full capability assertion was interrupted by the disposable container’s checkpointer receiving SIGKILL. PostgreSQL recovered automatically; container reports healthy with restart count 0. The fingerprint output preceded the interruption. This direct supplementary call is BLOCKED; applicable SQL capability suites (130, 260, 290, 300, 340, 350, 421, 490, 491) passed. See `db-B-security-fingerprint.log` and `db-B-final-identity-acl.log`.

## Migration and business-date proof

Migration files 172–175, in order:

| Migration | SHA-256 |
| --- | --- |
| `20261106090000_phase_2_sprint_3c_off_session_owner_expenses.sql` | `4cd2681153d131b85060579dfecf9b73f1bc3ec50c64990471c370272c41abf8` |
| `20261106100000_phase_2_sprint_3c_off_session_expense_readers.sql` | `293238fe00289d91a221e41ede53ca4d77c4e1ed014ab929d049b65dccad1184` |
| `20261106110000_phase_2_sprint_3c_c1c7_manifest_repin.sql` | `b72f55b8b5f855cc6c82ef781576a0b041219a1148d7fbabe3cdf46d8ca21661` |
| `20261106120000_phase_2_sprint_3c_operation_policy_capability_repin.sql` | `21ea38a9a169725be241ec379d7e797b98295c5538aaf2696f7239895fa931a8` |

A real legacy session-bound expense was created through the accepted session expense writer in both isolated databases. Its session business date is `2026-11-01`, while its server-recorded date is `2026-11-02`. After candidate migration 172, B stored `2026-11-01` from the linked session, retained the session and provenance, and kept the same single financial fact. Amount remained 1,234 cents; no cash or stock movements were created. The server recording timestamp remained separate. See `business-date-backfill-proof.txt` and both `*-backfill-fixture.log` files. The candidate suite also covers server Johannesburg date assignment and date immutability.

## Comparative regression results

The strict TAP summary parser (`scripts/summarize-pgtap-suite.mjs`) was used, with independent log inspection for `not ok`, bailout, and SQL errors. Final selected results:

| Database | Scope | Result |
| --- | --- | --- |
| A, 171 migrations | Accepted Sprint 3B regression matrix plus 70, 140, 170, 260, 270, 310, 460, 472, 476, 480, 490 | 30 suites, 2,284/2,284 assertions, zero failures, exit 0 |
| B, 175 migrations | Same comparison matrix | 30 suites, 2,285/2,285 assertions, zero failures, exit 0 |
| B only | Sprint 3C Suite 491 | 61/61 assertions, zero failures, exit 0 |
| A and B | Suite 476 explicit deferred tail, including `SET CONSTRAINTS ALL IMMEDIATE` | 232/232 each; both before/after markers present; exit 0 |

Suite 472 completed 226/226 on both. Suite 476 completed 232/232 on both, including its deferred assertion tail and explicit constraint forcing. The matrix covers deferred conservation, financial provenance, closing, costing, cash/stock/credit invariants, and regressions listed in the accepted suite set. Suite 491 ran on B only as required. The 30-suite B comparison total excludes this target-only suite; its 61 assertions are reported separately. The four-project TypeScript check passed (scope 4 of 5 workspace projects), recorded in the correction evidence `typecheck.log`; UI interaction tests are outside this SQL A/B matrix and are not claimed here.

Initial diagnostic runs had harness/setup failures and were superseded by clean reruns with the same approved fixtures and corrected current manifests:

- A Suite 460 initially stopped at 7/37 because the isolated restore lacked the test Vault identity keys (`identity service unavailable`); after adding the test-only identity fixture, it passed 37/37.
- B Suite 130 initially used the old frozen inventory, which omitted exactly the three approved Sprint 3C functions (writer, cash V3, expense register V2), with no stale functions. Updated target inventory passed 30/30.
- B Suite 421 initially expected the Sprint 3B operation-policy hash; updated candidate expectation and postcondition passed 75/75.
- Earlier A 430/455 setup attempts lacked the approved evidence-bucket fixture; reruns after applying that fixture passed. These setup failures are retained in raw diagnostic logs and are not counted as product passes or final matrix failures.

No final comparison suite had an SQLSTATE or assertion failure. The full machine-readable final results are in `final-regression-summary.json`; raw logs preserve exit codes and TAP details.

## Remaining limitations and recommendation

- **PASS:** sensitive dump protected and excluded from staging; accepted source hashes verified; strict parser behavior and static repins verified; business-date backfill discriminates session date from recording date; final A/B matrix and target-only Suite 491 pass; Suite 476 deferred tail pass; concurrency evidence shows one accepted operation plus one exact replay and one expense with zero cash/stock/credit effects.
- **BLOCKED (supplementary only):** a redundant direct full capability assertion was interrupted by container checkpointer SIGKILL, followed by recovery. Its relevant checks are covered by passing capability and target SQL suites, but this direct call is not certified as passing.
- **LIMITATION:** migration ledger statement arrays were not produced by canonical CLI replay, so this evidence is targeted A/B regression equivalence from the accepted restored baseline, not fresh migration replay certification.

Given no final new regression, all target-only assertions passing, and the two evidence limitations disclosed, the approved disposition is **CONDITIONAL DEVELOPMENT ACCEPTANCE**. The canonical replay and supplementary assertion limitations remain merge and certification gates. SEC-14 remains OPEN.
