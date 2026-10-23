# RC-4 final safety assessment

## Approved V1 amendment and final-source revalidation — 2026-10-22

The earlier recommendation below is now approved by the explicit Senior
Engineer policy decision. See the versioned amendment
`docs/decisions/SPRINT_13_3_RC4_WAIT_SEMANTICS_AMENDMENT_V1.md` (SHA-256
`d1c6794e1fb9118aa6cc8cfb90c5bdb60d1aa42e62f9d764058f52a8ad38d00b`). The
approved policy retains `FOR UPDATE`, allows bounded wait with cancellation,
complete rollback and fresh-state retry, and leaves sequence and idempotency
fences unchanged.

On final migration source 13.3j (SHA-256
`8319a60f46e772698057db5341682e778203b1c308995ebd101b7d6ae096a99e`), the
wait-through-commit case was rerun against a clean 108-migration PostgreSQL
17.11 replay. The verifier was observed blocked by the reconciliation backend.
After reconciliation committed, the stale verifier failed with the precise
`resolution_concurrent_canonical_state_changed` / `40001` signal. All 18
assertions passed, including no record or operation reservation left by the
failed attempt and same-envelope retry against the new canonical count proof.
This signal is restricted to a changed fresh canonical fingerprint; unrelated
`23514` integrity failures remain non-retryable.

The final-source configured-timeout run passed 18 assertions. The observed
verifier was canceled after the configured eight-second deadline with SQLSTATE
`57014`; the reconciliation transaction then committed, and the verifier's
command reservation and append were absent before same-envelope retry. The
explicit cancellation branch was also rerun against a clean 108-migration
source replay and passed 18 assertions with `57014`, full rollback, and retry
against committed canonical state. The Owner API exposes a typed
`concurrent_state_changed` outcome; it does not automatically resubmit any
financial or inventory command. The request abort deadline is seven seconds.

Final broader validation on the same migration source: 64 SQL suites / 3,381
assertions passed; final resolution API differential 224 assertions (including
actual HTTP abort, backend release and same-envelope retry); LOCAL_RECOVERY
API 31; evidence-kind compatibility 9; `pnpm test` 1,003 passed / 2 skipped
plus 17 Node guards; `pnpm typecheck` passed for all four workspace packages.
Case A passed 13 assertions, Case B blocked sale passed 17, and Case B
sale-first passed 11. The approved amendment closes the RC-4 policy question;
independent review remains necessary for Sprint 13.3 acceptance. F-NET and the
other stated activation gates remain separate and are not asserted ready here.

Following the successful disposable replay and final-source race checks,
13.3j was applied additively to the working RCSS database. It now has 108
ledger entries; the working and disposable `resolution_verify` definitions,
R7 manifest, and Sprint 11 stock-writer definition hashes match. The migration
runner reports no pending migrations. Evidence is in
`working-13-3j-migration-up.log` and `final-installed-parity-rc4-v1.log`.

Operational note: one early API invocation accidentally resolved the default
local Supabase project rather than the disposable stack. A read-only audit of
the working RCSS database found a unique synthetic test shop with two test
memberships/devices, one product, four operations and three append-only
resolution records; there are zero sales, payments, inventory movements or
claims for that shop. These rows were left intact to preserve history. The
audit is retained as `working-db-unintended-api-fixture-audit.log`; every
subsequent API run used the disposable RCSS stack.

Captured 2026-10-22 UTC. All new concurrency runs used disposable local
Supabase project `rcss-sprint133-replay-20261021` (PostgreSQL 17.11, DB port
54442, 107 migration rows) after applying the approved pg_net platform
baseline. The working RCSS database is on port 54332 and was never reset.

The frozen design SHA-256 is
`46f9d58cdb5f0957e2ac4101b0db800e936a2845095450df99c04ba3c642f9ee`; the
C4-PG17-1 amendment SHA-256 is
`dbf764c23e1bd4cfd8d04b4b5b0cb60d1af5da74b0e6e917a92903da91d09d24`.
Migration 13.3h SHA-256 is
`8ef9ab0639a89ce754a972fb0568dfb634d91175805d2741cfe10cbc95459522` and
13.3i SHA-256 is
`b9509bb2a6f8fc62b7fa01fa21c6863c821fc9597bd6e17c4c51d86fe5d029c3`.

## Source and installed writer

The working and disposable databases report the same SHA-256 for the installed
`pg_get_functiondef('public.stock_reconciliation_decide(jsonb)')`:

`1d86fc93ef467869713a8243d0cfd89b649c531c584e6f284b084a51e80d5c36`

