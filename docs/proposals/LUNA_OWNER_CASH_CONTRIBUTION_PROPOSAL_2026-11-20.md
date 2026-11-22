# Owner cash contribution: reviewed migration proposal

Status: **Product decisions approved; independently reviewed and approved for feature-branch implementation.**
Branch: `feature/luna-owner-cash-movements`. No migration has been applied to any shared, hosted, development, or production database.

Independent Codex review verdict: **Approved for implementation** after incorporating required details on exact readiness semantics, operation integrity, trusted writes, online-only policy, lock order, and report invariants. Review did not authorize merge or deployment.

## Approved decisions

- **D1:** Add the authoritative `owner_cash_in` movement. It changes expected till cash, not sales, revenue, profit, repayments, or expenses.
- **D2:** Require an authoritative known cash basis using `private.cash_session_basis(shop_id, session_id)`. A known R0.00 basis qualifies. The function's existing verified count and legacy-anchor paths remain valid; NULL/unknown is rejected, never coerced to zero.
- **D3:** Owner withdrawals are out of scope. No expense, correction, refund, or deposit substitute is introduced.
- **D4:** Contributions are allowed only in an `active` trading session. `open`, `closing`, `closed`, missing, and foreign-shop sessions are rejected.
- The additive `cashControlStarted` setup-readiness signal is approved if it reports the exact shop-wide existence predicate that the opening-float writer enforces.

## Source audit and scope

`public.cash_movements` is the immutable signed till ledger. Today it has six movement kinds and six mutually exclusive source columns; its composite source FKs bind shop, operation, session, actor, and amount. Writers are authenticated RPCs, not direct table grants. `private.begin_operation` / `private.finish_operation` provide request idempotency and replay.

The current cash contract is `owner_cash_summary_v2` over `owner_cash_summary`; `owner_report_cash_v1` builds expected cash from `private.cash_session_basis + sum(delta_cents)` and emits movement types; v2-v5 layer expense corrections and custody reporting. `OwnerCashWorkspace` consumes the v2 summary's `movementTotals`. `owner_financial_position_v1` sums till movements as cash receipts/outflows and uses verified closing counts for physical cash; it does not calculate profit. Sales and profitability readers derive performance from sale and cost ledgers, not till inflows. The new movement is therefore shown as an independent cash movement and included in cash position only.

The exact capability and drift surfaces identified for this change are:

- `private.assert_sprint13c_capabilities`, `private.assert_sprint13_3_capabilities`, `private.assert_sprint13_2a_capabilities`, their deployment/readiness callers, and the cash movement/source constraints.
- Refund/credit source registry checks (`scripts/refund-contract-drift.test.mjs`, `scripts/refund-security-matrix.test.mjs`), the SECURITY DEFINER manifest/guards, and the Sprint 13.3 conservation manifest and fixture.
- Migration coverage and pgTAP suites in `supabase/tests`, including cash basis, cash report, financial position, profitability, closing, refunds, and the new focused suite.
- Generated `apps/web/src/data/remote/database.types.ts`, sync-contract cash summary schema/tests, and the owner cash workspace tests.
- `packages/sync-contracts` has no offline eligibility for this command; the write remains online RPC-only. No queue operation type is added.

## Exact source and provenance schema

Add append-only `public.cash_owner_contributions` with:

- `id uuid`, `shop_id uuid`, `operation_id uuid`, `shop_session_id uuid`, `actor_user_id uuid`;
- `amount_cents bigint > 0` and optional `note text` (trimmed, bounded 1–200 characters, disallowing control characters; no note is required to infer a classification);
- `recorded_at timestamptz` and a composite primary key `(shop_id,id)`;
- composite FKs to operation `(shop_id,operation_id,shop_session_id,actor_user_id)` and session `(shop_session_id,shop_id)`, all `ON DELETE RESTRICT`;
- a unique `(shop_id,id,operation_id,shop_session_id,actor_user_id,amount_cents)` key so the ledger can use a provenance-binding composite FK;
- unique `(shop_id,operation_id)` to make one source per command.

