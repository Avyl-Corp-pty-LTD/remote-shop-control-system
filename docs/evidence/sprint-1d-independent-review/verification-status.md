# LUNA Sprint 1D — Final database certification evidence

Status: **READY FOR FOCUSED INDEPENDENT RE-REVIEW**. Costing activation in working/hosted shops and production release remain unauthorized. SEC-14 is **OPEN — DEFERRED, NOT WAIVED**.

## Source and disposable database

- Worktree: `~/Documents/rcss-sprint-1d`
- Branch: `feature/phase-2-s1-d-valuation`
- Source HEAD: `f578527aa0422ca4363af7a46175f9fada601e8d`
- Corrected migration: `supabase/migrations/20261105030000_phase_2_sprint_1d_inventory_valuation.sql`
- Final SHA-256 (before and after apply): `8547b8e5997a5e7273564ec49584c9aaefcb0073ca3ade8288718f56c26e9d02`
- Disposable project: `rcss-s14-internal-luna-s1c-final-verify-20261030`
- Database/container: `rcss_s1c_pre1c_20261030` / `rcss-s14-internal-luna-s1c-final-verify-20261030-db`
- PostgreSQL: 17.11; system identifier: `7702492486055776307`; primary, not in recovery.
- Initial verified ledger: 161 rows, latest `20261105020000`.
- Final ledger: 162 rows, latest `20261105030000`; exact row name `phase_2_sprint_1d_inventory_valuation`, five executed statements.
- Connection role `postgres`: database CREATE, private/public schema CREATE, and migration-ledger read/write privileges verified. PostgreSQL accepted connections before and after the migration.

## Runner recovery and migration application

The pinned repository Supabase CLI is 2.113.0. The available Linux 2.121 executable's `supabase-go` component did not expose `migration up`; its wrapper did not complete against the isolated database. The repository's ordinary runner would provision a new full stack, which this assignment excluded. No new stack or unrelated container was started or stopped.

The database first received the original hash-verified migration as a complete transaction. A real SQL-to-Zod bridge then exposed a serialization defect: `numeric::text` retained scale zeros in residuals (`-126437.00000000`, `0.000`), while the strict contract accepts integer decimal strings only. The migration was corrected to serialize `trunc(residual)::text`.

To verify that revised source cleanly, one transaction dropped exactly the two reader functions and removed their ledger row, restoring the identity-verified 161-row pre-1D state. The state check confirmed both functions absent and the same system ID and latest migration. The complete corrected source (all five non-transaction-control statements) was then executed in one transaction, with the Supabase `schema_migrations` row and its exact statement array inserted before commit. This was a complete migration rollback/reapplication, not a manual function replacement or synthetic ledger mark. Source hash equality was recorded before and after the corrected apply.

## SQL and bridge results

| Suite | Result | Evidence |
| --- | ---: | --- |
| 130 — SECURITY DEFINER manifest | 27 assertions passed; 0 failures | `suite-130.log` |
| 472 — Cost reporting interaction and valuation behavior | 226 assertions passed; 0 failures | `suite-472.log` |
| 475 — Inventory valuation reader and authorization | 25 assertions passed; 0 failures | `suite-475.log` |
| Real SQL response → strict client schema | 1 passed; 24 deselected by focused test-name filter | `reader-response-schema-bridge.log` |

The actual response was captured from suite 472's Owner RPC result and passed unchanged to `ownerInventoryValuationV1Schema`. Its rounding fields are integer strings (`-126437`, `0`). The separate unit suite keeps 24 unrelated tests deselected for this bridge invocation.

Earlier failed 472 attempts exposed test-fixture issues (deferred catalogue constraint, movement-sign constraint, nondeterministic restore-row selection, and pgTAP type overload); these were corrected without weakening assertions. The repetitive transient logs were removed after their outcomes were summarized in `final-minor-corrections.md`. The bridge's initial real failure exposed the migration serialization defect described above; the corrected migration was reapplied from the verified pre-1D state and all three SQL suites and the bridge were rerun.

## I1–I8 mapping to database behavior and assertions

