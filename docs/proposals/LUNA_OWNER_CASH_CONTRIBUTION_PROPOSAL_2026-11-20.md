# Proposal: Owner cash contribution ("Add cash to the till")

Status: **PROPOSAL, awaiting CEO approval. Nothing in this document has been implemented, and no migration exists for it.**
Date: 2026-11-20. Branch of the UI work this accompanies: `feature/luna-owner-cash-movements`.

## 1. Why this is a proposal and not a change

The Owner must be able to put their own money into the till during trading without it being counted as sales revenue.
The cash ledger has **no movement type that can represent that**, so it cannot be done with an existing writer and a UI change alone. Adding one is a financial-contract change (ledger constraints, a new immutable source table, a new writer, and every reader that classifies movements), so it needs approval first.

## 2. What exists today (source-grounded)

`public.cash_movements` (a single immutable ledger, `delta_cents` = signed effect on the till) allows exactly these `movement_type` values (`cash_movements_movement_type_check`, last rewritten in migration `20261102070000`):

| movement_type   | direction | source row (exactly one of the six source columns is set) |
| --------------- | --------- | --------------------------------------------------------- |
| cash_sale       | in        | `sale_payment_id`                                         |
| cash_repayment  | in        | `repayment_id` (credit repayment)                         |
| cash_correction | in or out | `sale_amendment_tender_id`                                |
| cash_refund     | out       | `sale_refund_payout_id`                                   |
| cash_expense    | out       | `expense_id`                                              |
| bank_deposit    | out       | `bank_deposit_id`                                         |

`cash_movements_check` requires `num_nonnulls(<six source ids>) = 1`, and `cash_movements_check1` ties each type to its direction and source. `amount_cents > 0` always.

Writers an Owner can use today, and what they are:

- `record_opening_cash_float` sets the shop's starting cash once (not a movement). It is Owner-only and requires the session to be OPEN, and it is refused after any cash movement exists (`cash_control_already_initialized`). Verified in `supabase/tests/558_luna_owner_opening_cash_float.test.sql`.
- `expense_record` / `owner_record_operating_expense_v1` with `paymentSource='till_cash'` is a business expense that reduces the till.
- `cash_deposit_command` (custody handover for banking) and `bank_deposit_record` reduce the till and are not expenses.
- `record_credit_repayment` is a customer paying a debt, which is income, not an Owner contribution.

There is **no** writer for Owner-funded cash in and **none** for an Owner withdrawal. Recording an Owner contribution as a sale, a repayment or a negative expense would overstate revenue or understate expenses.

## 3. Proposed contract (cash in only)

Scope: one new movement type, `owner_cash_in`. An Owner **withdrawal** is a separate decision (section 7); the existing banking handover and expense actions already cover cash leaving for business purposes.

1. **Source table** `public.cash_owner_contributions`: `id`, `shop_id`, `operation_id`, `shop_session_id`, `actor_user_id`, `amount_cents bigint check (amount_cents > 0)`, `note text` (optional, 1 to 200 chars, same control-character and 13-digit rules as expense descriptions), `recorded_at`. Append-only: update, delete and truncate rejected by the same trigger pattern as `cash_opening_floats`. Owner-read RLS, no direct write grants.
2. **Writer** `public.cash_owner_contribution_record(p_envelope jsonb)`, `SECURITY DEFINER`, `search_path=''`, following `expense_record`: `private.begin_operation` / `finish_operation`, operation type `cash.owner_contribution`, payload v1 `{ contributionId, amountCents, note? }`, payload hash and replay by operation id, so a retry never creates a second row.
   - Owner-only: the operation actor must be an active Owner of the shop.
   - Session: the operation's session must be `active` (trading). Closing or closed is refused with `session_not_active`. (Before trading starts, the opening cash covers starting cash.)
   - Basis: refused with `cash_basis_required` unless the session has an established cash basis. This stops a contribution from pre-empting the opening cash and permanently blocking it, which today happens with a till expense. (Decision point, section 7.)
