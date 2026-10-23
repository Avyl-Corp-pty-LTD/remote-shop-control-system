# Sprint 13.3 aggregate isolation and final-correction evidence

Updated 2026-10-22 UTC. Use the run records explicitly named below as the
current validation evidence. Older `final-*` files are preserved history; they
include superseded runs and preliminary failures. No `pnpm test:integration`
command was run. The guarded Node aggregate itself was run and passed.

For the 2026-10-23 B-1/B-2/B-3 closure, use
`SPRINT_13_3_THREE_BLOCKER_TARGETED_CLOSURE_REPORT.md` and
`final-sql-matrix-source-matched-2026-10-23.log`. That report supersedes the
SQL assertion count below for final-source SQL validation. The accepted 48-suite
aggregate evidence below remains the prior acceptance record; it was not rerun.

## Approved baselines and source hashes

- Revision 4 design SHA-256:
  `46f9d58cdb5f0957e2ac4101b0db800e936a2845095450df99c04ba3c642f9ee`.
- C4-PG17-1 v1 amendment SHA-256:
  `dbf764c23e1bd4cfd8d04b4b5b0cb60d1af5da74b0e6e917a92903da91d09d24`.
- RC-4 Wait Semantics V1 SHA-256:
  `d1c6794e1fb9118aa6cc8cfb90c5bdb60d1aa42e62f9d764058f52a8ad38d00b`.
- The 13.3a–13.3m migration hashes and approved-document hashes are in
  `final-13-3-migration-source-hashes-2026-10-22.txt`.
- Final guard, test-runner, fixture, identity and executed-log hashes are in
  `final-source-sha256-2026-10-22.txt`. Migration source was not edited after
  the 111-migration replay; the final test-runner edit is included in that
  file and was directly re-executed in all RC-4 modes below.
- Hashes for every current changed or untracked non-evidence workspace file
  are recorded in `final-working-tree-source-sha256-2026-10-22.txt`.

## Disposable identity and guard evidence

The approved disposable project is `rcss-sprint133-replay-20261021` at
`/tmp/rcss-sprint133-replay-20261021-2`, API port 54441, database port 54442,
database `postgres`, PostgreSQL 17.11. The final live identity check recorded
system identifier `7699599891575754789` and matching Docker project/workdir
labels, configured ports and explicit marker in
`final-disposable-identity-verified-2026-10-22.json`.

The shared guard in `scripts/disposable-supabase-identity.mjs` requires the
approved project, workdir, live Docker labels, exact API/database endpoints,
database name, explicit disposable marker and live PostgreSQL system ID.
`scripts/credit-read-api.test.mjs`,
`scripts/evidence-capability-rls-mutation.test.mjs`, every manifest child and
`scripts/migration-stop-paths.test.mjs` use the guard before connecting or
mutating. The migration-stop runner invokes Supabase only with the pinned
`--workdir` after positive identity verification. The default-project
`supabase:start`/`supabase:stop` scripts call the pinned lifecycle guard.

Guard-only tests after the final RC-4 runner edit passed 14/14 in the
`node --test` run of `integration-suites-guard.test.mjs` and
`local-supabase-env.test.mjs`; `pnpm test` also passed all 20 Node
guard/manifest tests. They reject missing configuration, the preserved RCSS
project/ports, AVYL, wrong project/database/marker/cluster identity, and
unguarded mutating entrypoints. The final destructive child passed 14 stop
cases and restored the canonical 111-migration chain. The working RCSS
database was not reset; AVYL and hosted infrastructure were not targeted.

An initial SQL-suite launch was rejected before connection because its
expected system ID had been made stale by a preceding disposable reset. The
identity was re-observed from the live pinned project and the guarded retry
passed. An initial RC-4 direct run exposed an obsolete default test branch
that asserted non-waiting behavior. That branch was removed; the final-source
default now exercises the approved bounded wait-through-commit behavior. The
superseded failures are retained as historical logs and are not counted as
final passes.

## Final-source validation

The guarded per-suite aggregate log is
`final-full-clean-per-suite-aggregate-analytics-disabled-2026-10-22.log`.
It ran all 48 registered suites, each against a fresh disposable reset with
111 repository migrations and the reviewed platform baseline; all 48 passed,
including migration stop paths. Its end record is
`2026-10-22T20:48:58Z`, exit 0. The destructive path suite restored the
111-entry chain. Analytics was explicitly disabled only in this disposable
project after local Analytics health failures; the database migrations,
pg_net capability disclosure and F-NET boundary were unchanged.

The SQL matrix passed 64 files and 3,389 assertions in
`final-sql-matrix-validated-2026-10-22.log`, exit 0. It includes suites
450–458 with per-suite counts 18, 11, 97, 19, 8, 40, 11, 12 and 21. SQL 455
proves the cumulative activation assertion rejects an unbounded and a missing
`service_role.statement_timeout`, then passes after the disposable setting is
restored. SQL 456 checks effect-risk/zero-effect boundaries; SQL 457 loads and
checks the conservation fixture; SQL 458 checks D8 count proofs.

