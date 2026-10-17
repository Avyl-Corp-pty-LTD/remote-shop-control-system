# Sprint 12.3 — Controls, Hardening & Regression — Design Decisions (Historical Design Record)

**Current status:** local Sprint 12.3 implementation and review **PASSED**. Hosted Realtime verification is **DEFERRED — PRE-LAUNCH GATE** because no dedicated RCSS Hosted Development project is available within the currently approved budget. Section 23 and [`docs/operations/SUPABASE_ENVIRONMENTS.md`](../operations/SUPABASE_ENVIRONMENTS.md) record the current closure status.

**Design-phase status:** design corrected after independent adversarial review (HIGH 1, MEDIUM 2, LOW-A 3, LOW-B 2, LOW-C 1). The statements below describing unrun tests, migration count, and worktree size are historical design-phase evidence, not the current implementation or verification status.

**Design-phase baseline:** branch `main`; HEAD `11a674ee2962c2f9711b3b99a8ed48e3fc009d99`; 82 migrations; Sprint 12.0–12.2 work was cumulative and uncommitted (63 working-tree entries); nothing staged. `git diff --check` was clean.

**Evidence labels.** `[V]` verified by reading repository source in this pass. `[D]` taken from an earlier decision record. `[N]` a new decision in this document. `[T]` planned test, not yet written. Nothing in this document is PROVEN by a test run.

---

## 1. Correction index

| Finding                                            | Closed by                                                                                                                             | Section |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| H1 Resume can cancel a newer closing attempt       | Server attempt-bound Resume; unsafe one-argument path removed                                                                         | 4, 12   |
| M1 Historical A4 lacks canonical evidence          | Owner-only subject-addressed read; control gated on it                                                                                | 5, 12   |
| M2 Owner mutations can pause offline and auto-fire | `networkMode: 'always'` plus a live online guard on every Owner mutation path; stock decision no longer writes a local intent offline | 6       |
| L-A1 Attention paging must reset after review      | Exact reset sequence                                                                                                                  | 7       |
| L-A2 Local loaders need explicit refresh           | Per-control success and read-failure handling                                                                                         | 8       |
| L-A3 Recovery metadata carries an actor UUID       | Disposition and storage-scan scope                                                                                                    | 10      |
| L-B1 Activity invalidation only with a source      | Corrected matrix verified from the Activity SQL                                                                                       | 11      |
| L-B2 Realtime breadth                              | Dependency set derived from read SQL, with reasons                                                                                    | 9       |
| L-C1 Responsive dual host                          | UX-only suppression; shared intent identity; tests                                                                                    | 7.3     |

Everything else in the Sprint 12.3 design stands unchanged: the cash-review lifecycle, accounting neutrality, command identity and idempotency, the authority model, and the Realtime role (invalidation only).

---

## 2. Purpose, principles and non-goals (unchanged)

The Owner Dashboard is an exception-first control surface over canonical shop truth. It is not a second accounting system. Realtime never becomes business truth. The UI never derives a money, stock, credit or session value, and UI hiding is not authorization.

12.3 adds no accounting adjustment, deposit evidence, credit administration, customer detail, report system, profit or margin figure, Worker permission, offline Owner mutation, notification system, second Attention source or duplicate dashboard aggregate.

---

## 3. Verified facts the corrections rely on

| #   | Fact                                                                                                                                                                                                                                                                                                                                                                                                                                            | Source                                                                             |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| V1  | The closing attempt is the `shop_session_state_history.seq` of the `to_state='closing'` row. Cash and stock counts reference it by foreign key `(session, shop, closing_attempt_seq, 'closing')`, and `cash_count_view.is_current_attempt` and `get_session_close_prerequisites` both use `max(seq)` of that row.                                                                                                                               | `cash_foundation.sql:94`, `cash_rls_policies.sql:24-30`, Sprint 11.5 prerequisites |
| V2  | `public.resume_shop_trading(uuid)` is a SQL wrapper over `private.transition_session_for_actor(session,'closing','active')`, granted to `authenticated`. It has no attempt argument.                                                                                                                                                                                                                                                            | `business_session_functions.sql:131`, `:145`                                       |
| V3  | `private.transition_shop_session` (Sprint 12.0 body) takes shop `NO KEY UPDATE` (L4), session `UPDATE` (L5), membership `SHARE` (L1), checks Owner for `closing→active`, then checks state. It is also used by `begin_shop_closing_v2` and the close paths.                                                                                                                                                                                     | `20261029010000…sql:7-44`                                                          |
| V4  | `begin_shop_closing_v2` passes a transaction-local setting (`avyl.blind_contract`) into the same transition function and clears it afterwards.                                                                                                                                                                                                                                                                                                  | `20261028017000…sql:294-303`                                                       |
| V5  | `close_shop_session_with_exception` already raises `attempt_stale` and `missing_items_changed`, and replays by `close_id` plus request hash.                                                                                                                                                                                                                                                                                                    | `20261028036000…sql:175-180`, `20261028035000…sql:374+`                            |
| V6  | `owner_cash_summary` returns only the current session's effective-tip count. `review` has `status` and `disposition` and no revision. A4 covers every effective non-zero count in any session or attempt.                                                                                                                                                                                                                                       | `20261030010000…sql:384-427`, `:651-657`                                           |
| V7  | `get_cash_variance_review_state` returns `revision`, `disposition`, `status`, `actor_user_id`, `recorded_at`, `supersedes_revision`. The command ledger stores the same object as an immutable snapshot.                                                                                                                                                                                                                                        | `20261029010000…sql:205-227`, `:73-85`                                             |
| V8  | Activity sources: session state history, sales, expenses, bank deposits, cash counts, stock counts, stock reconciliation decisions, credit repayments, stock threshold history, session closes, cash variance reviews, operations (selected states). There is no product, price, supplier or catalogue source.                                                                                                                                  | `owner_activity_page`, `20261030010000…sql:830-860`                                |
| V9  | Session-dependent reads: `owner_session_windows`; `owner_cash_summary` (current session, closing quality); Attention A3/A2 (`s.state='closing'`); `owner_stock_summary` (`count_state` from `v_session_state<>'CLOSING'`); `owner_sales_summary` (session `state`, `inProgress`, TODAY window); `owner_credit_summary` (`repaymentsCurrentSessionCents` uses the current session id). `owner_freshness_summary` has no session-state reference. | same file                                                                          |
| V10 | TanStack Query 5.90.11 mutations default to `networkMode: 'online'`: a mutation started while offline is paused and runs on reconnect. `useShopSession`'s `useMutation` sets no `networkMode`; its online check is inside `mutationFn`, which does not run while paused.                                                                                                                                                                        | `useShopSession.ts`, `package.json`                                                |
| V11 | `OwnerStockReconciliation.decide()` has no online check, and its buttons are not disabled offline. It calls `runInventoryAttempt`, which writes `PREPARED` then `SUBMITTED` records to IndexedDB before the transport call. A failed transport leaves an unresolved `SUBMITTED` attempt. Nothing resends: `recoverStockReconciliation` only reads `get_stock_reconciliation_status`.                                                            | `OwnerStockReconciliation.tsx`, `inventory-attempts.ts:410-432`                    |
| V12 | `OwnerStockPage.saveThreshold` has no online check. Its success reload `setRows(await loadStockProducts…)` sits inside the same `try` as the RPC, so a reload failure reports "not saved". `CatalogueWorkspace.mutate` does `await action(); await refresh();` in one `try` and gates on a render-time `canWrite`. `OwnerStockReconciliation.decide` does the same with `refresh()`.                                                            | those files                                                                        |
| V13 | `OwnerAttentionPage` keeps `firstSnapshot`, `pages` and `notice` in React state outside the query cache, and renders both `AttentionRows` and `AttentionMasterDetail` at once (CSS chooses the visible one).                                                                                                                                                                                                                                    | `OwnerPages.tsx:705-810`, `:218-375`                                               |
| V14 | `InventoryAttemptRecoveryRecord` keeps shop, attempt and operation ids, `originActorId`, `deviceId`, state, timestamps and a safe status code. `InventoryOperationAttemptRecord` also keeps the semantic payload (for the reconciliation decision: ids and stock quantities, no money or customer data). The actor id is used only as a lookup key and is never rendered.                                                                       | `database.ts:132-180`, recovery panel                                              |
| V15 | About 45 existing test call sites across seven integration scripts, six pgTAP calls, the e2e stub, one local fault wrapper (`resume_shop_trading_while_holding_session_local`), one ACL manifest row (`130_credit_hardening.test.sql:280`) and `database.types.ts` use the one-argument `resume_shop_trading`.                                                                                                                                  | `grep` over `scripts`, `supabase`, `tests`, `apps`                                 |