3. **Ledger**: add nullable `owner_contribution_id` (FK to the new table, unique per shop). Rewrite `cash_movements_check` to seven source columns (`num_nonnulls(...) = 1`), add to `cash_movements_check1` the clause `movement_type='owner_cash_in' and direction='in' and owner_contribution_id is not null and <all other sources> is null`, and add `'owner_cash_in'` to `cash_movements_movement_type_check`. The movement row is created in the same transaction as the source row, by the writer.
4. **Readers (every consumer must be updated and tested)**:
   - `owner_cash_summary_v2`: add `ownerCashInCents` to `movementTotals` and include it in `movementNetCents` / expected cash.
   - Cash basis carry-forward (`private.cash_session_basis*`) already sums `delta_cents`, so contributions carry forward correctly; this needs a regression test, not new logic.
   - `owner_report_cash_v*` and the Shop Cash UI: show "Owner cash added" as its own line. **It must never be added to sales, gross profit, expenses, or any revenue or profit figure**; add explicit tests that profitability and sales reports are unchanged by a contribution.
   - Count and closing: expected cash includes the contribution (it is a real till movement).
   - Registry and manifest guards that enumerate movement types or sources: the refund/credit consumer registry (word-boundary discovery), suite 130 SECURITY DEFINER manifest, the sprint 13.3 conservation manifest, `assert_sprint13c_capabilities`, and the sync-contracts / local-database operation-type lists.
   - `owner_financial_position_v1` (reads `cash_movements` directly, migration `20261107110000`): decide and test whether Owner cash added is part of the shop's cash position (expected: yes, it is real cash) and that it is excluded from every performance figure.
   - Bank deposit expectation and custody: `expectedDepositCents` is an estimate from expected cash and the shop's cash policy (petty-cash target), so a contribution raises expected cash and therefore the "expected to bank" estimate. Confirm that is intended, and that custody handover and bank deposit variance logic are unchanged and tested with a contribution present.
5. **UI** (already designed): "Add cash to the till" in Shop Cash → Movements, Owner only, active session only, with the same review-then-confirm step and the exact copy "Owner cash added to the till. This is not sales revenue." Today the Movements tab shows this action as "Not available yet" with no button.

## 4. Not changed by this proposal

Opening cash semantics, expenses, banking custody, refunds, credit repayments, sales, costing, session transitions, the carry-forward and closing regimes, and every existing immutable row.

## 5. Risks

- A ledger constraint rewrite on an immutable, financially critical table. Mitigation: patch-from-live-definition migration with fail-closed anchors (the pattern used for costing activation), a full cash/closing/refund/profitability regression run on a disposable database, and no change to existing rows.
- Mis-classification downstream (revenue, profit). Mitigation: explicit invariance tests on sales, profitability and expense reports.
- Registry/manifest drift. Mitigation: update and run the registry guards in the same change.

## 6. Verification plan (on a disposable database only)

pgTAP: Owner records a contribution in an active session; replay returns the original; a Worker, a non-member, anon, a closing and a closed session are refused; a missing basis is refused; the ledger row is immutable; expected cash rises by exactly the amount; sales, profit and expense reports are unchanged; carry-forward into the next session includes it; the movement-type and source constraints reject malformed rows. Plus the existing cash, closing, refund, credit and profitability suites unchanged. Independent Codex review of the migration and the readers before any application to a shared database.

## 7. Decisions needed from the CEO

1. Approve `owner_cash_in` as described (new table, writer, ledger type)?
2. Require an established cash basis before a contribution is accepted (recommended), or allow it as expenses do today?
3. Should Owner **withdrawals** (money taken for the Owner's own use) get a matching `owner_cash_out` type now, or stay out of scope? Until then LUNA tells the Owner not to record them as expenses.
4. Should contributions also be allowed in an OPEN setup session? (Recommended: no, because opening cash is the setup path.)

## 8. Related, smaller read-only addition (also needs approval)

The opening cash panel can only recognise cash activity that the **current session's** cash summary shows (a non-zero movement total; a basis carried from counts is not treated as activity, because the writer does not refuse for counts). The writer refuses opening cash once **any** cash movement exists for the shop (`cash_control_already_initialized`), and no reader reports that shop-wide. A shop that traded before an opening amount was set, with a new OPEN session, is therefore offered the form and refused afterwards (the refusal is explained and the form is then withdrawn).

Proposed: add one boolean, `cashControlStarted` (`exists(select 1 from public.cash_movements where shop_id = p_shop_id)`), to `luna_owner_setup_readiness_v1`, next to `openingFloatRecorded`. It is a read-only addition to an Owner-only `SECURITY DEFINER` reader, changes no ledger, and would let the UI withdraw the form up front. Not implemented.
