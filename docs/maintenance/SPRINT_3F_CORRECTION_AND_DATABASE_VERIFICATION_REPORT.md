# Sprint 3F Correction and Database Verification Report

**Project:** LUNA — Phase 2 / Sprint 3F
**Branch:** `feature/phase-2-s3f-refund-integration`
**Accepted base:** `be416c5f9f6b8b52c7010331cc809d04ebee9e79`
**Mode:** Targeted implementation; no commit, push, merge, or deployment
**Security status:** SEC-14 remains OPEN.

> **Historical snapshot:** This report records the source-review and blocked-runtime state at the time it was prepared. Its blocked and not-run statements are preserved as chronology and are superseded for current development acceptance by [Sprint 3F Conditional Development Acceptance](SPRINT_3F_CONDITIONAL_DEVELOPMENT_ACCEPTANCE.md). Final Suite 494 is 57/57; Suites 445, 446, and 490 pass 34/34, 36/36, and 32/32 respectively.

## Summary of corrections

- **B-1 — consumer registry:** migration 183 registers `public.owner_cash_summary_v2(uuid)` as `financial_reader`. Source inspection confirms it delegates to Owner cash/payout read paths and contains no financial `INSERT`, `UPDATE`, or `DELETE`. The refund registry integrity check, capability assertion, static predecessor checks, ownership, fixed search path, grants, and RLS boundaries remain in place. The failing capability assertion was retained.
- **M-1 — denial contract:** `sale_not_found` now returns the full documented v1 response shape with `eligible=false`, the exact reason, null sale identity/reference, revision `0`, empty lines and authorization history, zero-cent tender/credit fields, and a denied/null plan preview as applicable. Owner messaging distinguishes “Sale not found in this shop” and avoids linking a fabricated sale. Suite 494 compares an actual SQL RPC response with the complete response contract and verifies cross-shop indistinguishability.
- **M-3 — authorization recovery:** persisted authorization drafts preserve their operation UUID and semantic payload while unresolved. Retry checks canonical operation state first and reuses the exact envelope. Preview authorization history reconciles accepted server authorization and retires a draft only after a matching authorization is conclusively cancelled/completed (or a persisted rejection is known). Until resolution, a changed plan cannot mint a replacement identity. After cancellation, an identical legitimate reauthorization may use a new UUID. The Owner page recovers the last sale after reload and surfaces unresolved state.
- **L-A — credit parity:** preview reservation totals now count `authorized` reservations only while unexpired, but continue counting `executing` and `executed` reservations irrespective of nominal expiry, matching the writer’s state distinction. Suite 494 contains a source parity assertion. No reservation or accounting policy was changed.

## Migration source and runtime status

Migration 183 is `supabase/migrations/20261106200000_phase_2_sprint_3f_refund_preview.sql`.

**Final SHA256:** `0d040b2bf51886982ff846b9ea1979b7c482fed8b9dcf65deff401fcb69256ed`

Source review confirms the preview RPC is `STABLE`, `SECURITY DEFINER`, owned by `postgres`, uses an empty fixed search path, and is executable only by `authenticated`. It calls the existing Owner authorization check and canonical effective-line, effective-tender, and checked-credit readers. The preview creates no operations or financial facts. `sale_refund_authorize` remains the commit-time authority and was not changed.

**Runtime installation and migration proof: BLOCKED.** The only pinned disposable identity found was the legacy 13.3 replay at `/tmp/rcss-sprint133-replay-20261021-2` (API port 54441 / database port 54442), not a qualifying disposable database at ledger 182. The approved target wrapper rejects its stale API URL. Read-only environment inspection also showed an 8 GiB Docker VM with very low free pages (about 58 MiB), active database containers, and unhealthy Supabase services. I did not contact that stale target, restart Docker, apply the migration, alter a database, or run a migration replay. The exact prerequisite is an approved, healthy, disposable ledger-182 database target with sufficient free resource headroom and identity matching the approved target manifest.

Accordingly, migration ownership/grants/postconditions and runtime SQL-to-Zod agreement have not been established by applying migration 183. The source and test contracts are reviewable, but runtime database evidence is not claimed.

## Behavioral SQL suite