---

## 4. H1 — Server-enforced, attempt-bound Resume

### 4.1 The race (old behaviour)

`resume_shop_trading(session)` distinguishes `ACTIVE` from `CLOSING` but not one closing attempt from the next. Interleaving that defeats it:

1. Owner tab A reads closing attempt N and arms Resume.
2. Owner tab B resumes (N is cancelled), then a Worker begins closing again (N+1).
3. Tab A sends Resume. The session is `CLOSING`, so the server cancels N+1, which the Owner never reviewed.

### 4.2 Frozen invariant

**An Owner Resume command formed against closing attempt N must never transition closing attempt N+1.** Client pre-flight is UX only. The correctness boundary is the server comparison under the session row lock.

### 4.3 Interface `[N]`

```
public.resume_shop_trading(
  p_session_id                  uuid,
  p_expected_closing_attempt_seq integer
) returns public.shop_sessions
```

- `integer` matches `closing_attempt_seq` on every count table and `shop_session_state_history.seq`.
- SECURITY DEFINER, `search_path = ''`. `EXECUTE` is granted to `authenticated` only; revoked from `public`, `anon` and `service_role`.
- The old `public.resume_shop_trading(uuid)` is **dropped** in the same migration (section 12.3). It is not kept as a delegating wrapper, because a one-argument path that derives the attempt itself is the bypass.

### 4.4 Mechanism: the guard lives inside the existing transition `[N]`

The public function validates its arguments, sets a transaction-local setting `avyl.resume_expected_attempt` (the same pattern as `avyl.blind_contract`, V4), calls `private.transition_session_for_actor(session,'closing','active')`, and clears the setting. The guard is added to `private.transition_shop_session` (replaced with `create or replace`, same signature, so every ACL and manifest that names it is unaffected):

```
… L4 shop NO KEY UPDATE, L5 session UPDATE, L1 membership SHARE   -- unchanged
… Owner check for closing→active                                  -- unchanged, first
… state <> expected_from → illegal_transition                     -- unchanged
if expected_from='closing' and target_state='active' then          -- NEW
   expected := the setting, parsed as a positive integer, else closing_attempt_required
   live     := max(seq) of history rows for this session with to_state='closing'
   if live is distinct from expected then raise attempt_stale
end if
… update state, insert history                                    -- unchanged
```

Why here: the comparison runs while the session row is locked, so no Worker transition can interleave between comparison and update. Both `begin_shop_closing_v2` and Resume need L4 and L5, so they are mutually exclusive. It also fails closed for any other caller: a `closing→active` transition without the setting raises `closing_attempt_required` and changes nothing.

### 4.5 Server order and outcomes

| Step | Check                                                      | Failure                                                                                                 |
| ---- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1    | `auth.uid()` present                                       | `not_authorized` (42501)                                                                                |
| 2    | Arguments non-null; expected attempt ≥ 1                   | `invalid_resume_command` (22023), no lock taken                                                         |
| 3    | Session and active membership resolve in the caller's shop | `session_not_found` or `not_authorized`, identical to the existing wrapper (anti-enumeration preserved) |
| 4    | Lock order L4 → L5 → L1 (unchanged)                        | n/a                                                                                                     |
| 5    | Caller is Owner                                            | `not_authorized`, before any state or attempt information is read                                       |
| 6    | Live state is `CLOSING`                                    | `illegal_transition`                                                                                    |
| 7    | Live attempt equals expected                               | `attempt_stale` (P0001)                                                                                 |
| 8    | Transition `CLOSING → ACTIVE`, one history row             | accepted                                                                                                |

Steps 6 and 7 are ordered state first: an `ACTIVE` or `CLOSED` session is `illegal_transition`, never `attempt_stale`. A raised exception aborts the transaction, so a stale call changes no state and writes **no** history row. No ledger table is added for Resume.

### 4.6 Stale code `[N]`

`attempt_stale` is reused rather than a new `closing_attempt_stale`. It is the code `close_shop_session_with_exception` already raises for the same meaning (V5), so the client has one mapping for both Owner closing commands.

### 4.7 Closing context read `[N]`

Resume must carry the attempt from the same canonical read that renders the control, and that read must work in every shop. `get_session_close_prerequisites` and the A3 item only exist where the closing regime is active, and `owner_session_windows` does not expose the attempt. The migration therefore adds one small read:

```
public.owner_closing_context(p_shop_id uuid, p_session_id uuid) returns jsonb
  → { asOf, sessionId, state, closingAttemptSeq | null, closingStartedAt | null }
```

- Owner-only (`private.require_owner_dashboard`). `STABLE`. Session not in the shop raises `session_not_found`.
- `closingAttemptSeq` and `closingStartedAt` are non-null only when `state = 'CLOSING'`, taken from the latest `to_state='closing'` history row.
- No actor, no counts, no prerequisites. Prerequisites stay a separate read used by exception close.

### 4.8 Client behaviour

- The Resume control renders only from a successful, accepted `owner_closing_context` snapshot showing `CLOSING`. The confirmation shows "Closing started at <time>" so the Owner can identify what is being cancelled.
- Opening the confirmation captures `(sessionId, attemptSeq)` from the displayed snapshot. The command sends exactly that attempt. If the context refetches to a different attempt or state while the confirmation is open, the confirmation is discarded and the Owner must confirm again.
- Confirmation is an inline control, not `window.confirm` (the existing e2e dialog hooks are updated in the same change).
- `attempt_stale` → "A new closing attempt started. Review it before resuming." Then refetch the closing context, session windows and prerequisites, discard the confirmation, and require a new deliberate confirmation. **No automatic retry.**
- Mutation `retry: false`.

### 4.9 Unknown outcome (frozen)

Resume has no command identity, so the client never calls it again to find out what happened. After a timeout or network ambiguity it reads the closing context and session windows:

| Canonical result             | Display                                                 | Next action                         |
| ---------------------------- | ------------------------------------------------------- | ----------------------------------- |
| `ACTIVE`                     | "Trading resumed." (neutral; no claim about who did it) | none                                |
| `CLOSING`, same attempt      | "Not confirmed. The session is still closing."          | A fresh deliberate Resume           |
| `CLOSING`, different attempt | the `attempt_stale` message                             | Review, then confirm again          |
| `CLOSED`                     | the canonical closed state                              | none                                |
| Read fails                   | "We couldn't check the session. Try again."             | A read-only **Check status** button |

### 4.10 Required concurrency tests `[T]`

Deterministic sequential (pgTAP `380`, plus the API suite):

1. Fixture: Owner O, Worker W, session S active. W begins closing: attempt N. O reads N.
2. **Positive control:** O calls `resume(S, N)`; it succeeds, and exactly one `closing→active` history row is added.
3. W begins closing again: attempt N+1 (> N).
4. O sends the stale `resume(S, N)`. Assert: raises `attempt_stale`; state is `CLOSING`; live attempt is N+1; **history row count unchanged** and no new `closing→active` row; cash count, movement, deposit and close tables unchanged (row counts and a digest); then W submits a cash count for N+1 and it is accepted.
5. **Second positive control:** `resume(S, N+1)` succeeds.

True race (integration harness): hold the session lock with the existing `begin_shop_closing_while_holding_session_local` fault function (attempt N+1 being created), send the stale Resume(N) while it is held, release, and assert the Resume returns `attempt_stale` and the session is `CLOSING` at N+1. The fault wrapper `resume_shop_trading_while_holding_session_local` in `supabase/local/inventory-faults.setup.sql` is redefined over the two-argument signature.

**The test must fail if the comparison is removed.** With the comparison removed, step 4 transitions N+1 to `ACTIVE` and the state, history and live-attempt assertions fail.

---

## 5. M1 — Historical cash discrepancy evidence

### 5.1 Three separate things (not merged in client state)

| Concern        | Read or command                                | Answers                                                   |
| -------------- | ---------------------------------------------- | --------------------------------------------------------- |
| Subject        | `owner_cash_variance_subject` (new, read-only) | "What cash discrepancy is this?"                          |
| Review state   | `get_cash_variance_review_state` (existing)    | "What is its current revision and disposition?"           |
| Review command | `review_cash_variance` (existing)              | "Apply REVIEWED or REOPENED against expected revision R." |

Each has its own query key and its own staleness rule: subject by `asOf`, review state by revision (a lower revision never replaces a higher one), command results never written to cache.

### 5.2 The subject read `[N]`

```
public.owner_cash_variance_subject(p_shop_id uuid, p_cash_count_id uuid) returns jsonb
```

SECURITY DEFINER, `STABLE`, `search_path = ''`. It calls `private.require_owner_dashboard(p_shop_id)` first.

| Field                                            | Source                                                                                                                                                    | Notes                                                                                                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `asOf`                                           | `clock_timestamp()`                                                                                                                                       | monotonic acceptance                                                                                                                                 |
| `countId`, `sessionId`, `closingAttemptSeq`      | `cash_counts`                                                                                                                                             | exact identity                                                                                                                                       |
| `businessDate`, `sessionOrdinal`                 | `shop_sessions`                                                                                                                                           | ordinal may be null (legacy order)                                                                                                                   |
| `countedCents`, `expectedCents`, `varianceCents` | stored `cash_counts` columns, `::text`                                                                                                                    | exactly the columns `cash_count_view` exposes; nothing is recomputed. `expectedCents` and `varianceCents` are null when there was no expected basis. |
| `recordedAt`                                     | `cash_counts.recorded_at`                                                                                                                                 | the count time                                                                                                                                       |
| `effective`                                      | no successor names this count (`supersedes_count_id`)                                                                                                     | the predicate A4 and the review command use                                                                                                          |
| `reviewable`                                     | `effective` and expected non-null and variance non-null and non-zero                                                                                      | subject-level eligibility only                                                                                                                       |
| `ineligibleReason`                               | first match of `SUPERSEDED`, `NO_EXPECTED_BASIS`, `ZERO_VARIANCE`, else null                                                                              | same order the command uses                                                                                                                          |
| `attemptStatus`                                  | `CLOSED_SESSION` if the session is closed; `CURRENT_ATTEMPT` if the session is closing and this attempt is the latest closing row; else `ABORTED_ATTEMPT` | context only; no authority                                                                                                                           |

**Never returned:** `actor_user_id` or any attribution, operation id, basis amounts, movement totals, notes, review rows, customer data, ledger payloads, raw accounting rows.

### 5.3 Authority and privacy

| Caller                                                                                | Result                                                                                           |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Active Owner of `p_shop_id`, count in that shop                                       | The object above                                                                                 |
| Worker, revoked Owner, never-member, `anon`, `service_role` (no `auth.uid()`)         | `not_authorized` (42501)                                                                         |
| Owner of another shop passing the **foreign** shop id                                 | `not_authorized`                                                                                 |
| Owner passing **their own** shop id with a count id from another shop, or a random id | `subject_not_found` (P0002), identical for both, so existence in another shop is never disclosed |

### 5.4 Canonicality and eligibility (deterministic)

