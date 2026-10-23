# Sprint 13.5 — Cross-System Hardening Risk Register

**STATUS: DRAFT — PENDING COO/CEO APPROVAL.** Findings are from read-only source analysis; no test was run in producing this register and no code was changed.

Parent: `docs/decisions/SPRINT_13_5_TECHNICAL_DESIGN.md` §7.

**Evidence classes**

- **Demonstrated defect/fact** — directly proven by source or recorded execution evidence; distinguish a proven code shape from a proven runtime impact.
- **Unconfirmed hypothesis** — requires characterization before claiming a defect or building a fix.
- **Approved hardening requirement** — only a contract accepted in Sprint 13.3/13.4 or an explicit later executive approval. The independent review recommendations are not approvals.
- **Architectural/design risk** — a plausible constraint or failure mode that is not a demonstrated defect.
- **Optional improvement** — non-blocking and not authorized for implementation by this draft.

**Severity scale**

- **High** — can show the Owner a financial figure that disagrees with its own ledger, or blocks a spec acceptance criterion.
- **Medium** — weakens auditability or makes accepted contracts fragile to change; no wrong figure shown today.
- **Low** — hygiene; no incorrect behaviour expected.

**Rules for all corrections:** minimum change; new migration files only; frozen 13.3/13.4 objects (Technical Design §8.1) untouched; no speculative refactor.

---

## Register

### XH-01 — Possible sales-summary mismatch after corrections/refunds (runtime characterization required)

| Field | Content |
|---|---|
| Grade / Severity | **Unconfirmed runtime finding**; the query shape is demonstrated, but a mismatch requires CH-1 characterization before asserting impact. Potential High if reproduced. |
| Affected | `owner_sales_summary` (PostgreSQL); Owner Sales page; Owner Home tiles that reuse sales summary |
| Evidence | `20261102040000_sprint_13_0c_sale_correction_command.sql:1339-1351`: `gross` = `Σ sales.total_cents` from original sales only; cash/card add signed `sale_amendment_tenders`; product lists add signed `sale_amendment_lines` (1355-1385); credit takes original `sale_payments` only (`payload_version=3`). Original sale rows are immutable, so `total_cents` never reflects an amendment. `OwnerPages.tsx:1351` still renders "Refunds and corrections are not supported." |
| Expected invariant | Sales headline, payment mix and product totals describe the same set of events: `net = cash + card + credit + unallocated` (R1), and the on-screen disclosure matches what the screen includes. |
| Minimum correction | Proposed only: characterize first. If confirmed and approved, add a separate report reader and change presentation only after ED-01/02 decisions. Do not alter frozen writers/readers or infer totals. |
| Verification scenario | Seed: sale R100 (cash). Correct it to R80 card. Complete a R20 cash refund on a second R50 sale. Call old and new readers. Old: gross = R150 while cash+card+credit = R110 (expected inconsistency). New: M-04 = R110 = mix. |
| Acceptance | CH-1 characterizes old behaviour; REP-T4 and REP-T9 pass on the new reader; UI test asserts the stale sentence is gone and the assumption list renders. |

### XH-02 — Attention and Activity readers are defined by chained source patching with hash pins

| Field | Content |
|---|---|
| Grade / Severity | **Architectural/design risk / Medium**; not a proven implementation failure. |
| Affected | `owner_attention_page`, `owner_activity_page`; `private.assert_sprint13_2a_capabilities()`; capability manifests |
| Evidence | Base `20261102060000:653`; spliced via `pg_get_functiondef` + `replace` in `20261102070000:2448-2511` (refund) and `20261102160000:415-471` (claims, resolution); each splice recomputes and rewrites a SHA-256 pin inside another function (`…:2508-2511`, `…:471-473`). A splice raises `*_anchor_missing` if its anchor text moves. |
| Expected invariant | A reviewer can read each reader's complete definition once; adding a source does not require rewriting an assertion function. |
| Minimum correction | Do not touch the existing functions. New work lands as **new readers** (`owner_activity_feed_page`, `owner_attention_quality_totals`) each defined in a single migration with a definition-hash test. Add a Phase 0 test that stores the current SHA-256 of both frozen readers so any accidental change is caught. |
| Verification scenario | Phase 0 CH-5 asserts the two function-definition hashes equal the pinned values; CI fails on any drift. |
| Acceptance | Frozen readers byte-identical after Phase 7; new readers have standalone definition tests. |