Suite 494 now contains **57 pgTAP assertions** (static source/privilege assertions plus rollback-only behavioral fixtures). It covers canonical cash and credit sales, a canonical card repayment, eligible and missing-sale previews, cross-shop privacy, revoked Owner denial, partial refund, exact 833-cent cumulative rounding, valid and invalid tender plans, debt-first credit reimbursement constraints, zero preview-created operations and financial facts, authorization revalidation, reservations, finalization, stale revisions, and over-remaining-quantity denial. It also checks B-1 registry classification, no-write reader source, capability assertions, and L-A source parity.

**Execution: BLOCKED.** The SQL was not run because no qualifying ledger-182 database and safe resource headroom were available. Thus the 57 are authored assertions, not passing runtime assertions. The fixture also checks that an executed refund retains its reservation until finalization. It does not behaviorally exercise an expired authorized reservation or establish a true concurrent two-connection race test. SQL validation remains required on the qualifying target, including the requested no-excess-concurrent-refund proof.

## Owner operation recovery evidence

Focused client tests cover lost response followed by exact retry, recovery after local draft reload, accepted server authorization without a second RPC, changed-payload conflict, duplicate authorization blocking while the accepted authorization remains current, cancellation followed by same-plan reauthorization under a new ID, and completion retirement. UI tests cover Owner unpaid authorization/unresolved attempt presentation and Worker recovery without a repeat payout prompt.

This is client-level mocked transport evidence. It does not substitute for HTTP/Auth integration or database-backed recovery.

## Verification results

- Refund Owner/Worker client and UI Vitest suite: **23 passed, 5 files**.
- Refund operation drift, activity/attention taxonomy, and database-types guards: **9 passed**.
- TypeScript typecheck: **passed** (`pnpm --filter @avyl/web typecheck`).
- Changed-file ESLint: **passed**.
- `git diff --check`: **passed**.
- Database runtime / Suite 494: **BLOCKED**, as stated above.
- HTTP/Auth integration: **BLOCKED**; no approved identity-verified endpoint is available.

No restricted runtime evidence was created; database inspection was read-only and limited to target identity/resource safety checks.

## Decisions by review dimension

| Dimension                       | Assessment                                                                                                                                                                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Migration correctness        | Source review passes; runtime application and postconditions remain unverified/blocked.                                                                                                                                       |
| B. Preview/writer parity        | Canonical helpers and cumulative formula are reused; L-A source parity assertion added. Behavioral runtime proof remains blocked.                                                                                             |
| C. Response contracts           | M-1 response shape and strict Owner schema are aligned in source; actual-RPC contract assertion authored but not executed.                                                                                                    |
| D. Owner operation recovery     | M-3 resolution paths implemented and focused client/UI evidence passes. Real database/HTTP recovery remains unverified.                                                                                                       |
| E. Financial integrity          | Preview is read-only; authorization remains canonical, idempotent and commit-time authoritative. No ledger or cash-movement semantics changed.                                                                                |
| F. Security                     | Owner gate, same-shop scope, revoked-membership denial, fixed-definer ownership/search path and least-privilege grants are preserved in source; runtime privileges/RLS need target verification.                              |
| G. Behavioral SQL evidence      | At this report's snapshot, 46 assertions were authored and execution was blocked. The final Suite 494 contains 57 assertions and passes 57/57; see the conditional acceptance record.                                         |
| H. Client verification          | Focused tests, typecheck, lint, guards, and diff check pass. Tests using mocks are client evidence only.                                                                                                                      |
| I. Independent review readiness | **Ready for source/client review; not ready for database acceptance or release.** Reviewers should focus on the SQL migration and recovery reconciliation, then rerun Suite 494 on the approved disposable ledger-182 target. |

## Remaining limitations and release gates

- SQL behavioral execution, migration application/postconditions, and true concurrent two-connection refund test await the approved healthy disposable ledger-182 target.
- HTTP/Auth integration remains blocked pending an approved identity-verified endpoint.
- Carry-forward gates remain open: L-2/L-3 custody exceptions; L-4/L-5 limitations; Suite 480 OOM; Suite 170 performance; full regression matrix; regime-mode closing testing; canonical migration replay; migration 182 ledger metadata; CK19 restore stability; migration-105 replay blocker; and SEC-14 OPEN.
- No gate is waived. No commit or push was made.