`pnpm test` passed 84 Vitest files (1,025 assertions) with two integration
files (two assertions) intentionally skipped because they require their
dedicated guarded Supabase entrypoints. The 20 Node guard/manifest assertions
also passed. See `final-app-node-tests-2026-10-22.log`. `pnpm typecheck` passed
the four packages with typecheck scripts: domain, sync-contracts, sync and
web. The workspace has five projects including the root metadata package,
which defines no typecheck script. See `final-typecheck-2026-10-22.log`.

Focused final-source evidence:

- Owner resolution/differential API: 226 assertions;
  `final-resolution-api-2026-10-22.log`.
- LOCAL_RECOVERY claims: 31 assertions;
  `final-local-recovery-api-2026-10-22.log`.
- Evidence-kind compatibility: 9 assertions;
  `final-evidence-kinds-2026-10-22.log`.
- RC-1–RC-8: 43 deterministic assertions;
  `final-rc1-rc8-concurrency-2026-10-22.log`.
- RC-4 default approved wait-through-commit: 18 assertions, observed
  `resolution_concurrent_canonical_state_changed` / SQLSTATE 40001;
  `final-rc4-default-approved-wait-2026-10-22.log`.
- RC-4 explicit cancellation: 18 assertions, SQLSTATE 57014 and rollback;
  `final-rc4-cancellation-final-source-2026-10-22.log`.
- RC-4 finite timeout: 18 assertions, SQLSTATE 57014 at the verified 8s
  role deadline;
  `final-rc4-timeout-final-source-2026-10-22.log`.
- Stock reconciliation Case A overlapping decisions: 13 assertions;
  Case B blocked-sale order: 17; Case B sale-first order: 11. Case B posts
  one valid card sale and one inventory deduction. See
  `final-stock-case-a-2026-10-22.log`,
  `final-stock-case-b-blocked-2026-10-22.log` and
  `final-stock-case-b-first-2026-10-22.log`.

The reviewed conservation fixture is
`scripts/fixtures/sprint-13-3-conservation-manifest.json`. It checks catalogued
relations in `public`, `private`, `storage` and `rcss_resolution`, plus
applicable sequences, with exact F/C/K/R classes and before/after deltas.
`storage.objects` remains F and `storage.buckets` remains C, as in §12.10.
Eight additional platform-managed Storage relations are included as F only to
require exact zero deltas; they are not RCSS canonical business facts and are
not granted to the resolution subsystem. Platform identity/session, realtime,
pg_net queue, vault, migration metadata and extension-managed schemas are
explicitly excluded with rationale. The SQL catalog and Node manifest checks
passed. The browser storage guard separately covers 107 Dexie tables and four
local sequences; those are not PostgreSQL relations.

## Finding dispositions and activation gates

- **N-1/N-2 — closed in source and tests:** destructive and mutating suites
  require positive disposable identity; no implicit default-project fallback
  remains in the two reported API runners.
- **N-3 — closed:** both refund registry signatures require exact
  `canonical_writer` classification; SQL 455 mutation coverage passed.
- **N-4 — enforcement closed; working-environment activation prerequisite
  remains open:** migration 13.3k chains the finite-timeout assertion into
  cumulative activation. The disposable baseline has bounded settings and
  SQL 455 proves missing/unbounded rejection. The preserved working RCSS
  currently has no `service_role.statement_timeout`; activation must remain
  blocked until an authorized platform configuration supplies it. No hosted
  setting was changed.
- **N-5/RC-4 — closed in local code/tests:** the Owner API uses typed
  `concurrent_state_changed` for the exact stale-canonical-state signal;
  unrelated SQLSTATE 23514 remains non-retryable. Wait, cancellation, timeout,
  rollback and fresh-state retry branches passed. No financial command is
  automatically resent.
- **M-04 — covered:** behavioral claim proof-reference cases are in SQL 450–458
  and the claim API suite.
- **M-06 — documented and covered:** platform storage relation treatment is
  recorded in `SPRINT_13_3_M06_PLATFORM_STORAGE_CONSERVATION_DISPOSITION.md`
  and the conservation differential; Revision 4 canonical classes are kept.
- **L-04 — documented and covered conservatively:**
  `SPRINT_13_3_L04_CLAIM_MATCH_CONSERVATIVE_DISPOSITION.md` keeps unknown and
  integrity exposures unresolved; a device claim cannot establish physical
  proof.
- Prior RV-01–RV-04, M-01–M-07 and L-01–L-07 corrections remain represented
  in the SQL/API/race/application suites. Independent confirmation remains a
  separate acceptance step.

Read-only live parity check after testing reported both working and disposable
RCSS at PostgreSQL 17.11 with 111 ledger rows, max migration
`20261102220000`, and identical `stock_reconciliation_decide(jsonb)` SHA-256
`1d86fc93ef467869713a8243d0cfd89b649c531c584e6f284b084a51e80d5c36`. The
working database reports no `service_role` role setting; the disposable replay
reports `statement_timeout=8s`. No source/runtime financial-writer drift was
found. The working database was inspected read-only and was never reset.

HEAD and the exact staged/unstaged path snapshot are preserved in
`final-repository-state-2026-10-22.txt`.

F-NET remains a disclosed production activation gate. F-V and P-1 remain
governed by their approved activation checklist. This local validation does
not claim hosted activation readiness. No staging, commit, push or deployment
occurred.
