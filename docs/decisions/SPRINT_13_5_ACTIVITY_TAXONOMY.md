# Sprint 13.5 Activity v2 taxonomy

Activity v2 is an additive Owner reader over canonical source records. It keeps one row per source fact, uses server-recorded time for ordering, uses the stable source identity in `eventId`, and retains source table/id, event session, operation, actor role, and an opaque device reference when one exists. Deposit facts retain exact amount and actor identity. A custody-linked physical handover is `cash.custody_handed_over`; a historical bank-deposit record remains `deposit.recorded`. Neither event asserts bank settlement. It does not copy free text, customer contact data, addresses, credentials, or evidence payloads.

## Classification rules

| `eventClass` | Canonical rule |
|---|---|
| `INTEGRITY` | Actor role or required attribution is unknown. This keeps a source fact visible while stating that attribution could not be verified. |
| `EXCEPTION_SIGNAL` | The canonical effect is unresolved or the command was rejected. A request is not presented as a completed effect. |
| `OWNER_DECISION` | A recorded Owner decision, including catalogue price/threshold and credit-limit changes. |
| `LIFECYCLE_STEP` | Command acceptance whose business effect is not implied, and refund authorization/attempt/report transitions. |
| `BUSINESS_EVENT` | A committed canonical business fact, including sale/correction, refund completion/payout, purchase/receipt, inventory, cash, credit, and session events. |

The event's `effectStatus` remains separate from classification. In particular, refund authorization and attempts are lifecycle steps; only `sale_refund_completions` represents a completed refund. Payout and credit-reduction facts are separate consequence records.

## Canonical source families

The reader covers session state/close, sales and amendments, refund transitions/attempts/reports/completions/payouts, purchase and receipt, inventory conversion/opening/write-off, stock counts and reconciliation decisions, catalogue price/threshold changes, customer and credit-limit records, credit repayments, expenses/deposits/cash counts/variance reviews, resolution decisions, and local recovery claims. Each row exposes `source.table` and `source.id`; `canonicalRef` and `detailRoute` are independently selected for the supported destination.

Rows sourced from terminal operation state are a current record of the immutable terminal decision. Intermediate command states are not represented as historical events. Stock-count Activity uses the immutable submitted count fact and does not filter it out when later validity changes; validity is shown by the stock report as current integrity context. Other source families are append-only canonical records or immutable after finalization under their existing writer guards. The versioned Activity v2 reader now exposes custody handovers separately from historical deposits.

## Paging and navigation

The reader uses `(serverTime DESC, eventId DESC)` keyset ordering. The cursor carries a scope hash bound to event class, session, and half-open time filters. New source paging indexes begin with `shop_id`; existing Owner/query indexes support the earlier source families. User-visible links use existing Owner destinations. Unknown source kinds remain readable text with no inferred link.