Add nullable `cash_movements.owner_contribution_id`, composite FK to the source including the matching shop, operation, session, actor, and amount; unique partial index on `(shop_id, owner_contribution_id)`. Expand the exactly-one-source check and the movement-type/direction/source check with `owner_cash_in`, direction `in`, all six prior source IDs NULL. Preserve existing rows and all six prior cases. Ledger generated `delta_cents` remains the signed amount. Do not add an accounting category column: movement type plus the dedicated source relation is the accounting classification. The optional note is contextual source evidence, not an attachment or a new financial classification.

For `owner_cash_in`, `sale_refund_payout_method` must also be NULL (as must each prior source and companion method); retain the existing refund-source/method check unchanged. Add the source table to the cash fact immutability/trusted-write triggers and grants. The RPC sets the same operation claim/execute transaction context and cash-write context used by canonical writers; both contribution-source insertion and movement insertion must be rejected outside that trusted context. The `cash_movements` table remains non-writable by authenticated/anon/service_role directly.

Enable RLS, deny direct writes to all client roles, and grant only service-role read access consistent with immutable cash facts. Apply the existing immutable update/delete and no-truncate trigger pattern. Add an Owner-authorized, shop-scoped read path through the cash summary; no client table access.

## Writer and authorization contract

Add online RPC `cash_owner_contribution_record(p_envelope jsonb)` with a strict v1 envelope containing operation ID, source/contribution ID, shop ID, session ID, amount in integer cents, and optional note. Register operation type `cash.owner_contribution`, payload version 1. Use `private.begin_operation` and `private.finish_operation`; a matching replay returns the original outcome, while reuse of an ID with a different payload is refused. Source and movement rows are written atomically.

Require `auth.uid()` to be an active Owner membership of exactly the supplied shop. Resolve and lock the shop session under the same serialization discipline as session closure; require `state='active'`. Verify the contribution amount is positive and within the repo's accepted integer/range validation. Resolve `private.cash_session_basis(shop,session)` and reject if `basis_cents IS NULL`. Never accept a client-provided basis or derive zero from missing data. Bind actor, shop, active session, operation and amount through composite FKs; do not permit direct writes or service-role bypass through the public RPC.

The Owner membership check must require `role='owner'`, `revoked_at IS NULL`, and `user_id=auth.uid()` at execution time; recheck after operation begin if the existing begin-operation provenance contract can preserve a previously authorized role. Reject worker, anonymous, revoked, and other-shop identities. Serialize on the shop row first, then session row, matching `record_opening_cash_float`'s shop-then-session lock order; this serializes with opening setup and session close and avoids inversions. Lock and re-read the session before checking basis and insert. The operation remains online-only: its `operation_execution_policy` must require membership provenance, empty dependencies, terminal missing-session handling, and no offline gate; explicitly do not list it in offline-ingestion eligibility or dependency replay allowlists.

Extend `private.assert_cash_operation` and deferred constraint coverage so an accepted `cash.owner_contribution` operation owns exactly one contribution source and exactly one matching `owner_cash_in` movement, and no unrelated cash source. Non-accepted operations own neither. Validate amount, source, actor, shop, session and operation congruence. Add a deferred constraint trigger from the new source table using the existing commit-time check. Preserve/refine the source registry and capability checks without weakening current source invariants.

## Reader and accounting changes