### XH-03 — Activity events drawn from mutable rows may change after being shown

| Field | Content |
|---|---|
| Grade / Severity | **Unconfirmed hypothesis** / Medium (becomes High only if a financial event is proven to disappear or change) |
| Affected | `operation.rejected` / `operation.needs_attention` events (`operations.state`); `stock.count_submitted` (filters `validity='valid'`, partial index `stock_counts_owner_activity_idx`) |
| Evidence | `20261030010000:858` selects `operations.state in ('needs_attention','rejected')` with `received_at`; `:854` selects stock counts with `c.validity='valid'` (index at `:15`). The V1 spec says an invalidated count is retained but no longer final (spec §4.4), so `validity` can change after submission. Whether `operations.state` can leave `needs_attention/rejected` (e.g. by replay with the same operation id) was not established from source. |
| Expected invariant | Historical immutability: an emitted event never changes type/time/actor and never disappears; supersession is a new event. |
| Minimum correction | Per source: read an append-only history table (e.g. `shop_session_state_history`-style) or emit both original and supersession events. Chosen per Phase 0 audit result. |
| Verification scenario | CH-3: for each Activity source, mutate the source row in every state the schema allows and assert the earlier event is unchanged; for counts, submit then invalidate by resuming trading and assert the earlier "submitted" event remains. |
| Acceptance | ACT-T4 passes for every source. |

### XH-04 — Late offline synchronisation and event-time semantics

| Field | Content |
|---|---|
| Grade / Severity | **Unconfirmed hypothesis** / Low–Medium; fields absent from current response are observable, but risk/need is a design decision. |
| Affected | Activity feed; Owner sale detail; offline journal → sync |
| Evidence | `operations.client_created_at` and `shop_session_id` exist (`20261008010000:29-30`) but are not in the activity output (`owner_activity_page` returns type, role, `serverTime`, ref, summary). Spec §4.10: "A late sync never moves an operation to a different session." |
| Expected invariant | The feed orders by a stable server time, and shows the operation's original session and "performed at" time so an owner can see a Wednesday sale that synced on Friday. |
| Minimum correction | Add `clientCreatedAt`, `sessionId`, `lateSynced` (derived: `received_at − client_created_at` beyond a stated threshold) to the **new** feed; do not reorder by client time (ED-10). |
| Verification scenario | ACT-T8: create a sale with `client_created_at` two days before `received_at`, in a now-closed session; assert fields and ordering. |
| Acceptance | ACT-T8 passes; session attribution unchanged by late sync. |

### XH-05 — Audit-history coverage gaps in Activity

| Field | Content |
|---|---|
| Grade / Severity | CONFIRMED-SOURCE / Medium |
| Affected | Activity vs spec §10 audit requirement; Evidence/audit history |
| Evidence | Sources absent from the union: `sale_amendments` (corrections), `sale_refund_completions`/`sale_refund_payouts`, `purchases`, `receipts`, `inventory_conversions`, `stock_write_offs`, `inventory_openings`, `product_prices`, customers (see Technical Design §4.2 ACT-G1…G3). Events that *are* present cover lifecycle and decisions. |
| Expected invariant | Every financially or stock-meaningful committed fact has a corresponding feed event reachable from the Owner UI. |
| Minimum correction | New feed branches per ACT-D2 with per-source indexes; no change to source tables. |
| Verification scenario | ACT-T1 table-driven completeness: one canonical row per source ⇒ exactly one event. |
| Acceptance | ACT-T1 green over the full source list. |

### XH-06 — Actor attribution is role-only and sometimes `unknown`

