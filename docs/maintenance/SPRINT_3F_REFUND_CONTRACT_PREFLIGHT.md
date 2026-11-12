# Sprint 3F Refund Contract Preflight

> **Historical snapshot:** This preflight captures the initial contract review before Owner/Worker completion and database verification. Later implementation and acceptance supersede its “proposed” and “unverified” status; see [Sprint 3F Conditional Development Acceptance](SPRINT_3F_CONDITIONAL_DEVELOPMENT_ACCEPTANCE.md). The recorded preflight contract and original constraints remain unchanged.

**Base:** `be416c5f9f6b8b52c7010331cc809d04ebee9e79`
**Mode:** controlled application integration. The follow-up Sprint 3F assignment approved a narrow read-only migration; see the completion report for implementation and verification state.

## Existing operation contract

All five operations accept the existing version-1 operation envelope and use `private.begin_operation`, preserving actor, membership, session, idempotency, and payload fingerprint checks. Their authenticated RPC names and payloads are:

| Operation type               | RPC                                      | Existing payload                                                                                                                                                                                                                                                                                        | Authority and effect                                                                                                                                                         |
| ---------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sale.refund.authorize`      | `sale_refund_authorize(p_envelope)`      | `saleId`, `expectedRevision`, `lines[]` (`sourceType`, `sourceLineId`, `reverseQuantityThousandths`, `returnDisposition`), `tenderInstruction` (`cashReversalCents`, `cardReversalCents`, `creditReversalCents`), `reimbursementInstruction` (`cashCents`, `cardCents`), `stockEffectAck`, `reasonCode` | Owner only. Creates a linked refund authorization after server validation. It does not itself prove payout.                                                                  |
| `sale.refund.attempt_start`  | `sale_refund_attempt_start(p_envelope)`  | `authorizationId`, `method` (`cash` or `card`), `expectedAmountCents`                                                                                                                                                                                                                                   | Owner or Worker, online in an active session. Creates one attempt. Mixed card/cash plans require the card attempt to be reported executed before the cash attempt can start. |
| `sale.refund.attempt_report` | `sale_refund_attempt_report(p_envelope)` | `attemptId`, `outcome` (`executed`, `not_executed`, `uncertain`), optional `externalReference`                                                                                                                                                                                                          | Owner or Worker. Appends a report. `uncertain` leaves the attempt unresolved; it does not complete the refund.                                                               |
| `sale.refund.finalize`       | `sale_refund_finalize(p_envelope)`       | `authorizationId`                                                                                                                                                                                                                                                                                       | Owner or Worker, online in an active session. Requires every authorized leg executed and no unresolved attempts, then commits canonical refund effects.                      |
| `sale.refund.cancel`         | `sale_refund_cancel(p_envelope)`         | `authorizationId`, `reasonCode`                                                                                                                                                                                                                                                                         | Owner only. Permitted only while authorized and before an unresolved or executed attempt.                                                                                    |

The persisted authorization states are `authorized`, `executing`, `executed`, `completed`, and `cancelled`. Attempt storage outcomes are `unresolved`, `executed`, and `not_executed`; the report operation additionally accepts `uncertain`, which retains the unresolved state. Authorization expiry, current membership, sale revision, remaining line quantity/value, tender capacity, credit limits, stock disposition, and cash-session rules are checked by the existing database writer.

## Existing read contracts

- `refund_execution_tasks(p_shop_id)` returns open authorized execution legs: authorization ID, sale ID, state, expiry, total amount, method/leg amount, `action` (`start` or `report`), attempt ID/outcome, execution session, and whether the card leg is executed. It deliberately omits authorizer identity.
- `owner_sale_detail_v2(p_shop_id,p_sale_id)` returns original sale lines/tenders, appended amendments, and completed-refund settlement evidence.
- Owner Attention exposes unresolved attempts, executed-but-not-finalized refunds, and revoked-authorizer cases. Owner Activity exposes refund transitions and attempt reports. Refund settlement reporting includes completed principal, cash/card payouts, and credit reductions.

## Owner authorization preview decision

The existing Owner sale detail read does not expose currently reserved refund plans, remaining eligible line quantities/value, remaining tender capacities, credit obligation capacity/reservations, or a current full authorization/attempt detail. The task read is an execution queue, not an eligibility/plan preview. The authorize RPC is a committing business command, so calling it to “check” eligibility would create an authorization and operation record.

At this preflight stage, the missing read was recorded as a decision boundary and no Owner authorization form was built against a client-side calculator. The subsequent assignment explicitly approved a narrowly scoped authenticated Owner read contract. `public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)` is now proposed in migration `20261106200000_phase_2_sprint_3f_refund_preview.sql`; it is advisory and read-only, and authorization still revalidates at commit. Its database replay and SQL tests remain unverified because no approved disposable target was available.

## Refund accounting semantics retained

Cash refunds create source-linked cash effects only when a cash leg is finalized; card payout evidence does not create till cash; credit components reduce the linked obligation; stock consequences follow the selected return disposition and existing policy. Finalization is atomic and linked to the original sale. Authorization and attempt reports alone are not completed payouts. Session cash counts and closing watermarks remain guarded by the existing database rules.

## Source locations inspected

- `supabase/migrations/20261102070000_sprint_13_2b_refund_lifecycle.sql`
- `supabase/tests/445_sprint_13_2b_refund_lifecycle.test.sql`
- `supabase/tests/446_sprint_13_2b_review_corrections.test.sql`
- `apps/web/src/data/remote/owner-dashboard.ts`
- `packages/sync-contracts/src/owner-dashboard.ts`
- `apps/web/src/data/remote/operation-transport.ts`
- `apps/web/src/routes/owner/RefundPresentation.tsx`
- `apps/web/src/routes/owner/OwnerPages.tsx`
