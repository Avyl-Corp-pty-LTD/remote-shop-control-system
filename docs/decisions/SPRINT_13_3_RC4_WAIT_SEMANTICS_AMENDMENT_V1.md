# Sprint 13.3 RC-4 Wait Semantics Amendment V1

**Status: APPROVED — Senior Engineer policy decision, 2026-10-22.**

This versioned amendment records the explicit policy approval issued for the
Sprint 13.3 RC-4 bounded-wait correction. It amends only RC-4. It does not
rewrite the Revision 4 baseline or the C4-PG17-1 amendment.

## Source history

- Frozen Revision 4 design SHA-256:
  `46f9d58cdb5f0957e2ac4101b0db800e936a2845095450df99c04ba3c642f9ee`
- C4-PG17-1 V1 SHA-256:
  `dbf764c23e1bd4cfd8d04b4b5b0cb60d1af5da74b0e6e917a92903da91d09d24`
- Proposal superseded by this approval SHA-256:
  `79b2a94aa50aca53455e5f9992ff0276c4c8b23ddf61998c7fa6f7aeba8ae3a6`

## Approved RC-4 replacement

> **RC-4 (approved bounded-wait semantics):** `resolution_verify` may wait
> behind an in-progress `stock_reconciliation_decide`. The Sprint 11 writer
> retains its original ordered product-row `FOR UPDATE` lock and all existing
> business behavior. Verification must never use uncommitted count proof. If
> canonical state changes after a resolution snapshot was derived, the
> resolution command must fail closed with a specifically classified
> retryable concurrent-state-change outcome and roll back its complete
> transaction, including operation reservation and resolution append.
> Cancellation or the configured finite runtime deadline must also roll back
> the complete command. A caller may retry the same command envelope only
> after the failed transaction has ended; the retry must read fresh committed
> canonical facts. Expected-resolution-sequence fencing and idempotency remain
> mandatory. A changed expected sequence remains a conflict and must not be
> silently overwritten. No retry may automatically resubmit a financial or
> inventory command. Resolution commands must not mutate canonical financial,
> inventory, count, or physical-event facts. Waiting is permitted only under
> verified finite database and request timeouts with cancellation propagated
> to the database. No unapproved stock-writer modification is permitted.

## Error classification

The exact pre-finish canonical-fingerprint change detected by
`resolution_verify` is surfaced as SQLSTATE `40001` and message
`resolution_concurrent_canonical_state_changed`. The runtime must emit that
signal only when the fresh canonical exposure fingerprint differs from the
fingerprint used to derive the attempted record. Any other failed record
assertion remains a non-retryable integrity failure. The Owner API exposes a
typed `concurrent_state_changed` error and a controlled same-envelope retry
instruction. It does not automatically resubmit the command. SQLSTATE `57014`
is reported as cancellation/timeout and requires checking command status
before a same-envelope retry. An expected-sequence conflict requires a fresh
read and a newly fenced command.

## Invariants retained

- D1–D8 resolution outcomes and the zero-financial-effect architecture remain
  unchanged.
- C-1 through C-7 and C4-PG17-1 remain mandatory and unweakened.
- The original Sprint 11 `FOR UPDATE` stock writer is preserved.
- F-V, P-1, and F-NET remain separate activation gates; platform network
  capability is not treated as removed.

