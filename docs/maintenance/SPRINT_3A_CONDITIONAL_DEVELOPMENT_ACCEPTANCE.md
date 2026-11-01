# Sprint 3A Conditional Development Acceptance

**Decision:** Independent review approved conditional development acceptance.
**Implementation status:** Accepted as a development changeset; Sprint 3A is **not certified**.
**Base:** `5b036551326dd8da5e95e99ea236be57819a2730`
**Branch:** `feature/phase-2-s3a-financial-read-model`
**Date:** 2026-11-01

This record preserves the conditional acceptance and known evidence limits. It does not authorize merging, deployment, production costing activation, or Sprint 3B. **SEC-14 remains OPEN — DEFERRED, NOT WAIVED.**

## Verification evidence

The following are previously recorded results, not reruns performed for this Git acceptance:

- Targeted SQL suites 130 (28), 440 (46), 444 (20), 445 (34), 455 (50), 457 (16), 474 (93), 476 (232), 480 (105), and 490 (27) passed in the recorded isolated certification runs. Suite 445's initial registry failure was addressed by migration 167; a complete clean replay after that correction remains outstanding.
- Suite 480 recorded a canonical normal close with cash and stock satisfied, counted cash of 735 cents, and an Owner `AVAILABLE` last-verified-cash response. Missing-count and exception-close responses remained unavailable.
- Five actual SQL RPC response payloads covering populated/empty pages, cursors, unknown basis, available/unavailable cash, exception quality disclosure, and R2 passed strict Zod parsing in three focused validation tests.
- The recorded full Vitest run reported 2,800 passed, 13 skipped, and 0 failed; typecheck and lint passed. Five resource-timeout cases passed in isolated execution on both Sprint 3A and unchanged Sprint 2 worktrees.
- Node guards reported 42/45 passing on both Sprint 3A and unchanged Sprint 2. The same three failures are **BASELINE FAILURES**: aggregate coverage map, common explicit disposable identity, and frozen browser storage classification. They are not counted as passing.

Evidence logs are preserved outside the repository under `~/Documents/avyl-maintenance-2026-10-31/evidence-export/sprint-3a-final-certification-replay-2026-11-01/` and `.../sprint-3a-isolated-certification-2026-11-01/`. The latest loopback API attempt is recorded under `~/Documents/avyl-maintenance-2026-10-31/sprint3a-refund-api-2026-11-01/`.

## Known limitations and required gates

- **Fresh replay blocked at migration 105:** the isolated replay's 104-row ledger reached `20261102150000`; migration `20261102160000_sprint_13_3g_capabilities.sql` failed its C1–C7 capability postcondition (`resolution_boundary_intact() = FALSE`). The approved 163-migration Sprint 2 predecessor was therefore not reproduced in that attempt. Do not skip this migration or treat the replay as passing. S3A-1 must be resolved before merge or fresh replay certification.
- **Refund API regression not run:** live Auth/PostgREST refund lifecycle cases remain unverified. The exact approved allowlisted API harness profile and target have not passed the migration preconditions. No mock or source-only check substitutes for the required runtime proof.
- **Suite 445 history:** the initial full pgTAP replay recorded one Suite 445 assertion failure for the two missing refund-consumer registrations. Migration 167 was then added and targeted Suite 445 passed 34 assertions; a full clean replay through 167 has not been completed.
- **S3A-1 — migration portability:** open; correct before merge or fresh replay certification.
- **S3A-2 — open:** retain the independent review's severity and required gate. Its detailed finding text and severity were not included in the supplied acceptance decision or located in the durable review evidence available for this record.
- **S3A-3 — cash-quality ordering:** open; correct before relying on Cash v2 quality.
- **S3A-4 — open:** retain the independent review's severity and required gate. Detailed finding text and severity were not included in the supplied acceptance decision or located in the durable review evidence available for this record.
- **S3A-5 — open:** retain the independent review's severity and required gate. Detailed finding text and severity were not included in the supplied acceptance decision or located in the durable review evidence available for this record.
- **S3A-6 — open:** retain the independent review's severity and required gate. Detailed finding text and severity were not included in the supplied acceptance decision or located in the durable review evidence available for this record.
- **S3A-7 — open:** retain the independent review's severity and required gate. Detailed finding text and severity were not included in the supplied acceptance decision or located in the durable review evidence available for this record.
- **S3A-8 — open:** retain the independent review's severity and required gate. Detailed finding text and severity were not included in the supplied acceptance decision or located in the durable review evidence available for this record.

The independent review register remains authoritative for S3A-2 and S3A-4 through S3A-8. Their exact text, severity, and gate should be carried into this repository from that register before merge; this acceptance record does not infer or downgrade them.

## Approval boundary

This is conditional development acceptance only. It is **not** full Sprint 3A certification and provides no merge, release, deployment, hosted-database, or costing-activation approval. Keep the changeset on the feature branch pending the remaining gates and a separate release decision.
