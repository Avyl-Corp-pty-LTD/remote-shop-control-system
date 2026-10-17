# Sprint 12 — Owner Dashboard & Controls — Design Decisions (Historical Design Record)

**Current status:** Sprint 12 local implementation and review **PASSED**. Hosted Realtime verification is **DEFERRED — PRE-LAUNCH GATE** because no dedicated RCSS Hosted Development project is available within the currently approved budget. See [`SPRINT_12_3_CONTROLS_HARDENING_DECISIONS.md`](SPRINT_12_3_CONTROLS_HARDENING_DECISIONS.md#23-hosted-realtime-verification-deferred) and [`../operations/SUPABASE_ENVIRONMENTS.md`](../operations/SUPABASE_ENVIRONMENTS.md).

**Design-phase status:** SPRINT 12 DESIGN FROZEN — READY FOR IMPLEMENTATION.
Final freeze correction pass: resolves the three items raised by the focused design freeze confirmation (SPEC §4.5 interpretation, SPEC §9 monthly interpretation, and explicit denial of non-Worker callers on the Worker check-in). No other architecture was reopened.
Correction pass 1 after the independent adversarial design review (BLOCKER 0, HIGH 5, MEDIUM 5, LOW-A 1 before this pass). Design only. No application code, SQL, migration, test, generated type, dependency or configuration was changed. Nothing was staged, committed or pushed.

**Baseline:** branch `main`; HEAD `11a674ee2962c2f9711b3b99a8ed48e3fc009d99`; the only untracked file is this document; nothing staged.

**Evidence labels.** `[V]` verified by reading repository source at HEAD. `[X]` verified in this correction pass, with the file given. `[D]` taken from a Sprint 10 or 11 decision record. `[L]` a locked executive decision (Section 32). `[C]` a correction made in this pass. `[I]` a design decision made here. Implementation-time verification is listed in Section 27. No database, test suite or browser was run for this design, and no test result is claimed.

---

## 0. Scope and non-claims

- Decides: Owner information architecture; server authority; read models; attention semantics, effect risk and lifecycle; the cash-variance review and disposition capability; Owner-only resume authority; Worker sync check-in freshness; freshness and data-quality separation; trading-session windows; count states; inactive-product alerting; and the invariant, mutation and test plan.
- Does not add: profit, refunds or corrections, evidence upload, a generic approval system, an Owner offline queue, push or email notifications, exports, multi-shop switching, a deposit-variance review, or any accounting mutation.
- Every test row in Section 29 is PLANNED. No invariant is PROVEN.
- Does not add calendar-month reporting, a month selector, a month-end subsystem or monthly exports (Section 16.4).
- Does not design a cash-adjustment subsystem. Cash variance handling is Owner review and acknowledgement only (Section 12.0).

---

## 1. Correction index (this pass)

| Brief section | Correction                                                                                                                                                                                                                | Where                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 1             | E2 is mandatory. All optional and conditional wording is removed.                                                                                                                                                         | Sections 8, 12, 32                     |
| 2–3           | Canonical cash-variance subject, bound to shop, session, attempt and count. Accounting immutability frozen.                                                                                                               | 12.1–12.2                              |
| 4             | Append-only review revisions. Narrow disposition vocabulary.                                                                                                                                                              | 12.3                                   |
| 5             | Attention closure rule and backlog behaviour.                                                                                                                                                                             | 12.4, 7.6                              |
| 6             | Owner-only server authority for review.                                                                                                                                                                                   | 12.5                                   |
| 7–8           | Command identity, canonical request hash, concurrency and stale-revision handling.                                                                                                                                        | 12.6–12.7                              |
| 9             | Activity record for reviews.                                                                                                                                                                                              | 12.8, 22                               |
| 10            | Deposit variance separated from cash review.                                                                                                                                                                              | 12.9                                   |
| 11–12         | Resume becomes Owner-only at the server. Authority-only change.                                                                                                                                                           | 8.1, 9, 11.2                           |
| 13–18         | Worker sync check-in event, binding, server-time latest-write rule, replay, rate, no authority.                                                                                                                           | 15.3                                   |
| 19–20         | Effect-risk classes and consequence-based severity. Technical rejects are not blanket CRITICAL.                                                                                                                           | 7.1–7.2                                |
| 21–22         | Parent precedence and folding. Canonical attention identity.                                                                                                                                                              | 7.4, 7.7                               |
| 33            | Typed, bounded attention envelope.                                                                                                                                                                                        | 7.5                                    |
| 23–26         | Canonical session order, current session, windows, Today.                                                                                                                                                                 | 5, 16                                  |
| 27–30         | Three separate freshness concepts plus data quality.                                                                                                                                                                      | 15.1–15.2                              |
| 31            | Count progress states are server truth only.                                                                                                                                                                              | 13.4                                   |
| 32            | Inactive-product alerting.                                                                                                                                                                                                | 13.5                                   |
| 41–44         | Invariants and mutants extended; executive decisions locked; stop rule restated.                                                                                                                                          | 26, 28, 32, 35                         |
| Final freeze  | SPEC §4.5 superseded for Sprint 12 (review and acknowledgement, no accounting adjustment); SPEC §9 monthly satisfied by the rolling 30-trading-session view; explicit denial of non-Worker callers on the Worker check-in | 12.0, 16.4, 15.3, OD85, M86, M87, 29.2 |

---

## 2. Verified current state

### 2.1 Routes and components [V]

| Route          | Component                     | Gate                                                                                       | Content today                                                                                                                                                                                              |
| -------------- | ----------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/owner/*`     | `OwnerHomePage` (lazy)        | `capabilities.canAccessOwnerOnlineRoutes` (`apps/web/src/app/App.tsx`, `OwnerRoute` ~L219) | Session state and history; closing support (resume; exception close with exact-missing-item acknowledgement); closed-session close result (on demand); `OwnerExpenseAttention`; `CatalogueWorkspace owner` |
| `/owner/stock` | `OwnerStockPage` (route L330) | same gate                                                                                  | Products with expected stock and threshold editing; excess-delivery reports; `InventoryRecoveryPanel`; `OwnerStockReconciliation` (Owner only); emergency purchases with unknown cost                      |
| `/worker/*`    | Worker shell                  | Owner redirected to `/owner` (`App.tsx` L239, L248)                                        | Not an Owner surface                                                                                                                                                                                       |

### 2.2 Existing Owner reads [V]

| Read                                                                                                                                                                                                                           | Kind                                                                                                        | Owner visibility                                   | Used on an Owner page today         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------- |
| `useShopSession` (TanStack keys `['shop-session', shopId, includeClosed]`, `['shop-session-history', id]`)                                                                                                                     | session query                                                                                               | Owner                                              | OwnerHomePage                       |
| `get_session_close_prerequisites(shop, session)`                                                                                                                                                                               | RPC                                                                                                         | Owner                                              | closing support                     |
| `get_session_close_result(shop, session)`                                                                                                                                                                                      | RPC                                                                                                         | Owner (Worker own-result path exists)              | close result                        |
| `get_cash_visibility_state`, `get_cash_count_context`, `get_cash_count_result`                                                                                                                                                 | RPC                                                                                                         | Worker (regime-gated), Owner                       | Worker count flow; not Owner        |
| `list_stock_products(shop)`                                                                                                                                                                                                    | RPC (public, backed by an unmasked private reader)                                                          | Owner unmasked; Worker masked during a blind count | OwnerStockPage                      |
| `list_excess_delivery_attention`, `list_emergency_cost_attention`, `list_receiving_lines`                                                                                                                                      | RPC                                                                                                         | Owner (receiving lines also Worker)                | OwnerStockPage                      |
| `list_stock_reconciliation`, `get_stock_reconciliation_status`                                                                                                                                                                 | RPC                                                                                                         | Owner only (inline role check)                     | OwnerStockReconciliation            |
| `list_owner_expense_attention`                                                                                                                                                                                                 | RPC                                                                                                         | Owner                                              | OwnerExpenseAttention               |
| `get_customer_credit_position`, `list_customer_credit_obligations`, `list_customer_credit_repayments`, `get_credit_repayment_detail`, `search_worker_credit_customers`                                                         | RPC                                                                                                         | Active **member** (Worker and Owner)               | No Owner page call site             |
| `cash_position_view`, `cash_movement_view`, `cash_count_view`, `expense_view`, `bank_deposit_view`, `sale_tender_view`, `sale_payment_view`, `cash_session_reconciliation_view`, `cash_policy_view`, `cash_opening_float_view` | Security-invoker views over `private.read_*` functions gated by `private.cash_reader_visible` or membership | Owner                                              | No Owner page call site             |
| `sales`, `sale_lines`, `sale_read_view`, `sale_line_read_view`                                                                                                                                                                 | RLS `sales_select_active_owner_or_self` (owner sees shop; worker sees own)                                  | Owner                                              | No Owner page call site             |
| `operations`                                                                                                                                                                                                                   | RLS `operations_select_active_members` (owner sees shop rows; worker sees own rows)                         | Owner                                              | Only indirectly through RPCs        |
| `customer_directory`                                                                                                                                                                                                           | View: name, surname, phone, `identity_verified`, `verified_at`. No ID number.                               | Member (routine selector)                          | Worker selectors                    |
| `closing_regime_rollout_status`                                                                                                                                                                                                | View per shop                                                                                               | not read by client                                 | none                                |
| `shop_session_visibility_signals`                                                                                                                                                                                              | Realtime `postgres_changes` INSERT subscription                                                             | Member                                             | `useWorkerStockVisibility` (Worker) |

### 2.3 Existing Owner controls [V unless marked]

| Control                                                                                              | Canonical API                                                                                                                                                 | Client surface today                                                                               |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Resume shop trading                                                                                  | `resume_shop_trading` (action map `useShopSession.ts` L11)                                                                                                    | OwnerHomePage only (`OwnerHomePage.tsx` L92)                                                       |
| Exception close                                                                                      | `close_shop_session_with_exception(session, attempt, close_id, reason, note, acknowledged_items)`                                                             | OwnerHomePage (two steps)                                                                          |
| Stock reconciliation approve or reject                                                               | `stock_reconciliation_decide(jsonb envelope)`                                                                                                                 | OwnerStockReconciliation                                                                           |
| Low-stock threshold set or clear                                                                     | `set_product_low_stock_threshold(shop, product, text)`                                                                                                        | OwnerStockPage                                                                                     |
| Catalogue create, rename, price, active                                                              | `create_product`, `rename_product`, `set_product_price`, `set_product_active`, `create_supplier`, `rename_supplier`, `set_supplier_active`                    | CatalogueWorkspace (literal call site found for `create_product`; the others to be confirmed, V-9) |
| Revoked-actor local recovery classification                                                          | `authorize_revoked_local_recovery`                                                                                                                            | Runs on the tablet, signed in as the Owner `[D: Sprint 10.4]`                                      |
| Credit policy, customer limit, legacy balance, cash policy, opening float, inventory opening balance | `set_credit_policy`, `set_customer_credit_limit`, `record_legacy_credit_balance`, `set_cash_policy`, `record_opening_cash_float`, `inventory_opening_balance` | No literal call site in `apps/web/src` `[V by scan]`. Server-side only.                            |
| Reveal customer ID number                                                                            | `reveal_customer_id_number` (audited)                                                                                                                         | Existing customer flows. Excluded from the dashboard.                                              |

### 2.4 Verified gaps

| ID  | Gap                                                                                                                                                              | Evidence                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| G1  | Home has no sales, cash, stock summary, credit, attention, activity or performance module.                                                                       | `OwnerHomePage.tsx`                                      |
| G2  | No shop-wide Needs Attention read. The only attention list is for expenses.                                                                                      | `list_owner_expense_attention` is the only attention RPC |
| G3  | No shop-wide credit aggregate and no Owner credit page.                                                                                                          | No Owner call site                                       |
| G4  | No shop-wide sales aggregate or payment mix. **No refunds or corrections exist**: no migration mentions "refund", and no correction or reversal function exists. | `grep` over `supabase/migrations`                        |
| G5  | No canonical "last Worker sync". `devices` stores `first_seen_at` only. `worker_sync_snapshot*` is `STABLE` and read-only `[D: Sprint 10.4]`.                    | `operation_foundation.sql`                               |
| G6  | `private.stock_state` returns `in_stock` for a product with no threshold.                                                                                        | `threshold_readers_snapshot_v2.sql`                      |
| G7  | `sale_lines` has **no cost snapshot**. Estimated gross profit cannot be computed.                                                                                | `sales_foundation.sql`                                   |
| G8  | **No evidence tables** exist.                                                                                                                                    | Table inventory                                          |
| G9  | Cash and deposit variance are evidence-only. No review or disposition record exists.                                                                             | Schema; `[D: Sprint 11.5]`                               |
| G10 | Device-local states never reach the server.                                                                                                                      | `[D: Sprint 10.3, 10.4]`                                 |
| G11 | Close rules differ per shop.                                                                                                                                     | `closing_regime_rollout_status`; `[D: Sprint 11.5 §13]`  |
| G12 | Global `QueryClient` sets `retry: 1`, `refetchOnWindowFocus: false`, `refetchOnReconnect: false`.                                                                | `apps/web/src/main.tsx`                                  |

### 2.5 Corrections to the verified state (this pass) [X]

- **[C] Resume authority is not Owner-only.** `resume_shop_trading` delegates to `private.transition_session_for_actor`, which accepts any active same-shop membership and passes the caller's role into `private.transition_shop_session` (wrapper: `supabase/migrations/20261028017000_sprint_11_4b_session_order_and_visibility.sql`; shared transition: `supabase/migrations/20261028035000_sprint_11_5d_count_close_and_exception_operations.sql`). The Owner-only predicate in the shared transition applies only when `closing_regime_activations` or `stock_count_regime_activations` has a row for the shop. **In a non-regime (legacy) shop a Worker can resume.** This contradicts the Sprint 11.5 authority matrix, which states "Resume: Worker — No" `[D]`.
- **[X] Session order exists.** `shop_sessions.session_ordinal` (bigint, nullable), `shop_sessions.session_order_basis` in `{allocated, backfilled_proven, unknown}`, a per-shop counter `shop_session_counters.last_session_ordinal`, and a unique `(shop_id, session_ordinal)` where the ordinal is not null (`supabase/migrations/20261028017000_sprint_11_4b_session_order_and_visibility.sql`). New sessions receive an ordinal by trigger.
- **[X] Cash count keys.** `cash_counts` has primary key `(shop_id, id)`, `shop_session_id`, `closing_attempt_seq`, `counted_cents bigint not null check (>= 0)`, `supersedes_count_id`. `expected_cents` and `variance_cents` became nullable in Sprint 11.5b (`20261028032000`), which is the no-basis case.
- **[X] Enrollment shape.** `device_actors` has primary key `(shop_id, device_id, actor_user_id)` and `membership_id`, with a composite foreign key to `shop_memberships` (`20261019010000`).
- **[X] Resume callers.** The only client resume caller is OwnerHomePage. Several server test scripts call resume with owner tokens, and `supabase/tests/10_business_sessions.test.sql` L157 asserts a revoked Worker is denied. The test corpus must be audited for any Worker-token resume in a non-regime shop (V-12).

---

## 3. Frozen principle

**The Owner Dashboard is not a second accounting system.** It reads canonical server truth, aggregates it on the server, surfaces exceptions first, exposes only controlled Owner workflows that already exist or are added as narrow foundations in this sprint, shows freshness and data quality separately, and shows uncertainty explicitly. It never computes money, stock, credit or session truth on the client.

---

## 4. The fifteen Owner questions

| #   | Question                                                         | Module (route)                 | Canonical source                                              | Freshness and quality basis             |
| --- | ---------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------- | --------------------------------------- |
| 1   | Is the shop operating normally now?                              | Header and session card        | Current session state; open attention count; sync observation | Response age; source freshness; quality |
| 2   | What needs my attention?                                         | Attention (`/owner/attention`) | Attention read model (Section 7)                              | Response age; quality                   |
| 3   | How much was sold in the current session?                        | Sales (`/owner/sales`)         | Sales of the current session                                  | Response age; quality                   |
| 4   | How much cash should be in the till?                             | Cash (`/owner/cash`)           | `cash_position_view` (server formula)                         | Response age; quality                   |
| 5   | What cash was counted or deposited?                              | Cash                           | Cash count rows; `bank_deposit_view`                          | Canonical timestamps                    |
| 6   | Is stock broadly healthy?                                        | Stock (`/owner/stock`)         | Stock summary read (Section 13)                               | Response age; quality                   |
| 7   | Which products are low, out or discrepant?                       | Stock                          | Stock summary; reconciliation read                            | Response age; quality                   |
| 8   | Is any count or reconciliation unresolved?                       | Stock; Attention               | Count state; reconciliation lines                             | Canonical                               |
| 9   | How much credit is outstanding?                                  | Credit (`/owner/credit`)       | Credit summary read                                           | Response age; quality                   |
| 10  | Who is overdue or banned?                                        | Credit                         | Credit customer list                                          | Response age; quality                   |
| 11  | Are offline or recovery operations unresolved?                   | Attention; System              | Server-visible operations; sync observation                   | Source freshness; quality               |
| 12  | Is the current business session OPEN, ACTIVE, CLOSING or CLOSED? | Session card                   | `shop_sessions.state`                                         | Canonical                               |
| 13  | Are Worker devices fresh?                                        | System (Home module H)         | Sync check-in (Section 15.3)                                  | Source freshness                        |
| 14  | What changed since I last looked?                                | Activity (`/owner/activity`)   | Canonical event feed                                          | Server time                             |
| 15  | How is the shop performing over time?                            | Sales, performance section     | Session-window aggregates (Section 16)                        | Response age; quality                   |

---

## 5. Information architecture

### 5.1 Home (`/owner`) — module order

| Band          | Module                                                  | Content (summary only)                                                                     | Detail                           |
| ------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------- |
| Header        | Shop name, current session state, response age, refresh | `shops.name`; state; `asOf`; refresh                                                       | —                                |
| System banner | Only when the shop or the authority cannot be read      | "Dashboard data unavailable"                                                               | —                                |
| **A**         | Attention                                               | Up to 5 highest-ranked open parents, plus counts                                           | `/owner/attention`               |
| **B**         | Current session                                         | Session card (Section 10)                                                                  | `/owner/cash`                    |
| **C**         | Cash                                                    | Expected, latest count, variance and review status, retained, expected deposit             | `/owner/cash`                    |
| **D**         | Sales                                                   | Gross sales, transactions, payment mix, average                                            | `/owner/sales`                   |
| **E**         | Stock                                                   | Counts by state, unthresholded count, count state, pending decisions                       | `/owner/stock`                   |
| **F**         | Credit                                                  | Outstanding, overdue, banned                                                               | `/owner/credit`                  |
| **G**         | Owner decisions                                         | Only decisions valid now (Section 8.2)                                                     | Source workflow                  |
| **H**         | System                                                  | Dashboard response age; Worker check-in age; last server-received operation; tablet caveat | Attention W5; `/owner/attention` |
| **I**         | Performance                                             | Last 7 sessions summary                                                                    | `/owner/sales`                   |
| **J**         | Recent activity                                         | Last 5 canonical events                                                                    | `/owner/activity`                |

### 5.2 Detail routes (exact list)

| Route              | Status                                                                 | Purpose                                                                                                  |
| ------------------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `/owner`           | Replaces current Home content; keeps closing-support actions in band G | Summary and decisions                                                                                    |
| `/owner/attention` | **New**                                                                | Typed attention list with severity, category and effect-risk filters                                     |
| `/owner/sales`     | **New**                                                                | Current session, last 7 sessions, last 30 sessions; payment mix; top products; recent sales; trend table |
| `/owner/cash`      | **New**                                                                | Current session cash, count, variance and review, deposits, close result, basis; cash history            |
| `/owner/stock`     | **Extended**                                                           | Adds state counts, unthresholded count, count state, pending decisions, in-transit summary               |
| `/owner/credit`    | **New**                                                                | Credit summary; overdue and banned list; customer detail online only                                     |
| `/owner/activity`  | **New**                                                                | Canonical audit feed, paginated                                                                          |
| `/owner/catalogue` | **Moved** from Home, no logic change                                   | Keeps Home focused                                                                                       |

Not in Sprint 12: a separate System page (its content is Home band H plus attention W5), a Performance page (performance lives in Sales), reports, exports, and any policy or limit administration screen (E8).

### 5.3 Mobile priority and navigation

- Single column. Order on a phone: header, attention, session card, cash, sales, stock, credit, system, performance, activity.
- Horizontal tab bar: Home, Attention (badge), Sales, Cash, Stock, Credit, Activity, Catalogue.
- No desktop-only table is the sole access path. Every table has a list rendering on narrow widths.

### 5.4 Home versus detail

- Home shows at most 5 rows of any list and links to detail.
- Home never shows the account ledger, customer lists or raw operation rows.
- A figure appears on Home only if its detail route reproduces it from the same canonical read.

---

## 6. Business-session semantics (corrected) [C]

**Shop timezone:** `Africa/Johannesburg`. The browser timezone and browser midnight are never used.

**Established session order.** Every session has exactly one position in this total order:

1. Sessions with `session_order_basis` in `{allocated, backfilled_proven}` are ordered by `session_ordinal` ascending.
2. Sessions with `session_order_basis = unknown` (legacy, no proven ordinal) are ordered by `(opened_at, id)` and placed before every ordinal-bearing session. A window that contains any unknown-basis session carries a **historical order uncertain** flag.
3. `id` is the final deterministic tie-breaker.

`business_date` is never used for ordering. Duplicate business dates are distinct sessions.

**Current session.** The current session is the **latest session in established order, in any canonical state** (OPEN, ACTIVE, CLOSING or CLOSED). It is the session that the Owner's current business context refers to.

**TODAY.** TODAY is the current session. Its `business_date` is shown as the label. Rules:

| Condition                                                                      | Dashboard                                                                                                                                         |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| No session rows                                                                | "NO CURRENT BUSINESS SESSION". No totals. No zeros.                                                                                               |
| Current session OPEN, ACTIVE or CLOSING                                        | Session card with its state; Today totals for that session                                                                                        |
| Current session CLOSED                                                         | Session card "CLOSED"; close result; "The next business day has not been opened." Today totals are that closed session's totals, labelled CLOSED. |
| Current session ACTIVE with a business date earlier than the Johannesburg date | Normal display, plus "This business day continues past midnight."                                                                                 |

Historical totals never fall back to another session with the same business date. A same-date session is shown separately with its ordinal.

**Midnight and clocks.** Midnight does not close or reassign a session. The dashboard uses no device clock for "today", ordering, staleness or audit. Relative response ages are measured with a monotonic timer on the device (Section 15.1). Server times are shown as absolute values.

**Session states in performance windows.**

| State   | Inclusion                                                                                           |
| ------- | --------------------------------------------------------------------------------------------------- |
| OPEN    | Included if it is current. With no accepted sales it contributes canonical zero sales, not unknown. |
| ACTIVE  | Included.                                                                                           |
| CLOSING | Included.                                                                                           |
| CLOSED  | Included.                                                                                           |

No other session status exists and none is invented. A session that is not current and is not CLOSED is not possible in the canonical enum. The window never compares an in-progress session silently as if it were complete (Section 16).

---

## 6A. Canonical versus derived classification

| Value                                                          | Class                                                             | Source                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------- |
| Session state, opened and closed times, business date, ordinal | CANONICAL FACT                                                    | `shop_sessions`, `shop_session_state_history`                   |
| Gross sales per session                                        | DERIVED AGGREGATE (exact)                                         | `sales.total_cents` summed server-side by session               |
| Transaction count; payment mix                                 | DERIVED AGGREGATE (exact)                                         | `sales`, `sale_payments`                                        |
| Average basket                                                 | DERIVED AGGREGATE, display rounded                                | Total ÷ count, rounded half-up to the cent, labelled "average"  |
| Counted cash                                                   | CANONICAL FACT when submitted                                     | `cash_counts.counted_cents`                                     |
| Expected cash                                                  | DERIVED by the single server formula                              | `cash_position_view.expected_cash_cents`                        |
| Basis of expected cash                                         | CANONICAL when known; `carried_uncounted` labelled "not verified" | `cash_position_view.basis_source`                               |
| Variance                                                       | Stored snapshot                                                   | `cash_counts.variance_cents`                                    |
| Cash variance disposition                                      | CANONICAL OWNER RECORD (review only; no accounting effect)        | Section 12                                                      |
| Retained amount, expected deposit                              | ESTIMATE (calculation)                                            | Count snapshot; `cash_policies`                                 |
| Actual deposit                                                 | CANONICAL FACT                                                    | `bank_deposits`, `bank_deposit_view`                            |
| Deposit variance                                               | CANONICAL FACT stored by the deposit operation                    | `bank_deposit_view.variance_cents`                              |
| Expected stock                                                 | DERIVED (ledger sum)                                              | `list_stock_products`                                           |
| Stock state                                                    | DERIVED from canonical values and threshold                       | `private.stock_state`                                           |
| Stock discrepancy                                              | CANONICAL once submitted                                          | `list_stock_reconciliation`                                     |
| Credit outstanding, overdue, ban, eligibility                  | DERIVED by server rules                                           | `private.credit_delinquency_state`, `customer_credit_state_now` |
| Worker check-in                                                | CANONICAL OBSERVATION (server-time; claims labelled)              | Section 15.3                                                    |
| Server-received operation time                                 | CANONICAL FACT                                                    | `operations.received_at`                                        |
| Tablet-local pending work                                      | UNKNOWN to the server                                             | Only as a labelled device claim                                 |
| Dashboard response age                                         | LOCAL DISPLAY STATE                                               | Monotonic timer                                                 |
| Profit, margin                                                 | **Not computed** (G7)                                             | —                                                               |
| Deposit-slip evidence                                          | **Not tracked** (G8)                                              | —                                                               |

---

## 7. Attention

### 7.1 Effect-risk classes

Effect risk is derived **server-side** from canonical operation type, operation state and, for sale and expense types, the payload-derived class. The client never supplies it. The payload is read only inside a private function that returns the class, never the payload.

| Class                       | Meaning                                                                                                                  | Examples                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `NO_EXTERNAL_EFFECT`        | The type has no goods, cash or payment component. A rejection proves that no goods or money could have moved through it. | Cash count submission; session transitions; closing; threshold; price; supplier; opening float; reconciliation decision; customer registration |
| `POSSIBLE_CASH_CUSTODY`     | Shop cash custody may have changed                                                                                       | Cash tender of a sale; till-cash expense; cash repayment; bank deposit                                                                         |
| `POSSIBLE_EXTERNAL_PAYMENT` | Money may have been taken or paid outside shop cash custody                                                              | Card tender; non-till expense                                                                                                                  |
| `POSSIBLE_PHYSICAL_GOODS`   | Goods may have left, arrived, been destroyed or repacked                                                                 | Physical sale lines; purchase receipt; write-off; conversion; emergency goods                                                                  |
| `POSSIBLE_COMBINED`         | Goods and any money component together                                                                                   | Cash or card sale with physical lines; emergency purchase paid in cash                                                                         |
| `UNKNOWN_EFFECT`            | The class cannot be derived from canonical records                                                                       | Missing or unparseable payload                                                                                                                 |

**Derivation.** A sale's class comes from its lines (physical product lines → goods) and its tenders (cash or card → money; credit → an obligation, no money). An expense's class comes from its payment source. A repayment's class comes from its method. Other types have a fixed class by type.

**Only `NO_EXTERNAL_EFFECT` is provable absence.** A rejection never downgrades a POSSIBLE or UNKNOWN class, because a rejection records a ledger decision, not the physical world.

**Offline-acknowledged types.** `sale.create` v2 and `expense.record` v2, the Sprint 10 offline allowlist `[D]`. The Worker was told the operation was saved on the tablet before the server result existed.

### 7.2 Severity

**Consequence criterion.** A failure that surfaces after the Worker was told the operation was saved is more dangerous than a synchronous rejection the Worker saw. An unresolved terminal state with a possible effect is more dangerous than a decided rejection.

| Operation state         | Effect class                                | Scope                | Severity                                                                                                              |
| ----------------------- | ------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `needs_attention`       | `NO_EXTERNAL_EFFECT`                        | Any type             | ACTION REQUIRED                                                                                                       |
| `needs_attention`       | Any other class, including `UNKNOWN_EFFECT` | Any type             | **CRITICAL**                                                                                                          |
| `rejected`              | Any other class, including `UNKNOWN_EFFECT` | Offline-acknowledged | **CRITICAL**                                                                                                          |
| `rejected`              | Any other class, including `UNKNOWN_EFFECT` | Online-only          | ACTION REQUIRED                                                                                                       |
| `rejected`              | `NO_EXTERNAL_EFFECT`                        | Any type             | INFORMATIONAL (Activity). Its consequence, if any, appears as a closing prerequisite (A3), never as its own severity. |
| `awaiting_dependencies` | Any other class                             | Session CLOSING      | ACTION REQUIRED (A2)                                                                                                  |
| `awaiting_dependencies` | Otherwise                                   | Any                  | WARNING (W7)                                                                                                          |
| `accepted`              | —                                           | —                    | No attention                                                                                                          |

**Rules.**

- There is no blanket rule. An online-only rejection is never CRITICAL. A `NO_EXTERNAL_EFFECT` rejection is never CRITICAL.
- Severity comes from this matrix only. There is no amount tolerance.
- The Owner sees the effect class in plain words: "Possible cash taken", "Possible goods moved", "Possible card payment", "Possible cash and goods", or "No goods or money involved". "Unknown" is shown as unknown.
- For CRITICAL and ACTION items, the copy says what is unknown and what the Owner should ask. It never states that a sale or expense occurred or did not occur.

### 7.3 Taxonomy

| ID  | Type                                                                                              | Canonical source                      | Severity        | Notes                                                                                     |
| --- | ------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------- | ----------------------------------------------------------------------------------------- |
| C1  | Operation with a possible effect that needs attention, or an offline-acknowledged rejection       | `operations`; effect class            | CRITICAL        | Cash-class items belong to the cash category; goods-only items to the operations category |
| A1  | Operation needing attention with no external effect; online-only rejection with a possible effect | `operations`; effect class            | ACTION REQUIRED | —                                                                                         |
| A2  | Operation awaiting dependencies with a possible effect during CLOSING                             | `operations`                          | ACTION REQUIRED | Blocks the count and the close `[D: Sprint 11.5 §11]`. Folded into the operation (7.7).   |
| W7  | Operation awaiting dependencies otherwise                                                         | `operations`                          | WARNING         | Clears when terminal                                                                      |
| A3  | Closing incomplete for non-operation reasons (cash count missing; stock count missing)            | Close prerequisites                   | ACTION REQUIRED | Operation-caused reasons are folded (7.7)                                                 |
| A4  | Cash variance not yet reviewed, or REOPENED                                                       | Effective count (Section 12)          | ACTION REQUIRED | Closes on REVIEWED. Review never changes the amount.                                      |
| W1  | Deposit variance while its session is not CLOSED                                                  | `bank_deposit_view`                   | WARNING         | No review path (12.9). Becomes history at CLOSED.                                         |
| A6  | Stock discrepancy line with no decision                                                           | `list_stock_reconciliation`           | ACTION REQUIRED | Covers "unresolved stock reconciliation"                                                  |
| A7  | Negative expected stock (active or inactive)                                                      | `list_stock_products`                 | ACTION REQUIRED | Never clamped `[D: spec §4.3]`                                                            |
| A8  | Excess delivery report (not recorded as stock)                                                    | Receipt excess attention              | ACTION REQUIRED | Owner review only                                                                         |
| A9  | Overdue credit customer                                                                           | Credit summary (`has_unpaid_overdue`) | ACTION REQUIRED | Parent per customer. Ban shown as child when active.                                      |
| W4  | Credit ban active without an overdue balance                                                      | Credit summary                        | WARNING         | Clears when the ban ends                                                                  |
| W2  | Low stock (active products only)                                                                  | `stock_state = low_stock`             | WARNING         | State-derived                                                                             |
| W3  | Out of stock (active, sellable)                                                                   | `stock_state = out_of_stock`          | WARNING         | State-derived                                                                             |
| I1  | Active physical products with no threshold                                                        | `stock_state`                         | INFORMATIONAL   | E6                                                                                        |
| W5  | Worker check-in stale, unknown, or reporting pending work; one item per device                    | Check-in head (15.3)                  | WARNING         | Shows "Device no longer enrolled" for revoked membership                                  |
| W6  | Current session basis unverified (`carried_uncounted`)                                            | `cash_position_view.basis_source`     | WARNING         | Clears when the basis becomes `prior_count` or `opening_float`                            |

**Not attention, by rule.**

- Deposit-slip evidence: "Not tracked" (E3).
- Tablet-local states such as `LOCAL_RECOVERY`, lane blocking and transport retries (G10). Visible only as a labelled device claim.
- Overdue receiving: no policy exists, so it is not computed.
- Near-limit credit: not in V1 (E4).
- Unknown cash basis (no basis at all): a data-quality state (Section 15.1C), not attention.

**Overdue materiality.** The spec defines overdue as any unpaid obligation past its due date `[D: spec §4.7]`. Any overdue amount is A9.

### 7.4 Canonical identity

Identities are derived from canonical subjects. They are never generated from list position.

| Item                        | Identity                                                      |
| --------------------------- | ------------------------------------------------------------- |
| Operation (C1, A1, A2, W7)  | `operation:<operation_id>`                                    |
| Closing (A3)                | `closing:<session_id>:<attempt_seq>`                          |
| Cash variance (A4)          | `cash_variance:<cash_count_id>`                               |
| Deposit variance (W1)       | `deposit_variance:<deposit_id>`                               |
| Stock discrepancy line (A6) | `stock_discrepancy:<count_id>:<product_id>`                   |
| Negative stock episode (A7) | `stock_negative:<product_id>:<episode_start_movement_id>`     |
| Low or out stock (W2, W3)   | `stock_level:<product_id>:low` or `:out`                      |
| Unthresholded products (I1) | `unthresholded:<shop_id>`, with products as children          |
| Excess report (A8)          | `excess_report:<report_id>`                                   |
| Overdue customer (A9)       | `credit_overdue:<customer_id>`; obligations are child reasons |
| Ban without overdue (W4)    | `credit_ban:<customer_id>`                                    |
| Device check-in (W5)        | `device_freshness:<device_id>`                                |
| Unverified basis (W6)       | `basis_unverified:<session_id>`                               |

The negative-episode start is the earliest movement after the last movement that left expected stock at zero or above. A new negative episode is a new identity.

### 7.5 Typed envelope

Every attention item has these fields and only these.

| Field            | Type                                                                                                                                                                                                           | Rule                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `attentionId`    | Canonical identity (7.4)                                                                                                                                                                                       | Stable across reloads                            |
| `type`           | Enum (7.3)                                                                                                                                                                                                     | —                                                |
| `severity`       | `CRITICAL`, `ACTION_REQUIRED`, `WARNING`, `INFORMATIONAL`                                                                                                                                                      | Section 7.2                                      |
| `effectRisk`     | Enum (7.1), or null for non-operation items                                                                                                                                                                    | —                                                |
| `status`         | `OPEN` only                                                                                                                                                                                                    | Closed items are not returned                    |
| `openedAt`       | Server time of the canonical event that opened the condition                                                                                                                                                   | Never device time                                |
| `canonicalRef`   | `{kind, id, sessionId?, attemptSeq?}` with `kind` from a fixed enum                                                                                                                                            | —                                                |
| `titleCode`      | Fixed enum                                                                                                                                                                                                     | No free text                                     |
| `params`         | Typed and bounded: `amountCents` text; `quantityThousandths` text; `productName` and `customerName` (≤ 80 characters, safe characters, ID-like digit guard); `businessDate`; `reasonCode` enum; small integers | No raw JSON                                      |
| `childReasons`   | Up to 10 entries: `{reasonCode, canonicalRef, severity}`                                                                                                                                                       | Folded reasons appear here and are never dropped |
| `actionRoute`    | Fixed route enum plus canonical identifier                                                                                                                                                                     | —                                                |
| `quality`        | GOOD, INCOMPLETE, UNKNOWN, NEEDS ATTENTION                                                                                                                                                                     | Section 15.1C                                    |
| `sourceLatestAt` | Server time or null                                                                                                                                                                                            | —                                                |

The envelope contains no operation payload, no free-form JSON and no evidence reference.

### 7.6 Lifecycle

| Type   | Opens when                                                                              | Stays open while                           | Closes on                                                                      | Owner action                                         | Auto-close                                                  | History                   |
| ------ | --------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------- | ----------------------------------------------------------- | ------------------------- |
| C1, A1 | Operation becomes `needs_attention` or `rejected` with the stated class (server commit) | Always in V1                               | Nothing in V1. Sprint 13 resolution is a later linked fact and would close it. | Review only. No resolve action.                      | Never                                                       | Operation row, immutable  |
| A2     | Operation awaiting dependencies while CLOSING, with a possible effect                   | Operation non-terminal and session CLOSING | Operation terminal, or session leaves CLOSING                                  | None                                                 | Yes, on terminal. The resulting terminal item then applies. | Operation rows            |
| W7     | Operation awaiting dependencies otherwise                                               | Non-terminal                               | Terminal                                                                       | None                                                 | Yes                                                         | Operation rows            |
| A3     | Session enters CLOSING with a non-operation prerequisite missing                        | Prerequisite missing                       | Prerequisites met; session CLOSED; or attempt aborted by resume                | Exception close (Section 8), or the Worker completes | Yes, as prerequisites are met                               | State history; close row  |
| A4     | Effective count with non-zero variance and no current REVIEWED                          | Unreviewed or REOPENED                     | Current REVIEWED (Section 12)                                                  | REVIEWED or REOPENED (Section 12)                    | No                                                          | Count row; review rows    |
| W1     | Deposit with variance, session not CLOSED                                               | Session not CLOSED                         | Session CLOSED → history                                                       | None                                                 | Yes, at CLOSED                                              | Deposit row               |
| A6     | Count line with difference and no decision                                              | No decision                                | `stock_reconciliation_decide` on the line                                      | Approve or reject                                    | Yes, on decision                                            | Decision row              |
| A7     | Expected stock becomes negative                                                         | Expected < 0                               | Expected ≥ 0 through a later canonical movement                                | None directly; count adjustment (existing)           | Yes, by movement only                                       | Movement ledger           |
| A8     | Excess report recorded                                                                  | Report open                                | Canonical resolution (V-6)                                                     | Review only                                          | Only by canonical resolution                                | Report row                |
| A9     | Obligation past due                                                                     | Any unpaid overdue                         | Overdue outstanding = 0                                                        | Repayment by the Worker                              | Yes, by repayment                                           | Allocations               |
| W4     | Ban active and no overdue                                                               | Ban active                                 | Ban ends and eligibility recalculates                                          | None                                                 | Yes, at ban end                                             | Ban fields                |
| W2, W3 | Product state                                                                           | State low or out                           | State changes through movements or threshold change                            | Restock or threshold (existing)                      | Yes, state-derived                                          | Ledger; threshold history |
| I1     | Active product with no threshold                                                        | No threshold                               | Threshold set                                                                  | Set threshold                                        | Yes                                                         | Threshold history         |
| W5     | Check-in not CURRENT, or pending work reported                                          | Stale, unknown or pending                  | New accepted head                                                              | None                                                 | Yes                                                         | Head (current state only) |
| W6     | Basis `carried_uncounted`                                                               | Basis unverified                           | Basis becomes `prior_count` or `opening_float`                                 | None                                                 | Yes                                                         | Basis derivation          |

**Dismiss and snooze.** None in V1. Business-critical items cannot be dismissed, snoozed or hidden locally. The per-device "since last viewed" timestamp changes no state and is used for labels only.

### 7.7 Deduplication and folding

**Precedence.** An operation uncertainty is the parent. Two kinds of reason are caused by one operation:

1. The operation's own uncertainty and effect risk: the operation is the parent item.
2. A closing blocker caused by that operation: folded into the operation parent as the child reason "Closing blocked by this unresolved operation".
3. An awaiting dependency caused by the same operation: folded into the operation parent as the child reason "Waiting on earlier operations".

**Rules.**

- Folding never drops a reason. Every folded reason stays in `childReasons`.
- A3 counts only for its non-operation reasons. If none remain, there is no separate A3 item. If A3 remains, the operation-caused reasons are listed as references, not counted again.
- Cash variance, stock discrepancy, negative stock and the other subjects are independent underlying issues. They are never folded into one another or into an operation.
- The badge counts each open parent once.

**Examples.**

- A sale is rejected while the session is CLOSING, and the closing is blocked by it. One CRITICAL parent, with the child reason "Closing blocked by this unresolved operation". The badge counts one.
- A session is CLOSING with no stock count and one unresolved operation. Two parents: the operation (CRITICAL) and A3 ("Stock count missing", ACTION REQUIRED, with an uncounted reference to the operation). The badge counts two, because there are two underlying problems.

### 7.8 Ordering

The sort key is `(severityRank, categoryRank, openedAt ascending, attentionId)`.

- `severityRank`: CRITICAL 1, ACTION REQUIRED 2, WARNING 3, INFORMATIONAL 4. Severity dominates.
- `categoryRank`, which breaks ties within a severity:
  1. Cash and closing integrity: cash-class operations, A3, A4, W1, W6.
  2. Stock integrity: A6, A7, A8.
  3. Unresolved operations: goods-only operations, A1, A2 (goods), W7.
  4. Credit: A9, W4.
  5. Stock level: W2, W3, I1.
  6. Freshness: W5.

The categories follow the brief's priority order (cash integrity, stock integrity, unresolved operations, credit, low stock, freshness). Severity sits above category, so a CRITICAL goods-only operation still ranks above an ACTION REQUIRED cash variance.

### 7.9 Counts, badges and the banner

- **Badge** = open parents at CRITICAL or ACTION REQUIRED.
- **WARNING** is counted separately. **INFORMATIONAL** is never in a badge.
- **Authority or system failure** is not an item. It is the banner (Section 19).
- Resolved items leave the list and remain in Activity.
- No dismiss or snooze exists in V1 (7.6).

---

## 8. Owner actions and decisions

### 8.1 Action inventory

Classes: **A** exposes an existing canonical action. **B** links to an existing workflow that runs elsewhere. **C** requires a new narrow canonical Owner action, which in Sprint 12 is only the cash-variance disposition (Section 12). **Excluded** means not in Sprint 12.

| Action                                                                                            | Class                                        | Canonical API                                      | Dashboard behaviour                                                                                                                               |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resume shop trading (CLOSING → ACTIVE; abandons the closing attempt)                              | A, **Owner-only at the server** (Section 11) | `resume_shop_trading`                              | Shown only when the session is CLOSING and the caller is Owner. Confirmation: "This cancels the current closing attempt." Lists the consequences. |
| Exception close                                                                                   | A                                            | `close_shop_session_with_exception`                | Shown only when CLOSING and missing evidence exists. Exact missing items must be acknowledged. Reason code required. Two steps.                   |
| Approve or reject a stock reconciliation line                                                     | A                                            | `stock_reconciliation_decide`                      | Per line, with reason and the exact delta shown before confirm. Approve creates a movement.                                                       |
| Set or clear a low-stock threshold                                                                | A                                            | `set_product_low_stock_threshold`                  | Inline on the product row. Save and clear are separate.                                                                                           |
| **Review or revise a cash variance**                                                              | **C** (Sprint 12.0)                          | New cash-variance disposition command (Section 12) | Per discrepancy. Review changes status only; it changes no accounting value.                                                                      |
| Review a NEEDS_ATTENTION or REJECTED operation                                                    | B (read)                                     | Owner read RPC over `operations`                   | Read-only provenance: type, effect class, result code, server time, session, actor role. **No resolve action.**                                   |
| Review a revoked-actor operation                                                                  | B                                            | `authorize_revoked_local_recovery` on the tablet   | Instructions: sign in on the tablet while online, then classify. Not remote.                                                                      |
| Review excess delivery report                                                                     | B (read)                                     | `list_excess_delivery_attention`                   | Read-only on the stock page                                                                                                                       |
| Review emergency purchase with unknown cost                                                       | B (read)                                     | `list_emergency_cost_attention`                    | Read-only                                                                                                                                         |
| Review credit customer, overdue or ban                                                            | A (read)                                     | Owner credit read RPCs (Section 17)                | Read-only                                                                                                                                         |
| Change credit policy, customer limit, legacy balance, cash policy, opening float, opening balance | Excluded                                     | Server RPCs exist; no UI                           | Not exposed (E8)                                                                                                                                  |
| Deposit variance review                                                                           | Excluded                                     | None                                               | Not in Sprint 12 (Section 12.9)                                                                                                                   |
| Inspect deposit evidence                                                                          | Not available                                | —                                                  | "Not tracked" (G8, E3)                                                                                                                            |
| Open count or close detail                                                                        | A (read)                                     | Existing readers                                   | Read-only                                                                                                                                         |
| Reveal customer ID number                                                                         | Excluded                                     | `reveal_customer_id_number`                        | Not on the dashboard                                                                                                                              |
| Catalogue, supplier and product administration                                                    | Out of Sprint 12                             | Existing UI                                        | Moved to `/owner/catalogue`                                                                                                                       |

### 8.2 Owner decisions (what "approval" means)

An **approval** changes a canonical record or authorizes an incomplete closing path. In V1 these exist:

1. Stock reconciliation decision (approve or reject a count line). Approve creates a movement.
2. Exception close (authorizes closing with recorded missing evidence).
3. Resume (cancels a closing attempt). Owner-only.
4. Revoked-actor local recovery classification (on the tablet).

A **cash-variance disposition** is an Owner **review** decision. It is not an approval. It never changes an accounting value (Section 12.2). It appears in band G as a review item.

Everything else is informational or review: variance, low stock, deposit variance, overdue credit, unrecorded operation, excess report, unknown cost. These are never labelled "approval".

### 8.3 Confirmation rules

- Confirm: resume (existing dialog); exception close (acknowledgement and button); stock approve (exact delta shown); stock reject (reason); cash-variance REOPENED (confirm that the review is being withdrawn).
- No confirmation for REVIEWED on a discrepancy: it is reversible by a REOPENED revision and shows the discrepancy's canonical identity.
- No confirmation for navigation, filters, refresh or threshold save.

### 8.4 Online-only

Every Owner action in Section 8.1 and Section 9 is online-only and disabled offline with "Connect to make this change." No Owner action is written to IndexedDB or any queue `[D: spec §4.10; Sprint 11.5 D1]`.

---

## 9. Owner mutation matrix

| Action                              | Caller                  | Online or offline    | Canonical API                                               | Idempotency                                                                                                                                                     | Locking (Sprint 11.5 lock order)                             | Result                                        | Audit                                                | Failure state and recovery                                                                                        |
| ----------------------------------- | ----------------------- | -------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Resume                              | Owner only (Section 11) | Online only          | `resume_shop_trading(session)`                              | Precondition: refused unless the session is CLOSING and the caller is Owner. A second call finds ACTIVE and is refused with no effect.                          | `L4` NO KEY UPDATE, `L5` UPDATE, `L1` SHARE (existing order) | ACTIVE; attempt aborted                       | `shop_session_state_history` row with actor and role | Timeout: read session state. ACTIVE means done; CLOSING means not done. Never blind-retry.                        |
| Exception close                     | Owner                   | Online only          | `close_shop_session_with_exception(...)`                    | `close_id` plus request hash. Same hash replays. Changed hash returns `close_id_conflict`. A different `close_id` after close returns `session_already_closed`. | `L4` NKU, `L5` UPDATE, `L1`                                  | CLOSED; close row; exception row; items       | Close row; exception row; history                    | Timeout: `get_session_close_result`. Never create a second `close_id`.                                            |
| Stock approve or reject             | Owner                   | Online only          | `stock_reconciliation_decide(jsonb)`                        | Decision identity inside the envelope (V-2). Replay with the same identity returns the stored decision.                                                         | `L6`, `L7`, `L8`                                             | Decision lines; movement on approve           | Decision row with actor, reason, time                | Timeout: `get_stock_reconciliation_status`. Re-read before retry.                                                 |
| Threshold set or clear              | Owner                   | Online only          | `set_product_low_stock_threshold(...)`                      | Same value returns `unchanged`; no new version                                                                                                                  | `L9`, `L8`                                                   | New version or `unchanged`                    | Versioned history                                    | Timeout: reload the current version; show the saved value                                                         |
| **Cash-variance disposition (new)** | Owner only              | Online only          | Section 12 command                                          | `review_command_id` plus canonical request hash (12.6)                                                                                                          | L1 SHARE, then subject lock (12.7)                           | One review row, or a stored rejection         | Review row and command ledger; Activity event (12.8) | Timeout: read the command ledger by `review_command_id`. Never resubmit under a new identity for the same intent. |
| Revoked-actor recovery              | Owner, on the tablet    | Online on the tablet | `authorize_revoked_local_recovery` and local classification | Existing `[D: Sprint 10.4]`                                                                                                                                     | Existing                                                     | Local classification; RPC writes no operation | Existing                                             | Existing. Not a dashboard action.                                                                                 |

**Refresh never retries a mutation.** Owner mutations set query `retry: false` explicitly. The global `retry: 1` applies only to queries.

---

## 10. Current session card

| Field                                          | Source                                                        | Empty or unknown                                  |
| ---------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------- |
| Current session state                          | `shop_sessions.state`                                         | "NO CURRENT BUSINESS SESSION" when no rows exist  |
| Business date and ordinal                      | `shop_sessions.business_date`, `session_ordinal`              | "Ordinal not recorded" for unknown-basis sessions |
| Opened at (server) and opened by (role)        | `shop_sessions.opened_at`, `opened_by` → membership role      | —                                                 |
| Activated at                                   | First `to_state = active` row in `shop_session_state_history` | "Not recorded"                                    |
| Last server-received operation in this session | `max(operations.received_at)` for the session                 | "No Worker activity yet"                          |
| Closing Mode                                   | Session state plus current attempt sequence                   | "Not closing"                                     |
| Count state (stock and cash)                   | Section 13.4                                                  | —                                                 |
| Close status and blockers                      | `get_session_close_prerequisites`                             | Shown only when CLOSING                           |
| Basis source                                   | `cash_position_view.basis_source`                             | "Not available"                                   |
| Quality (Section 15.1C)                        | Derived                                                       | —                                                 |
| Source freshness (Section 15.1B)               | Worker check-in                                               | "No check-in recorded"                            |

Rules:

- Closing Mode is shown in plain words: "Sales and cash payments are paused. Stock and cash must be counted before closing."
- In CLOSED: close result and "The next business day has not been opened." No ACTIVE or CLOSING controls.
- Opening a business day is a Worker action (`open_shop_session`) and is not an Owner control in Sprint 12.

---

## 11. Resume authority (corrected)

### 11.1 Scope

This section is the server contract for Owner-only resume. Attention rules are in Section 7.

### 11.2 Resume authority — final contract [C]

- **Owner-only at the server layer, for every shop.** The caller must be an authenticated, active, same-shop **Owner**. The Owner check does not depend on whether a closing or stock-count regime has been activated.
- Checks, in order: authenticated caller; active membership (not revoked) in the session's shop; role = Owner; canonical session state = CLOSING; existing transition checks.
- Worker call: the server refuses with `not_authorized` **before any state change**. No history row is written for a denial.
- **Implementation shape (authority only).** The Owner predicate in `private.transition_shop_session` is applied to the `closing → active` transition without the regime condition. The role used is the one read under the membership SHARE lock that the transition already takes. Nothing else changes.
- **Preserved, unchanged:** session row lock and lock order (`L4` NKU, `L5` UPDATE, `L1` SHARE); closing-attempt semantics; count invalidation on abort; the CLOSING → ACTIVE state rule; history and audit provenance; the other transitions (`ACTIVE → CLOSING`, `CLOSING → CLOSED`, `OPEN → ACTIVE`).
- **Compatibility.** The only client resume caller is the Owner page, so no Worker UI path breaks. Any server test that resumes a session with a Worker token in a non-regime shop asserts the old behaviour and must be corrected in the same change (V-12).
- **Contradiction resolved.** Section 2.5 shows the current implementation contradicts the Sprint 11.5 authority matrix for non-regime shops. This contract adopts the matrix's rule for all shops.

---

## 12. Cash variance review and disposition [C]

This section is new. E2 is locked (Section 32): a narrow Owner cash-variance review capability is part of Sprint 12.0.

### 12.0 SPEC §4.5 — locked interpretation and supersession

**Locked interpretation.** For Sprint 12 and V1 cash discrepancy handling, the canonical product behaviour is **Owner review and acknowledgement**. It is **not an accounting adjustment**. This interpretation is authoritative for this feature.

1. A non-zero canonical cash variance remains **historically true**. The count, its stored variance and its expected basis are permanent facts.
2. The Owner may **review and acknowledge** the variance (REVIEWED) and may withdraw that acknowledgement (REOPENED). The review record is the **authorized operational response** to the discrepancy.
3. **No accounting adjustment is required** to disposition a cash variance, and **none is created**. Sprint 12 does not design a cash-adjustment subsystem.
4. **No accounting adjustment, and no review, may rewrite**:
   - counted cash;
   - Expected cash;
   - variance;
   - cash movements;
   - deposits (actual or expected);
   - the close result;
   - historical accounting truth.
5. An explanatory note, where given, is **optional bounded audit context**. It is not required to alter accounting and cannot alter accounting.
6. A review never closes deposit variance (12.9) and never alters a close.

**Supersession record.**

| Spec §4.5 item                                                                                                                                                            | Status for Sprint 12                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "An authorized explanation or adjustment is a separate record." Applied to cash count variance.                                                                           | **Superseded for Sprint 12 scope.** Replaced by the review and acknowledgement record (12.3). "Explanation" and "adjustment" as accounting-effect or explanation-category records are not part of this feature. |
| "A cash or deposit discrepancy remains visible and is not auto-corrected."                                                                                                | In force. Honoured: the variance stays visible in cash history permanently, and no automatic correction exists.                                                                                                 |
| "The system preserves expected amount, counted amount, variance, actor, and time. The worker cannot edit the expected amount."                                            | In force. Honoured: Section 12.2 freezes these values.                                                                                                                                                          |
| "The prior variance remains permanently attached to its reconciliation and is not erased by carry-forward."                                                               | In force. Honoured: the discrepancy identity is permanent (`cash_variance:<id>`).                                                                                                                               |
| Closing cash, carried-forward cash, retained target, expected bankable amount, actual deposit and deposit variance are separately inspectable and traceable to movements. | In force. Honoured by the cash card and the close result.                                                                                                                                                       |

**Scope.** The supersession applies to Sprint 12 and this feature. This design does not edit the spec file. This section is the authoritative record for Sprint 12 implementation and acceptance.

**Verdict:** RESOLVED.

### 12.1 Canonical subject

A **cash-variance subject** is one canonical cash count `C` such that all of the following hold:

- `C` is a canonical cash count row of shop `S`, bound to business session `B` and closing attempt `K`. The binding fields are `C.shop_id`, `C.shop_session_id` and `C.closing_attempt_seq`, and the count identity is `C.id`.
- `C.variance_cents` is stored and is **not zero**. A null variance means the expected amount is unknown (no basis), which is a data-quality state, not a discrepancy (12.5).
- `C` is **effective**: no other canonical count row for the same shop, session and attempt names `C` as the count it supersedes. Superseded legacy counts are history only.
- Scope: an effective count is in scope **whatever state its attempt is in** (current CLOSING attempt, aborted attempt, or the attempt of a CLOSED session). A discrepancy never leaves attention silently because an attempt was aborted.

**Canonical discrepancy identity:** `cash_variance:<C.id>`.

**Request binding.** The client supplies identities only: shop, session, attempt sequence and count identity. It never supplies an amount, a variance or an expected value. The server reads `variance_cents` and the basis fields from `C`. If any identity field does not match `C`, the result is `subject_not_found`, which discloses nothing about other shops or sessions.

**Backlog.** At first deployment every effective non-zero count without a current REVIEWED disposition opens an attention item at its canonical time. Nothing is auto-closed, aged out or hidden. This is deterministic and expected.

### 12.2 Accounting immutability (frozen)

A cash-variance review or revision **never changes** any of the following:

- counted cash;
- expected cash;
- variance;
- cash movements and their sums;
- opening basis and basis source;
- retained amount and expected deposit;
- actual deposits;
- close results;
- any historical accounting row or history row;
- historical accounting truth as a whole.

No accounting adjustment is required by a variance, and the review performs none (Section 12.0).

The review path takes no lock on accounting rows, writes to no accounting table, and writes only the review row and the command-ledger row (12.6). The review changes **only current Owner attention status** for its subject. The canonical discrepancy stays historically visible permanently in cash history, close history and Activity.

### 12.3 Review record, revisions and vocabulary

**Disposition vocabulary (V1, narrow):**

- `REVIEWED`: the Owner has reviewed this canonical discrepancy and acknowledges it. It states no cause and changes no amount.
- `REOPENED`: withdraws the current REVIEWED disposition, so the discrepancy is open again. It is valid only when the current disposition is REVIEWED.

No other disposition exists in V1. Words such as "explained", "adjusted", "written off" or "approved" would imply accounting effects and are not used. The interpretation of spec §4.5 for this feature is locked in Section 12.0: Owner review and acknowledgement, not accounting adjustment.

**Note (audit context only).** Optional for both dispositions. It is bounded audit context, is never required to alter accounting, and can alter no amount or accounting row. If present: at most 200 characters; trimmed; control and format characters rejected; the ID-like digit guard used by the shared sync contracts applied. The note is shown on the discrepancy detail, not in Activity.

**Revision rules (per subject).**

- Revisions are numbered 1, 2, 3 …, unique per subject.
- Each revision is a **new immutable row**. No row is updated or deleted. Each new row records the number of the revision it supersedes (or none for revision 1).
- The **current disposition** is the row with the highest revision number for the subject.
- Valid transitions: REVIEWED when the current disposition is none or REOPENED; REOPENED when the current disposition is REVIEWED.
- REVIEWED when the current disposition is already REVIEWED is refused as `already_reviewed` and writes no row. To change a note, the Owner REOPENS and then REVIEWS, which gives a clear two-revision history.

### 12.4 Attention closure

- Open: the subject is in scope (12.1) **and** there is no current disposition, or the current disposition is REOPENED.
- Closed: the current disposition is REVIEWED.
- A closed subject leaves current attention, the badge and band G. It remains in cash history with its status "Reviewed by Owner" plus reviewer, server time and revision.
- A review never sets a variance to zero and never changes severity of any other item.
- **New discrepancy = new subject.** A new count that differs creates a new `cash_variance:<id>` item. The reviewed earlier discrepancy stays closed. It is never reopened because a later count differs.

### 12.5 Authority

The server checks, in this order, before any write:

1. Authenticated caller present. Otherwise `not_authorized`.
2. Active membership (not revoked) for the **shop**, with role **Owner**, read under the membership SHARE lock. Any other caller (Worker, revoked, never-member, cross-shop Owner) receives `not_authorized` and no subject detail. **A Worker can never create or revise a disposition.**
3. Subject identity matches `C` (shop, session, attempt, count). Mismatch or unknown identity: `subject_not_found`.
4. `C` is effective (12.1). Otherwise `subject_not_found`.
5. `C.variance_cents` is null: `no_expected_basis`. Zero: `not_a_discrepancy`.
6. Disposition is valid for the current state (12.3): otherwise `already_reviewed` or `not_reviewed`.
7. The supplied expected revision equals the current revision (12.7): otherwise `disposition_stale`, which returns the current state.

Steps 2 to 7 run under the locks in 12.7.

### 12.6 Command identity and idempotency

- **Command identity:** `review_command_id` (UUID), generated once per user intent and reused on every retry of that intent.
- **Canonical request hash** over: shop, cash count identity, session, attempt sequence, disposition, expected revision, and the normalized note (or its absence). Excluded: command identity (it is the key), the actor (bound by authentication), and time.
- **Command ledger:** one row per (shop, `review_command_id`). It stores the request hash, the outcome (`ACCEPTED` or `REJECTED`), the code, and the resulting revision number (if accepted).
- **Same command ID and same hash:** return the stored outcome and revision. No new row. No state change.
- **Same command ID and different hash:** `review_command_conflict`. No row is written. The stored outcome is unchanged.
- **Network retry of an accepted command:** returns ACCEPTED with the original revision. It never creates a second revision.
- **Rejected commands are terminal.** Steps 3 to 7 that fail after the Owner check are stored as REJECTED with their code. A retry of the same command ID returns the same rejection. A new user intent uses a new command ID.
- Steps 1 and 2 (authentication and authorization) are not stored, so unauthorized callers cannot write to the ledger.

### 12.7 Concurrency

- **Serialization.** After the membership SHARE lock (`L1`), the write takes a transaction-scoped lock keyed on the canonical subject `(shop, cash count identity)`. No other path takes this lock. The review path takes no session lock (`L4`, `L5`), so it cannot create a wait cycle with resume, close, cash writers or counts.
- Under that lock the write reads the current revision, compares it with the supplied expected revision, and inserts or refuses.
- **Uniqueness backstop.** Unique `(shop, cash count identity, revision number)` and unique `(shop, review_command_id)`.
- **Guarantees:**
  - at most one row per revision number per subject;
  - the current disposition is the single row with the highest revision number;
  - two Owner tabs holding the same expected revision: the first commits revision n+1; the second reads n+1 ≠ its expected revision and returns `disposition_stale` with the current state, without writing;
  - a losing request never changes an accounting fact;
  - a duplicate or retried command produces exactly one row.
- The expected revision is part of the request hash, so a stale retry of an accepted command still replays its original outcome.

### 12.8 Activity

Each **accepted** command (REVIEWED or REOPENED) produces one Owner Activity event:

- kind: cash-variance disposition;
- actor: the authenticated Owner's role and opaque reference, taken from the review row, never inferred from UI state;
- server time: the review row's recorded time;
- reference: the cash count identity, the business session's ordinal and business date, and the attempt sequence;
- disposition and revision number;
- superseded revision number, or none.

Rejected commands produce no Activity event. They are visible only through the command ledger.

### 12.9 Deposit variance is separate [C]

- The cash-variance review applies **only** to cash count variance. It never closes deposit-variance attention, and deposit variance has no review path in Sprint 12 (no deposit-review mutation is invented).
- Deposit variance (W1) is a WARNING while its session is not CLOSED. When the session is CLOSED it becomes INFORMATIONAL history in cash history and Activity. It is never closed by any Sprint 12 action.
- E3 means only that deposit-slip evidence is not tracked. It does not create any attention item.

### 12.10 Stored data (design only)

- **Review row:** shop; cash count identity (composite foreign key to the count); session; attempt sequence; revision number; disposition; note (nullable, bounded); superseded revision (nullable); actor user; actor membership; recorded time; command identity; request hash.
- **Command ledger:** shop; command identity; request hash; outcome; code; resulting revision (nullable); recorded time.
- Both tables: insert-only (update, delete and truncate denied); no Worker grant; read by Owner only.

### 12.11 Test matrix

See Section 29, cash-variance rows.

---

## 13. Stock

### 13.1 Product states (from `private.stock_state`) [V]

| State                        | Condition                              | Label                                                     |
| ---------------------------- | -------------------------------------- | --------------------------------------------------------- |
| `not_initialized`            | No opening line                        | "No opening stock yet"                                    |
| `negative_expected`          | Expected < 0                           | "Negative expected stock" (A7)                            |
| `out_of_stock`               | Expected = 0                           | "Out of stock" (W3 when active and sellable)              |
| `low_stock`                  | Threshold set and expected ≤ threshold | "Low stock" (W2 when active)                              |
| `in_stock` with threshold    | Threshold set and expected > threshold | "In stock"                                                |
| `in_stock` without threshold | Threshold null                         | **"In stock, no threshold set"**, counted separately (I1) |

### 13.2 Summary metrics

- Physical products: total, active, inactive, sellable.
- Active counts by state: not initialised, out, low, in stock with threshold, in stock without threshold.
- Inactive count, shown separately, with no selling-risk counts.
- Pending reconciliation lines (A6) and excess reports (A8).
- In transit: owner-procurement purchase lines with remaining quantity. Informational.
- Last receipt time per product.
- "Overdue receiving" is not computed. No receiving deadline policy exists.

### 13.3 Thresholds

- Per product, owner-set, versioned (`product_stock_threshold_history`, current version view) `[V]`.
- No global default. No product receives a threshold automatically.
- A product with no threshold is never low stock.

### 13.4 Count state (Owner-visible, server truth only) [C]

The Owner sees only these states, each derived from canonical rows:

| State                   | Meaning (server truth)                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| NOT SUBMITTED           | The session is CLOSING and no valid stock count has been submitted for the current attempt                           |
| SUBMITTED               | A valid count was submitted for the current attempt and no line differs                                              |
| DISCREPANCY             | A valid submitted count has at least one non-zero line difference with no decision on that line                      |
| RECONCILIATION REQUIRED | Discrepancy lines have pending decisions (A6 open)                                                                   |
| RECONCILED              | Every discrepancy line has a decision                                                                                |
| BLOCKED                 | Discrepancy lines cannot be decided because canonical unresolved operations exist (from `list_stock_reconciliation`) |
| ABORTED (history)       | The count belongs to an aborted attempt. Never current.                                                              |

When the session is not CLOSING: "No closing in progress", and historical counts show their final state. **"Blind count in progress" and "Count due" are removed.** The Owner cannot know that a Worker is entering a count, because drafts may be local and offline. A future canonical progress event may change this (none exists now).

### 13.5 Inactive products [C]

- **Selling-risk alerts apply only to active products:** low stock (W2), out of stock (W3) and no threshold (I1). An inactive product does not generate them. It is not part of the current operating assortment.
- **Inventory-integrity alerts apply regardless of the active flag:** negative expected stock (A7), stock discrepancy line (A6) and excess delivery report (A8). Canonical stock integrity requires them.
- Inactive products stay visible in stock detail and catalogue, labelled "inactive", with their canonical balance. A `not_initialized` inactive product raises nothing.
- The summary's selling-risk counts cover active products only. The inactive count is shown separately.

### 13.6 Count and reconciliation

- Counted, expected, difference, decision and unresolved operations come **only** from `list_stock_reconciliation`. The dashboard never recalculates expected or difference.
- Decision states come from that reader's canonical state field. Exact enum confirmation is V-1.

### 13.7 Receiving

- In-transit purchases, partial receipts, emergency or local purchases with unknown cost, and excess reports (A8).
- No procurement workflow is added.

---

## 14. Credit

### 14.1 Metrics

| Metric                            | Definition                                                   | Source                                      |
| --------------------------------- | ------------------------------------------------------------ | ------------------------------------------- |
| Total outstanding                 | Sum over customers                                           | Owner credit summary (one server aggregate) |
| Customers with balance            | Count where outstanding > 0                                  | Summary                                     |
| Overdue amount and customers      | Sum of overdue outstanding; count where `has_unpaid_overdue` | `private.credit_delinquency_state`          |
| Banned customers                  | Count where `ban_active`, each with `ban_until_exclusive`    | Same                                        |
| Oldest open due date              | Minimum due date across open obligations                     | Obligations                                 |
| Repayments in the current session | Sum of repayments with `shop_session_id` = current session   | `credit_repayments`                         |
| Recent credit sales               | Sales with a credit payment, newest first                    | `sale_payments`                             |
| Headroom                          | `availableHeadroomCents` per customer                        | Server                                      |

All amounts are exact cents text.

### 14.2 Customer list

- Order: overdue first, then oldest due date, then outstanding descending, then customer reference.
- Page size 50, server-capped.
- Fields: customer reference, name, surname, outstanding, overdue amount, oldest due date, ban state and end date, eligibility reason.
- **Phone** only on customer detail, online, not cached.
- **ID number: never.** No dashboard response includes it.

### 14.3 Alerts

| Condition                                    | Severity                 | Note                                                    |
| -------------------------------------------- | ------------------------ | ------------------------------------------------------- |
| Unpaid obligation past due                   | ACTION REQUIRED (A9)     | Any amount (spec §4.7). Ban shown as child when active. |
| Ban active without overdue                   | WARNING (W4)             | Ends at `ban_until_exclusive`                           |
| Repayment recorded                           | INFORMATIONAL (Activity) | —                                                       |
| Credit attempt refused for a banned customer | INFORMATIONAL (Activity) | —                                                       |
| Near limit                                   | Not in V1 (E4)           | Headroom shown; no alert                                |

No predictive scoring.

### 14.4 Privacy fields

| Field                                                       | Dashboard                                |
| ----------------------------------------------------------- | ---------------------------------------- |
| Customer reference, name, surname                           | Yes                                      |
| Phone                                                       | Customer detail only, online, not cached |
| ID number                                                   | **No**                                   |
| ID verification status (`identity_verified`, `verified_at`) | Status only                              |
| Evidence references, signed URLs                            | No                                       |

---

## 15. Freshness, quality and Worker check-in

### 15.1 Three separate concepts [C]

These are independent. None derives from another, and no UI element may merge them.

**A. Dashboard response age** (display only). Monotonic elapsed time since the module's last successful response was received on this device.

| Label   | Condition                                |
| ------- | ---------------------------------------- |
| CURRENT | ≤ 60 seconds                             |
| RECENT  | > 60 seconds and ≤ 5 minutes             |
| STALE   | > 5 minutes                              |
| UNKNOWN | The module has never returned a response |

A separate **connection** indicator shows when the browser is offline. Offline does not change the response-age label; it adds a banner and disables controls.

**B. Source freshness** (how recently the relevant server-observed source updated).

| Source                                              | Presentation                                                                                                                                        |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker check-in                                     | CURRENT ≤ 15 minutes; RECENT > 15 minutes and ≤ 60 minutes; STALE > 60 minutes; UNKNOWN when no valid check-in exists for the device (Section 15.3) |
| Latest canonical sale, count, operation or movement | Absolute server time, "last at <time>" or "none recorded". No CURRENT or STALE label, because no business threshold exists for these.               |

**C. Data quality** (is the business truth complete and decidable). One value per module, from this set:

| Value           | Meaning                                                                                                                                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GOOD            | Canonical inputs are readable and nothing in scope makes the figure incomplete. **GOOD does not mean "all good."** It can coexist with open attention, which then sets NEEDS ATTENTION.                     |
| INCOMPLETE      | Canonical inputs are known to be missing or pending, such as operations awaiting dependencies, possibly unrecorded operations in scope, missing closing prerequisites, or the possible-unsynced flag below. |
| UNKNOWN         | The canonical value cannot be determined, such as no cash basis, unknown expected amount, or an unreadable product state.                                                                                   |
| NEEDS ATTENTION | At least one open CRITICAL or ACTION REQUIRED item is in the module's scope.                                                                                                                                |

**Precedence when several apply to one module:** UNKNOWN, then NEEDS ATTENTION, then INCOMPLETE, then GOOD. All applicable reasons are listed beneath the badge.

**Module rules**

| Module | GOOD when                                                      | INCOMPLETE when                                                                   | UNKNOWN when                   | NEEDS ATTENTION when                            |
| ------ | -------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------- |
| Sales  | No possibly-unrecorded sale operation in the window            | A sale operation is in an unresolved state or awaiting dependencies in the window | —                              | A sale-related CRITICAL or ACTION item is open  |
| Cash   | Expected known; no awaiting cash operations; prerequisites met | Closing prerequisites missing; awaiting cash operations; possible-unsynced flag   | Basis none or expected unknown | Open cash variance or cash-class operation item |
| Stock  | All active products' states readable; no pending count         | Count NOT SUBMITTED during CLOSING; possible-unsynced flag                        | A product state unreadable     | Open A6, A7 or A8                               |
| Credit | Customer summary readable                                      | —                                                                                 | Summary unreadable             | Overdue (A9)                                    |
| System | Check-in CURRENT                                               | Check-in STALE, or latest check-in reports pending work                           | Check-in UNKNOWN               | W5 open                                         |

**POSSIBLE-UNSYNCED-LOCAL-WORK flag.** True when the current session is OPEN, ACTIVE or CLOSING **and** either the device's check-in is not CURRENT or its latest check-in reports pending work greater than zero. The flag is a quality reason only. It is never presented as a fact that work exists.

### 15.2 Labels and thresholds

Thresholds (E1, locked): dashboard response age and Worker check-in age as in 15.1A and 15.1B. Label rules are fixed: each label is a deterministic function of the age and of availability. UNKNOWN is never displayed as CURRENT. Green is never used for quality or freshness without its label.

### 15.3 Worker sync check-in [C]

**Event definition.** A **server-observed successful online sync check-in** is an authenticated Worker device check-in, sent only after the same sync pass has received a valid authoritative canonical pull for that shop and device. The server accepts it under the binding rules below and records its server receipt time.

It means exactly: _an authenticated Worker device reached the canonical sync path at server time X._ It does **not** attest that every local operation has synced.

**What is not a check-in:** login; app open; route navigation; browser focus or visibility; a Realtime connection; a timer alone; a failed, partial or interrupted sync pass; creation of a local-only operation; a server read that did not come from a successful pull; any Owner session on the tablet.

**Honesty about the server's knowledge.** The server cannot independently prove that the device's pull succeeded. The check-in is trusted only as an authenticated, bound claim of sync completion. It is **freshness evidence only** (15.3, authority boundary).

**Binding (server, before any write).**

1. Authenticated caller present.
2. An active, not-revoked **Worker** membership for the shop.
3. A device enrollment for the triple (shop, device, caller) whose membership is that membership (`device_actors`). Otherwise `device_binding_invalid`.
4. The device belongs to the shop.
5. Any failure: generic denial with no write. A wrong-shop caller, a revoked membership, a non-Worker (including an Owner signed in on the tablet) and a wrong-device binding are all refused.

**Role gate (explicit, final freeze).** The check-in write requires the caller's membership role to be **Worker**. The gate is not "any active member". An authenticated, active Owner, or any other non-Worker caller, MUST NOT create or advance a Worker freshness head. This holds even when the Owner belongs to the same shop, the device exists, and every other identifier is valid. The denial is server-side (`not_authorized`), writes no head and leaves any existing head unchanged (OD85, M86, Section 29.2). Widening the role gate from Worker-only to any active member is a defect.

**Bounded claims** (accepted, displayed as "reported by tablet", never used for authority):

- `pass_seq`: device-held monotonic counter of sync passes, integer, bounded.
- `check_in_id`: UUID, one per check-in.
- `app_version`: bounded string, safe character set, maximum 32.
- `pending_count`: integer 0 to 10 000.
- `device_label`: maximum 40 characters, safe character set, ID-like digit guard.

Unknown fields are rejected.

**Server time.** `observed_at` is the server time read **under the lane lock**, and is non-decreasing: `observed_at := greatest(server now, stored head observed_at)`. Device clock values are never read.

**Lane.** The lane is (shop, device). The pass counter is stored in the same durable device state as the device identity. A clean device with a new device identity starts a new lane, which is consistent with the Sprint 10 identity policy `[D]`.

**Latest-write rules.** The server keeps one head record per lane.

| Condition                                                                         | Result                                                                                    |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| No head                                                                           | Accept. Store the head.                                                                   |
| `check_in_id` equals the head's                                                   | **Replay.** Return the stored head. No change.                                            |
| `pass_seq` less than the head's                                                   | `superseded`. No change. A delayed or replayed older check-in cannot replace a newer one. |
| `pass_seq` equal to the head's, different `check_in_id`                           | `check_in_identity_conflict`. No change.                                                  |
| `pass_seq` greater than the head's, within 60 seconds of the head's `observed_at` | `rate_limited`. No change. Freshness fails toward STALE, never toward CURRENT.            |
| `pass_seq` greater than the head's, otherwise                                     | Accept. Replace the head.                                                                 |

**Replay and bounds.** Replays return the stored result. One head per lane means storage does not grow. Accepted replacements are rate-limited to one per lane per 60 seconds on server time. No append log is kept, because no business use of check-in history exists. The Owner sees the latest head only.

**Authority boundary (frozen).** A check-in grants nothing. It cannot confer:

- offline mutation authority, including the 72-hour lease and any runtime authority check;
- session authority;
- membership or device enrollment;
- operation acceptance;
- count or close authority;
- any read that gates a write.

The head is read only by the Owner freshness read. No authorization, startup, offline, session, operation, count or close path reads it.

**Outbox.** A check-in does **not** imply that the local outbox is empty. Owner copy states this, and `pending_count` is displayed only as "reported by tablet at <time>".

**Revoked membership.** If the membership is revoked after a check-in, the head remains as the last report but is shown as "Device no longer enrolled". Its check-in age labels do not show CURRENT.

**Owner read.** `owner_freshness_summary` returns, per lane: the head's server time, its labelled claims, enrolment status, and the derived source-freshness label.

### 15.4 Honesty statement

Module H and the attention item W5 state:

> The tablet can hold work the server has not received. That work is not visible here. The absence of a recent check-in or of recent activity does not prove there is no unsynced work.

The server cannot see `LOCAL_RECOVERY`, a lane head blocked by another actor, transport retries, or unsent drafts (G10).

---

## 16. Business performance (corrected windows) [C]

### 16.1 Windows

**The only required Owner Dashboard performance windows are TODAY, 7 TRADING SESSIONS and 30 TRADING SESSIONS.** No other performance window is required or provided. The relationship of the 30-session window to spec §9 "monthly" is locked in Section 16.4.

Windows are **session windows**, not calendar windows and not date ranges.

- **Current session:** the latest session in established order (Section 6), in any canonical state. It is always the newest session in every window.
- **Last 7 sessions:** the current session plus up to 6 previous sessions in established order, up to 7 in total.
- **Last 30 sessions:** the current session plus up to 29 previous sessions, up to 30 in total.
- **Fewer than 7 or 30 sessions exist:** the window contains all sessions that exist. It is labelled with its actual count.

A partially completed current session is included and labelled **in progress**. A CLOSED current session is labelled completed. No in-progress session is compared silently as a complete day.

The window carries **historical order uncertain** when it includes any unknown-basis legacy session (Section 6).

### 16.2 Metrics in V1

| Metric                                  | Included                                    | Basis                                                      |
| --------------------------------------- | ------------------------------------------- | ---------------------------------------------------------- |
| Gross sales                             | Yes                                         | Canonical sales, exact                                     |
| Transactions                            | Yes                                         | Canonical                                                  |
| Average basket                          | Yes                                         | Derived, labelled                                          |
| Payment mix                             | Yes                                         | Canonical                                                  |
| Trend per session                       | Yes                                         | One row per session, exact text                            |
| Top products by quantity and by revenue | Yes                                         | Canonical, 20 maximum                                      |
| Cash variance frequency                 | Yes                                         | Count of effective non-zero counts per session (canonical) |
| Stock discrepancy frequency             | Yes                                         | Count of count attempts with a discrepancy                 |
| Low-performing products                 | **No.** No definition exists.               | —                                                          |
| Credit trend                            | **No.** The server holds no balance series. | —                                                          |

### 16.3 Explicitly rejected

- **Profit, margin, gross profit, operating result.** `sale_lines` has no cost snapshot (G7) and the costing algorithm is undecided `[D: spec §4.1]`.
- **Net revenue.** No refunds or corrections exist (G4).
- **Forecasts, scores, benchmarks.**
- **Zero-filled calendar trends.** A missing session is not a zero day.

---

### 16.4 SPEC §9 "monthly" — locked interpretation

**Locked interpretation.** For the Sprint 12 Owner Dashboard, the spec §9 "monthly" reporting requirement is satisfied by the rolling **30-trading-session** view. This is the operational dashboard equivalent of the broader monthly requirement for Sprint 12.

- **Required windows.** TODAY, 7 TRADING SESSIONS and 30 TRADING SESSIONS are the only required performance windows (Section 16.1).
- **Definition of 30 trading sessions.** The current session (in any canonical state) plus up to 29 previous sessions in established session order (Section 6). If fewer than 30 sessions exist, the window contains all of them and is labelled with its actual count.
- **Relationship to a calendar month.** None. The window is not anchored to a calendar boundary, is not a month, and carries no "month" label. A calendar month can contain a different set of sessions. The dashboard never presents a 30-session figure as a month, and never presents a calendar-month figure as this window.
- **Not in Sprint 12:** calendar-month reporting; a month selector; any month-end reporting subsystem; separate monthly report exports.
- **Deferred.** A true calendar-month reporting subsystem, if desired, belongs to a future reporting or export scope. The other spec §9 monthly report contents (estimated operating result, stock valuation, category performance, supplier spend) are not dashboard windows and are not part of Sprint 12. Profit and margin labels remain excluded (E7).
- **Implementation constraint.** Implementation must not silently add calendar-month semantics. No Sprint 12 surface may carry a month selector, a calendar-month window, a date-range input, or a "month" or "monthly" label. A planned structural scan covers this (Section 29.5, mutant M87).

**Verdict:** RESOLVED.

## 17. Read-model architecture

### 17.1 Shape

**Several narrow, owner-only read surfaces**, one per module family, each with its own authority check, bounded output and `asOf`. The client composes them. There is no single dashboard RPC, because one would couple modules and hide partial failures. There are no unconstrained client table reads, because those would move money aggregation into the browser.

### 17.2 Surfaces (design; no SQL written)

| Surface                                                          | Returns                                                                                                                                                                                                   | Bounds                               |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `owner_attention_page(shop, filters, cursor, limit)`             | `asOf`; totals by severity, category, effect class and open parents; typed items; next cursor. **Totals and items come from one statement.**                                                              | Page ≤ 100                           |
| `owner_sales_summary(shop, window)`                              | Gross, transactions, payment mix, digital and physical split, average, sessions included, current session identity, in-progress flag, order-uncertain flag, `asOf`                                        | ≤ 30 sessions                        |
| `owner_sales_trend(shop, window)`                                | One row per session, in established order                                                                                                                                                                 | ≤ 30 rows                            |
| `owner_sales_top_products(shop, window, limit)`                  | Top by quantity and by revenue                                                                                                                                                                            | ≤ 20                                 |
| `owner_sales_recent(shop, cursor, limit)`                        | Sales with time, total, methods, actor role                                                                                                                                                               | ≤ 50                                 |
| `owner_cash_summary(shop)`                                       | Current session cash card; basis; movement totals by type; latest count and variance; retained; expected deposit; deposits list; awaiting cash operations; **review status per effective non-zero count** | Deposits ≤ 20; reviews ≤ 50 per page |
| `owner_cash_variance_detail(shop, count identity)`               | Review history for one subject, revision by revision                                                                                                                                                      | Revisions ≤ 50                       |
| **`owner_cash_variance_disposition(...)`** (command, Section 12) | Stored outcome for a command                                                                                                                                                                              | —                                    |
| `owner_stock_summary(shop)`                                      | Counts by state (active and inactive separately); unthresholded count; pending decisions; in-transit totals; count state                                                                                  | Counts only                          |
| `owner_credit_summary(shop)`                                     | Totals                                                                                                                                                                                                    | Aggregates only                      |
| `owner_credit_customers(shop, filter, cursor, limit)`            | Customer rows; no ID, no phone                                                                                                                                                                            | ≤ 50                                 |
| `owner_activity_page(shop, cursor, limit, kinds)`                | Canonical events (Section 22)                                                                                                                                                                             | ≤ 100                                |
| `owner_freshness_summary(shop)`                                  | Server now; last server-received operation; check-in head per lane                                                                                                                                        | Lanes ≤ 20                           |
| `record_device_sync_checkin(...)` (Worker, Section 15.3)         | Stored head outcome                                                                                                                                                                                       | —                                    |

Existing RPCs are reused unchanged for session prerequisites, close results, count results, reconciliation, thresholds and customer position detail, except the resume authority correction (Section 11.2).

### 17.3 Authority (every new owner read and the command)

- `SECURITY DEFINER`, `search_path` empty, all references schema-qualified.
- First check: authenticated caller and active Owner membership of the shop. Otherwise `not_authorized`.
- Revoked from public, anonymous and service roles; granted to authenticated only.
- Workers receive `not_authorized` from every owner read and command.
- Parameters are validated: shop identity, enum window and filter, bounded integers, opaque cursor bound to the shop.
- No free text input, except the bounded disposition note.
- No payload, ID number, evidence reference, signed URL or token in any output.

### 17.4 Exactness

- Money: integer cents at rest. Server sums use exact numeric and are transported as text. The client parses with `BigInt`.
- Quantities: thousandths text with unit max-decimals. Fractions are preserved.
- Display rounding is allowed **only** for the average, labelled.
- Plotted heights are non-authoritative. Printed labels are exact text.
- The client never sums money or quantities across rows.

### 17.5 Composition

- Each module requests its own surface. Modules do not share a snapshot.
- A combined figure is shown only when all of its inputs succeeded and were read in the same refresh cycle. Otherwise each figure shows its own `asOf`.
- Badges come from the same response as their list.

### 17.6 Read-model matrix

| Module       | Canonical source                                                       | Aggregation                     | Freshness source      | Sensitive                 | Cache                                            | Error behaviour                       | Detail             |
| ------------ | ---------------------------------------------------------------------- | ------------------------------- | --------------------- | ------------------------- | ------------------------------------------------ | ------------------------------------- | ------------------ |
| Session card | `shop_sessions`, history, prerequisites                                | Server                          | Response age          | No                        | In memory, keyed by shop and identity generation | "Session not available"; no inference | `/owner/cash`      |
| Attention    | Section 7 sources                                                      | Server (`owner_attention_page`) | Response age; quality | Operational; no payload   | In memory; refetch on focus                      | Banner; never zero counts             | `/owner/attention` |
| Sales        | `sales`, `sale_payments`, `sale_lines`                                 | Server                          | Response age; quality | Operational               | In memory                                        | "Sales not available"                 | `/owner/sales`     |
| Cash         | `cash_position_view`, counts, `bank_deposit_view`, closes, review rows | Server                          | Response age; quality | Owner financial           | In memory; not persisted                         | "Cash not available"                  | `/owner/cash`      |
| Stock        | `list_stock_products`, reconciliation, summary                         | Server                          | Response age; quality | Operational               | In memory                                        | Module error                          | `/owner/stock`     |
| Credit       | Credit position, obligations, repayments                               | Server                          | Response age; quality | Customer financial; no ID | In memory; detail not persisted                  | Module error                          | `/owner/credit`    |
| Activity     | Canonical event tables                                                 | Server (paged)                  | Server time           | Operational               | In memory per page                               | Retry                                 | `/owner/activity`  |
| System       | Operations; check-in head                                              | Server                          | Source freshness      | Operational               | In memory                                        | "Unknown"; never green                | W5                 |
| Performance  | Session windows                                                        | Server                          | Response age; quality | Operational               | In memory                                        | Module error                          | `/owner/sales`     |

---

## 18. Privacy, account switching, caching, realtime and refresh

### 18.1 Privacy rules

- P1. Owner payloads contain no ID number, evidence reference, signed URL, operation payload, token or device-local data.
- P2. Phone appears only on customer detail, online, not cached.
- P3. Attention and activity use operation metadata and the derived effect class only. Payloads are read only inside a private function that returns a class.
- P4. The Worker read model is unchanged. Sprint 12 adds no Worker dashboard data.
- P5. Logs and error text carry no amounts or identity values.

### 18.2 Account switching and caching

- Keys: `['owner', shopId, identityGeneration, module, params]`.
- A response is applied only if its captured generation equals the current generation.
- On sign-out, Owner→Worker switch, account change or revocation: clear the query cache (already done at identity transitions) and remove Owner-only local keys.
- **Persistence:** no money, customer or attention data is written to `localStorage`, `sessionStorage` or IndexedDB. The only persisted value is a per-device "since last viewed" timestamp, which is non-sensitive, cleared on sign-out, and used only for labels.
- **Concealment (Sprint 11.6 FF-9):** while the generation check is pending for a stale or re-mounted screen, sensitive content is replaced by a neutral placeholder.
- The service worker is not changed. Owner data is never in the precache or a runtime cache.

### 18.3 Owner → Worker switch

- Worker routes never call owner surfaces (server denial, and no client path).
- Owner data is cleared before the Worker shell mounts.

### 18.4 Refresh, realtime and multi-tab

- Refresh triggers: manual; focus and visibility; reconnect; a 60-second interval while visible and online. These override the global `refetchOnWindowFocus` and `refetchOnReconnect` settings for Owner keys only.
- Realtime may subscribe to `shop_session_visibility_signals` INSERT events to **invalidate** Owner keys. The payload is never used as data. Correctness never depends on realtime.
- Each key keeps the highest applied `asOf`. A response with an older `asOf` is discarded.
- Refresh never retries a mutation.
- Multi-tab: reads are concurrent. Writes are serialized by server locks and identities. A second tab's duplicate action returns the canonical stored result or a stale or conflict code.

---

## 19. Error, unknown, empty and partial states

| State                                   | Behaviour                                                                                                                                                                        |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading                                 | Skeleton per module. No zeros or previous values.                                                                                                                                |
| Module failure                          | "Could not load <module>" with retry. Other modules render. No zero.                                                                                                             |
| Partial failure                         | Bounded partial rendering. Combined figures withheld (17.5).                                                                                                                     |
| Stale                                   | Last successful value with its response age label.                                                                                                                               |
| Offline browser                         | Last successful values with the connection banner. Controls disabled.                                                                                                            |
| Auth expired                            | Sign-in route. Caches cleared.                                                                                                                                                   |
| Account changed                         | Caches cleared; skeleton until the new generation is confirmed.                                                                                                                  |
| Shop unavailable or membership inactive | System banner. No data.                                                                                                                                                          |
| No session rows                         | "NO CURRENT BUSINESS SESSION".                                                                                                                                                   |
| Current session CLOSED                  | Close result; next-step text.                                                                                                                                                    |
| Session past midnight                   | Informational note.                                                                                                                                                              |
| First day, empty shop                   | "No sales yet", "No count yet", "No deposit yet", "No credit yet", "Stock not initialised for N products". Zero only when the canonical answer is zero **and** the basis exists. |
| Unknown cash basis                      | "Not available" for expected, variance and retained.                                                                                                                             |
| Unknown cost                            | "Cost unknown". Never zero.                                                                                                                                                      |
| Deposit evidence                        | "Not tracked".                                                                                                                                                                   |
| Unexpected or malformed field           | "Not available" for that field; the rest renders.                                                                                                                                |

Unknown is never zero.

---

## 20. Charts

One chart family only: the session trend in Sales (per session, exact labels). No decorative charts. Empty state: "No trading sessions in this window". The table is always present and carries every number the chart shows.

---

## 21. Accessibility and low friction

- Severity, effect risk and quality are carried by text labels and icons, never by colour alone.
- Every control has a visible label. Irreversible actions use two steps.
- Keyboard and touch: all actions reachable without a pointer.
- Tables have captions and row headers; narrow layouts keep labels adjacent to values.
- Status uses `role="status"`; errors use `role="alert"`.
- No animation is needed to understand state.

---

## 22. Activity and audit

### 22.1 Sources (canonical events only)

| Event                                                       | Source                                | Actor shown                     | Time shown               |
| ----------------------------------------------------------- | ------------------------------------- | ------------------------------- | ------------------------ |
| Sale recorded                                               | Accepted sale operation and sale row  | Role                            | `recorded_at`            |
| Expense recorded                                            | Accepted expense operation            | Role                            | Server                   |
| Repayment recorded                                          | Credit repayment row                  | Role                            | Server                   |
| Deposit recorded                                            | `bank_deposits`                       | Role                            | Server                   |
| Session opened, activated, closing entered, resumed, closed | `shop_session_state_history`          | Role                            | `changed_at`             |
| Cash count committed                                        | `cash_counts`                         | Role                            | Server                   |
| Stock count submitted                                       | `stock_counts`                        | Role                            | Server                   |
| Reconciliation decided                                      | `stock_reconciliation_decision_lines` | Role                            | Server                   |
| Close and exception close                                   | `shop_session_closes`; exception rows | Role                            | Server                   |
| Threshold changed                                           | Threshold history                     | Role                            | Server                   |
| **Cash-variance disposition (REVIEWED or REOPENED)**        | Review row (Section 12.8)             | Owner role and opaque reference | Review row's server time |
| Operation needing attention or rejected                     | `operations` metadata                 | Role                            | `received_at`            |

### 22.2 Excluded

Sync pulls, device registration, membership enrolment, check-in heads, transport attempts, lock events and rejected commands are not Activity. The check-in head is current state, not history.

### 22.3 Provenance

- Actor role plus an opaque reference. Display names are not canonically available (F-17).
- Server time for ordering, then id.
- Device time appears only as "created on tablet at", labelled auxiliary.
- Actor is never inferred from the current login or UI state.

### 22.4 Immutability

Activity is read-only from the dashboard.

---

## 23. Recovery and unresolved-operation visibility

| Situation                               | Visible?                 | How                                                                                                |
| --------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------- |
| NEEDS_ATTENTION operation (server)      | Yes                      | Typed attention item with effect class, result code, server time, session, actor role. No payload. |
| REJECTED operation (server)             | Yes, by the rules in 7.2 | Severity by effect class and submission mode                                                       |
| Revoked-actor operation                 | Yes                      | Reason shown; action is the tablet runbook                                                         |
| Session-not-active operation            | Yes                      | Reason shown                                                                                       |
| Dependency-failed operation             | Yes                      | Reason shown                                                                                       |
| Awaiting dependencies                   | Yes                      | A2 or W7                                                                                           |
| LOCAL_RECOVERY on the tablet            | **No**                   | G10; visible only as the device's labelled pending claim                                           |
| Foreign lane head blocked on tablet     | **No**                   | Client scheduler state                                                                             |
| Failed or uncertain transport on tablet | **No**                   | Client retry state                                                                                 |
| Owner classification of a revoked row   | Runbook only             | Requires Owner sign-in on the tablet                                                               |

The dashboard never presents a local condition as a server fact, never offers an action that changes tablet-local state, and never shows a raw payload.

---

## 24. Detail page scope

| Page      | Owner questions | Sections       |
| --------- | --------------- | -------------- |
| Home      | 1–15 summary    | 5.1            |
| Attention | 2, 8, 11        | 7              |
| Sales     | 3, 15           | 11 (in 16), 20 |
| Cash      | 4, 5, 12        | 6, 12          |
| Stock     | 6, 7, 8         | 13             |
| Credit    | 9, 10           | 14             |
| Activity  | 14              | 22             |
| Catalogue | navigation only | 5.2            |

---

## 25. Home structure (illustrative values only)

```
HEADER     Shop name · Current session 2026-10-14 · ACTIVE · server time 10:42 · Refresh
SYSTEM     (only when a required read fails or membership is inactive)
A ATTENTION  Needs your attention: 2 · Critical: 1 · Warnings: 3              [View all]
             CRITICAL  Card sale not recorded — tablet reported saved 09:12 — Review
             ACTION    Cash count short by R12.00 (attempt 1) — Review — Not yet reviewed
             ACTION    Overdue credit: 2 customers — Credit
B TODAY      Session 2026-10-14 · ACTIVE · opened 07:58 by Worker · in progress
C CASH       Basis: Opening float · Expected R1,320.00 · Counted: not submitted · Retained target R150
D SALES      Gross sales R4,210.00 · 37 sales · cash R2,100.00 · card R1,400.00 · credit R710.00 · avg R113.78
E STOCK      41 products · 3 low · 1 out · 0 negative · 6 without threshold · count NOT SUBMITTED
F CREDIT     Outstanding R1,840.00 · 9 customers · overdue R320.00 (2) · banned 1 (until 2026-12-01)
G DECISIONS  Stock decisions pending: 2 · Cash variance review: 1 · Exception close: not needed
H SYSTEM     Dashboard CURRENT · Worker check-in CURRENT (14 min) · Last server operation 09:12 · Tablet pending work: reported 0
I PERFORMANCE Last 7 sessions (current in progress) R19,300.00 · details
J RECENT     Last 5 canonical events                                             [View all]
```

Illustrative values only.

---

## 26. Invariant register (corrected and extended)

Numbering is continuous. OD1–OD60 are amended where a contract changed. OD61–OD85 are new. The total is 85. No target count was used.

**Canonical truth and authority**

- **OD1** Owner values are projections of canonical server facts. No dashboard field is a second money, stock, credit or session truth. The client never recomputes expected cash, expected stock, outstanding credit, overdue status, session state, variance or FIFO.
- **OD2** Every owner read and command checks the authenticated caller and an active Owner membership of the shop on the server. Route guards, component hiding and client role state are never authority.
- **OD3** Every owner surface denies Workers, including Owners' Worker sessions and revoked or cross-shop callers. No Worker role holds an execute grant on an owner surface.
- **OD4** No owner surface returns an operation payload, ID number, evidence reference, signed URL, token or device-local data.
- **OD5** Owner aggregates are computed on the server. The client does not read base tables for money, stock or credit totals.
- **OD6** TODAY is the current session (latest in established order, any canonical state). With no session rows the Owner sees NO CURRENT BUSINESS SESSION. There is no fallback to another session with the same business date and no calendar-date fallback. _(amended)_
- **OD7** Session state shown is the server state. An aborted closing attempt is never current.
- **OD8** A CLOSED session shows no ACTIVE or CLOSING controls and only the close result.
- **OD9** A session crossing midnight stays one session. Sales, cash, operations and reviews group by session identity.

**Attention**

- **OD10** Attention items are derived on read from canonical facts. No persisted alert rows. No local dismiss or snooze changes state.
- **OD11** Every open item has a canonical identity (7.4) and an open condition defined once in server logic, used by both the list and its totals.
- **OD12** Badge and list come from the same response. The badge counts open parents at CRITICAL or ACTION REQUIRED.
- **OD13** Business-critical items close only on the canonical fact in Section 7.6. A cash variance closes only on a current REVIEWED disposition.
- **OD14** A resolved condition leaves attention and remains in Activity or history.
- **OD15** A returning condition is a new canonical subject (a new count, operation, negative episode or check-in). A later count never reopens an earlier reviewed discrepancy.
- **OD16** Severity follows the effect-risk matrix in 7.2. A non-accepted cash or physical operation whose effect class is not `NO_EXTERNAL_EFFECT` is CRITICAL when offline-acknowledged or needs-attention, and ACTION REQUIRED when a synchronous rejection. A `NO_EXTERNAL_EFFECT` rejection is never CRITICAL. _(amended)_
- **OD17** Severity follows Section 7.2 only. No amount tolerance exists in V1. _(amended)_
- **OD18** One underlying problem counts once. Closing blockers and awaiting-dependency reasons caused by one operation fold into that operation's parent (7.7). _(amended)_
- **OD19** Ordering is `(severityRank, categoryRank, openedAt, attentionId)`. _(amended)_
- **OD61** Effect-risk classes are derived server-side from canonical operation type, state and payload-derived class. They are never supplied by the client, and an unknown class is treated as a possible effect. _(new)_
- **OD62** Attention envelopes are typed and bounded. No raw payload, arbitrary JSON or free text outside sanitized name fields. _(new)_

**Cash variance review**

- **OD63** The review subject is an effective canonical cash count identified by its shop, session, attempt and count. The client supplies identities only. The variance and expected values come from the stored count. _(new)_
- **OD64** A review or revision never changes counted cash, expected cash, variance, movements, opening basis, retained amount, expected deposit, actual deposit, close result or any historical accounting row. _(new)_
- **OD65** Review rows are insert-only. Each subject has one current disposition, the highest revision number. Revisions supersede by number. No prior row is updated. _(new)_
- **OD66** Commands are idempotent on `review_command_id` plus the canonical request hash. The same command and hash return the stored outcome; a changed hash is a conflict with no write; a retry never creates a second row. _(new)_
- **OD67** Concurrent dispositions serialize on the canonical subject. A stale expected revision returns the current state without writing. At most one current disposition exists at any time. _(new)_
- **OD68** Cash-variance review is Owner-only, online-only and server-authorized (membership, role, shop, subject identity, effective count, non-zero variance). A Worker can never create or revise a disposition. _(new)_
- **OD69** A cash-variance item is open while unreviewed or REOPENED and closed while REVIEWED. Reviewed discrepancies stay visible in cash history, close history and Activity. _(new)_
- **OD70** Deposit variance is never closed by any cash-variance disposition, and Sprint 12 has no deposit review path. _(new)_
- **OD71** Every accepted disposition appears in Owner Activity with the authenticated Owner role, server time, the discrepancy reference, the disposition and the superseded revision. _(new)_

**Resume and Worker check-in**

- **OD72** Resume is Owner-only at the server for every shop. A Worker call is refused before any state change and writes no history row. Locking, attempt abort, count invalidation, the CLOSING → ACTIVE rule and audit provenance are unchanged. _(new)_
- **OD73** A Worker check-in is recorded only for an authenticated, active, non-revoked Worker membership in the shop with a device enrolment for that membership and device. _(new)_
- **OD74** A check-in's freshness time is the server time read under the lane lock, non-decreasing. Device clock values are never read for freshness or ordering. _(new)_
- **OD75** A replayed check-in returns the stored head without change. A check-in with a lower pass counter than the head, or a conflicting identity at the same counter, cannot replace the head. _(new)_
- **OD76** Check-in claims (app version, pending count, device label) are displayed as reported and never used for authority, freshness ordering or the outbox conclusion. _(new)_
- **OD77** A check-in grants no authority. No authorization, startup, offline, session, operation, count or close path reads the check-in head. _(new)_
- **OD78** Accepted check-in replacements are rate-limited per lane on server time, and storage holds one head per lane. _(new)_

**Attention identity and windows**

- **OD79** Attention identities are derived from canonical subjects (7.4), never from client list positions. _(new)_
- **OD80** Session windows are selected by established session order (Section 6), never by business date. The current session is the newest in every window. In-progress sessions are labelled. Legacy uncertainty is flagged. No calendar-month semantics exist anywhere in Sprint 12 (Section 16.4). _(new)_

**Freshness and quality**

- **OD81** Response age, source freshness and data quality are three separate concepts. No card derives one from another. Green is never shown without its label. _(new)_
- **OD82** Freshness labels are deterministic functions of age and availability with the locked thresholds. UNKNOWN is never shown as CURRENT. _(amended)_
- **OD83** Absence of a check-in or of server-visible activity never implies that no offline work exists. The possible-unsynced flag is a quality reason only. _(amended)_

**Count and inactive products**

- **OD84** Count progress shows only the server-truth states in Section 13.4. No blind-in-progress state is shown without a canonical event. Inactive products generate no selling-risk alerts and do generate inventory-integrity alerts regardless of their active flag. _(new)_

- **OD85** An authenticated active Owner, or any other non-Worker caller, MUST NOT create or advance a Worker freshness head. This holds even when the Owner belongs to the same shop, the device exists, and all other identifiers are valid. The check-in write requires an authenticated user, an active non-revoked **Worker** membership, a matching shop, and a device enrolled to that Worker membership. The denial is server-side, writes nothing, and leaves any existing head unchanged. The role gate is Worker-only, not any active member. _(new, final freeze)_

**Money, stock and credit** (OD20–OD36 retained with these amendments)

- **OD20** Money is integer cents at rest. Server sums are exact and transported as text. The client parses with `BigInt`.
- **OD21** No `Number(cents)`, `parseFloat` or `toFixed` produces an authoritative money value. Only the labelled average may be rounded.
- **OD22** Expected cash, counted, variance, retained and expected deposit come only from canonical or stored values. Expected deposit never reduces cash.
- **OD23** Basis labels are exact. `none` shows "No opening basis", never R0.00. `carried_uncounted` is labelled "not verified".
- **OD24** Variance shows "Not available" whenever expected is unknown. A null variance is not a discrepancy.
- **OD25** A non-zero stored variance with known expected is a discrepancy. No tolerance.
- **OD26** The Owner sees Expected cash unmasked. The Worker masking rule is unchanged.
- **OD27** Quantities are thousandths text with the unit's max decimals. No integer truncation.
- **OD28** Negative expected stock is shown as negative, never clamped, and is always A7.
- **OD29** A product with no threshold is shown as "In stock, no threshold set", counted separately, never as healthy by policy. Applies to active products only (OD84).
- **OD30** Thresholds are per product, versioned and owner-set. No global default.
- **OD31** Count state and discrepancy come from canonical readers. The difference is never recalculated.
- **OD32** Stock reconciliation decisions are made only by the existing workflow.
- **OD33** Outstanding, overdue, ban and eligibility are server outputs. FIFO and overdue are never recomputed on the client.
- **OD34** Any unpaid overdue is A9. No materiality threshold in V1.
- **OD35** Ban end is shown exactly as `ban_until_exclusive`. No preview of recalculated eligibility.
- **OD36** Credit output has no ID number. Phone appears only on customer detail, online, not cached.

**Owner controls and caching** (OD37–OD60 retained with these amendments)

- **OD37** _(replaced by OD81–OD83 for freshness; retained as the attention-timing rule)_ Attention timing uses server times only.
- **OD38** A response older than the last applied `asOf` for the same key is discarded.
- **OD39** Absence of observation or of server-visible activity never implies no offline work (see OD83).
- **OD40** Labels are deterministic (see OD82).
- **OD41** Chronology uses server time. Device time is auxiliary and labelled.
- **OD42** Business labels use the canonical session identity and Johannesburg dates. No browser timezone is used.
- **OD43** Owner mutations are online-only and disabled offline. No Owner mutation is queued locally.
- **OD44** Every Owner mutation is an existing canonical workflow or the cash-variance command in Section 12.
- **OD45** Mutations are not retried by refresh, query retry, or on timeout without first reading canonical status.
- **OD46** Resume is Owner-only at the server (see OD72). A second resume has no effect.
- **OD47** Exception close is idempotent on `close_id` and request hash. A second tab cannot create a second close.
- **OD48** Multi-tab correctness rests on server locks and identities, never on tab coordination.
- **OD49** Owner keys include shop and identity generation. Identity transitions clear them. No Owner money, customer or attention data is persisted client-side.
- **OD50** Stale or re-mounted sensitive content is concealed until the generation check passes.
- **OD51** No Owner data reaches the service worker precache or any runtime cache.
- **OD52** Activity lists canonical events only, with actor role, server time, session and canonical identifier, and includes cash-variance dispositions.
- **OD53** Activity is read-only from the dashboard.
- **OD54** Every list is paginated with a server maximum. No full-history client scans.
- **OD55** Windows are session-bounded (≤ 30 sessions). Missing sessions are not zeros.
- **OD56** No profit, margin, net revenue, forecast or score label exists in Sprint 12 output.
- **OD57** A failed module shows an error, never zeros. Combined totals are withheld when an input failed.
- **OD58** Unknown values render "Not available" or the stated unknown label. They never render as zero, green or current.
- **OD59** Owner read surfaces and commands are `SECURITY DEFINER`, with empty `search_path`, schema-qualified references, revoked from public, anonymous and service roles, granted to authenticated only, with an explicit owner check.
- **OD60** Dashboard surfaces take a shop identity, validate membership, accept only enums and bounded integers, and return no free text.

---

## 27. Verification debt

### 27.1 Resolved before freeze (design-level)

| Item                                                          | Resolution                                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| V-3 resume authority                                          | Resolved by Section 11.2: Owner-only for every shop; the regime-conditional predicate is identified (Section 2.5). |
| Cash review contract                                          | Resolved by Section 12.                                                                                            |
| Worker check-in contract                                      | Resolved by Section 15.3.                                                                                          |
| Session window selection                                      | Resolved by Sections 6 and 16.                                                                                     |
| Attention overlap                                             | Resolved by Section 7.7.                                                                                           |
| SPEC §4.5 interpretation                                      | RESOLVED: locked and superseded for Sprint 12 (Section 12.0)                                                       |
| SPEC §9 monthly interpretation                                | RESOLVED: satisfied by the rolling 30-trading-session view (Section 16.4)                                          |
| Worker check-in denial for Owner and other non-Worker callers | RESOLVED AT DESIGN LEVEL (OD85, Section 15.3, M86, Section 29.2); PLANNED FOR IMPLEMENTATION                       |

### 27.2 Implementation-time verification (fail-closed behaviour documented)

None of V-1 to V-13 hides a design decision. Each has a fixed fail-closed response and is an implementation-time check against the repository or database, not an open architecture question.

| #    | Item                                                                | Fail-closed response                                                                                          |
| ---- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| V-1  | Exact `list_stock_reconciliation` state enum                        | Unknown state → "Not available"; A6 stays open                                                                |
| V-2  | Decision identity inside the `stock_reconciliation_decide` envelope | If absent, the UI reads status before any retry; a server test proves replay safety                           |
| V-4  | Exact cents for every `customer_credit_state_now` field             | Non-integer value → "Not available"                                                                           |
| V-5  | `sale_payments` amount column name and digital-kind column          | Use confirmed names                                                                                           |
| V-6  | Excess delivery report resolution path                              | If none, A8 stays open as review-only, and copy says so                                                       |
| V-7  | Index plans for window sums                                         | Index added only after EXPLAIN review                                                                         |
| V-8  | `credit_repayments.shop_session_id` population for historical rows  | Unknown → "Not available" for those rows                                                                      |
| V-9  | Literal call sites for catalogue mutations                          | Catalogue stays out of scope either way                                                                       |
| V-10 | Whether `open_shop_session` is callable by the Owner                | Not an Owner control in Sprint 12 either way                                                                  |
| V-11 | Effective-count rule against live legacy recount chains             | If a chain is ambiguous, the subject is not created and the count is shown as "History only: ambiguous chain" |
| V-12 | Test corpus with Worker-token resume in non-regime shops            | Each such assertion is corrected in the same change as Section 11.2                                           |
| V-13 | Device enrolment lookup and membership binding for check-ins        | If the enrolment does not match, the check-in is refused (fail closed)                                        |

---

## 28. Mutation and adversarial matrix

Each mutant names a discriminating test idea. None is claimed killed.

### 28.1 Carried from the prior register (M01–M45)

| ID  | Broken behaviour                                              | Discriminating test idea                                   | Invariant  |
| --- | ------------------------------------------------------------- | ---------------------------------------------------------- | ---------- |
| M01 | Dashboard counts a rejected or needs-attention sale as a sale | Rejected sale → sales total unchanged; attention present   | OD16, OD1  |
| M02 | Card sale enters the cash summary                             | Card-only sale → cash components zero; card in payment mix | OD22       |
| M03 | Stale Owner cache survives a Worker switch                    | Owner loads → switch to Worker → no Owner key or figure    | OD49       |
| M04 | Badge omits a needs-attention operation                       | Badge equals list parents at the same response             | OD12       |
| M05 | Failed module shows zero                                      | Inject sales RPC error → "Could not load", not zero        | OD57       |
| M06 | Old session mixed into today                                  | Two same-date sessions → Today shows only the current one  | OD6        |
| M07 | Cents coerced to Number                                       | Sum above 2^53 cents asserted exact                        | OD20       |
| M08 | Negative stock clamped to zero                                | Negative product → shown negative; A7 present              | OD28       |
| M09 | Owner action runs offline                                     | Offline → controls disabled; no queue entry                | OD43       |
| M10 | UI-only authority                                             | Direct RPC call with Worker token → `not_authorized`       | OD2, OD3   |
| M11 | Stale realtime event overwrites a newer read                  | Older `asOf` arrives last → discarded                      | OD38       |
| M12 | Missing basis shown as R0                                     | Basis none → "No opening basis"                            | OD23       |
| M13 | Resolved item remains CRITICAL                                | Decided line → leaves attention; appears in Activity       | OD14       |
| M14 | Unresolved item auto-dismissed                                | No dismiss control; no local state                         | OD10       |
| M15 | Worker gains an owner RPC                                     | Worker execute check → denied                              | OD3        |
| M16 | Historical aggregate leaks another shop                       | Shop B owner calls shop A → denied                         | OD2, OD59  |
| M17 | Refresh retries a mutation                                    | Refresh during exception close → one close row             | OD45       |
| M18 | Expired data labelled current                                 | Response older than threshold → STALE                      | OD82       |
| M19 | Expected deposit subtracted from cash                         | Deposit with expected fixtures → cash unchanged            | OD22       |
| M20 | Variance recomputed client-side with wrong sign               | Client variance equals stored value for all fixtures       | OD31       |
| M21 | CLOSED session shows ACTIVE controls                          | Closed fixture → no resume or exception controls           | OD8        |
| M22 | Device clock used for "today"                                 | Device clock set to another date → label unchanged         | OD6, OD41  |
| M23 | ID number in a payload                                        | Scan every owner response for ID-like fields               | OD4, OD36  |
| M24 | Payload fields in Activity                                    | Activity output has no payload keys                        | OD4, OD52  |
| M25 | "Profit" label appears                                        | Text scan of Sprint 12 surfaces                            | OD56       |
| M26 | Unthresholded active product shown as healthy                 | Label and separate count present                           | OD29       |
| M27 | Fractional quantity truncated                                 | 0.375 preserved on every surface                           | OD27       |
| M28 | Session split at midnight                                     | Crossing session → one session, one total                  | OD9        |
| M29 | Aborted attempt's count counted                               | Resume then recount → aborted count not current            | OD7        |
| M30 | Exception close shown as normal close                         | Exception fixture → "Closed with missing evidence"         | OD13       |
| M31 | Owner dismiss changes state                                   | No dismiss route; item persists after reload               | OD10       |
| M32 | Activity lists tablet-local work                              | Local-only fixture → absent, with caveat                   | OD39       |
| M33 | Dashboard exposes Expected to a Worker                        | Worker call to owner cash surface → denied                 | OD3        |
| M34 | Double exception close creates two closes                     | Two tabs with the same `close_id` → one row                | OD47       |
| M35 | Deposit variance shown as zero when expected unknown          | Expected unknown → "Not available"                         | OD24       |
| M36 | Credit overdue recomputed in the client                       | No FIFO or overdue logic in the client                     | OD33       |
| M37 | Browser timezone used                                         | Johannesburg boundary under another zone                   | OD42       |
| M38 | Average shown as authoritative money                          | Label present; exact totals unchanged                      | OD21       |
| M39 | Owner data in the service worker cache                        | Built `sw.js` has no runtime caching or owner data         | OD51       |
| M40 | Realtime payload used as data                                 | Altered payload → displayed data unchanged                 | OD38       |
| M41 | Owner money persisted client-side                             | Storage scan after an Owner session                        | OD49       |
| M42 | Unbounded list                                                | Oversized page request → clamped                           | OD54       |
| M43 | Trend shows zero for a missing session                        | Gap in sessions → no bar                                   | OD55       |
| M44 | Phone in credit list                                          | No phone key in the list response                          | OD36       |
| M45 | Attention totals differ across pages                          | Totals identical in one statement                          | OD12, OD11 |

### 28.2 New high-risk targets (M46–M87)

**Cash-variance review**

| ID  | Broken behaviour                                        | Discriminating test idea                                              | Invariant  |
| --- | ------------------------------------------------------- | --------------------------------------------------------------------- | ---------- |
| M46 | Review accepts a client amount or variance              | Request carries an amount → ignored or rejected; stored variance used | OD63       |
| M47 | Review changes counted, expected, variance or movements | Before and after snapshot of every accounting value is identical      | OD64       |
| M48 | Review updates a prior row                              | Update attempt denied; prior revision unchanged                       | OD65       |
| M49 | Retried command creates a second revision               | Same command ID retried → one row                                     | OD66       |
| M50 | Changed request under the same command applied          | Changed hash → `review_command_conflict`; no write                    | OD66       |
| M51 | Two current revisions after concurrent tabs             | Two tabs with the same expected revision → one current revision       | OD67       |
| M52 | Worker creates or revises a disposition                 | Worker call → denied; no row                                          | OD68       |
| M53 | Review closes deposit variance                          | Deposit variance remains open or informational                        | OD70       |
| M54 | Reviewed variance still counted in the badge            | Badge decreases by one on REVIEWED                                    | OD12, OD69 |
| M55 | Reviewed variance hidden from cash history              | Cash history still lists it with status                               | OD69       |
| M56 | A later count reopens a reviewed discrepancy            | New count → new subject; old stays closed                             | OD15, OD69 |
| M57 | Zero variance accepted for review                       | Zero → `not_a_discrepancy`                                            | OD63       |
| M58 | Subject bound to another session or attempt             | Identity mismatch → `subject_not_found`                               | OD63       |
| M59 | Activity event missing or actor inferred from UI        | Event carries the authenticated Owner role and server time            | OD71       |

**Resume authority**

| ID  | Broken behaviour                                    | Discriminating test idea                                                     | Invariant |
| --- | --------------------------------------------------- | ---------------------------------------------------------------------------- | --------- |
| M60 | Worker resumes a non-regime (legacy) shop           | Worker resume in a legacy shop → denied                                      | OD72      |
| M61 | Owner check enforced only in the UI                 | Direct RPC with a Worker token → denied                                      | OD2, OD72 |
| M62 | Denied resume writes a history row or changes state | Denial → no state change and no history row                                  | OD72      |
| M63 | Authority change alters lock order                  | Existing cash and session concurrency suites pass; lock-mode proof unchanged | OD72      |

**Worker check-in**

| ID  | Broken behaviour                                          | Discriminating test idea                                 | Invariant  |
| --- | --------------------------------------------------------- | -------------------------------------------------------- | ---------- |
| M64 | Check-in accepted from another shop                       | Wrong shop → denied                                      | OD73       |
| M65 | Revoked Worker's check-in accepted                        | Revoked membership → denied                              | OD73       |
| M66 | Check-in accepted from an unenrolled or mismatched device | Wrong device binding → `device_binding_invalid`          | OD73       |
| M67 | Device clock used for freshness                           | Device clock skewed → server time unchanged              | OD74       |
| M68 | A delayed older check-in replaces a newer head            | Lower pass counter → `superseded`; head unchanged        | OD75       |
| M69 | Replay changes the stored head                            | Replay of the head → stored result; no change            | OD75       |
| M70 | Check-in grants offline authority                         | Structural test: no authority path reads the head        | OD77       |
| M71 | Check-in shown as proof that the outbox is empty          | UI copy and pending claim test                           | OD76, OD83 |
| M72 | Unbounded check-in writes                                 | Second accepted write inside 60 seconds → `rate_limited` | OD78       |

**Attention severity and identity**

| ID  | Broken behaviour                                  | Discriminating test idea                              | Invariant  |
| --- | ------------------------------------------------- | ----------------------------------------------------- | ---------- |
| M73 | Rejected offline physical or cash sale downgraded | Offline rejected sale → CRITICAL                      | OD16       |
| M74 | Harmless proven-zero rejection shown as CRITICAL  | Rejected NO_EXTERNAL_EFFECT operation → INFORMATIONAL | OD16       |
| M75 | One operation counted twice in the badge          | Operation plus closing blocker → badge counts one     | OD12, OD18 |
| M76 | Closing duplicates its causal operation           | Folded child reason; no second parent                 | OD18       |
| M77 | Identity derived from list position               | Reordered list → same identities                      | OD79       |
| M78 | Raw JSON or payload in the envelope               | Envelope schema test                                  | OD62       |

**Windows and Today**

| ID  | Broken behaviour                                                                                 | Discriminating test idea                                                         | Invariant |
| --- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | --------- |
| M79 | Windows ordered by business date                                                                 | Duplicate dates → distinct sessions in ordinal order                             | OD80      |
| M80 | Current in-progress session silently treated as complete, or today falls back to another session | Label present; NO CURRENT BUSINESS SESSION with zero rows; no same-date fallback | OD6, OD80 |

**Freshness, quality, counts and inactive products**

| ID  | Broken behaviour                                                                                           | Discriminating test idea                                                                                                                                                                         | Invariant          |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| M81 | Freshness merged with quality (green as "all good")                                                        | Separate badges; GOOD with open attention shows NEEDS ATTENTION                                                                                                                                  | OD81               |
| M82 | Stale device not reflected in quality                                                                      | Possible-unsynced flag → INCOMPLETE during trading                                                                                                                                               | OD83               |
| M83 | "Blind count in progress" shown without a canonical event                                                  | State enumeration contains only server-truth states                                                                                                                                              | OD84               |
| M84 | Inactive product raises a low-stock alert                                                                  | Inactive low product → no W2                                                                                                                                                                     | OD84               |
| M85 | Inactive negative stock suppressed                                                                         | Inactive negative → A7 present                                                                                                                                                                   | OD84               |
| M86 | Worker check-in accepts an active same-shop Owner token                                                    | Owner token with valid shop and device identifiers → authorization denial; no head created; an existing head unchanged. Must fail if the role gate widens from Worker-only to any active member. | OD85, OD73         |
| M87 | Calendar-month semantics silently added (month label, month selector, calendar window or date-range input) | Structural scan of every Sprint 12 surface and route for month or monthly labels, month selectors and calendar-window parameters → none present                                                  | OD80, Section 16.4 |

Total: M01–M87. Mutants added: M46–M87 (42 new), including the Owner-token denial target (M86) and the calendar-month target (M87) added in the final freeze.

---

## 29. Test matrix

All rows are **PLANNED**. None is PROVEN. No test was run for this design.

### 29.1 Cash-variance review

| Proof                                                                                                                                        | Covers     | Mutants  |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------- |
| Worker denied; wrong-shop Owner denied; revoked Owner denied                                                                                 | OD2, OD68  | M52, M58 |
| Invalid subject (identity mismatch, not effective, shop mismatch) denied with `subject_not_found`                                            | OD63       | M58      |
| Zero variance refused as `not_a_discrepancy`; null as `no_expected_basis`                                                                    | OD63, OD24 | M57      |
| Same command and same hash → same outcome; no second row                                                                                     | OD66       | M49      |
| Same command and changed hash → conflict; no write                                                                                           | OD66       | M50      |
| Two Owner tabs concurrent → exactly one current revision                                                                                     | OD67       | M51      |
| Revision supersedes by number; prior row immutable (update and delete denied)                                                                | OD65       | M48      |
| Cash count, Expected, variance, movements, basis, retained, expected deposit, actual deposit and close result are identical before and after | OD64       | M47      |
| Attention closes on REVIEWED; historical variance remains in cash history                                                                    | OD13, OD69 | M54, M55 |
| Reviewed count stays closed when a later count differs                                                                                       | OD15       | M56      |
| Deposit variance unchanged by the cash review                                                                                                | OD70       | M53      |
| Activity records the review with Owner actor, server time, reference and revision                                                            | OD71       | M59      |
| Client-supplied amount ignored or rejected                                                                                                   | OD63       | M46      |

### 29.2 Worker check-in

| Proof                                                                                                                                                                                                             | Covers     | Mutants |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------- |
| Valid active Worker with enrolled device accepted                                                                                                                                                                 | OD73       | —       |
| Active Owner in the same shop, with a valid device and valid identifiers: authorization denial; no head created; an existing head unchanged. Fails if the role gate widens from Worker-only to any active member. | OD85, OD73 | M86     |
| Owner signed into the tablet: denied; no head created or advanced                                                                                                                                                 | OD85       | M86     |
| Revoked membership denied                                                                                                                                                                                         | OD73       | M65     |
| Wrong shop denied                                                                                                                                                                                                 | OD73       | M64     |
| Wrong device binding denied                                                                                                                                                                                       | OD73       | M66     |
| Server time authoritative; skewed device clock unchanged                                                                                                                                                          | OD74       | M67     |
| Older pass counter cannot replace newer head                                                                                                                                                                      | OD75       | M68     |
| Replay returns stored head; no change                                                                                                                                                                             | OD75       | M69     |
| Bounded writes: one accepted replacement per lane per 60 seconds                                                                                                                                                  | OD78       | M72     |
| App version, pending count and label remain claims                                                                                                                                                                | OD76       | M71     |
| No offline authority: structural check of every authority path                                                                                                                                                    | OD77       | M70     |
| No assumption that the outbox is empty                                                                                                                                                                            | OD83       | M71     |

### 29.3 Resume

| Proof                                                                                      | Covers     | Mutants  |
| ------------------------------------------------------------------------------------------ | ---------- | -------- |
| Owner succeeds (closing → active)                                                          | OD72       | —        |
| Worker refused server-side in a regime shop and a legacy shop                              | OD72       | M60, M61 |
| Wrong-shop Owner denied                                                                    | OD72       | M61      |
| Denial writes no history row and no state change                                           | OD72       | M62      |
| Concurrent or state-invalid resume cannot bypass CLOSING rules; existing locking preserved | OD72, OD46 | M63      |

### 29.4 Attention

| Proof                                                              | Covers     | Mutants  |
| ------------------------------------------------------------------ | ---------- | -------- |
| Offline rejected physical or cash sale → CRITICAL                  | OD16       | M73      |
| NO_EXTERNAL_EFFECT rejection → INFORMATIONAL                       | OD16       | M74      |
| Online rejected possible-effect → ACTION REQUIRED                  | OD16       | M73      |
| Needs-attention possible-effect → CRITICAL                         | OD16       | M73      |
| Operation plus closing blocker → one badge count, one child reason | OD12, OD18 | M75, M76 |
| Identity stable under reordering                                   | OD79       | M77      |
| Envelope schema contains no payload or free-form JSON              | OD62       | M78      |
| Totals and items from one statement                                | OD12       | M45      |

### 29.5 Session windows and Today

| Proof                                                                                                             | Covers             | Mutants |
| ----------------------------------------------------------------------------------------------------------------- | ------------------ | ------- |
| Current ACTIVE, CLOSING and CLOSED each included as newest                                                        | OD80               | M80     |
| Current OPEN with no sales contributes zero, not unknown                                                          | OD80               | —       |
| Deterministic 7-session selection                                                                                 | OD80               | M79     |
| Deterministic 30-session selection                                                                                | OD80               | M79     |
| Duplicate business dates kept distinct by ordinal                                                                 | OD80               | M79     |
| Legacy unknown-basis sessions ordered by opened time and flagged                                                  | OD80               | M79     |
| Browser timezone mismatch: no change                                                                              | OD42               | M37     |
| No calendar-month label, selector, calendar window or date-range input in any Sprint 12 surface (structural scan) | OD80, Section 16.4 | M87     |
| Johannesburg boundary: correct session                                                                            | OD9                | M28     |
| No session rows: NO CURRENT BUSINESS SESSION; no totals                                                           | OD6                | M80     |

### 29.6 Freshness and quality

| Proof                                                                      | Covers | Mutants |
| -------------------------------------------------------------------------- | ------ | ------- |
| Response age labels at 60 s, 5 min and never-loaded                        | OD82   | M18     |
| Check-in age labels at 15 min, 60 min and no check-in                      | OD82   | M18     |
| Quality precedence UNKNOWN > NEEDS ATTENTION > INCOMPLETE > GOOD           | OD81   | M81     |
| Possible-unsynced flag affects quality only during OPEN, ACTIVE or CLOSING | OD83   | M82     |
| No green without a label                                                   | OD81   | M81     |

### 29.7 Counts and inactive products

| Proof                                              | Covers | Mutants |
| -------------------------------------------------- | ------ | ------- |
| Count states limited to the server-truth set       | OD84   | M83     |
| Inactive low or out product: no selling-risk alert | OD84   | M84     |
| Inactive negative product: integrity alert present | OD84   | M85     |

### 29.8 Pre-existing proofs (retained)

Owner authority, privacy, exactness, aggregation, account-switch, service-worker, E2E and copy proofs from the prior register are retained with their OD references. The planned proof categories are AUTHORITY, EXACT-MONEY, AGGREGATION, CONCURRENCY, PRIVACY, TIMEZONE, CACHE/ACCOUNT-SWITCH, STRUCTURAL and BROWSER E2E.

---

## 30. Attention matrix (corrected summary)

Full lifecycle in Section 7.6. Severity follows 7.2.

| Type                                                                                         | Source                        | Severity                                    | Owner action                         | Auto-close                             | History                |
| -------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------- | ------------------------------------ | -------------------------------------- | ---------------------- |
| Operation with possible effect, needs-attention or offline-acknowledged rejection (C1)       | `operations` and effect class | CRITICAL                                    | Review only                          | No (V1)                                | Operation row          |
| Operation needs attention with no external effect; online rejected with possible effect (A1) | `operations` and effect class | ACTION REQUIRED                             | Review only                          | No (V1)                                | Operation row          |
| Awaiting dependencies blocking a closing (A2)                                                | `operations`                  | ACTION REQUIRED (folded into the operation) | None                                 | Yes                                    | Operation rows         |
| Awaiting dependencies otherwise (W7)                                                         | `operations`                  | WARNING                                     | None                                 | Yes                                    | Operation rows         |
| Closing incomplete for non-operation reasons (A3)                                            | Prerequisites                 | ACTION REQUIRED                             | Exception close, or Worker completes | Yes                                    | State history          |
| Cash variance, unreviewed or REOPENED (A4)                                                   | Effective count               | ACTION REQUIRED                             | **Review or REOPEN (Section 12)**    | Yes, on REVIEWED                       | Count row; review rows |
| Deposit variance, session not CLOSED (W1)                                                    | `bank_deposit_view`           | WARNING                                     | None (no review path)                | Yes, becomes history at session CLOSED | Deposit row            |
| Stock discrepancy pending decision (A6)                                                      | Reconciliation                | ACTION REQUIRED                             | Approve or reject                    | Yes, on decision                       | Decision row           |
| Negative expected stock, active or inactive (A7)                                             | `list_stock_products`         | ACTION REQUIRED                             | None directly                        | Yes, by movement                       | Ledger                 |
| Excess delivery report (A8)                                                                  | Receipt excess                | ACTION REQUIRED                             | Review                               | By canonical resolution (V-6)          | Report row             |
| Overdue credit (A9)                                                                          | Credit summary                | ACTION REQUIRED                             | Repayment by Worker                  | Yes, by repayment                      | Allocations            |
| Credit ban without overdue (W4)                                                              | Credit summary                | WARNING                                     | None                                 | Yes, at ban end                        | Ban fields             |
| Low stock, active only (W2)                                                                  | `stock_state`                 | WARNING                                     | Restock or threshold                 | Yes                                    | Ledger                 |
| Out of stock, active only (W3)                                                               | `stock_state`                 | WARNING                                     | Restock                              | Yes                                    | Ledger                 |
| No threshold, active (I1)                                                                    | `stock_state`                 | INFORMATIONAL                               | Set threshold                        | —                                      | Threshold history      |
| Device check-in stale, unknown or reporting pending work (W5)                                | Check-in head                 | WARNING                                     | None                                 | Yes                                    | Head                   |
| Current basis unverified (W6)                                                                | `cash_position_view`          | WARNING                                     | None                                 | Yes                                    | Basis derivation       |

---

## 31. Freshness and quality matrix (corrected summary)

| Concept                      | Clock or source                  | Thresholds                                               | Unknown condition | Label                                      | Owner action         |
| ---------------------------- | -------------------------------- | -------------------------------------------------------- | ----------------- | ------------------------------------------ | -------------------- |
| A. Response age              | Monotonic device timer           | CURRENT ≤ 60 s; RECENT ≤ 5 min; STALE > 5 min            | Never loaded      | CURRENT, RECENT, STALE, UNKNOWN            | Refresh              |
| A. Connection                | Browser state                    | Boolean                                                  | —                 | "Offline" banner                           | Reconnect            |
| B. Worker check-in           | Server time of the accepted head | CURRENT ≤ 15 min; RECENT ≤ 60 min; STALE > 60 min        | No valid head     | CURRENT, RECENT, STALE, UNKNOWN            | Tablet sync (Worker) |
| B. Other sources             | Canonical timestamps             | None (time shown)                                        | None recorded     | "last at" or "none recorded"               | —                    |
| C. Quality                   | Module rules (Section 15.1C)     | Precedence UNKNOWN > NEEDS ATTENTION > INCOMPLETE > GOOD | —                 | GOOD, INCOMPLETE, UNKNOWN, NEEDS ATTENTION | Per reason           |
| Possible unsynced local work | Check-in plus session state      | Flag during OPEN, ACTIVE, CLOSING                        | —                 | Quality reason                             | Tablet sync          |
| Deposit evidence             | Not tracked                      | —                                                        | Always            | "Not tracked"                              | None (E3)            |

---

## 32. Executive decisions — LOCKED

All eight decisions are **LOCKED** and resolved. None is an option or a recommendation. The design applies each as stated.

| ID     | Locked decision                                                                                                                                                                                                                                          | Consequence                                                                                                                                                                                                                            |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **E1** | Response age: CURRENT ≤ 60 s, RECENT > 60 s to 5 min, STALE > 5 min. Worker check-in: CURRENT ≤ 15 min, RECENT > 15 to 60 min, STALE > 60 min, UNKNOWN with no valid check-in.                                                                           | Labels are deterministic. Alarm fatigue is accepted as the cost of showing stale data promptly.                                                                                                                                        |
| **E2** | **Sprint 12 includes a narrow Owner cash-variance review and disposition capability** (Section 12). It is part of Sprint 12.0. It changes only current operational attention. It never changes accounting truth. Dispositions are REVIEWED and REOPENED. | Adds one canonical Owner command (class C). Backlog at deployment is visible and not hidden. Supersedes spec §4.5 "explanation or adjustment" for Sprint 12 (Section 12.0): review and acknowledgement only, no accounting adjustment. |
| **E3** | Deposit-slip evidence is **not tracked** in Sprint 12. The dashboard shows "Not tracked" and raises no attention for missing evidence.                                                                                                                   | Owners cannot see evidence status in V1; this is stated on the dashboard.                                                                                                                                                              |
| **E4** | No near-limit credit alert in V1. Headroom is shown.                                                                                                                                                                                                     | —                                                                                                                                                                                                                                      |
| **E5** | Performance windows are the current session, the last 7 sessions and the last 30 sessions, in established session order (Section 16). No custom range.                                                                                                   | **LOCKED:** the 30-trading-session window satisfies the spec §9 "monthly" requirement for the Sprint 12 dashboard (Section 16.4). Calendar-month reporting is not in Sprint 12 and is deferred to a future reporting scope.            |
| **E6** | Active products with no threshold are shown as "In stock, no threshold set" and counted as an informational item (I1). No item is created for inactive products.                                                                                         | —                                                                                                                                                                                                                                      |
| **E7** | Sprint 12 may ship with sales labelled "Gross sales", refunds and corrections disclosed as not supported, and no profit or margin.                                                                                                                       | —                                                                                                                                                                                                                                      |
| **E8** | Credit policy and customer-limit administration are not exposed in Sprint 12.                                                                                                                                                                            | Deferred to a separate administration slice.                                                                                                                                                                                           |

**Contradictions — final status:**

1. **Spec §4.5 wording. RESOLVED** (Section 12.0). For Sprint 12 the canonical behaviour is Owner review and acknowledgement, not accounting adjustment. The "explanation or adjustment" wording is superseded for this scope. The spec file is not edited by this design.
2. **Spec §9 "monthly". RESOLVED** (Section 16.4). The rolling 30-trading-session window satisfies it for the Sprint 12 dashboard. Calendar-month reporting is deferred to a future scope.
3. **Resume authority.** The implementation contradicts the Sprint 11.5 authority matrix for non-regime shops (Section 2.5). Section 11.2 resolves it in favour of the matrix. This is an implementation correction, not an open design question.

---

## 33. Correction register

The review supplied counts (BLOCKER 0, HIGH 5, MEDIUM 5, LOW-A 1) but not the individual finding identifiers. The table below is keyed to the correction areas named in the brief. It does not assign review ratings to individual areas.

| Correction area                                                                 | Where closed          | Status                                                      |
| ------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------- |
| E2 mandatory, cash-variance review                                              | Sections 8, 12, 32    | CLOSED BY DESIGN                                            |
| Canonical cash-variance subject and immutability                                | 12.1–12.2             | CLOSED BY DESIGN                                            |
| Review lifecycle, authority, idempotency, concurrency, Activity                 | 12.3–12.8             | CLOSED BY DESIGN                                            |
| Deposit variance separated from cash review                                     | 12.9                  | CLOSED BY DESIGN                                            |
| Resume Owner-only at the server                                                 | 2.5, 11.2, OD72       | CLOSED BY DESIGN; implementation correction in 12.0         |
| Worker check-in event, binding, time, latest-write, replay, authority           | 15.3, OD73–OD78       | CLOSED BY DESIGN                                            |
| Effect-risk severity; technical rejects not blanket CRITICAL                    | 7.1–7.2, OD16         | CLOSED BY DESIGN                                            |
| Attention dedup and folding                                                     | 7.7, OD18             | CLOSED BY DESIGN                                            |
| Canonical attention identity and typed envelope                                 | 7.4–7.5, OD62, OD79   | CLOSED BY DESIGN                                            |
| Session order, current session, windows, Today                                  | 6, 16, OD6, OD80      | CLOSED BY DESIGN                                            |
| Freshness, response age, source freshness, quality separated                    | 15.1, OD81–OD83       | CLOSED BY DESIGN                                            |
| Count progress server-truth only                                                | 13.4, OD84            | CLOSED BY DESIGN                                            |
| Inactive-product alerting                                                       | 13.5, OD84            | CLOSED BY DESIGN                                            |
| SPEC §4.5 interpretation (review and acknowledgement; no accounting adjustment) | 12.0                  | CLOSED BY DESIGN (final freeze)                             |
| SPEC §9 monthly interpretation (rolling 30-trading-session view)                | 16.4                  | CLOSED BY DESIGN (final freeze)                             |
| Worker check-in denial for Owner and other non-Worker callers                   | 15.3, OD85, M86, 29.2 | CLOSED BY DESIGN (final freeze); PLANNED FOR IMPLEMENTATION |

**Self-assessed residual findings after this pass:**

- BLOCKER 0. HIGH 0. MEDIUM 0. LOW-A 0. These counts are the design author's assessment. The freeze confirmation must be independent.
- LOW-B (accepted): actor display names are not canonically available; the average is rounded for display; the per-device "since last viewed" marker; one-statement totals depend on the database's single-statement snapshot semantics.
- LOW-C (accepted): check-in claims are self-reported; the server cannot independently prove the pull that preceded a check-in; a Worker's memory of values already displayed is outside server control.

---

## 34. Implementation workstreams (formal)

Only the four workstreams below are formal. No additional formal slices.

**12.0 — Owner Control Foundation**

- Worker sync check-in: event, binding, latest-write, replay and rate rules (Section 15.3).
- Cash-variance review and disposition: subject, record, command ledger, authority, lock, Activity (Section 12).
- Owner-only resume authority correction, authority only (Section 11.2).
- Foundational contracts for attention: effect class, canonical identity, typed envelope, folding (Section 7).

**12.1 — Owner Read Models & Attention**

- Sales aggregates and session-window reads.
- Cash aggregates, including review status per count.
- Stock aggregates, count states and inactive handling.
- Credit aggregates and customer list.
- Attention read with totals in one statement.
- Freshness and quality read.

**12.2 — Owner Dashboard & Detail UI**

- Owner Home, Sales, Cash, Stock, Credit, Attention, Activity.
- Responsive presentation (Section 5.3).

**12.3 — Controls, Hardening & Regression**

- Wiring of existing Owner controls (resume, exception close, decision, threshold).
- Cash-variance review UI.
- Realtime invalidation and refetch behaviour.
- Account switching and privacy (Section 18).
- Partial failure and error states.
- Mobile presentation.
- Full regression.

---

## 35. Stop rule

| Criterion                                         | Result                                                                       |
| ------------------------------------------------- | ---------------------------------------------------------------------------- |
| E2 mandatory, and cash review is deterministic    | Yes (Section 12; E2 locked)                                                  |
| Resume is Owner-only by design                    | Yes (Section 11.2)                                                           |
| Worker observation is deterministic               | Yes (Section 15.3)                                                           |
| Rejected-operation severity is effect-risk based  | Yes (Section 7.1–7.2)                                                        |
| Attention deduplication is deterministic          | Yes (Section 7.7)                                                            |
| Trading windows are deterministic                 | Yes (Sections 6, 16)                                                         |
| Freshness concepts are separated                  | Yes (Section 15.1)                                                           |
| Count progress is server-truth only               | Yes (Section 13.4)                                                           |
| Inactive-product alert behaviour is deterministic | Yes (Section 13.5)                                                           |
| Planned proof covers the new high-risk contracts  | Yes (Section 29; mutants M46–M87)                                            |
| No BLOCKER, HIGH, MEDIUM or LOW-A remains         | Yes, by the design author's assessment (Section 33)                          |
| SPEC §4.5 superseded for Sprint 12                | Yes (Section 12.0)                                                           |
| SPEC §9 monthly satisfied by the 30-session view  | Yes (Section 16.4)                                                           |
| Owner-token denial proof for the Worker check-in  | Yes (OD85, Section 15.3, M86, Section 29.2)                                  |
| No architectural item remains open                | Yes (Section 27.1); implementation-deferred items are listed in Section 27.2 |

**Stop rule: satisfied — yes.** Not continued into SQL syntax, React structure, exact indexes, migration names or fixtures.

---

## 36. Final verdict

**SPRINT 12 FINAL DESIGN FREEZE CORRECTIONS COMPLETE — DESIGN FROZEN, READY FOR IMPLEMENTATION**

Stated conditions:

- Locked decisions are in Section 32. Contradictions 1 and 2 are resolved by Sections 12.0 and 16.4. Contradiction 3 is an implementation correction already specified in Section 11.2.
- Verification debt in Section 27 is implementation-time. Each item has a fail-closed response, and none hides a design decision.
- Nothing was run. No test, migration, build or browser check was executed for this design. Every test in Section 29 is PLANNED, and none is PROVEN.
- The focused design freeze confirmation found three items, and all three are resolved here. The residual-finding counts in Section 33 are the author's assessment, to be confirmed by implementation review.
- Nothing was staged, committed or pushed.

---

### Appendix — source references

- `docs/specs/V1_PRODUCT_ENGINEERING_SPEC.md` §§4.1–4.10, 6, 9, 10, 11, 13
- `docs/architecture/V1_TECHNICAL_ARCHITECTURE.md` §§7–10, 12, 15–18, 25–28
- `docs/decisions/SPRINT_10_OFFLINE_SYNC_DECISIONS.md` (lane, LOCAL_RECOVERY, projection, identity)
- `docs/decisions/SPRINT_11_7_CROSS_SYSTEM_REGRESSION.md` (authority, cash writers, privacy)
- `docs/decisions/SPRINT_11_WORKER_FLOW_DECISIONS.md` (Sprint 11.5 finalized design §§1–23; authority matrix §18; Sprint 11.6 FF series)
- `apps/web/src/app/App.tsx`, `apps/web/src/routes/owner/*.tsx`, `apps/web/src/features/sessions/useShopSession.ts`, `apps/web/src/main.tsx`, `apps/web/src/auth/AccessProvider.tsx`, `apps/web/vite.config.ts`
- `supabase/migrations/20261006011000_business_session_functions.sql`; `20261028017000_sprint_11_4b_session_order_and_visibility.sql` (session ordinal, `transition_session_for_actor`); `20261028035000_sprint_11_5d_count_close_and_exception_operations.sql` (`transition_shop_session`, regime-conditional Owner predicate); `20261011010000_cash_foundation.sql` and `20261028032000_sprint_11_5b_count_and_close_foundation.sql` (cash counts); `20261019010000_offline_eligibility_and_revoked_ingestion.sql` (device enrolment)
- `supabase/tests/10_business_sessions.test.sql`
- `docs/reference/UI/IMG_1333.JPG`–`IMG_1339.JPG` (visual guidance only; not used for semantics)
