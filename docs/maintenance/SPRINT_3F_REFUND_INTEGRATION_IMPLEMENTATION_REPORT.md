# Sprint 3F Refund Integration Completion Report

**Base:** `be416c5f9f6b8b52c7010331cc809d04ebee9e79`
**Branch:** `feature/phase-2-s3f-refund-integration`
**Status:** Implementation prepared for independent review; database runtime verification is blocked.
**SEC-14:** OPEN.

> **Historical snapshot:** This implementation report records the state before final database verification and before conditional development acceptance. The 17-test count below is the earlier UI/client run; the accepted client result is 29 passed across 5 files. SQL runtime results and current status are in [Sprint 3F Conditional Development Acceptance](SPRINT_3F_CONDITIONAL_DEVELOPMENT_ACCEPTANCE.md).

## Existing refund APIs

The implementation uses the existing version-1 canonical operation envelopes:

| Operation                    | RPC                                      | Existing authority and effect                                                                                                |
| ---------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `sale.refund.authorize`      | `sale_refund_authorize(p_envelope)`      | Owner only; validates and reserves a linked refund plan. Authorization is not a payout.                                      |
| `sale.refund.attempt_start`  | `sale_refund_attempt_start(p_envelope)`  | Owner or Worker; starts a physical cash/card attempt in an active online session.                                            |
| `sale.refund.attempt_report` | `sale_refund_attempt_report(p_envelope)` | Owner or Worker; reports `executed`, `not_executed`, or `uncertain`. `uncertain` remains unresolved.                         |
| `sale.refund.cancel`         | `sale_refund_cancel(p_envelope)`         | Owner only; cancellation is rejected once an unresolved or executed attempt exists or the authorization leaves `authorized`. |
| `sale.refund.finalize`       | `sale_refund_finalize(p_envelope)`       | Owner or Worker; server finalizes only after required legs are executed and no attempt is unresolved.                        |

Existing reads include `refund_execution_tasks(p_shop_id)`, `owner_sale_detail_v2(p_shop_id,p_sale_id)`, Owner Attention, Activity, and settlement reporting. The newly approved read is `owner_sale_refund_preview_v1(p_shop_id,p_sale_id,p_plan)`. It exposes sale reference/revision, effective product lines and quantity limits, refunded and reserved quantities, remaining eligibility, tender and credit constraints, current authorization/leg/attempt evidence, and optional plan eligibility with denial codes. It returns no customer personal data and writes no operation, reservation, ledger, cash, stock, or sale facts.

## Implemented Owner workflow

- Added the Owner `/owner/refunds` route and navigation entry, with links from the original sale and refund attention views.
- An Owner can locate a sale by its original reference, review server-derived refundable quantities, existing refunds/reservations, tender capacities, credit constraints, current authorization state, attempts, and permitted refund amounts.
- Quantity and tender entries are converted to exact integer cents / thousandths. The candidate plan is sent to the read-only preview, and authorization remains disabled until the server says the unchanged candidate is eligible.
- Confirmation calls only `sale_refund_authorize`; the canonical writer revalidates the whole plan at commit. Accepted authorization is labeled as authorization, never as a completed payout.
- Cancellation and finalization call the existing `sale_refund_cancel` and `sale_refund_finalize` RPCs. The page only offers cancellation/finalization when the preview permits it; server checks remain authoritative. Unresolved/executed attempts block cancellation, and finalization is not reported complete until the server accepts it.
- Durable local operation drafts retain the exact envelope and operation UUID for timeout recovery. Changed payloads cannot replace an unresolved operation identity.

## Worker execution continuity and uncertain recovery

The existing `/worker/refunds` flow remains online-only and uses only `sale_refund_attempt_start` and `sale_refund_attempt_report`. It presents the original sale, amount, method, and authorization/attempt state. Outcomes use the canonical values `executed`, `not_executed`, and `uncertain`.

