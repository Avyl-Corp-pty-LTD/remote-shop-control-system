# Sprint 13.3 RC-4 Product Lock Amendment Proposal

**Status: PROPOSED — NOT APPROVED. Do not apply or activate.**

> Superseded as the recommended option by
> `SPRINT_13_3_RC4_WAIT_SEMANTICS_AMENDMENT_PROPOSAL.md`. The historical
> `FOR NO KEY UPDATE` comparison remains for evidence only; it is not approved
> or recommended. The existing Sprint 11 `FOR UPDATE` lock remains installed.

## Scope

This proposal addresses only the incompatibility between the frozen Sprint
13.3 RC-4 non-wait contract and the existing Sprint 11 product-row lock in
`public.stock_reconciliation_decide(jsonb)`. It does not amend the resolution
state machine, count outcome policy, financial facts, inventory facts, C-1 to
C-7, or the C4-PG17-1 role contract.

## Evidence

The Sprint 11 writer takes locks in this order: shop `SHARE`, count session
`UPDATE`, then the affected `public.products` rows `FOR UPDATE` in ascending
product ID order. Resolution verification inserts
`rcss_resolution.resolution_dispositions` rows that reference those product
rows. PostgreSQL's foreign-key check requests `KEY SHARE` on the referenced
product row.

On the isolated RCSS Supabase PostgreSQL 17.11 environment, the deterministic
RC-4 harness held a successful count decision after its decision row insert.
The actual `resolution_verify` command was observed waiting on that backend
through `pg_blocking_pids`. Canceling verify inside a rollback-safe
subtransaction produced SQLSTATE `57014`, and no partial resolution row was
visible. After the count committed, retry returned
`represented_by_count_adjustment` and its canonical decision-line proof.

Under an otherwise identical fresh fixture with only the disposable database's
installed product lock changed to `FOR NO KEY UPDATE`, verify completed while
the count was held and returned unresolved `count_decision_pending`. After
count commit, retry returned `represented_by_count_adjustment`. Each RC-4
execution passed 16 harness assertions. Logs:

- `docs/evidence/sprint-13-3-corrections-2026-10-21/count-race-original-for-update-final.log`
- `docs/evidence/sprint-13-3-corrections-2026-10-21/count-race-no-key-update.log`

The working RCSS database and source migration 13.3h were restored/remain at
`FOR UPDATE` by migration 13.3i. No lock weakening is active in the approved
source or working database.

## Proposed contract change

If approved, change only the product row lock in
`stock_reconciliation_decide` from `FOR UPDATE` to `FOR NO KEY UPDATE`, keeping
the sorted product ID order and the existing shop/session locks. Update the
Sprint 13.3 lock map to state that resolution's product FK check may run
concurrently with a held stock decision. This makes the RC-4 non-wait
requirement achievable: `FOR NO KEY UPDATE` conflicts with ordinary writers
and key-changing updates but is compatible with the FK's `KEY SHARE` check.

The expected race ordering is: verification may append an unresolved
`count_decision_pending` record while the count decision is uncommitted; it
must never treat that uncommitted decision as proof. After commit, a fenced
retry may append `represented_by_count_adjustment`. The count writer remains
the only command that creates the canonical adjustment and movement.

## Required authorization and validation before implementation

This is an explicit exception to the frozen restriction against changing an
existing financial/inventory writer. It requires Senior Engineer approval
before migration source or an installed database is changed. Before approval,
complete deterministic tests for:

1. Two concurrent reconciliation decisions on the same count lines.
2. Reconciliation racing a valid late offline sale submission.
3. Reconciliation racing an approved count adjustment and verify.
4. Resolution racing stock reconciliation.
5. A concurrent FK `KEY SHARE` request on the affected product.
6. Rollback and retry after cancellation/failure.

For each mode, assert lock acquisition order, deadlock absence, exactly-once
adjustment and movement behavior, count/late-sale outcome, transaction
atomicity, tenant isolation, and financial/inventory conservation. The RC-4
evidence above covers scenarios 3–6 only in the verify/count form; scenarios 1
and 2 remain untested. No claim of amendment readiness is made until the full
matrix passes and a source-identical migration replay succeeds.

## Activation and rollback

Approval would authorize a source-recorded corrective migration for local
RCSS only. The migration must assert the exact old function-body anchor,
rewrite only that lock clause, verify the resulting definition, and fail
closed on any mismatch. It must not alter writer ownership, privileges,
financial behavior, stock-count policy, or network capability. Hosted
activation remains subject to F-V, P-1, and F-NET; this proposal does not
clear those gates.

Without explicit approval, retain `FOR UPDATE` and treat Sprint 13.3 RC-4 as
open because the frozen no-wait requirement is unmet.
