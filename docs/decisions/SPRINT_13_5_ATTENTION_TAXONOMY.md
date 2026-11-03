# Sprint 13.5 Attention taxonomy

This is a source map for the existing derived Attention set. It documents current type letters and canonical sources; it creates no stored Attention state or new category. Amounts, severities, ordering, and closure remain governed by the accepted Attention reader and resolution contract.

| Type | Business problem | Owner action | Destination | Canonical source |
|---|---|---|---|---|
| C1 | A possibly consequential operation needs intervention, or a recovery claim needs investigation. | Inspect the canonical operation or recovery evidence and use the existing resolution flow. | `/owner/attention` | `operations`, `rcss_resolution.local_recovery_claims` |
| A1 | A command, refund, or local recovery item needs owner action; a command request alone does not prove an effect. | Inspect the linked source and resolve only from canonical evidence. | `/owner/attention` | `operations`, refund authorization/attempt records, `rcss_resolution.local_recovery_claims` |
| A2 | A session cannot close because an operation with possible effects is unresolved. | Review the operation and existing close prerequisites. | `/owner/attention` | `operations`, `shop_sessions`, close prerequisite reader |
| A3 | A session close attempt lacks required cash or stock counts. | Complete or review the missing close prerequisite. | `/owner/attention` | `shop_sessions`, `shop_session_state_history`, canonical close prerequisite reader |
| A4 | A cash count has an unreviewed or reopened variance. | Review the recorded count using the existing cash variance action. | `/owner/cash` | `cash_counts`, `owner_cash_variance_reviews` |
| A6 | A submitted stock count has an unresolved or blocked discrepancy. | Inspect the count and existing stock reconciliation workflow. | `/owner/stock` | `stock_counts`, canonical current stock reconciliation reader |
| A7 | Expected inventory crossed below zero. | Investigate the affected product and movement history. | `/owner/stock` | `inventory_movements`, `inventory_balance_view`, `products` |
| A8 | A receipt reports excess quantity against a purchase line. | Review the receipt and purchase line. | `/owner/stock` | `receipt_excess_attention`, `purchase_lines` |
| A9 | A customer has an overdue receivable. | Review the canonical obligation and repayment history. | `/owner/credit` | `customers`, checked credit obligation ledger |
| W1 | A non-closed session has a bank deposit variance. | Review the canonical deposit and cash evidence. | `/owner/cash` | `bank_deposits`, `shop_sessions` |
| W2 | Stock is at or below its configured low-stock threshold. | Review the product quantity and threshold. | `/owner/stock` | `inventory_balance_view`, `products`, `product_stock_threshold_history` |
| W3 | A sellable product has zero expected stock. | Review the product quantity and movement history. | `/owner/stock` | `inventory_balance_view`, `products` |
| W4 | A customer credit ban is active. | Review the existing credit policy and customer status. | `/owner/credit` | `customers`, canonical credit delinquency state |
| W5 | A worker device is stale, unknown, not enrolled, or has pending work. | Review device enrollment and synchronization status. | `/owner` | `devices`, `device_actors`, `worker_sync_checkin_heads`, `shop_memberships` |
| W6 | The current session opening cash basis is carried forward but uncounted. | Establish the cash basis through the existing session workflow. | `/owner/cash` | `cash_position_view`, `shop_sessions` |
| W7 | A command is waiting on dependencies and has no recorded completed effect. | Inspect dependency and operation status; do not treat resolution as posting. | `/owner/attention` | `operations`, `shop_sessions` |
| W8 | A validated cash handover has not received Owner evidence review. | Follow up on the named custodian and delivery claim. | `/owner/cash` | `cash_deposit_requests`, `cash_deposit_events`, custody-linked `bank_deposits` |
| I1 | Active initialized products have no recorded stock threshold. | Review the listed products and configure thresholds where appropriate. | `/owner/stock` | `products`, `inventory_balance_view`, `product_stock_threshold_history` |

## Reason-code vocabulary

`operation_needs_attention`, `awaiting_dependencies`, `closing_blocked_by_operation`, `cash_count_missing`, `stock_count_missing`, `cash_variance_unreviewed`, `cash_variance_reopened`, `stock_discrepancy_unresolved`, `stock_discrepancy_blocked`, `negative_expected_stock`, `excess_delivery`, `overdue_obligation`, `credit_ban_active`, `low_stock`, `out_of_stock`, `unthresholded_product`, `worker_checkin_stale`, `worker_pending_work`, `device_not_enrolled`, `worker_checkin_unknown`, `basis_unverified`, `owner_acknowledged`, `partially_verified`, `device_claim_registered`, `deposit_variance`, `custody_outstanding`, `refund_attempt_unresolved`, `refund_financial_finalization_pending`, `refund_authorizer_revoked`, `refund_attempt_executed`, `refund_attempt_not_executed`.

## Scope boundaries

- Legacy W1 deposit variance excludes only validated custody-linked handovers; W8 identifies handovers still awaiting review. No bank settlement is inferred.
- Acknowledgement does not close an unresolved subject; only the accepted canonical resolution lifecycle determines closure.
- Unknown or unavailable source data is not a zero count and cannot produce an all-clear state.
- Routes above are existing Owner destinations; item identity remains in the canonical reference and existing Attention detail flow.
