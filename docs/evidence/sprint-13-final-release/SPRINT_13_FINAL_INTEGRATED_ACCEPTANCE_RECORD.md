# SPRINT 13 — FINAL INTEGRATED SYSTEM ACCEPTANCE RECORD

**Decision: PASS — ACCEPT SPRINT 13 INTEGRATED SYSTEM** (independent read-only integration review, 2026-10-23; formally accepted by the Senior Engineer).

This record summarises the review that was delivered. It does not claim any hosted, production or deployed state: everything was verified only on the local disposable stack `rcss-sprint133-replay-20261021` (PostgreSQL 17.11, system identifier `7699717563723075621`).

## Scope
13.0A ledger sequencing/count watermark; 13.0B amendment foundation; 13.0C correction command; 13.1 evidence; 13.2A credit helper; 13.2B refund lifecycle; 13.3 operation resolution; 13.4 Worker/Owner resolution UI and offline journals; 13.5 Attention, Activity, Reporting, cross-system hardening and the M-15 correction.

## Verification performed by the integrated review
- Repository baseline: branch `main`, HEAD `0cc474bd`, 653 expanded / 286 collapsed status entries, 0 staged.
- Live canonical data (read-only): 392 completed refunds, principal = payouts + credit reductions for every one; no duplicate completions; no credit obligation over-settled; no duplicate inventory ledger sequences or duplicate movements per sale/amendment line.
- Guarded suites (all exit 0): refund-lifecycle-api (783 assertions), sprint-13-5-sales-report-api, operation-resolution-api (261), offline-ingestion-api, sale-correction-api, refund-security-matrix, evidence-storage-api, repayment-api, inventory-api (on rerun; see below).
- Vitest subset: 18 files passed, 1 skipped; 363 tests passed, **8 skipped**.

## Disclosures (preserved verbatim in substance)
1. **8 skipped Vitest tests** in the combined verification (`resolution-client-stack.integration.test.ts` is the skipped file; reason not investigated).
2. **Intermittent inventory planner assertion**: first `inventory-api` run failed `natural candidate plan: count-line read under a Sort is not shop-scoped by an index condition`; two reruns passed unchanged. Also noted in the 13.5 report. Treated as planner-statistics sensitivity, a Sprint 14 hardening item.
3. **Migration lineage**: 0336 (`20261103360000`) has changed content since an earlier recorded hash (`c7260f5b…` → `4bb2940e…`; an idempotence guard only). 0337 matches recorded applied text. 0338 recorded applied text differs from current source, but current source applied inside a rolled-back transaction produced reader definitions identical to the live ones.
4. **Fresh 150-migration from-zero replay is NOT yet demonstrated.** Required before any hosted promotion.
5. **Previously committed migration modified**: `20261005010000_identity_foundation.sql` (default privileges now also revoke function EXECUTE from `service_role`). If the original text was ever applied to a hosted database, the equivalent change must be applied explicitly; this was identified during release audit, not by the acceptance reviewer.
6. **INC-13.4-1 remains open and contained; cleanup not executed.**
7. **ED-16 historical source lineage limitations**: manifest hash `d0436aec94f1d32d4338e3261dec6978354fb67bfc353eabdc722c46df09772e` unchanged; 605/605 paths present; 7 paths differ, all itemized as additive in `sprint-13-5-implementation/ED16_CONTINUATION_COMPARISON.json`.
8. This work was uncommitted until this controlled Git release.

## Sprint 14 prerequisites
From-zero 150-migration replay; hosted migration promotion; real-device testing; production backup/environment; staff training; launch checks; planner-stability for the inventory assertion; refresh stale pinned disposable system ID in guard defaults; separately authorised INC-13.4-1 cleanup; reconcile the identity_foundation default-privilege change against any hosted database.
