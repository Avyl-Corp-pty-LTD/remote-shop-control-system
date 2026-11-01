# Sprint 3B Conditional Development Acceptance

**Decision:** Independently reviewed and approved for conditional development acceptance.
**Branch:** `feature/phase-2-s3b-owner-operating-expenses`
**Base:** `e725159035a9cd7c9c78645c6fe07512f9811821`
**Date:** 2026-11-01

This record accepts the reviewed Sprint 3B changeset for continued development. It does not represent full certification and does not authorize merge, deployment, production costing activation, or Sprint 3C. **SEC-14 remains OPEN.**

## Accepted changes and evidence

- The final forward-only migration chain is 168–171: Cash v2 quality precedence; the Owner operating-expense RPC; payload/category validation; and C1–C7 validator repin for the expense capability. Historical migrations 1–167 are unchanged.
- The Cash v2 quality correction makes `UNKNOWN` authoritative, preserves `NEEDS_ATTENTION` precedence over `INCOMPLETE`, and prevents an in-progress period from being reported `GOOD`. Cash v1 and R2 semantics remain unchanged.
- `public.owner_record_operating_expense_v1(jsonb)` routes Owner entries through the canonical `expense.record` operation and its idempotency, provenance, session-attribution, and conservation behavior. CC22 permits the reviewed same-shop Owner non-till closing cases while preserving till custody restrictions and Worker ACTIVE-only behavior.
- The two-connection CC22 concurrency proof covered both orderings: close first makes the concurrent expense wait and then refuse after close; expense first makes close wait, then close completes with the expense attributed to the pre-close session and existing count/variance preserved.
- The C1–C7 repin was verified on the isolated certification database; the recorded capability and role-shape postconditions passed.
- **26 SQL suites: 2,121 assertions passed.** The corrected Suite 130 TAP result was 29/29 passing, with the function inventory, exact ACL inventory, and evidence-summary parser checks passing. Results are based on the preserved isolated-run evidence, not a rerun for this Git acceptance.
- Receipt attachments are deferred to a separately reviewed phase; no Sprint 3B receipt-specific database, storage, Edge Function, contract, or UI components are included.

## Known limitations and merge gates

- A clean source replay remains blocked at historical migration 105 because its C1–C7 capability postcondition fails on the fresh replay path. Do not skip the migration or treat this as a passing replay. **S3A-1 migration portability must be resolved before merge or fresh replay certification.**
- Live Auth/PostgREST refund lifecycle API evidence remains outstanding. The authorized/unexpired, authorized/expired, executing/expired, executed/expired, CS001 rollback, and rejected-replay cases still require approved runtime verification.
- The three previously recorded Node guard failures remain **baseline failures**, reproduced on unchanged Sprint 2: aggregate coverage map, common explicit disposable identity, and frozen browser storage classification. They are not counted as passing.
- S3A-2 and S3A-4 through S3A-8 remain tracked at the independent review's severity and gates. Their detailed descriptions are retained in the authoritative review register; this record does not infer or downgrade them. S3A-3's Cash v2 quality-ordering correction is included in migration 168 and remains subject to the applicable verification gate.
- Full Sprint 3B certification, merge, deployment, production costing activation, and Sprint 3C are outside this conditional acceptance.

The isolated SQL and application evidence is preserved in the approved maintenance evidence location outside the repository. This acceptance record does not replace that evidence or convert blocked/not-run items into passes.