| Field | Content |
|---|---|
| Grade / Severity | **Unconfirmed hypothesis** / Low–Medium until column and consumer characterization is complete. |
| Affected | Activity |
| Evidence | Every branch emits `actor_role`; `product_stock_threshold_history` branch emits the literal `'unknown'` (`20261030010000:857`). Whether that table has a recorded actor column was not confirmed (**verify**). |
| Expected invariant | Actor is present whenever the source records one; absence is shown as "not recorded", not blank. |
| Minimum correction | Use the recorded actor column where it exists; otherwise label `NOT_RECORDED` and class `INTEGRITY` (ACT-D11). Names remain out of scope pending ED-10. |
| Verification scenario | CH-4 reads the threshold-history columns; ACT-T9 renders "not recorded". |
| Acceptance | No `unknown` string emitted where a column exists. |

### XH-07 — Spec-required cost snapshot absent from sale lines

| Field | Content |
|---|---|
| Grade / Severity | CONFIRMED-SOURCE / **High** (blocks spec acceptance 16) |
| Affected | Sales writers (`create_sale`), `sale_lines`, `products` (digital services), reporting, stock ledger, Worker offline pricing |
| Evidence | `sale_lines` columns (`20261009010000:48-62`) have no cost; `products` has no cost/markup (`20261007010000:14-32`); spec §4.2 and §11.16. |
| Expected invariant | Estimated gross profit is reproducible from records and later cost edits never alter historical margin. |
| Minimum correction | **None authorised in 13.5.** Needs ED-03/ED-04/ED-14 and a separate design because it modifies frozen financial writers. Until then: profit and valuation reported `UNAVAILABLE_COST_BASIS`; no margin is displayed. |
| Verification scenario | REP-T26 asserts the unavailable state and absence of any "profit/margin/net profit" string in the Owner UI (structural scan, like Sprint 12 mutant M87). |
| Acceptance | No profit figure is shown unless Phase 3 is approved and delivered. |

### XH-08 — Index-based list identity in the Activity UI

| Field | Content |
|---|---|
| Grade / Severity | **Unconfirmed UI hypothesis** / Low; key construction is visible, remount/data-loss impact is not demonstrated. |
| Affected | `ActivityRows` |
| Evidence | `OwnerPages.tsx:944` builds the React key from event type + time + array index. Pages are appended and the first snapshot can be retained, so identity is not stable across refresh. |
| Expected invariant | A row's identity is its event id. |
| Minimum correction | After the feed exposes `eventId` (ACT-D4), use it as the key. |
| Verification scenario | UI test: refresh while paging does not remount unchanged rows. |
| Acceptance | UI-T9. |

### XH-09 — Strict contracts make additive server fields a deployment-skew hazard

| Field | Content |
|---|---|
| Grade / Severity | **Architectural/design risk / Medium**; strict parsing is established, but no deployed-client failure is evidenced. |
| Affected | Owner PWA (cached service-worker versions) ↔ database; `packages/sync-contracts/src/owner-dashboard.ts` (53 `.strict()` uses) |
| Evidence | `ownerAttentionPageSchema` and its nested `totals`/`categories`/`effectRisk` are `.strict()` (`owner-dashboard.ts:399-452`). A new key in the existing reader's JSON would fail parsing in any not-yet-updated client; the failure is fail-visible but takes the whole Attention screen down. |
| Expected invariant | A database migration never makes an already-deployed client unable to read an existing screen. |
| Minimum correction | Never add keys to existing readers (reinforces XH-02). New fields ride on **new readers** with `definitionVersion`; the client adopts them in the same release as the screens that need them; migration deploys before client. |
| Verification scenario | Contract test parses a captured payload of each existing reader (golden fixture) against the current schema; deployment-skew test parses new-reader payloads with the previous client schema and expects a clean "unavailable" state, not a crash. |
| Acceptance | Golden fixtures unchanged through Phase 7. |

### XH-10 — Report must not read Worker-local state or mix pending with committed