- Expected basis absent → `expectedCents` and `varianceCents` are null, `reviewable=false`, reason `NO_EXPECTED_BASIS`. (This also removes the Cash page's "Not reviewed" mislabel for a null variance.)
- Variance zero → `reviewable=false`, reason `ZERO_VARIANCE`.
- Superseded → still readable for history; `effective=false`, `reviewable=false`, reason `SUPERSEDED`. The command stays authoritative: it returns `subject_not_found` for a superseded count.
- The read is advisory for display. The server re-checks everything when the command runs.

### 5.5 Historical review UI

The Attention A4 detail host uses the subject read.

- **Evidence block:** business day and session ordinal; closing attempt and its status ("from a cancelled closing attempt" for `ABORTED_ATTEMPT`); Expected cash; Counted cash; Difference (SHORT or OVER, exact); recorded time.
- **Then** review state and the action.
- **Gate:** the Review or Reopen button renders only when (a) the subject read succeeded, (b) its `countId`, `sessionId` and `closingAttemptSeq` equal the A4 item's `canonicalRef`, (c) its `varianceCents` equals the A4 item's `amountCents` (an anomaly fails closed), (d) `reviewable` is true, (e) the review-state read succeeded and (f) the app is online. The command's session and attempt arguments are taken from the validated subject read.
- **Subject read unavailable, mismatched or malformed:** "Cash difference details are unavailable." plus a read-only **Try again**. No Review button. The component never substitutes the Cash page's current count, current-session expected cash or any cached unrelated amount.
- `reviewable=false`: show the reason as plain text ("Replaced by a newer count", "Not applicable — no expected amount", "Not applicable — counted cash matched expected") and no action.

### 5.6 Current Cash page host

The same `CashVarianceReview` component is mounted for `latestCount.countId`, using the same subject and review-state reads, so current and historical review cannot diverge. The Cash page keeps showing amounts from its own summary (no second derivation); the component supplies only gating and the review state.

### 5.7 Review UI states (unchanged from the approved design)

UNREVIEWED → **Mark as reviewed** (no confirmation). REVIEWED → **Reopen review** (inline two-step confirm). REOPENED → **Mark as reviewed**. NOT_APPLICABLE and superseded → no action. No note input in 12.3 (no canonical read returns the note, and review rows are immutable). Result mapping, focus, busy and success wording are as in the approved design, with the additions in sections 6 to 8.

### 5.8 Command identity `[approved]`

An in-memory intent registry maps `(shop, authGeneration, count, disposition, expectedRevision)` to one `review_command_id`. It is not persisted (no `localStorage`, `sessionStorage` or IndexedDB). It is reused on every retry of the same mounted intent and cleared on any terminal outcome or account change. A new deliberate review or reopen is a new intent and gets a new id. Because the registry is module-level, two mounted hosts for the same subject share one id.

---

## 6. M2 — Owner mutations never auto-fire after reconnect

### 6.1 Frozen invariant

**An Owner action initiated while offline fails immediately and does not execute when connectivity returns.** There is no Owner offline queue, no persistent command intent, and no automatic retry.

### 6.2 Rules

- **TanStack mutations** (cash review and reopen, Resume, and the shared session hook): `networkMode: 'always'` and `retry: false`. The first statement of `mutationFn` is `assertOwnerOnline()`, which reads the live state when invoked (current `navigator.onLine` and the latest access capabilities through a ref, not a render closure) and throws `owner_offline` immediately.
- **Direct RPC paths** (exception close, stock threshold, catalogue, stock reconciliation): the handler calls `assertOwnerOnline()` immediately before the RPC, and before any local IndexedDB write. Disabling the button is a convenience, not the guard.
- A rejected offline attempt shows "Connect to make this change.", makes no RPC, writes nothing, and registers no intent. Reconnect does nothing. The Owner must click again.
- Read queries keep `networkMode: 'online'`; pausing reads is correct.

`useShopSession` also serves Worker session actions (open, activate, begin closing, close). Setting `networkMode: 'always'` and the guard there gives the Worker the same fail-fast behaviour and expands no Worker authority.

### 6.3 Audit of every Owner mutation path

| Control                                   | Path today                                                                                                | Offline today                                                                                                         | Fix                                                                                                                                                      |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cash review, reopen                       | not built                                                                                                 | n/a                                                                                                                   | New hook: `networkMode: 'always'`, guard, shared intent registry                                                                                         |
| Resume                                    | `useShopSession` (TanStack, default network mode); button disabled by `isOnline`                          | A call that races a connectivity change is paused and fires on reconnect (V10)                                        | `networkMode: 'always'`, guard inside `mutationFn`                                                                                                       |
| Exception close                           | direct RPC in handler; button disabled by `isOnline`; handler unguarded                                   | RPC attempt only                                                                                                      | Guard before the RPC                                                                                                                                     |
| Stock reconciliation decision             | direct, through `runInventoryAttempt`                                                                     | Writes `PREPARED` and `SUBMITTED` local records before any network call, leaving a persistent unresolved intent (V11) | Guard **before** `runInventoryAttempt`; disable buttons offline. No resend path exists, so nothing auto-fires; the defect is the persistent local intent |
| Threshold set and clear                   | direct RPC, no guard, buttons not disabled                                                                | RPC attempt only                                                                                                      | Guard; disable buttons offline                                                                                                                           |
| Catalogue create, rename, price, activate | direct RPC through `mutate()`; buttons disabled by a render-time `online`; `canWrite` is a render closure | stale closure possible                                                                                                | Guard at the top of `mutate()`, which all four share                                                                                                     |

Local-only actions on the Owner's own attempts (closing a never-sent attempt, checking status) are not Owner mutations of shop truth and are unchanged.

### 6.4 Offline regression tests `[T]`

Shared pattern for each family: start online, render the action, go offline (`context.setOffline(true)`), invoke the action, assert the immediate offline message, restore connectivity, wait, assert **no RPC call and no new IndexedDB attempt record**, then confirm a new deliberate click does execute.

- **Infrastructure proof (unit):** with TanStack's `onlineManager.setOnline(false)`, a mutation using the shared hook rejects at once with `owner_offline`; after `setOnline(true)` the RPC spy has zero calls. Reverting to `networkMode: 'online'` fails this test.
- **Path proofs (browser):** session mutation (Resume), cash review, stock control (reconciliation, which also asserts no new row in `inventoryOperationAttempts` or the recovery index; plus one threshold case), catalogue (one representative mutation through the shared `mutate()`). One test per family; no duplicates.

---

## 7. Attention list reset, focus and dual host

### 7.1 Reset sequence after a successful review (L-A1)

On `ACCEPTED`, or on a stale-type rejection after the canonical review state has been refetched (canonical state is known to have changed):

1. Invalidate the Attention prefix `['owner', shopId, generation, 'attention']`, covering the `{limit:5}`, `{limit:50}` and cursor variants.
2. Explicitly clear the page's local state: `firstSnapshot`, appended `pages`, the changed-totals `notice`, and the derived cursor (it is read from the last loaded page, so clearing the pages clears it).
3. Mark the list "settling": the reviewed row stays visible with an "Updating…" marker until the first-page refetch resolves. The row is **never removed locally**.
4. Rebuild the list from the first-page canonical response (accepted only if its `asOf` is not older than the last accepted).
5. If the selected item no longer exists, select the item now at the same index (clamped), or the first, or the empty state.
6. Move focus: to the heading of the newly selected item (programmatic focus on a `tabIndex=-1` heading), or to the "No open attention items" message when the list is empty, and announce "Cash difference marked reviewed. N items need action." in the polite status region.

On a **transport failure or unknown outcome** the list is not reset and no item is removed: only the Attention prefix is invalidated and the review state is reconciled. The pinned-snapshot "Updates available" banner is the existing mechanism that applies if canonical data changed.

If the settling refetch fails, the item stays, with "Couldn't refresh. Refresh" (a read), and the review control shows the canonical review state from its own read.

### 7.2 Where reset applies

Only the Attention page owns pinned and paged state. Actions taken on Home or Cash invalidate the cache prefix (so the Home preview and the navigation badge update), and a later visit to the Attention page starts from fresh component state.

### 7.3 Responsive dual host (L-C1)

- Suppression of duplicate controls is **UX only**. The concurrency authority is the server: stale-revision rejection and the subject lock.
- Both layouts remain mounted. The hidden layout is `display: none` (and `inert`), so it is out of the tab order and the accessibility tree.
- Busy state is shared through the mutation key (`useIsMutating`), and both hosts share one in-memory intent id, so even a double submission across hosts carries one command identity and is deduplicated by the server.
- Tests `[T]` at 390 px and 1280 px: exactly one visible, focusable **Mark as reviewed** per subject; activating it marks the control busy in the other host; a double click results in one accepted command (or two identical command ids); after removal focus lands on the next valid item heading; master-detail selection falls to the next item; axe passes on both layouts.

---

## 8. Local loaders after a canonical success (L-A2)

TanStack prefix invalidation does not refresh component-local loaders. Each existing control gets two **independent** steps after the RPC returns success: (1) Owner-module invalidation (fire and forget), (2) a component-local reload in its own `try`. Server success is canonical and is reported first. A reload failure never re-runs the mutation and never reports "not saved".

| Control                                   | Local reload (own `try`)                                                              | Owner-module invalidation                                                                          | On reload failure                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Threshold save or clear                   | Product rows (`loadStockProducts`)                                                    | stock, attention, home, activity. Skipped for `unchanged`.                                         | "Threshold saved, but the list couldn't refresh." plus **Refresh**, which re-runs the loaders only |
| Reconciliation decision                   | `refresh()` (counts and recovery list) on a terminal result; none on `unknown`        | accepted: stock, attention, home, activity. Rejected or needs-attention: attention, home, activity | "Decision recorded, but the list couldn't refresh." plus **Refresh**                               |
| Catalogue create, rename, price, activate | Catalogue `refresh()`; price history reload when the selected product's price changed | see section 11                                                                                     | "Saved, but the catalogue couldn't refresh." plus **Refresh**                                      |

The order is: RPC success → success message → invalidation → local reload. Invalidation is not blocked by the reload.

---

## 9. Realtime — invalidation only (L-B2)

**Role (unchanged):** Realtime signals "canonical server state may have changed" and nothing else. The handler takes no payload argument, never calls `setQueryData`, and never uses event order as truth. Correctness is: event → debounced invalidation → canonical RPC read → strict parse → `asOf` monotonic acceptance.

**Source:** the one existing table `shop_session_visibility_signals` (insert-only, trigger-written on session state history, RLS `is_active_shop_member`, in the `supabase_realtime` publication). One shop-scoped channel is sufficient. No new signal tables (no trigger on the hot Sales, cash or offline-ingestion write paths).

**Channel lifecycle:** one channel named for shop and generation, mounted in `OwnerShell`; filter `shop_id=eq.<shop>`; a generation recheck against a ref at event time so a late event from a previous shop or generation is ignored; `removeChannel` on any change of shop, generation, role or online state and on sign-out; debounce about 300 ms; `cancelRefetch: false`; one invalidation on every `SUBSCRIBED` (covers missed events after a reconnect); `CHANNEL_ERROR` and `TIMED_OUT` change nothing visible; the 60-second poll, focus and reconnect refetch in `useOwnerRead` remain the fallback.

**Invalidation set, derived from the read SQL (V9):**

| Module    | Dependency on a session-state signal                                                               |
| --------- | -------------------------------------------------------------------------------------------------- |
| session   | The windows and current session                                                                    |
| home      | Composes the modules below                                                                         |
| cash      | Current session id; closing-dependent quality and `possibleUnsynced`                               |
| attention | A3 and A2 items depend on `state='closing'`                                                        |
| stock     | `countState` depends on whether the current session is `CLOSING`                                   |
| activity  | Session state history is an Activity source                                                        |
| sales     | Session `state`, `inProgress`, and the TODAY window (label and window only; bounded)               |
| credit    | `repaymentsCurrentSessionCents` follows the current session id, which changes when a session opens |

**Not invalidated:** freshness (no session-state reference). This differs from the brief's "likely" list in one place: Credit is included, because its read SQL has a verified dependency on the current session identity and the value is displayed on the Credit page. Only active queries refetch, so the breadth is bounded. Sales and Credit are the narrowest dependencies and are retained for correctness of a displayed value, not simplicity.

**Not subscribed, with reasons:** cash counts, reviews, operations, Sales and stock have no safe signal table. Adding one means a migration plus a trigger on high-frequency write paths. Their staleness window is the 60-second poll plus focus refetch.

**Hosted publication gate (verification debt):** before release, confirm in the hosted project that `public.shop_session_visibility_signals` is in the `supabase_realtime` publication. The migration adds it only when the publication exists.

**Tests `[T]`:** a handler that ignores its argument and never writes the cache (spy on `setQueryData`); an event from a previous shop or generation does not invalidate the new shop; the channel is removed on account switch; `SUBSCRIBED` after reconnect invalidates once; duplicate events cause one refetch; an older response after a newer one is discarded.

---

## 10. Privacy and storage (L-A3 and review-state actor filtering)

- **Actor UUID in the review state and command result (V7).** The server payload contains `actor_user_id`. The client parser for the review state and for the result's `current` lists the allowed keys and discards `actor_user_id`; the parsed object never carries it into a query cache, a component or storage. A server-side strip of the read was considered and rejected as incomplete: the immutable command ledger replays the same snapshot, which cannot be changed. The **subject** read schema is `.strict()`, so any extra key, including an actor key, is rejected.
- **Stock recovery metadata (V14).** Accepted by design: shop id, opaque operation and attempt ids, origin actor UUID, device id, state, timestamps and a safe status code, retained only for recovery. The actor UUID is a lookup key only; it is never rendered or logged as an identity. The attempt record's semantic payload (reconciliation: ids and stock quantities) contains no money, customer identity, credential or ID document data. Verification item for implementation: confirm whether the payload is retained after a terminal result and record the answer in the trace.
- **Storage scan scope.** The existing Owner storage test walks every IndexedDB database and store. It is extended to (a) run after the controls have been used (a stock decision, a threshold save, a review, a Resume stub), (b) assert the attempt and recovery stores contain only allow-listed keys, with no cents values, customer sentinels or tokens, (c) assert the review `command_id` and the `close_id` never appear in `localStorage`, `sessionStorage` or IndexedDB, and (d) assert the Owner's own UUID never appears in rendered Owner text.

---

## 11. Corrected post-mutation invalidation matrix (L-B1)

Columns: **A** TanStack module prefixes `['owner', shopId, generation, module]` (every key is scoped to shop and generation; Home is invalidated whenever a module it composes is); **B** component-local loader reload; **C** Attention page reset (only when the Attention page hosts the action); **D** review-state or subject refetch; **E** closing-context, prerequisites or close-result refetch. Activity appears only where V8 lists a source.

| Action and outcome                                                                                               | A                                                                                       | B                                                    | C               | D                                                         | E                                                        |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------- | --------------------------------------------------------- | -------------------------------------------------------- |
| Cash review or reopen, `ACCEPTED`                                                                                | cash, attention, home, activity (cash review source)                                    | none                                                 | reset           | review state `{countId}`                                  | none                                                     |
| Cash review, stale-type rejection (`disposition_stale`, `already_reviewed`, `not_reviewed`, `subject_not_found`) | cash, attention, home, activity                                                         | none                                                 | reset (after D) | review state, and subject when `subject_not_found`        | none                                                     |
| Cash review, unknown outcome                                                                                     | attention (prefix only)                                                                 | none                                                 | no reset        | review state (reconcile by replaying the same command id) | none                                                     |
| Resume, accepted                                                                                                 | session, home, cash, stock, attention, sales, activity (session history)                | none                                                 | n/a             | none                                                      | closing context; prerequisites cleared                   |
| Resume, `attempt_stale` or `illegal_transition`                                                                  | session, home, attention                                                                | none                                                 | n/a             | none                                                      | closing context, prerequisites                           |
| Resume, unknown                                                                                                  | none until reconciled; then as accepted or stale per section 4.9                        | none                                                 | n/a             | none                                                      | closing context, session windows                         |
| Exception close, accepted or replayed                                                                            | session, home, cash, stock, attention, sales, activity (session history, session close) | none                                                 | n/a             | none                                                      | close result, prerequisites cleared, closing context     |
| Exception close, `attempt_stale`, `missing_items_changed`, `no_exception_needed`, `session_already_closed`       | session, home, attention                                                                | none                                                 | n/a             | none                                                      | prerequisites, closing context, close result when closed |
| Threshold save or clear                                                                                          | stock, attention, home, activity (threshold history)                                    | product rows                                         | n/a             | none                                                      | none                                                     |
| Threshold `unchanged`                                                                                            | none (no canonical change)                                                              | none                                                 | n/a             | none                                                      | none                                                     |
| Reconciliation decision accepted                                                                                 | stock, attention, home, activity (decision source)                                      | counts and recoveries                                | n/a             | none                                                      | none                                                     |
| Reconciliation decision rejected or needs-attention                                                              | attention, home, activity (operation states)                                            | counts and recoveries                                | n/a             | none                                                      | none                                                     |
| Reconciliation decision unknown                                                                                  | none                                                                                    | none                                                 | n/a             | none                                                      | status check on request                                  |
| `create_product`                                                                                                 | stock, home                                                                             | catalogue                                            | n/a             | none                                                      | none                                                     |
| `set_product_active`                                                                                             | stock, attention, home                                                                  | catalogue                                            | n/a             | none                                                      | none                                                     |
| `rename_product`                                                                                                 | attention, sales (top-product names)                                                    | catalogue                                            | n/a             | none                                                      | none                                                     |
| `set_product_price`                                                                                              | none                                                                                    | catalogue, and price history of the selected product | n/a             | none                                                      | none                                                     |
| Realtime session signal                                                                                          | session, home, cash, attention, stock, sales, credit, activity                          | none                                                 | none            | none                                                      | closing context (if mounted)                             |

**No Activity invalidation** for create, activate, rename or price: V8 shows no source for them.

---

## 12. Server migration — narrow forward migration

### 12.1 File and rules

One new migration after `20261031010000`, for example `20261101010000_sprint_12_3_attempt_bound_resume_and_cash_subject.sql`. It does not edit any earlier migration, adds no table, and adds no schema change. It replaces and adds functions only.

### 12.2 Contents

| #   | Change                                                                                                                                                                                                          | Justification                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | `create or replace private.transition_shop_session` (same signature) = the Sprint 12.0 body plus the guard in section 4.4. All other behaviour, ordering, locking and messages are byte-for-byte the 12.0 body. | H1 boundary under the existing lock order                               |
| 2   | `drop function public.resume_shop_trading(uuid)`; `create function public.resume_shop_trading(uuid, integer)` as in 4.3; grants as in 4.3                                                                       | H1; removes the unsafe path                                             |
| 3   | `create function public.owner_cash_variance_subject(uuid, uuid)`                                                                                                                                                | M1                                                                      |
| 4   | `create function public.owner_closing_context(uuid, uuid)`                                                                                                                                                      | Attempt source for Resume in every shop; unknown-outcome reconciliation |
| 5   | `revoke all … from public, anon, service_role; grant execute … to authenticated` for items 2 to 4                                                                                                               | Same ACL pattern as the review function                                 |

### 12.3 Signature strategy and the bypass

Replace, not overload. After the migration there is **no** authenticated-callable `closing→active` path that accepts only a session id: the one-argument function does not exist; the private transition functions remain revoked from `public`, `anon` and `authenticated`; and the transition itself raises `closing_attempt_required` for any caller that did not supply an attempt. A stale old client therefore fails closed (a missing-function error), never open. Deploy the application and the migration together.

### 12.4 Required follow-through (mechanical, same change)

`database.types.ts` regenerated (`supabase:types:check`); the ACL manifest row in `130_credit_hardening.test.sql` updated; all existing one-argument call sites (V15) moved to a shared helper that reads the live attempt and passes it; the fault wrapper redefined; the e2e stub and `useShopSession` test updated. A missed call site fails loudly with a missing-function error.

### 12.5 Permanent server tests `[T]` (pgTAP `380` and the API suites)

**Resume:** correct attempt succeeds; stale attempt raises `attempt_stale`; N → N+1 interleaving and the held-lock race (section 4.10); a stale call writes zero history and changes no accounting digest; Worker denied (with a stale value too, to prove no attempt is disclosed before authority); revoked Owner denied; other-shop Owner gets the same error as an unknown session; `anon` has no `EXECUTE`; `service_role` is `not_authorized` (no `auth.uid()`); null, zero and negative expected attempts raise 22023 with no state change; an `ACTIVE` or `CLOSED` session raises `illegal_transition` (state is checked before attempt); `to_regprocedure('public.resume_shop_trading(uuid)')` is null; a structural scan finds exactly one `authenticated`-executable public function that performs `closing→active`; a direct `closing→active` through the private transition without the setting raises `closing_attempt_required`.

**Subject read:** active Owner of own shop succeeds; a historical subject (older session, different attempt) returns its own values, not the current count's; a current subject works; exact strings equal the `cash_count_view` row; null expected basis; zero variance; superseded subject is readable and not reviewable; Worker and revoked Owner denied; other-shop Owner gets `not_authorized` for the foreign shop id and `subject_not_found` (indistinguishable from an unknown id) for a foreign count with their own shop id; the key set is exactly the allow-list (no actor key, no customer fields); the function is `STABLE` and accounting digests are unchanged.

**Closing context:** Owner succeeds in a regime and a non-regime shop; attempt and start time are null when not closing; Worker, revoked Owner and other-shop Owner denied; key allow-list.

---

## 13. Authority matrix (changed and new rows)

| Action                 | Owner                   | Worker                                           | Revoked Owner                          | Other-shop Owner                                                         | `anon` / service                | Offline                | Stale           | Wrong subject       | Terminal                                    | Replay                                                                                      | Changed payload, same identity |
| ---------------------- | ----------------------- | ------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------ | ------------------------------- | ---------------------- | --------------- | ------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------ |
| **Resume(session, N)** | Yes if live attempt = N | `not_authorized` before state or attempt is read | `not_authorized` / `session_not_found` | `session_not_found` (same as unknown)                                    | no `EXECUTE` / `not_authorized` | Client rejects, no RPC | `attempt_stale` | `session_not_found` | `ACTIVE` or `CLOSED` → `illegal_transition` | Not idempotent. A second call is `illegal_transition` or `attempt_stale`; never blind-retry | n/a (no identity)              |
| **Subject read**       | Yes                     | `not_authorized`                                 | `not_authorized`                       | `not_authorized` (foreign shop id) / `subject_not_found` (foreign count) | `not_authorized`                | Read paused            | n/a             | `subject_not_found` | Superseded readable, `reviewable=false`     | n/a                                                                                         | n/a                            |
| **Closing context**    | Yes                     | `not_authorized`                                 | `not_authorized`                       | `not_authorized`                                                         | `not_authorized`                | Read paused            | n/a             | `session_not_found` | state shown                                 | n/a                                                                                         | n/a                            |

All other rows (cash review and reopen, exception close, stock and catalogue controls) are unchanged from the approved design.

## 14. Concurrency (changed and new rows)

| Scenario                               | Boundary                                         | Winner                        | Loser                                               | UI recovery                                          |
| -------------------------------------- | ------------------------------------------------ | ----------------------------- | --------------------------------------------------- | ---------------------------------------------------- |
| Resume(N) vs Worker beginning N+1      | Shop L4, session L5 (the guard runs under L5)    | Either order is deterministic | Resume(N) after N+1: `attempt_stale`, no transition | Refetch context, discard confirmation, confirm again |
| Resume(N) vs another Owner's Resume(N) | Same locks                                       | First                         | Second: `illegal_transition`                        | Refetch session                                      |
| Resume vs exception close              | Same locks                                       | First                         | `illegal_transition` / `session_already_closed`     | Refetch                                              |
| Review in two hosts or tabs            | Server subject lock; shared intent id in one tab | First                         | `disposition_stale` (or a replay of the same id)    | Refetch review state and Attention                   |

---

## 15. Failure and recovery (additions)

| Condition                                           | Behaviour                                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Offline click on any Owner control                  | Immediate "Connect to make this change."; no RPC; no local record; reconnect does nothing |
| Resume timeout                                      | Section 4.9 reconciliation; never a blind repeat                                          |
| Subject read fails or mismatches the Attention item | "Cash difference details are unavailable."; no Review button                              |
| Review-state read fails                             | Control disabled; read-only retry                                                         |
| Local reload fails after a canonical success        | "Saved, but … couldn't refresh." plus Refresh; the mutation is never repeated             |
| Membership revoked mid-session                      | `not_authorized` → access-lost state; no retry                                            |

---

## 16. Mutation and discriminating test matrix

Coverage: **PROVEN** = an existing permanent test asserts it (read, not run here); **PARTIAL**; **NOT COVERED** = new test required.

| #      | Invariant                                     | Broken behaviour                                             | Test that must fail                                                                                                                                                     | Coverage                                |
| ------ | --------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1      | A review changes no accounting value          | Review rewrites variance, count, movement, deposit or close  | `cash-api` before/after digest and pgTAP structural guards; new UI test: the request carries only the eight arguments and displayed amounts are unchanged after refetch | Server PROVEN; UI NOT COVERED           |
| 2      | Worker cannot review                          | Owner check removed                                          | `cash-api` Worker denial                                                                                                                                                | PROVEN                                  |
| 3      | Wrong-shop Owner fails                        | Shop binding removed                                         | `cash-api` foreign-Owner denial                                                                                                                                         | PROVEN                                  |
| 4      | Stale revision does not win                   | Check removed                                                | `cash-api`, `cash-concurrency`                                                                                                                                          | PROVEN                                  |
| 5      | No duplicate current state                    | Uniqueness or replay removed                                 | `cash-api` row count; `cash-concurrency`                                                                                                                                | PROVEN                                  |
| 6      | Changed command, same identity, fails         | Hash not compared                                            | `cash-api` conflict                                                                                                                                                     | PROVEN                                  |
| 7      | Review invalidates Attention                  | Prefix omitted, or exact key only                            | New browser test: badge, Home headline and both limit keys update                                                                                                       | NOT COVERED                             |
| 8      | Review invalidates Cash                       | Cash omitted                                                 | New browser test                                                                                                                                                        | NOT COVERED                             |
| 9      | A failed review keeps Attention               | Optimistic removal                                           | New UI test on rejected and transport-failure branches                                                                                                                  | PARTIAL (server writes no row on stale) |
| 10     | Realtime payload never becomes cache          | `setQueryData` from the event                                | New unit test with a cache spy                                                                                                                                          | NOT COVERED                             |
| 11     | Old-shop event cannot invalidate the new shop | Generation recheck removed                                   | New unit test with a mid-flight switch                                                                                                                                  | NOT COVERED                             |
| 12     | A stale response cannot overwrite a newer one | Comparison inverted                                          | `asOf` reads PROVEN (M12.2-03); review state by revision NOT COVERED (new)                                                                                              | Split                                   |
| 13     | Resume removes closing controls               | Controls stay                                                | Existing e2e (success); new stale and failed branches                                                                                                                   | PARTIAL                                 |
| 14     | No offline Owner auto-fire                    | `networkMode` restored to `'online'`, or guard removed       | Infrastructure unit test and four path tests (section 6.4)                                                                                                              | NOT COVERED                             |
| 15     | Revoked Owner cannot mutate                   | Role check removed                                           | Review: PROVEN (`cash-api`, race fix). Resume and exception close for a revoked **Owner**: new server tests                                                             | Review PROVEN; others NOT COVERED       |
| **16** | **Resume is attempt-bound**                   | Remove the expected-attempt comparison                       | N-bound Resume against live N+1 must raise `attempt_stale` and leave `CLOSING` at N+1 with unchanged history (section 4.10)                                             | NOT COVERED (new)                       |
| 17     | The attempt is mandatory                      | Setting not required (missing setting allowed)               | Direct private transition without the setting raises `closing_attempt_required`                                                                                         | NOT COVERED (new)                       |
| 18     | Authority precedes attempt disclosure         | Guard placed before the Owner check                          | Worker with a stale value gets `not_authorized`, not `attempt_stale`                                                                                                    | NOT COVERED (new)                       |
| 19     | State is checked before attempt               | Guard placed before the state check                          | `ACTIVE` session gets `illegal_transition`                                                                                                                              | NOT COVERED (new)                       |
| 20     | No unsafe legacy Resume                       | One-argument function restored or re-granted                 | `to_regprocedure` null; structural scan finds one executable resume path                                                                                                | NOT COVERED (new)                       |
| **21** | **Historical evidence is historical**         | Control uses the current Cash count or session expected cash | Fixture with a historical A4 count whose amounts differ from the current count; the UI must show the historical values                                                  | NOT COVERED (new)                       |
| 22     | Subject identity must match the item          | Identity cross-check removed                                 | Subject with a different `countId`, `sessionId`, `attemptSeq` or variance leaves the control hidden                                                                     | NOT COVERED (new)                       |
| 23     | No Review without evidence                    | Button shown when the subject read fails                     | Failed subject read → "Cash difference details are unavailable." and no button                                                                                          | NOT COVERED (new)                       |
| 24     | Non-reviewable subjects offer no action       | Label from `status` alone                                    | Null variance, zero variance and superseded subjects show no button                                                                                                     | NOT COVERED (new)                       |
| **25** | **Attention reset**                           | Appended pages or pinned snapshot left mounted               | A reviewed item that was on an appended page is gone after the settle and the list rebuilds from page one                                                               | NOT COVERED (new)                       |
| 26     | Unknown outcome does not reset or hide        | Reset on any settle                                          | Transport failure keeps the item and the pinned list                                                                                                                    | NOT COVERED (new)                       |
| **27** | **Local stock refresh**                       | Component reload omitted                                     | After a successful threshold save or reconciliation decision the old displayed data must not remain                                                                     | NOT COVERED (new)                       |
| 28     | A reload failure is not "not saved"           | Reload shares the RPC `try`                                  | Mock RPC success then loader failure → "Saved, but … couldn't refresh." and no second RPC                                                                               | NOT COVERED (new)                       |
| **29** | **Actor privacy**                             | Parser keeps `actor_user_id`                                 | Review-state parse output lacks the key; subject schema rejects it; rendered text and every storage area contain no actor UUID                                          | NOT COVERED (new)                       |
| 30     | Command ids are not persisted                 | Id written to storage                                        | Storage scan after a review and an exception close                                                                                                                      | NOT COVERED (new)                       |
| 31     | Exception close reuses its id for one intent  | `randomUUID()` per click                                     | Retry after a lost response sends the same `close_id`; a changed missing set or reason sends a new one                                                                  | NOT COVERED (new)                       |
| 32     | Offline reconciliation leaves no local intent | Guard after `runInventoryAttempt`                            | Offline click adds no `inventoryOperationAttempts` row                                                                                                                  | NOT COVERED (new)                       |
| 33     | Realtime set matches dependencies             | Set trimmed or widened without evidence                      | Unit test asserts the exact module list                                                                                                                                 | NOT COVERED (new)                       |
| 34     | Dual host                                     | Hidden host focusable, or separate busy state                | 390 px and 1280 px tests (section 7.3)                                                                                                                                  | NOT COVERED (new)                       |
| 35     | Activity invalidated only with a source       | Catalogue mutations invalidate Activity                      | Unit test on the matrix table                                                                                                                                           | NOT COVERED (new)                       |

---

## 17. Final cross-system regression (additions to the approved matrix)

Worker authority is unchanged by `networkMode: 'always'` on the shared session hook. The service worker keeps `runtimeCaching: []` (add a config-level guard). Sensitive customer identity remains outside persistent Owner caches. Owner mutations remain online-only with no queue. The Realtime event never carries or writes a value. All earlier Sprint 12.3 regression rows stand.

---

## 18. Implementation map

| Area        | Files                                                                                                                                                                                                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration   | one new file in `supabase/migrations/` (section 12)                                                                                                                                                                                                                                                               |
| Contracts   | `packages/sync-contracts/src/owner-dashboard.ts` (or `owner-controls.ts`): strict subject and closing-context schemas; review-state parser that discards the actor key; result schema; unit tests                                                                                                                 |
| Remote      | `apps/web/src/data/remote/owner-dashboard.ts`: subject, review-state and closing-context reads; review and Resume commands; `invalidateOwnerModules`; revision-monotonic acceptance; in-memory intent registry; `database.types.ts` regenerated                                                                   |
| Hooks (new) | `use-owner-mutation.ts` and `assert-owner-online.ts`; `use-owner-session-signal.ts`                                                                                                                                                                                                                               |
| UI          | New `CashVarianceReview.tsx`; edits to `OwnerPages.tsx` (A4 host, Cash host, Attention reset and focus, A3 routing), `OwnerShell.tsx`, `OwnerHomePage.tsx` (Resume, exception close), `OwnerStockPage.tsx`, `OwnerStockReconciliation.tsx`, `CatalogueWorkspace.tsx`, `useShopSession.ts`; styles in `global.css` |
| Tests       | New pgTAP `380`; updates to `session-api`, `cash-concurrency`, `inventory-api` and the other scripts with the shared Resume helper; `inventory-faults.setup.sql` wrapper; new browser spec for controls; updates to the Sprint 11.5 owner specs (inline confirm) and the storage scan                             |

---

## 19. Residual risks (after correction)

No BLOCKER, HIGH or MEDIUM architecture contradiction remains. **The Resume race is closed server-side and is not an accepted residual.**

| Level | Risk                                                                                                                                                                                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LOW   | Domains without a signal (cash counts, reviews, operations, Sales, stock) lag by up to 60 seconds plus focus refetch                                                                    |
| LOW   | Command ids are not durable across a full page reload; the Owner reconciles from canonical state and acts again with a fresh id                                                         |
| LOW   | Bounded, redundant invalidation (Sales and Credit on a session signal)                                                                                                                  |
| LOW   | A local loader can fail after a canonical success, requiring **Refresh**                                                                                                                |
| LOW   | An old, not-yet-updated client fails closed on the removed one-argument Resume until it updates; deploy the app and migration together                                                  |
| LOW   | Implementation churn: about 45 call sites, six pgTAP calls, a fault wrapper, one ACL row and generated types must change together. A missed site fails loudly                           |
| LOW   | Hosted Realtime publication and authorization verification is deferred to the pre-launch gate in section 23. Terminal recovery payload retention is bounded and accepted by section 22. |

## 20. Executive decisions

**NONE.** Authority, accounting behaviour, the session lifecycle and privacy policy are unchanged. The omission of a review note input, the reuse of `attempt_stale`, the inclusion of Credit in the Realtime set and the addition of the closing-context read are bounded engineering decisions.

## 21. Stop rule

Resume is server attempt-bound; historical cash review has canonical subject evidence; Owner offline actions cannot auto-fire or leave a local intent; Attention reset is deterministic; local refresh is deterministic; Activity and Realtime invalidation follow the read SQL; authority and privacy are intact; the mutation tests discriminate. The design is complete for focused adversarial re-review. Further detail belongs to implementation review.

## 22. Terminal Owner stock-reconciliation attempt retention

A terminal Owner stock-reconciliation attempt envelope and its terminal recovery-index row may remain in local IndexedDB. This bounded operational retention is accepted so the client can replay the canonical result for the same attempt and support local recovery/audit diagnostics without resending a terminal decision.

The attempt record may retain its operational identity and lifecycle fields (`shopId`, `actorId`, `attemptId`, `operationId`, operation type, device and membership identifiers, sequence, session, payload version, state/outcome/result code, and timestamps). Its envelope is limited to the protocol envelope fields and the decision payload: decision and count identifiers, line and product identifiers, approve/reject choice, the observed stock difference in thousandths, and the reason code. The recovery-index row is limited to shop/attempt/operation/actor/device identifiers, operation type, terminal state, Owner open/closed state, timestamps, and safe status code. Actor UUID is retained only in the existing operational `actorId`/`originActorId` role required for actor-scoped attempt lookup and recovery; it is not rendered as identity text.

These rows must not contain customer identity or contact details, money/currency/cents, cash facts, credentials/tokens/passwords/secrets, ID-document data, or cash-review actor fields. The permanent persisted-row allow-list is exercised by `apps/web/src/routes/owner/OwnerStockReconciliation.test.tsx` in “retains only the approved bounded payload in terminal Owner recovery records.” The test inspects both actual terminal IndexedDB stores after an accepted Owner decision. This confirms accepted bounded retention; no privacy defect was found.

## 23. Hosted Realtime verification deferred

**Local Sprint 12 implementation and review: PASSED.** Hosted Realtime verification is **DEFERRED — PRE-LAUNCH GATE** because a dedicated Remote Shop Control System Hosted Development project has not been provisioned; no additional paid compute budget is currently approved. This is deployment verification debt, not evidence of a local implementation defect.

Before launch, deploy the canonical RCSS migration chain to an isolated hosted environment and verify that `public.shop_session_visibility_signals` is present in `supabase_realtime`. Verify an active same-shop member receives the bounded signal, while cross-shop, revoked/inactive, and anonymous users receive none. Confirm canonical Owner reads remain the source of business truth; Realtime only invalidates queries.

Do not use project `cdddagpaqasvsegzhiyj` for RCSS: it belongs to AVYL Gen-1 / NEXUS and must be preserved. Project `pouvpdygatwkqyiujgpo` is an inactive historical AVYL Development project; preserve it and do not reactivate or target it for RCSS. See [`docs/operations/SUPABASE_ENVIRONMENTS.md`](../operations/SUPABASE_ENVIRONMENTS.md) for the project lineage registry.
