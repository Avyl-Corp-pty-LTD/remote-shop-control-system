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

## Post-release addendum — CI failure and repair (2026-10-24)

- The release commit `3de4148d63daa83884b7fcd6c3a3b3eaaf3e8d88` **did not pass CI**. GitHub Actions run `40029323078` failed at `pnpm lint` (9 errors in Sprint 13 script/test files). Every later stage (format, test, build, Supabase reset/replay, integration suites, Playwright) was skipped, so none of them had been exercised for that commit. The previous commit `0cc474b` had also failed CI (Playwright step, Docker Hub rate limit); the commit before it, `11a674e`, was green.
- Repair (no accounting, writer, authority, migration or assertion changes):
  - Lint: removed unused bindings/imports, replaced two dead pre-increments with `+ 1`, added `{ cause }` to a rethrown error, and replaced one empty `catch {}` with a commented block. Files: `capture-sprint-13-5-verification.mjs`, `credit-read-concurrency.test.mjs`, `local-recovery-claim-api.test.mjs`, `operation-resolution-api.test.mjs`, `reset-disposable-supabase.mjs`, `sprint-13-5-ed15-benchmark.mjs`, `with-disposable-supabase.mjs`.
  - Format: Prettier was applied to the reviewed source/test/decision files that failed (70 files). No SQL migration was reformatted. `docs/evidence/`, the two machine-parsed taxonomy tables and the two hash-pinned conservation fixtures were added to `.prettierignore` instead of being rewritten. Reformatting changes the byte hashes of ED-16-protected source files; the ED-16 manifest was not edited, and its recorded hashes now differ for the additionally formatted files.
  - Stale tests exposed by the stages CI had never reached: `OwnerShell.test.tsx` now expects the accepted `reports-sales-v1` Realtime invalidation (9 calls); three Sprint 13.5 test scripts were registered with the integration-suite guard (two taxonomy drift tests as unit node tests, `sprint-13-5-sales-report-api` as a guarded suite).
  - CI environment: the guard is pinned to one disposable profile, which a fresh runner does not have. `scripts/ci-disposable-supabase.mjs` (GitHub-Actions-only) provisions that exact profile on the ephemeral runner and adopts the live identifier of the pinned container; the unchanged guard still verifies labels, workdir, ports, project and live identity. `pnpm test` no longer includes the one database-backed conservation test; it runs as `pnpm test:conservation` after the Supabase reset.
- Remaining limitations: the 150-migration from-zero replay is proven only once the CI `supabase:reset` stage passes for the repair commit; the other Sprint 13 disclosures above are unchanged.

### Second addendum — from-zero replay defect found and corrected (2026-10-24)

CI run for `3d7d22d`/`b4a7bcb` first reached the Supabase start stage and exposed what the reviews had flagged as unproven: the 150-migration chain did **not** replay from zero. Migration `20261103200000` raised `sprint13_5_credit_report_ledger_helper_anchor_missing` because earlier corrections in the committed chain had since changed the reader it patches. (The same run also hit a transient Docker Hub `toomanyrequests` rate limit while pulling images, as did `0cc474b`.)

Reproduced and fixed on a separate throwaway local Supabase stack (project `rcss-ci-scratch-replay`, ports 555xx; the pinned disposable and working RCSS stacks were not touched; the scratch stack was removed afterwards):

- `20261103200000` now also accepts a reader that already calls `private.checked_credit_obligation_ledger` (guard only; the incrementally applied disposable is unaffected). This edits a Sprint 13.5 migration that had only ever been applied to the disposable stack; no hosted database exists. Its content hash therefore differs from the one the disposable applied.
- New forward-only migration `20261103390000_sprint_13_5_credit_report_ledger_validity_reconciliation.sql`: a from-zero replay produced a credit report reader **without** the final invalid-ledger R4 check that the accepted, tested reader has. The migration installs it before the normal return only when absent (verified as a no-op on the incrementally built disposable via a rolled-back transaction).
- Result of a complete from-zero replay (151 migrations): function bodies (whitespace-normalised), columns, indexes, RLS policies, relation ACLs and function ACLs are identical to the accepted incremental disposable, except the test-only `submit_system_probe` fixture. The replay's report suites were not run against the scratch stack (the test guard is pinned to the disposable profile); CI's integration stages are the remaining proof.

### Third addendum — SQL matrix never run after 13.5 (2026-10-24)

CI run `40034430851` (commit `ec85f57`) passed lint, format, typecheck, unit tests, build, the pinned-profile provisioning, the 151-migration from-zero replay and the conservation test, then failed the pgTAP matrix (`supabase:test`). Findings, reproduced on a throwaway local stack with a from-zero replay:

- The platform role timeouts and `pg_net` shape live in `supabase/local/sprint-13-3-platform-baseline.sql` (deliberately outside migrations; hosted platforms must provision them). A fresh CI stack never applied them, which failed ~20 Sprint 11.5/13.x capability-preflight tests. `scripts/ci-disposable-supabase.mjs platform-baseline` now applies the reviewed file to the verified pinned stack after each reset.
- Four tests held pre-13.5 expectations because the full SQL matrix had not been re-run after Sprint 13.5 added its readers: `130` (SECURITY DEFINER manifest now lists the 12 accepted 13.5 reader signatures), `360` (review-history table is also named by `owner_activity_feed_v2`), `440` and `444` (consumer registry 50 → 56: the six accepted 13.5 reporting/Activity/Attention consumers). No assertion was removed or loosened; each expectation was updated to the exact accepted set.
- Result on the from-zero stack with the baseline: 64 pgTAP files, 3,400 tests, all passing after these updates (the last local run showed only test 25 of file 130 failing, which was then fixed and file 130 re-run alone: 27/27). The full 64-file run was not repeated after that final edit; CI is the confirming run.