| Field | Content |
|---|---|
| Grade / Severity | Design-time guard / Medium |
| Affected | Owner ↔ Worker; offline journal; reports; projections |
| Evidence | Architecture §18 and spec §10: tablet projections are estimates; offline transactions are not "synchronized" until acknowledged. Accepted 13.3 contract 3.6: projection clearing never mutates journal rows. |
| Expected invariant | No report total includes unsynced or unaccepted work; the Owner sees pending only as counts and exposure. |
| Minimum correction | Enforce structurally: report readers select only from canonical ledger tables; a SQL test lists the relations each reader references and fails if `operations`/payload tables feed an amount. |
| Verification scenario | CH-6/REP-T12: operations in every non-accepted state do not change any total, only the disclosure counts. |
| Acceptance | REP-T12 passes; relation-reference allow-list test passes. |

### XH-11 — Unknown outcomes could be netted into totals

| Field | Content |
|---|---|
| Grade / Severity | Design-time guard / **High** if violated |
| Affected | Refund lifecycle → reporting; resolution → Attention |
| Evidence | Accepted 13.4 F-V: a refund attempt *report* is not a payout; L-04: unknown/integrity rows never verify; 13.3 §3.9 conservation: resolution never creates financial facts. |
| Expected invariant | Unknown/uncertain/unresolved never alter revenue, cash or stock totals; they appear as a separate exposure line. |
| Minimum correction | M-09 exposure line; no arithmetic across it. |
| Verification scenario | REP-T8: attempt `unresolved`, then `uncertain` report, then resolution acknowledged ⇒ all totals unchanged at each step; completion ⇒ totals change once. |
| Acceptance | REP-T8 and R7 pass; resolution suite (SQL 457/458 conservation) unchanged. |

### XH-12 — Multi-statement reports could read inconsistent snapshots

| Field | Content |
|---|---|
| Grade / Severity | Design-time guard / Medium |
| Affected | New report readers; concurrent Worker sync |
| Evidence | Existing summaries are `STABLE`, so statements share the caller's snapshot; a `VOLATILE` function would take a fresh snapshot per statement and could show totals that do not reconcile while a sync commits. |
| Expected invariant | All metrics in one response come from one snapshot. |
| Minimum correction | Declare every report function `STABLE` and test `provolatile='s'` (REP-S9); never `clock_timestamp()` for data selection (only for `asOf`). |
| Verification scenario | Concurrency test: run a report while a sale+correction commits between the report's internal statements (inject via advisory-lock hook); R1 must hold. |
| Acceptance | R1/R6 hold under concurrency; `provolatile` assertion passes. |

### XH-13 — New readers must be registered in capability and consumer registries

| Field | Content |
|---|---|
| Grade / Severity | CONFIRMED-SOURCE / Medium |
| Affected | Credit ledger helpers; `private.assert_sprint13_2a_capabilities()`; boundary manifest |
| Evidence | `20261102060000:1051-1079` lists every public function allowed to consume credit ledger helpers by class (`ledger_consumer`, `session_activity`); `:1171` greps function source for helper names; an unregistered consumer fails the assertion. |
| Expected invariant | Only registered functions read credit ledgers. |
| Minimum correction | Register `owner_report_credit` in the consumer registry in the same migration that creates it; follow the 13.3 effective-privilege contract C-1…C-7 (SQL 453–455) for any new `SECURITY DEFINER` function; run the boundary tests unchanged. |
| Verification scenario | After the Phase 2 migration, SQL 444, 453, 454, 455 pass without modification. |
| Acceptance | Those suites unchanged and green. |

### XH-14 — Conservation manifest forbids unclassified tables

| Field | Content |
|---|---|
| Grade / Severity | CONFIRMED-SOURCE / Medium |
| Affected | Any new table in `public`, `private`, `rcss_resolution`, `storage` |
| Evidence | Accepted contract 3.9: "Every table … has a conservation class"; SQL 457/458 and the manifest fixture `supabase/tests/fixtures/sprint-13-3-conservation-manifest.inc`. |
| Expected invariant | No unclassified table appears. |
| Minimum correction | 13.5 adds **no tables**. If Phase 3 later adds cost snapshot columns/tables, that phase includes a manifest amendment. |
| Verification scenario | SQL 457 unchanged and passing. |
| Acceptance | No diff to the manifest fixture in Phases 0–2, 4–7. |

