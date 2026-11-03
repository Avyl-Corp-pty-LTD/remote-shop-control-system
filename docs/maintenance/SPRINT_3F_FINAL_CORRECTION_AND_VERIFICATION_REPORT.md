# Sprint 3F Final Correction and Verification Report

**Branch:** `feature/phase-2-s3f-refund-integration`
**Accepted base:** `be416c5f9f6b8b52c7010331cc809d04ebee9e79`
**Worktree:** `~/Documents/rcss-sprint-3f-refund-integration`
**Delivery limits:** no commit/push, merge/deployment, or Sprint 4 work. SEC-14 remains OPEN.

> **Historical snapshot:** This report preserves the correction stage before the final disposable-database run. Its runtime-blocked status is superseded by [Sprint 3F Conditional Development Acceptance](SPRINT_3F_CONDITIONAL_DEVELOPMENT_ACCEPTANCE.md), which records the final 57/57, 34/34, 36/36, and 32/32 SQL suite results.

## D-1 — authorization recovery

Retirement now requires a conclusive resolution correlated to the saved authorization operation ID. A matching authorization-history row with `cancelled` or `completed` state may retire a draft in `ready`, `submitted`, `uncertain`, or `accepted` state, provided any locally saved authorization ID also matches. A lost response with no matching server history retains its original operation ID and payload. The helper returns whether retirement actually occurred; a mismatch leaves the draft in place and keeps replacement authorization blocked.

Focused Owner-client tests cover uncertain then cancelled, uncertain then completed, accepted then cancelled, unknown after a lost response, new identity after confirmed cancellation, changed-payload conflict, local reload recovery, and duplicate authorization blocking. Existing Worker tests continue to verify that recovering an accepted attempt does not show another payout instruction.

## D-2 — Suite 494 roles and scope

The fixture now takes both financial-fact snapshots after `RESET ROLE`, when the test connection has its privileged role. Preview and canonical operation RPC calls continue under `SET LOCAL ROLE authenticated` with Owner JWT claims. Temporary result capture grants remain limited to their test-local tables. No authenticated access to private refund tables was added, RLS was not disabled, and conservation snapshot assertions were retained and expanded to include credit obligations, repayments, repayment allocations, refund reductions, and payout reimbursements.

Fixture setup remains inside the suite transaction, which ends with `ROLLBACK`. The shop, membership, device, session, product, sale, credit policy, customer, credit sale, and repayment fixtures are established through the trusted test role or canonical RPCs as appropriate.

## D-3 — revision and identity provenance

Suite 494 no longer uses `ctid` to select outcomes. It selects the accepted authorization and attempt by their canonical result codes and uses the authorization ID returned in operation metadata. The original sale revision is read from the preview RPC and retained for stale-plan checks; current-plan checks read the current server revision. No `expectedRevision` constants remain in the SQL fixture.

## D-4 — behavioral coverage

An earlier Suite 494 iteration contained 47 authored assertions. The final fixture contains **57 pgTAP assertions and passes 57/57**. Its added coverage includes a canonical credit sale and repayment, checked obligation and card reimbursement capacity, debt-first reimbursement and an over-capacity rejection, an existing reservation, and an executed refund retaining its line until finalization. Existing behavior checks cover tender allocation, integer-cent rounding, preview no-write behavior, missing and cross-shop responses, revoked Owner denial, and stale-plan authorization revalidation.

These are authored assertions, not executed SQL evidence. The fixture does not yet create a genuinely expired `authorized` reservation and contrast it behaviorally with an `executing` reservation. That distinction is still covered only by the existing L-A source parity assertion. No separate two-connection concurrency case was added. Both scenarios remain unverified.

## D-5 — Owner UI tests

Added rendered tests for a complete missing-sale response with no sale details or link, Owner sale lookup, exact eligible plan preview, and server-confirmed cancellation followed by a new authorization plan. The sale plan form also now accepts zero-cent tender and reimbursement allocation fields; the domain amount parser correctly rejects zero for standalone positive payments, so the refund form maps explicit zero values to the refund contract’s valid integer string `0` before parsing positive values.

## Migration 183

Migration 183 was not modified. B-1 registry classification, M-1 denial response, L-A state distinction, static capability guards, and least-privilege execution are preserved.

**SHA256:** `0d040b2bf51886982ff846b9ea1979b7c482fed8b9dcf65deff401fcb69256ed`

## Verification results

- Refund Owner and Worker UI/client tests: **29 passed across 5 files**.
- Refund contract drift, attention/activity taxonomy, and database-types guards: **9 passed**.
- Web typecheck: **passed**.
- Changed-file ESLint: **passed**.
- `git diff --check`: **passed**.
- Migration 183 source hash: verified above.
- SQL assertion inventory: **57 authored**; runtime TAP plan not observed.

The UI/client tests use mocked transport and are client evidence only. HTTP/Auth integration remains BLOCKED without an approved identity-verified endpoint.

## Database execution status: BLOCKED

I inspected Docker and the approved-target manifest before database activity. Docker reported a 4.1 GB memory limit, 91 containers total and 37 running. Host inspection showed only 3,900 free 16 KB pages (about 61 MiB), with 4.12 GB of 5.12 GB swap in use. Several unrelated services were unhealthy or still starting, and the stack contains active Codex/Sprint databases. The repository’s only pinned disposable target is the legacy `rcss-sprint133-replay-20261021` project with system identifier `7701326137001095207`; it is not a qualifying ledger-182 target and its API endpoint is stale. I did not query a database, apply migration 183, restart Docker, provision a database, or run SQL suites.

**Exact prerequisite:** an approved, healthy, disposable database at migration ledger 182 with identity matching an approved target manifest, restored free-memory headroom, and stable service health. Until then, migration ledger/capability/ACL postconditions, Suite 494, refund security Suites 445 and 446, SQL-to-Zod runtime compatibility, and the complete TAP plan remain unverified.

## Independent review readiness and remaining blockers

Source and mocked client/UI changes are ready for independent review. Database acceptance and release are not ready. Reviewers should examine the recovery retirement correlation and Suite 494 role/revision updates, then execute the final migration and suites only on the qualifying target. Remaining specific evidence gaps are:

- No safe ledger-182 disposable target or adequate resource headroom; therefore no migration apply, Suite 494 execution, or Suites 445/446 execution.
- No true expired-authorized versus executing reservation behavioral test.
- No two-connection concurrent refund test.
- No approved identity-verified HTTP/Auth endpoint.
- SEC-14 remains OPEN. Existing release gates, including L-2/L-3 custody exceptions, L-4/L-5 limitations, Suite 480 OOM, Suite 170 performance, full regression, regime-mode closing, migration replay and ledger metadata, CK19 restore stability, and the migration-105 replay blocker remain open and are not waived.