### Fourth addendum — integration stage and CI wiring fixes (2026-10-24)

- The integration aggregate was not run through the guarded disposable wrapper (`Disposable RCSS environment is not explicit`); it now runs via `scripts/with-disposable-supabase.mjs`.
- `evidence-storage-api` inspected the Storage container of the project named in the repo `supabase/config.toml` (the working stack locally; a non-existent one in CI). It now uses the verified disposable `PROJECT_ID`. No assertion was changed.
- `migration-stop-paths` (last suite) rebuilds the database, changing its live system identifier; the unchanged guard then correctly refused the post-aggregate reset. The workflow now re-adopts the live identity of the pinned container (verified by the guard) before that reset. Run `40042160922` confirmed the full integration aggregate otherwise passed.

- Run `40049866332` then failed at `supabase:types:check`: `supabase gen types --local` read the repo-config project, which does not exist on the runner. The check now runs through the disposable wrapper and `scripts/database-types.mjs` selects the verified `RCSS_TEST_WORKDIR` stack. The fixture-contamination guard is unchanged.
- The types check then reported real drift: the committed `database.types.ts` had hand-added `| null` on eleven Sprint 13.5 RPC arguments and a different function ordering. It was regenerated with the pinned CLI (2.113.0) from a migration-only reset of the pinned disposable stack (not the working stack). The only type consequence was the `owner_activity_feed_v2` call site, which keeps sending `null` on the wire via a documented cast (`exactOptionalPropertyTypes` forbids `undefined`); no payload or behaviour change. Typecheck, lint, format and Vitest (2,580 passed, 12 skipped) pass locally.
- Re-run of `58ad863` (after a Docker Hub pull-limit failure at stack start) passed through the types check and failed at Playwright: `playwright.config.ts` resolves its Supabase target through the guard, which requires the explicit disposable environment. Playwright now runs through `scripts/with-disposable-supabase.mjs`; the guard is unchanged.

### Fifth addendum — Playwright stage, first full execution (2026-10-24)

Run `40068812978` (`7c29600`) was the first CI run to execute Playwright (165 passed, 130 skipped, 11 failed); all 51 dedicated integration suites passed in that same run. The 11 failures were reproduced locally against the pinned disposable and classified:

- **Real defect (source): `owner_sale_detail_v2` omitted `asOf`.** The live reader (migration `20261103380000`) never returned the `asOf` instant that `owner_sale_detail_v1` returns and that the shared client contract requires, so on a live database the Owner Sale details page rejected every response as unavailable. Mocked tests hid it because their fixtures carry `asOf`. Fixed forward-only with `20261103400000_sprint_13_5_sale_detail_v2_as_of.sql`: an idempotent reader patch adding `'asOf',statement_timestamp()` exactly as V1 does. Read-only reader; no writer, grant, formula or other field change (function ACL verified unchanged). Applied to no hosted database (none exists). `sprint-13-5-live-owner` now passes; `refund-lifecycle-api` (783 assertions), `sprint-13-5-sales-report-api`, pgTAP file 130 and the generated-types check still pass.
- **CI environment: platform baseline lost.** The second `supabase:reset` (before the types check and Playwright) discarded the platform role timeouts, which broke the four `sprint-11-5-real-worker-close` tests (`sprint13_3_finite_timeout_contract_incomplete`). The workflow now re-applies the reviewed baseline after that reset.
- **Stale test expectations (Sprint 13.5 accepted copy/contract), assertions otherwise unchanged:** `owner-dashboard.spec.ts` now expects the accepted Sales note ("Open Reports for canonical corrections and completed-refund adjustments.") and the full Attention summary line (`… · 0 critical · 1 action required · N warnings · 0 informational`, which asserts more counts than before). `owner-refund-visibility.spec.ts` mocked the retired `owner_activity_page` RPC; it now mocks `owner_activity_feed_v2` with schema-valid events and asserts the V2 Activity summaries ("refund state changed", "refund attempt uncertain").
- **Disclosed product observation (not changed):** the V2 Activity feed renders summary codes, not the Owner-facing refund wording (`Refund approved (not yet carried out)`, `Refund step reported: unsure`) that `formatRefundActivity` still provides and unit-tests. The refund wording is therefore no longer shown on the Activity page; restoring it is a product decision for Sprint 14.
- The pinned disposable's own copy of the migrations had lagged the committed 13.5 corrections (lineage disclosure 3); it was re-synchronised with the repository migrations (152) for these checks.

### Sixth addendum — last Playwright flake (2026-10-24)

Run `40076498694` (`b11cce7`) passed every stage up to Playwright, where 175 tests passed and one failed: `sprint-11-5-real-worker-close.spec.ts` "real Owner sees and closes the exact changing exception set…" waited the 5s default for `Missing: cash count`. This Sprint 11.5 test is unrelated to the Sprint 13 changes. Locally it failed 2 of ~35 single-worker runs and passed otherwise; the failure-time page already showed the expected text, i.e. a timing race on the Owner home refetch, not a wrong state. The single visibility wait now allows 20s; the assertion itself is unchanged.
