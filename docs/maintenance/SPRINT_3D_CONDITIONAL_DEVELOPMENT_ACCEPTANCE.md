# LUNA Sprint 3D Conditional Development Acceptance

**Decision:** Approved for conditional development acceptance following independent review.
**Branch:** `feature/phase-2-s3d-expense-corrections`
**Accepted Sprint 3C parent:** `0cd0aa9973213c335f056d11246d13d730eec2a1`
**Date:** 2026-11-02

This record accepts the Sprint 3D implementation for continued development. **Conditional development acceptance is not production certification.** It does not authorize merge to `main`, a release PR, deployment, or costing activation. SEC-14 remains OPEN.

## Accepted correction boundary

- Sprint 3D provides Owner-authorized bookkeeping corrections for accepted Owner operating expenses with `payment_source = non_till`, including session-based and off-session expenses.
- The registered canonical operation requires current active same-shop Owner membership and preserves exact idempotent replay and changed-payload conflict behavior.
- Original expense rows remain immutable. Corrections are append-only ledger facts referencing their original; at most one accepted correction may exist per original expense.
- Full reversal, duplicate reversal, category correction, and amount correction are supported. Actual refunds, till-cash corrections, purchase payments, credit write-offs, offline correction requests, and bank settlement workflows remain out of scope.
- A correction creates no cash, stock, credit, or purchase-payment movement. Suite 492 verified post-close correction of a session-associated non-till expense without changing the original expense, cash movements, counted cash, close result, or cash watermark.
- Original-period facts remain reproducible. Signed deltas are attributed to the correction accounting period; readers disclose original gross facts, correction details, and effective amounts separately.

## Verification evidence

- Suite 492 passed **67/67**, including the genuine 1000-to-400-cent amount decrease, -600-cent delta, exact-cent/bigint cases, replay/conflict, immutability, authorization, period attribution, closed-session conservation, and deferred canonical conservation checks.
- Focused application tests passed **37/37**. Workspace typecheck, changed TypeScript lint, database types guard, and `git diff --check` passed.
- The two-request correction race produced exactly one accepted correction and one `expense_already_corrected` rejection. Replaying the winner returned its accepted result; storage contained one correction fact and zero cash and stock movements. External evidence log SHA256: `39fa6e63f7732164225f797e63fad5905d4d7132902a71db45b692aafcd298cc`.
- C1–C7 fingerprint: `69|3647ee21f4c382db710495a61626c92ef21231d99e11d2b0884bbd0c07e22557`.
- Operation-policy fingerprint: `38347aea12bfb97130efd9304bec5418f2c7f25c27cf34831c1d443fbbe77470`.
- Versioned financial readers preserve the accepted V1/V2 contracts; V3 exposes linked corrections and V4 reports signed period adjustments without implying money received.
- Durable test logs, migration output, source hashes, fingerprints, and `SHA256SUMS` are retained outside Git under `~/Documents/avyl-verification-evidence/sprint-3d-corrections-20261102/review/cert175c/`. Database dumps, credentials, and restricted evidence are excluded from the repository.

## Separate CK19 restore-stability defect

Seven CK19 assertions failed in Suites 421, 480, and 490 only after the accepted Sprint 3C state was logically dumped and restored into the Sprint 3D disposable test target. Dump/restore normalization changed the exact constraint-definition text used by the capability checker. The accepted Sprint 3C environment passed CK19; this is not a Sprint 3D regression. The raw restored-copy TAP logs remain unchanged. Track the problem as a separate pre-merge/release defect in [CK19 Restore-Stability Defect](CK19_RESTORE_STABILITY_DEFECT.md); do not fix it within Sprint 3D closeout.

Suite 130 passed 30/30 and Suite 491 passed 61/61. Suites 421, 480, and 490 record the seven restore-specific CK19 failures above. **Suite 170 remains blocked** and was not rerun. Full regression was not completed, and **canonical replay is not certified**. These are separate pre-merge/release gates; they do not change the accepted Sprint 3C CK19 result or indicate a Sprint 3D CK19 weakness.

**SEC-14 remains OPEN.** This conditional development acceptance is not production certification.