Both definitions contain the ordered `FOR UPDATE` product lock and no
`FOR NO KEY UPDATE`. Migration 13.3h does not replace the Sprint 11 writer.
13.3i uses an exact unique source anchor to restore `FOR UPDATE` only when an
older installation contains the weaker phrase; fresh replay is an idempotent
no-op. The other writer behavior is unchanged. The 13.3h and 13.3i source
hashes are recorded in the parent evidence `lock-review-source-and-run-metadata.txt`.

## Case A — overlapping count decisions

The runner held the first legitimate Owner decision after its header insert,
with its canonical count-session and product locks already acquired. A second
legitimate decision for the same valid count line was observed waiting on the
first backend. The first transaction was explicitly canceled at the barrier;
its tentative operation and decision rolled back. The waiting transaction then
committed. Assertions verified one accepted command, one approved decision
line, one `count_adjustment`, the exact +1 delta, and the final stock balance.

Result: **13 assertions passed**. After cancellation and rollback of the first
command, the second committed; retrying the first command's same envelope then
returned `line_already_decided` without another adjustment. Runner output:

`Case A overlapping reconciliation passed (13 assertions); one observed row-lock wait, one rollback, one accepted decision, and a same-envelope retry rejected without duplicate adjustment.`

## Case B — valid late offline sale

The test held a count decision after it locked the product and submitted a
valid payload-v2 sale from the next active shop session. It included one
approved card payment matching the line total. PostgreSQL showed the actual
sale backend waiting on the reconciliation backend. Canceling the waiting sale
rolled back its reservation and all tentative effects. After the count
adjustment committed, retrying the identical envelope returned `accepted` and
created one sale, one approved card payment and one `sale` inventory movement. The
resulting inventory net was the exact 4.000 units expected from opening stock,
the prior sale, the +1 adjustment and this sale. The previous count's goods
disposition for this later-session sale was `no_later_count`.

Result: **17 assertions passed**. Source SHA-256 at this B run:

`22e1a4bccc31911cb9daea47edf2dc0819e92d47b809404af8b87cbb7fc0c08c`

The current runner is SHA-256
`233ed9aa572e2fbdf0d1d66c4fb6b126bd80099a9484b73e674d3ac7f5ce79a1`; the
subsequent edit added Case A's same-envelope conflict assertions without
changing Case B's executed code path.

The sale-first ordering also passed **9 assertions**: the accepted sale and
earlier-session count adjustment remained distinct, each movement posted once,
and total stock matched the reverse ordering. Both orders use the real
`create_sale` and `stock_reconciliation_decide` entry points.

## RC-4 wait, cancellation, and retry

The earlier cancellation run is retained at
`count-race-original-for-update-final.log` and passed **16 assertions**. It
observed the verifier blocked on the resolution disposition product FK's
`KEY SHARE`, canceled it with SQLSTATE `57014`, checked that the append-only
resolution sequence remained untouched, committed reconciliation, and retried
to obtain the canonical `represented_by_count_adjustment` proof.

The final wait-through-commit run used the unchanged original lock and passed
**18 assertions**. After the verifier was observed waiting, reconciliation
committed. The verifier's snapshot-integrity guard raised
`resolution_record_pre_finish_invalid` with SQLSTATE `23514`; its transaction
left no resolution record and no command reservation. Retrying the identical
operation envelope and expected sequence succeeded against the committed
canonical state. The Owner reader showed `represented_by_count_adjustment`
with its count and decision-line provenance, while the separate `unknown`
exposure remained unresolved. This is a fail-closed rollback and retry, not a
deadlock or financial-integrity violation.

The authenticated role is configured with `statement_timeout=8s`. The manual
wait-through-commit probe used a 15-second transaction-local deadline to
release the barrier deterministically. No deadlock was observed. The current
API maps database errors to `ResolutionApiError` and has no dedicated retry
presentation for the observed `23514`; this needs the proposed amendment's
retryable-state mapping.

## Recommendation and status

Recommend retaining Sprint 11 `FOR UPDATE` and amending only RC-4 to permit
bounded waiting, explicit cancellation, and a retry after any fail-closed
snapshot-change rollback. The exact proposed replacement is in
`docs/decisions/SPRINT_13_3_RC4_WAIT_SEMANTICS_AMENDMENT_PROPOSAL.md`.
It also requires mapping this specific stale-snapshot rejection to a retryable
conflict without reclassifying unrelated integrity errors. The frozen design
has not been edited. Senior Engineer policy approval is still required before
RC-4 can be considered closed.

No working or hosted database was reset or altered during these tests. No
canonical business history was rewritten. The historical `FOR NO KEY UPDATE`
comparison remains diagnostic only.
