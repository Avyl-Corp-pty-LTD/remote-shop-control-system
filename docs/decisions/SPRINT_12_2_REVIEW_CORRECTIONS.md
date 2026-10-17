# Sprint 12.2 — Independent Review Corrections

This addendum records targeted implementation dispositions. It does not change Sprint 12.1 read-model contracts or business truth.

## Owner session authority

The Owner Home's displayed session state, selected session identity, closing prerequisites, and visibility of existing closing-support controls come from `owner_session_windows`. The existing session hook remains an execution/refetch mechanism for already-supported mutations; its local projection is not displayed or used to gate Owner controls.

## Owner Expense Attention

`OwnerExpenseAttention` is retired from the production Owner routes and remains unmounted. Sprint 12.2 uses shop-wide canonical Attention as the single operational Attention surface. The legacy expense list contains per-expense detail fields, but those are not required to operate the frozen 12.2 read-only Owner surface; rendering it alongside shop-wide Attention would create a second attention list and count source. No new read model or duplicate expense alert was added.

## Attention filters deferred by design

Severity, category, and effect-risk filters are not implemented in 12.2. The canonical `owner_attention_page` UI contract does not expose filter parameters, and client-side filtering of a cursor-paginated canonical list could hide rows while misrepresenting totals and page boundaries. Future filters require canonical server-side filter support.

## Bounded accepted-asOf bookkeeping

The accepted-asOf map remains in place for stale-response protection. In ordinary use, its keys are bounded in practice by active Owner query and cursor keys for the page session. The unused `ownerCursorKey` identity helper was removed; no architecture change was made.

## Bundle warning

The existing main-chunk warning above 500 kB is accepted as informational for this correction pass. Owner pages are separately chunked; no bundle optimization was undertaken.

## Final targeted corrections

- Successful Resume and exception close invalidate the active auth-generation-scoped Owner session, Home, and Cash reads directly dependent on the transition. The Sprint 11.5 browser fixtures now return canonical `owner_session_windows` responses and assert the resulting UI state.
- Home labels its Sales card as Today and groups average/payment mix under Last 7 trading sessions, with links to those same Sales windows.
- Cash review state `NOT_APPLICABLE` is shown as “Not applicable,” distinct from an unreviewed state.
- The Attention navigation badge uses the shared canonical Attention response in both phone navigation and the desktop rail. Its number has a screen-reader phrase, while request failure uses an announced unavailable marker rather than zero.
