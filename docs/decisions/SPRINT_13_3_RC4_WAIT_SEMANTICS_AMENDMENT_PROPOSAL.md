# Sprint 13.3 RC-4 Wait Semantics Amendment Proposal

**Status: PROPOSED — NOT APPROVED.** This document does not alter the frozen
Revision 4 design or authorize a source or database change.

## Scope

This proposal replaces only RC-4's requirement that `resolution_verify` must
not wait behind `stock_reconciliation_decide`. It preserves the Sprint 11
`FOR UPDATE` product lock, the writer's lock ordering and all D1–D8 outcomes.
It does not authorize changes to financial or inventory writers.

## Evidence

All tests used the disposable RCSS Supabase project
`rcss-sprint133-replay-20261021` on PostgreSQL 17.11, database port 54442,
with the full 107-migration chain and the approved local platform baseline.
The preserved working RCSS database was not reset.

- Case A used two distinct Owner reconciliation commands for the same valid
  count line. PostgreSQL exposed the second transaction waiting on the first.
  The first was canceled at an explicit test barrier and rolled back; the
  second then committed one approved decision and one adjustment. Retrying the
  first command's same envelope returned `line_already_decided` without a
  duplicate adjustment. Thirteen assertions passed.
- Case B held a reconciliation after its product lock was acquired, then
  submitted a valid v2 sale with an approved card payment from the next active
  session. `pg_blocking_pids` showed the sale waiting on the product row. After
  canceling the waiter, the sale reservation rolled back. After reconciliation
  committed, retrying the identical envelope was accepted and created one
  sale, one payment, and one sale movement. The count and sale deltas netted to
  the expected inventory. Seventeen assertions passed in this run.
- The sale-first ordering also passed nine assertions: the canonical sale and
  the earlier session's count adjustment remained distinct, and the earlier
  count was not accepted as proof for the later-session sale.
- The original RC-4 wait/cancel/retry harness passed 16 assertions before
  these new cases. A further wait-through-commit run passed 18 assertions.
  The verifier was observed waiting on the product FK `KEY SHARE` check. Once
  the count committed, the pre-finish invariant rejected the stale snapshot
  with `resolution_record_pre_finish_invalid` / SQLSTATE `23514`. No resolution
  record or operation reservation remained. Retrying the same command envelope
  against the committed state succeeded and read the canonical
  `represented_by_count_adjustment` proof; the remaining unknown exposure
  stayed unresolved.

The current `authenticated` database role has
`statement_timeout=8s`. The test client used a 15-second statement timeout for
the wait-through-commit experiment so the test could release the barrier
deterministically. Application callers receive database errors as
`ResolutionApiError` codes; the current API has no special retry presentation
for SQLSTATE `23514`.

## Exact proposed replacement for RC-4

> **RC-4 (revised, if approved):** `resolution_verify` may wait for an
> in-progress `stock_reconciliation_decide` to release the affected product
> row. The stock writer retains its existing shop → count-session → ascending
> product-ID `FOR UPDATE` lock order. A waiting verifier must never use an
> uncommitted reconciliation decision as proof. If canonical facts change
> after verification derived its snapshot, the command must fail closed and
> roll back the complete operation and resolution append. Surface that
> specific concurrent-state-change outcome as retryable; the Owner may retry
> the same command envelope and expected sequence after the canonical writer
> commits. Explicit client cancellation or the configured finite database
> statement deadline must also roll back the whole command and leave its
> operation sequence and resolution chain unchanged. Retrying after the
> writer commits must rederive the exposure and proof from committed canonical
> facts. No timeout, cancellation, or retry may create, modify, or delete
> canonical financial, inventory, count, or physical-event facts.

The runtime should identify the pre-finish snapshot-change case as a
serialization/retry condition (for example SQLSTATE `40001`) instead of the
current generic check violation `23514`, and the Owner client should present
it as “state changed; retry”. The amendment must not reinterpret unrelated
integrity failures as retryable. The verified eight-second authenticated-role
statement timeout provides a bounded server-side wait in the current local
configuration; the deployment must retain an equivalent finite deadline.

## Safety rationale

Case A establishes serialization of competing decisions: one command rolls
back, one commits, and only one adjustment is posted. Case B establishes that
the existing product-row lock orders a valid later-session sale after the
count adjustment without duplicate deduction or count proof. The wait-through
test shows the resolution kernel rejects a snapshot invalidated while waiting
and leaves no partial resolution state; retry derives the committed D8 result.

Waiting therefore changes command latency and retry behavior only. The
resolution command still writes only resolution and operation records. The
stock reconciliation writer remains the sole creator of the count adjustment
and inventory movement. No D1–D8 result becomes verified from an uncommitted
decision, device claim, or Owner acknowledgement. F-V, P-1, and F-NET remain
separate production activation gates; F-NET is not removed or discounted.

## Approval and implementation conditions

Senior Engineer approval is required before changing the frozen RC-4 policy.
If approved, implementation must add a source-recorded corrective migration
or an equivalent reproducible source change for the retry SQLSTATE, update the
Owner API error mapping, and rerun the source-identical migration replay,
RC-4 concurrency/cancellation tests, the relevant API tests, C-1–C-7 and the
full applicable regression matrix. Until then, retain `FOR UPDATE`, preserve
Revision 4 unchanged, and treat RC-4 acceptance as pending this policy
decision.
