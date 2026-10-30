# LUNA Financial Baseline Stabilisation

Status: targeted verification corrections implemented; Sprint 2 development is conditionally ready. Costing release approval, activation, and deployment remain separate decisions.

## Repository and worktree

- Protected main baseline: `4386d8deaaac49f4a9f966201fab0ee2f1ea5f44`.
- Starting Sprint 1D development baseline: `907c95d728138583be9e30108672bfe934ebf7c3` on `feature/phase-2-s1-d-valuation`, also present on origin.
- Stabilisation worktree: `~/Documents/rcss-financial-baseline` on `feature/phase-2-financial-baseline-stabilisation`.
- The original main checkout's existing tracked changes and untracked Sprint 13.3 evidence remained untouched and unstaged.

## Verification dependency matrix

| Change or contract | Focused verification |
| --- | --- |
| Sprint 1B/1C table manifest coverage | SQL Suite 457 and Node catalog differential |
| Authorized activation RPC guard | SQL Suite 470; existing Suites 472/475 evidence reused |
| CK19 constraint behavior and preflight | SQL Suite 290 CK19 mutation assertion; source review of migration 11.5d |
| Disposable identity and migration workflow | live Docker labels/ports, PostgreSQL identity, schema ledger, CLI migration list/up |
| Other clean-baseline checks | Suites 420, 422, 445, and 455 attempted; blocked by missing Sprint 13.3 platform role state in the available scratch database |

## CK19

No CK19 source or behavior discrepancy reproduced. Migration `20261028034000` builds a temporary reference constraint on the running PostgreSQL version and compares its canonical `pg_get_expr` representation with the installed constraint. Suite 290 removes CK19 and confirms both activation paths refuse the missing constraint (assertion 24); that assertion passed. Suite 290's separate initial positive-control assertion failed because the scratch database lacks the Sprint 13.3 C1–C7 effective role graph. The test failure is environmental and did not justify changing CK19's exact contract.

## Suite 457

The frozen manifest had 112 relations while the catalog had 124. The 12 missing relations are committed Sprint 1B/1C costing tables: cost conversion losses, registered writers, rounding residuals, activation provenance, checkpoint attestations, declaration revisions, opening declarations, global approvals, per-shop authorizations and consumptions, and the two sale-cost snapshot tables. No stale relation was present. The manifest now classifies configuration and factual records explicitly, retains strict unknown-table rejection, and preserves all Storage and conservation checks.

Results: Suite 457 **16/16 passed**; Node differential **12/12 passed**; database coverage **124 tables and 4 sequences**.

## Suite 470

The old test asserted that no costing activation RPC existed, which contradicted Sprint 1C. It now requires the sole public activation wrapper, its fixed `search_path`, authenticated execution, and no anon or service-role execution. Writer independence, RLS, immutable facts, and the private helper privilege checks remain intact.

Result: Suite 470 **60/60 passed**. The broader activation, idempotency, reconciliation, and cost-privacy evidence from Suites 472/475 was reused from the Sprint 1D independent-review record.

## Other regression results

- Suite 290: **33/34 passed**. CK19 removal/refusal passed; the positive control failed before the mutations because the test database reports `sprint13_3_capabilities_incomplete` (`C1-C7 effective privilege graph`, `C1-C7 writer privilege graph`).
- Suite 420: **12 assertions observed passing**, then stopped at the same missing platform-capability guard; no final plan was produced.
- Suite 422: **10 assertions observed passing**, then stopped at the same guard; no final plan was produced.
- Suite 445: **32/33 passed**; assertion 21's inherited activation positive control failed on the same missing capability graph.
- Suite 455: **incomplete**. It was stopped after more than six minutes without a completed result while the disposable database was unhealthy and timing out. Of the partial TAP output, 19 assertions passed and 13 failed; the failures cite the same missing C1–C7 graph. No final TAP plan was produced.
- A multi-file Supabase test invocation also hit a connection timeout before running those files. The SQL cases use transactions and rollback; the database ledger remained at 162 entries after the runs.
- No coordinated full CI-equivalent regression was run because the only approved scratch database was intermittently unhealthy and did not have its expected platform role baseline.