After a timeout, the Worker recovers the same persisted operation and attempt identity. An accepted start does not show a second payout instruction. An unresolved physical outcome retains the warning not to pay again and remains in the existing attention/resolution path. No offline physical refund execution is offered.

## Financial and security safeguards

- The preview calls the same `private.effective_sale_lines`, `private.effective_sale_tenders`, and `private.checked_credit_obligation_ledger` sources used by canonical refund policy. It mirrors cumulative integer-cent rounding, sale revision checks, refund reservations, tender caps, debt-first credit reductions, card reimbursement caps, and stock acknowledgement checks for an advisory plan result.
- The existing authorization writer is unchanged and revalidates the complete plan. A stale/ineligible plan cannot partially authorize through this UI.
- Cash, card, credit, original-sale linkage, stock, count, and closing behavior remain in canonical operations. No parallel refund accounting, generic cash adjustment, historical record mutation, or double settlement path was added.
- The preview is `STABLE SECURITY DEFINER`, owned by `postgres`, uses an empty fixed `search_path`, calls `private.require_owner_dashboard(p_shop_id)`, and grants `EXECUTE` only to `authenticated`.
- Owner mutations use current local identity, same-shop account context, online state, active non-stale session, and stable operation envelopes; database RLS/ACL, role, membership, session, and idempotency checks remain authoritative.
- Refund consumer registries are extended for the new read. The migration pins the accepted migration 182 predecessor fingerprint and exact manifest splice anchor; no canonical financial writer fingerprint or accounting function is changed.

## Source and client changes

- New migration: `supabase/migrations/20261106200000_phase_2_sprint_3f_refund_preview.sql`.
- New SQL contract/security tests: `supabase/tests/494_phase_2_sprint_3f_refund_preview.test.sql`.
- New Owner client and page: `apps/web/src/features/refunds/owner-refund-client.ts`, `apps/web/src/routes/owner/OwnerRefundPage.tsx`.
- Shared preview contract and transport: `packages/sync-contracts/src/owner-dashboard.ts`, `apps/web/src/data/remote/owner-dashboard.ts`, `apps/web/src/data/remote/database.types.ts`.
- Worker flow and integration: `apps/web/src/features/refunds/worker-refund-client.ts`, `apps/web/src/routes/worker/WorkerRefundPage.tsx`.
- Routing, navigation, reporting links, styles, and focused Owner/Worker UI tests were updated.

## Verification

- Owner/Worker refund UI and client tests: **17 passed** (Owner review 2, Worker page 4, Worker client 4, Owner refund Attention 7).
- Refund operation / Attention / Activity drift checks and database-types guard: **9 passed**.
- Changed-file ESLint: **passed**.
- Web typecheck: **passed**.
- `git diff --check`: **passed**.
- SQL migration and SQL tests: **not executed**. The configured Supabase API URL failed the repository’s disposable-target identity guard. No database was contacted and no Docker environment was started. The written SQL tests therefore remain unverified at runtime; static checks are not represented as SQL execution.
- HTTP/Auth integration: **BLOCKED** because no approved identity-verified endpoint is available. Mocked UI/client tests are not real HTTP/Auth integration.

## Remaining limitations and release gates

Independent review should focus especially on preview parity with the canonical writer, SQL migration replay and static capability/registry postconditions, expiry/reservation handling, Owner operation recovery, and SQL security coverage. Database behavior is not approved by this report until a safe trusted target runs migration replay and the new SQL tests.

The following remain open and none is waived: L-2 and L-3 custody exceptions; L-4 and L-5 limitations; Suite 480 OOM; Suite 170 performance; full regression matrix; regime-mode closing testing; canonical migration replay; Migration 182 ledger metadata; HTTP/Auth integration; CK19 restore stability; Migration-105 replay blocker; SEC-14 OPEN.

## Delivery state

The worktree is on `feature/phase-2-s3f-refund-integration` at the accepted base with uncommitted Sprint 3F changes. No commit, push, merge, deployment, or Sprint 4 work was performed. Independent acceptance is pending.