| Invariant | SQL behavior | Focused evidence |
| --- | --- | --- |
| I1 — Costed plus unknown quantity equals authoritative stock per product | Set-based helper reconciles exact milli-unit quantities; product report preserves quantity as decimal text. | 472 assertions 162, 164–165, 174–176; actual-output schema bridge. |
| I2 — Invalid, negative, or divergent cost positions fail closed | Helper flags invalid positions; corrupted product rows become `INTEGRITY_ERROR`, cost values and shop coverage counts are suppressed. | 472 assertions 221–226; 475 authorization and reader contract assertions. |
| I3 — No unposted movement after activation | Reader checks the activated movement stream in its statement snapshot. | 472 assertions 161, 186–187; 475 assertion 8. |
| I4 — Supported costing contract | Activation refuses unsupported versions; report returns `supportedCostContract=true` for the supported activated fixture. | 472 assertion 49 and captured real response; 475 assertions 7 and 13. |
| I5 — Exact product/shop value conservation | Exact position sums reconcile to stock and bounded cost sources; no floating-point conversion. | 472 assertions 89–92, 142–143, 164–165, 166, 169. |
| I6 — HALF_EVEN with exact-minus-rounded signed residual | Exact aggregate is rounded once; ties on even and odd cents and retail boundaries are exercised. | 472 assertions 89–92, 166, 169, 171, 177–180; bridge validates integer residual strings. |
| I7 — Retail total equals eligible current-price stock; exclusions are independent and unique | Aggregate uses positive active fixed-price stock; negative, inactive, not-for-sale and missing-price products are counted once with matching row reasons. Retail can remain available and PARTIAL when a product is excluded or cost data is corrupt. | 472 assertions 167, 177–178, 181–185, 191–195, 223; captured SQL response. |
| I8 — New known-cost total reconciles to unchanged Sprint 1B diagnostic | Rounded cents times 1,000,000 plus exact-minus-rounded residual equals the existing diagnostic subminor total. | 472 assertion 170; no writer or cost mathematics changes. |

Snapshot consistency is checked by comparing `asOf` to the RPC statement timestamp and by catalog/dependency checks that the reader and helper are STABLE and do not invoke VOLATILE helpers (472 assertion 186; 475 assertion 22). Reader metadata also confirms the private helper is invoker-security and unavailable to application roles, and the public Owner RPC is STABLE, SECURITY DEFINER, `search_path=""`, executable only by authenticated among API roles.

## Correction and remaining scope

The confirmed Sprint 1D implementation defect was numeric scale retained in the two rounding residual strings. It is corrected in the migration and verified from a clean pre-1D state. Negative-stock valuation has explicit behavioral coverage: negative stock is excluded once, makes retail PARTIAL, and does not invalidate eligible retail value. No inventory writer, Sprint 1B costing mathematics, activation contract, procurement contract, or cost diagnostic was changed.

Non-blocking release follow-up: the reader's catch-all for an unexpected, unclassified exception returns both cost and retail as UNAVAILABLE. This preserves fail-closed behavior and avoids presenting a retail amount whose independent source may have been affected by the same failed statement. Normal cost integrity failures retain independently valid retail values, as exercised by Suite 472 assertion 223. Selective retail recovery from the broad exception path remains deferred until bounded fault-injection proves it can preserve the one-snapshot contract and expose genuine retail integrity failures.

Previously accepted application evidence is reused: 81 application assertions passed with 1 existing skip; workspace typecheck, build, lint, formatting, and `git diff --check` passed. No unaffected application suite was repeated. No blocking defect remains in scoped Sprint 1D reader verification. Global release approval, per-shop authorization, live activation, CI-equivalent full regression, CK19 baseline resolution, quiet-host concurrency, drift-guard work, and SEC-14 remain outside this certification.

## Safety and evidence files

Database identity, rollback prestate, corrected apply, final ledger/function metadata, source hash, and each suite result are saved in this directory. The test suites run transactionally and roll back their fixtures. No working/hosted database, live shop, costing activation, release approval, or production deployment was touched. No unrelated container was cleaned up.

Before controlled finalization, the Sprint 1D branch was at the expected base commit and the main, Sprint 1B, and Sprint 1C worktrees were present at their recorded heads. Commit, upstream, and pull-request details are reported by the finalization response.
