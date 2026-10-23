# Sprint 13.3 isolated Supabase replay

The authoritative replay environment is the disposable Supabase project
`rcss-sprint133-replay-20261021` on database port 54442 and API port 54441.
It runs PostgreSQL 17.11 using the same local Supabase role provisioning and
platform extension setup as the preserved RCSS stack on database port 54332.
The replay is a full ordered source migration reset (106 entries, including
seed), not a hand-applied subset. The working RCSS database was not reset.

## 13.3g fingerprint failure

13.3g failed closed with SQLSTATE `P0001` at the writer graph comparison. The
effective writer privileges and the 69-function reachable call graph matched
the approved boundary, but its digest did not: `pg_get_functiondef` rendered
unqualified names when queried under the caller's ordinary search path and
schema-qualified names when evaluated under the function's pinned empty path.
Hashing those two renderings made a correct graph appear different. The fix
sets the local path to `pg_catalog` only while collecting and hashing function
definitions and identity signatures, then restores the function's pinned
empty path before returning. This does not remove or discount any capability.
The fixed reviewed digest is
`f9ccc503c70401dd6dde7d7430d8ce7975720e28293fafa46c2b646d2503ba3a`.

`pg_net` is present in the platform baseline (version 0.20.4 in the `extensions`
schema on the local stack). Its PUBLIC capability is explicitly included in
the boundary calculation. The assertion detects and records that residual
capability; it does not claim to remove it. F-NET remains a production
activation gate.

## 13.3h reconciliation on the 105-entry installation

The preserved working installation had 105 migration rows through 13.3g and
the earlier installed `resolution_verify(jsonb)` function was already owned
by `rcss_resolution_writer`. The first 13.3h attempt failed with SQLSTATE
`42501`, `must be owner of function resolution_verify`, while replacing that
function. A rollback-only probe demonstrated that the migration runner's
statement boundary did not preserve `SET LOCAL ROLE` for the following DDL.
The migration now uses `SET ROLE rcss_resolution_writer` for only that
definition, resets the role immediately, and revokes the temporary `CREATE`
grant before commit. The C4-PG17-1 membership contract is unchanged. A fresh
full reset applying 13.3h succeeded and retained the intended function owner.

13.3h also reconciles the existing lock mode and D8 proof provenance where
needed, restores the corrected exposure and snapshot bodies, and chains
`assert_sprint13_3_capabilities()` into the cumulative activation assertion.
Its precondition rejects a nonmatching existing boundary; the migration does
not rewrite resolution history or canonical financial/inventory facts.

## Migration-time function-body rewriting

13.3g and 13.3h extend existing function bodies by retrieving the installed
definition, replacing exact source anchors, and executing the resulting
definition as migration DDL. Each rewrite checks that its expected anchor
occurs exactly as reviewed and verifies the resulting body; a mismatch aborts
the migration. This is migration-time source reconciliation, not runtime
dynamic dispatch or arbitrary SQL input. Reproducibility is checked by a clean
ordered Supabase reset, then catalog/function/privilege comparisons and SQL
suites 450–458. Any missing or ambiguous anchor is a hard stop.

## Safe usage

Use a separate disposable Supabase project and ports for replay or tests that
rebuild a database. Do not use this reset workflow against the preserved RCSS
working stack, a hosted database, or AVYL. The working stack is advanced only
with the additive, source-recorded 13.3h migration after isolated replay and
security validation pass.