### XH-15 — Disposable-DB guard pins a stale identity

| Field | Content |
|---|---|
| Grade / Severity | GOVERNANCE/TOOLING / Low |
| Affected | `scripts/disposable-supabase-identity.mjs`, `scripts/with-disposable-supabase.mjs` |
| Evidence | Baseline report §10: the default pinned identifier differed from the live disposable instance; the guard safely refused; tests ran only with an explicit `RCSS_TEST_DB_SYSTEM_IDENTIFIER`. |
| Expected invariant | The guard refuses wrong targets and accepts the approved one without manual override. |
| Minimum correction | Separate, reviewable tooling change to read the approved identity from the recorded profile; **not** part of product phases and not required to start Phase 0 (use the explicit variable as before). |
| Verification scenario | Guard test: wrong identity ⇒ refuse; approved profile ⇒ pass. |
| Acceptance | `scripts/integration-suites-guard.test.mjs` extended; incident INC-13.4-1 records untouched. |

### XH-16 — Accepted baseline is uncommitted, so "frozen" cannot be verified by diff

| Field | Content |
|---|---|
| Grade / Severity | GOVERNANCE / **High** for delivery risk |
| Affected | All of Sprint 13.0–13.4 |
| Evidence | Earlier baseline snapshot reported 232 paths. Current correction inspection reports 236 `git status --short` entries (80 modified, 156 untracked entries) and 537 file-level entries with untracked files expanded; branch `main`, HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8`; staged set empty. The archived 232 count has no full path inventory, so its exact four-path difference cannot be reconstructed. |
| Expected invariant | A 13.5 change set is reviewable against a fixed accepted base. |
| Minimum correction | ED-16 proposal: establish a base commit by the authorized owner, or approve a complete manifest covering every frozen accepted source path, contracts, migrations and evidence plus a full-worktree comparison procedure. Existing `SHA256SUMS.txt` is a selected-file manifest, not complete. |
| Verification scenario | A guard script diffs the frozen-file manifest in CI/pre-merge. |
| Acceptance | Frozen-file manifest unchanged at every phase exit. |

### XH-17 — Fail-closed report authorisation and tenant isolation

| Field | Content |
|---|---|
| Grade / Severity | Design-time guard / High if violated |
| Affected | Auth/RLS ↔ new readers; Evidence and audit history |
| Evidence | Existing pattern: `private.require_owner_dashboard` + 9-RPC authority matrix in `scripts/owner-dashboard-api.test.mjs`. Reports aggregate every financial table. |
| Expected invariant | Only the active Owner of that shop reads any report; no cross-tenant row; no PII in report payloads. |
| Minimum correction | Same pattern for every new reader; extend the authority matrix test to the new RPC list; payload scan for ID-number/phone/evidence-path patterns. |
| Verification scenario | REP-S1…S11 (catalog §9). |
| Acceptance | All REP-S tests green; authority matrix expanded, none removed. |

---

## Coverage map (requested integration surfaces)

| Surface | Items |
|---|---|
| Owner / Worker applications | XH-04, XH-08, XH-09, XH-10 |
| Offline journal / sync | XH-04, XH-10 |
| PostgreSQL / RPCs | XH-01, XH-02, XH-09, XH-12, XH-13 |
| Stock and cash ledgers | XH-01, XH-07, XH-11 (and reconciliation R2/R3) |
| Reporting and projections | XH-01, XH-07, XH-10, XH-12 |
| Attention and Activity | XH-02, XH-03, XH-05, XH-06, XH-08 |
| Auth / RLS | XH-13, XH-17 |
| Evidence and audit history | XH-03, XH-05, XH-06, XH-14 |
| Tooling / governance | XH-15, XH-16 |

## Explicitly not proposed (to avoid speculative refactor)

- Restructuring or flattening the patched Attention/Activity functions.
- Changing resolution, observation, projection or Dexie journal code.
- Replacing the strict Zod contract policy.
- Materializing views, adding caches, or adding a warehouse.
- Altering refund, correction or sale writers (except Phase 3 if separately approved).

**DRAFT — PENDING COO/CEO APPROVAL**

## Evidence classification and disposition (supersedes any stronger claim above)

The grades below apply to all XH-01…XH-17. A source-visible condition does not by itself prove a user-visible failure. No recommendation in the independent review, this register, or its acceptance suggestions is executive approval.

| Class | Items | Disposition |
|---|---|---|
| A. Demonstrated defects/facts | XH-01 source query shape and stale disclosure text are demonstrated; financial mismatch is **not** demonstrated until CH-1 runs. XH-05 source list omission is demonstrated relative to proposed activity coverage, not a broken existing contract. XH-07 missing cost fields are demonstrated source facts. XH-13 registry behavior and XH-14 conservation requirement are demonstrated constraints. XH-15 guard refusal and ED-16 dirty-state counts are in archived evidence/current Git output. | Keep source facts precise; characterize impact; no automatic fix. |
| B. Unconfirmed hypotheses requiring characterization | XH-01 runtime mismatch (CH-1); XH-03 event disappearance/mutation; XH-04 operational need for added client/session fields; XH-06 whether actor column exists/should surface; XH-08 whether current row keys cause incorrect remount; Activity source completeness beyond accepted contract. | Phase 0 evidence first. XH-01 remains a finding requiring runtime characterization; XH-03 remains explicitly unconfirmed. |
| C. Approved hardening requirements | Accepted 13.3/13.4 authority, idempotency, resolution lifecycle, canonical refund completion, effect-risk, conservation, session and event identity, and fail-visible unknown semantics. | Preserve unchanged. These do not approve new readers, fields, categories, or refactors. |
| D. Architectural/design risks | XH-02 chained definition patching/hash pins; XH-09 strict client/server skew; XH-10 separating booked ledger facts from operation exposure; XH-11 uncertain effects; XH-12 snapshot consistency; XH-17 authority/tenant isolation; XH-16 uncommitted source base. | Address only through approved acceptance contracts and minimal new work; no claim that a failure has occurred unless evidenced. |
| E. Optional improvements | XH-08 stable event-id UI keys if characterization shows value; XH-15 tooling profile cleanup; materialization/caching; any Activity/Attention taxonomy additions. | Optional or separately gated. No speculative refactor, tooling cleanup, notifications, or workflow expansion. |

### Corrected acceptance boundaries

- **XH-01:** characterization must compare an independently computed sales/line result and tender/cash result across corrections and completed refunds. Preserve original-sale and event-session identity. A fresh sync is not resolution. Completed refunds reduce revenue exactly once; payout and credit-reduction evidence are separately checked.
- **XH-02 / XH-09:** frozen readers and strict contracts are accepted constraints; they do not prove an existing failure. Any future additive schema is a design choice with compatibility tests, not a mandate to create duplicate readers.
- **XH-03:** preserve as unconfirmed. Do not retrofit append-only history until each source is characterized and an approved requirement exists.
- **XH-04 / XH-06 / XH-08:** current field/key observations are not defects by themselves. Characterize source fields and UI behavior; no change before accepted need.
- **XH-10 / XH-11:** operation records can source exposure classification but never booked totals. M-09 covers all canonical `POSSIBLE_*` classes and `UNKNOWN_EFFECT`; amount is known only from validated source amount or explicitly unknown. Every case is excluded from booked totals until accepted canonical ledger facts exist.
- **XH-16:** generated proposal must include branch/HEAD, full `git status --porcelain=v1 -uall`, frozen accepted paths, contract and migration hashes, existing evidence hashes, current dirty state, and comparisons for missing/added/changed paths and staged/unstaged names. A digest proves byte identity only; it does not make uncommitted accepted work safely versioned.

**DRAFT — PENDING COO/CEO APPROVAL**