## Migration verification

The repository-pinned Supabase CLI is **2.113.0**; the separate global executable is **2.121.0** and was not used. The old disposable status wrapper fails because it asks the pinned CLI for a container name ending in `-2`, while the approved replay container has the non-suffixed name. The replay container's original temporary source directory is absent. Its exact approved project/workdir labels, published endpoints, and PostgreSQL system identifier remain available and are checked by the disposable identity guard.

The new `scripts/financial-baseline-migrations.mjs` verifies the approved local target, PostgreSQL 17, database/schema creation and migration-ledger privileges, exact Sprint 1D source hashes, source ordering, and the live migration ledger before it invokes the official CLI. Its `test <suite ...>` action accepts only numbered SQL files wrapped in `BEGIN`/`ROLLBACK`, requires a healthy disposable database, runs the supported `supabase test db --db-url` command, and rechecks identity and ledger after the tests. CLI URL verification uses `sslmode=disable`, required for this local plain-PostgreSQL endpoint. On the approved target (`postgres`, system identifier `7701326137001095207`), all **162** source migrations matched the ordered ledger through `20261105030000`; the CLI `migration up` returned an empty applied list and left the ledger unchanged. There were no pending migrations, so no SQL file was replayed in this run. The supported CLI path is verified for target/source/ledger checking and the no-op apply path; a fresh pending-migration replay remains unverified here.

The database connection used `postgres`; database identity, endpoint, Supabase project labels, migration ledger, and schema privileges were checked. No service-role credential was used. No database reset, migration repair, function patch, or schema mutation was performed by the migration verification wrapper.

## Independent review

The independent reviewer found that the first wrapper version did not explicitly check private-schema create access or migration-ledger write access. Both checks were added. The approved local `postgres` role is not marked `SUPERUSER`, but the required database, public/private schema, and migration-ledger privileges are present; the wrapper checks those actual capabilities instead of requiring superuser status. The corrected `migration up` preflight and no-op command completed successfully, and no high-severity finding remains.

## Financial release safeguards

The committed Sprint 1B–1D contracts and existing accepted SQL evidence cover global contract approval, single-use per-shop authorization, authenticated Owner activation, declarations and preflight, idempotent refusal/replay, reconciliation, writer transaction integrity, privacy, and immutable audit provenance. No global approval row, shop authorization, or costing activation was created in this assignment. No backfill or release approval was performed.

The Sprint 1B decision record still lists offline `insufficient_stock` mapping as follow-up: current SQL raises `CS001`, while a structured client-facing `insufficient_stock` result is needed before costing release. This release follow-up was not changed in this baseline assignment. It does not block Sprint 2 development, but remains part of release certification.

SEC-14 (`SEC-14-LOCAL-SUPABASE-EXPOSURE`) remains **OPEN — DEFERRED, NOT WAIVED**. The approved replay database is locally addressable and its Docker port is published on all host interfaces; network exposure was not changed. This remains a deployment and activation blocker and does not block isolated Sprint 2 development.

## Modified implementation files

- `scripts/fixtures/sprint-13-3-conservation-manifest.json`
- `scripts/sprint-13-3-conservation-manifest.test.mjs`
- `scripts/disposable-supabase-identity.mjs`
- `scripts/financial-baseline-migrations.mjs`
- `supabase/tests/457_sprint_13_3_conservation_manifest.test.sql`
- `supabase/tests/fixtures/sprint-13-3-conservation-manifest.inc`
- `supabase/tests/470_phase_2_costing_foundation.test.sql`

No migration file, financial policy, accounting behavior, activation state, or protected main-checkout file was changed.