- `owner_cash_summary_v2` adds `ownerCashInCents` to `movementTotals`, as an unsigned positive amount, and includes it in signed `movementNetCents` and `expectedCents`. Keep the top-level contract version additive or bump it only if the contract governance requires it; update its strict runtime schema and fixture.
- `OwnerCashWorkspace` displays “Owner cash added” under Cash in, with copy that it is Owner funding and not sales revenue. Existing movement net, expected cash, counts, and closing reconcile through the ledger delta. History stays session-scoped and shows no contribution from another shop.
- `owner_report_cash_v1` movement type breakdown includes the new type; v2-v5 retain the new field through their existing composition. The cash report distinguishes this line from cash sales, repayments, expenses, refunds, and deposits. It is not in `financialActivity.totalOperatingExpenseCents`.
- `owner_financial_position_v1` includes the contribution in cash receipts/position and keeps the observed physical count independent. It does not affect revenue or profit.
- Cash basis carry-forward uses signed movement deltas already; verify that contribution carries into the next session under existing verified count/legacy-anchor rules without altering any previously completed session record.
- Sales, profitability, expense, refund, bank deposit expected/variance, custody, repayment, stock/costing, and historical financial readers retain their existing definitions. A contribution may increase expected deposit estimate only through the existing cash-policy formula; this does not change deposit ledger or expense totals.
- Add `cashControlStarted` to `luna_owner_setup_readiness_v1`: exact predicate `exists(select 1 from public.cash_movements where shop_id=p_shop_id)`, matching the writer's current shop-wide cash movement refusal. `openingFloatRecorded` remains a separate fact. The signal must not guess from session-only totals. Opening form is offered only when both the existing opening-float and cash-control predicates say it is eligible.

## Historical and unknown-basis behavior

No existing movement or completed session is rewritten. The new writer accepts only an active session and a known basis at write time; it cannot backdate into a completed session. Existing shops with unknown basis receive a clear refusal and cannot contribute until an existing supported opening-float, verified-count, or legacy-anchor path establishes a basis. Unknown never means R0.00. A verified historical count/legacy anchor remains eligible exactly when `private.cash_session_basis` says it is authoritative.

## Focused verification on isolated disposable Supabase only

Add `supabase/tests/559_luna_owner_cash_contribution.test.sql` and an API integration suite for: Owner success; exactly R300.00 raises expected cash and movement net by 30,000 cents; replay creates one source and movement; changed-payload replay refusal; Owner/worker/anon/foreign-shop isolation; revoked membership; missing, open, closing, closed, and foreign sessions; unknown basis refusal; known zero basis acceptance; immutable source/ledger; invalid provenance constraints; contribution carry-forward; no changes to sales revenue, gross profit, net profit, operating expense, repayments, refunds, or bank-deposit facts/variance; and `cashControlStarted` for movement/no-movement shops. Compare the relevant financial reader metrics before and after a contribution: expected till and cash position increase by 30,000 cents, while performance totals, expense totals, repayment and refund totals, deposit records/variance, and physical count remain identical. A cash-policy deposit estimate can rise through its existing formula.

Add frontend schema and Owner cash workspace tests for a separate contribution line and unavailable/refused outcomes. Add browser coverage for the R300 flow and desktop/mobile movement presentation. Run relevant cash, closing, cash custody, refund, repayment, sales, profitability, financial-position, manifest, and database-types suites. The app's existing opening-cash work, including R0.00, request replay, and accepted-result recovery, remains covered and unchanged.

## Risks and disposition

The principal risks are ledger-constraint drift, operation/session-close races, a contribution leaking into performance totals, and a false setup-readiness signal. Mitigations are fail-closed predecessor anchors, exact capability repins, composite provenance FKs, concurrency coverage, explicit financial invariance assertions, and a readiness test against the writer's actual blocking predicate. Implementation checklist: update `private.assert_cash_operation` and its operation/source/movement deferred integrity checks; `private.guard_cash_fact_insert` and trusted writer contexts; `private.operation_execution_policy`; all affected `private.assert_sprint13c_capabilities`, `private.assert_sprint13_3_capabilities`, and `private.assert_sprint13_2a_capabilities` pins and the deployment readiness caller; refund-consumer registry classification and `scripts/refund-contract-drift.test.mjs`; `scripts/refund-security-matrix.test.mjs`; SECURITY DEFINER manifest and its guard; Sprint 13.3 conservation manifest/fixture and suite; cash/report/financial-position SQL assertions; database type guard and generated Supabase types; cash summary schema and frontend tests. No offline ingestion contract or offline operation-type list may be expanded. Review the completed migration against this proposal before any implementation; test and validate only against the repository's explicitly guarded disposable local database. No merge or deployment is authorized.
