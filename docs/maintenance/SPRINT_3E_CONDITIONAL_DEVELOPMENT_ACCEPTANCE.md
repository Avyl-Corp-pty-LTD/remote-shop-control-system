# Sprint 3E Conditional Development Acceptance

**Project:** LUNA — Phase 2 / Sprint 3E
**Branch:** `feature/phase-2-s3e-cash-custody`
**Parent commit:** `851287e4e25999445d96651d0e07183ebd8adc8d`
**Decision:** SPRINT 3E CONDITIONALLY ACCEPTED
**Security status:** SEC-14 OPEN

**Independent review verdict:** accepted for conditional development continuation, subject to the explicitly listed pre-merge and pre-pilot gates. This verdict does not certify production readiness.

> **CONDITIONAL DEVELOPMENT ACCEPTANCE IS NOT PRODUCTION CERTIFICATION.**

## Accepted scope

Sprint 3E implements owner-authorised physical cash custody for a bank-deposit workflow: Worker request; Owner approval or rejection of the exact request, amount and named eligible custodian; one till cash outflow at physical handover; custodian delivery claim; Owner evidence review; append-only lifecycle evidence; cash reporting; and retry-safe canonical operations. A request, approval, delivery claim, or Owner review does not itself move cash. Sprint scope excludes bank settlement confirmation and offline custody operations.

## Schema and source identity

- Migration 181: `20261106180000_phase_2_sprint_3e_cash_custody.sql` — SHA-256 `15d94fc304cbbf4033a611f0e413903e853b40d054352655dbd4623e2e58df41`.
- Migration 182: `20261106190000_phase_2_sprint_3e_reporting_corrections.sql` — SHA-256 `f9c7a8e7ab301b0de8f55df0d22f8c3876c6a80ba5d750828631f19130a93d54`.
- Migration 182 SQL application succeeded and installed definitions match its source. Its ledger record was manually inserted, with `statements` metadata null. Canonical CLI replay remains **UNVERIFIED**; this acceptance does not represent canonical ledger replay certification.
- The final migration sources retain guarded static capability fingerprints. Restricted verification records the C1–C7 manifest `4ae7b4247af774ecfd9d6b3700588fb12d1e79c1645b9ce261130abb9fd63b69` and operation-policy fingerprint `693ba5e907b1711907ae88264b0af086be0c676baa2bdd2d94017901da33d` as passing on the exercised disposable database.

## Independent review and conservation

Independent review verified the reporting migration predecessor hashes. Diagnostic history was corrected transparently: accidental diagnostic commit at 07:36:47Z; first restoration at 07:37:12Z; second accidental commit at 07:39:43Z; second restoration at 07:41:24Z. All five original function definitions were fully restored before migration 182. No raw logs were rewritten; the restricted report and its SHA256SUMS were updated to record this chronology and the ledger limitation.

The accepted PostgreSQL lifecycle evidence records REQUEST → APPROVAL → HANDOVER → DELIVERY_REPORTED → OWNER_REVIEWED. It observed one request, five immutable events, one custody deposit record and exactly one `-25000` cent cash movement, created only at handover. Request, approval, delivery report and Owner review each created zero cash movements. No unrelated expense, sales, inventory, credit or settlement facts were created in the fixture. Two independent connections raced approvals and handovers: one accepted winner per race, one negative movement total; exact replay returned the original accepted result and changed-payload reuse conflicted.

Owner approval requires active same-shop Owner authority and binds exact request, amount and eligible named custodian. Worker self-approval, wrong amount, cross-shop membership and tested legacy V1 bypass paths were denied. Canonical operation identity and actor provenance are part of the workflow.

## Session and reporting safeguards

The Sprint 3E policy allows handover in ACTIVE and in CLOSING before cash-count submission; it rejects post-count and CLOSED session mutations. Existing session guards and source checks are retained, but the full direct database/regime-mode boundary matrix is not complete. No historical cash count, closing evidence or movement watermark is intentionally rewritten. Offline custody remains rejected.

At handover, expected till cash falls by the exact movement amount. Cash V5 reports physical removal separately from delivery-reported and Owner-reviewed evidence; `settlementConfirmedCents` remains zero. Legacy deposit actuals are not inflated by custody handover. R-1 is resolved by excluding positively linked custody handovers from W1 while retaining the genuine-variance predicate. L-1 is resolved by requiring positive request/handover provenance before a deposit can count as outstanding custody. The live target had no legacy unlinked deposit sample, so W1 retention was established by installed predicate and SQL assertion rather than a live historical row.

## Test evidence and limitations

- Suite 70: 164/164 passed in the reported pristine pre-probe state.
- Suite 130: 31/31 passed.
- Suite 140: 185/185 passed.
- Suite 421: 75/75 passed.
- Suite 480: 154/154 passed in earlier conservation verification; the later bounded reporting correction pass did not rerun it due resource constraints. Suite 480 has a separately tracked OOM/resource concern.
- Suite 490 / CK19: 27/27 passed on the reported target.
- Suite 491: 61/61 passed.
- Suite 492: 1/68 failed against a drifted live function missing the accepted Sprint 3D AVAILABLE status override; 68/68 passed with the accepted definition installed transactionally and rolled back. It remains part of the full regression gate.
- Suite 493: 14/14 passed for reporting correction assertions.
- Focused application/contract tests: 46 passed, 1 skipped in the reporting correction run; an earlier custody-focused run reported 61/61 passing.
- Typecheck, targeted lint, database-types guard, static taxonomy guards, formatting and `git diff --check` passed in their recorded runs.
- Suite 170 was not run and remains a pre-merge performance blocker.
- HTTP/Auth integration remains blocked because there is no approved identity-verified disposable API endpoint.
- Migration 182 canonical CLI replay and non-null statement metadata remain unverified.
- CK19 restore stability and the migration-105 replay blocker remain open environment concerns.

The authoritative raw evidence is held outside Git in restricted maintenance directories; see the reporting correction and custody conservation reports. Test results are bounded to those recorded runs and their stated database/fixture conditions.

## Open defects and gates

The following items are not resolved and must remain visible:

- **L-2 — insufficient evidence review removes outstanding-custody attention:** PRE-PILOT BLOCKER.
- **L-3 — revoked custodian can leave delivery reporting unresolved:** PRE-PILOT BLOCKER.
- **L-4 — Owner self-review is not independent verification.**
- **L-5 — legacy reader deposit semantics differ from cash V5.**
- Raw actor UUID remains exposed in the activity UI.
- Suite 493 behavioural coverage remains limited.
- Regime-mode closing test coverage is incomplete.
- Suite 480 OOM/resource issue; Suite 170 performance blocker.
- Full regression matrix remains required before merge.
- Canonical CLI replay and ledger metadata for migration 182 remain unverified.
- HTTP/Auth integration remains blocked pending an approved disposable endpoint.
- CK19 restore stability and migration-105 replay blocker remain open.
- SEC-14 remains OPEN.

This record accepts Sprint 3E for conditional development continuation only. It does not authorise production certification, merge, deployment, costing activation, or pilot while the pre-pilot blockers remain open.
