# Phase 2 / Sprint 1 / Batch 1B — Transactional Inventory Cost Capture

**Status:** implemented on `feature/phase-2-s1-b1bp-cost-capture`; independent-review findings corrected (final corrections, 2026-10-30). The financial policies in §2 are **executive-approved** for the initial costing contract. **Production activation is not authorised.** The migration creates no activation and no release approval. It grants application roles nothing except Owner-scoped `SELECT` on cost records, enforced by RLS. Every shop without an activation row behaves as before. SEC-14 remains **open — deferred, not waived**.

This builds on the Batch 1 contract (`PHASE_2_SPRINT_1_COSTING_CONTRACT.md`) and its schema (`20261103430000_…costing_foundation.sql`, `4386d8d`). It supersedes the 1B-P preparation, which is replaced in place: the forgeable advisory-lock evidence, caller-supplied cost bases and posting-time cutoff checks are gone.

- Migration: `supabase/migrations/20261103440000_phase_2_sprint_1b_transactional_cost_capture.sql`, contract `luna.wac.bounded.v1`.
- Domain mirror: `packages/domain/src/costing-postings.ts`.

## 1. Design

One trusted boundary does all the costing. An `AFTER INSERT` trigger on `public.inventory_movements` (`inventory_movements_cost_capture`) runs for every movement:

1. It takes the shop's cost gate in **shared** mode. This serialises the movement against activation.
2. If the shop is activated, it calls `private.cost_post_movement(movement)` in the same statement.
3. The posting re-takes the product row `FOR UPDATE NOWAIT`. This is a no-op for a conforming writer, which already holds the row exclusively, and an immediate `55P03` otherwise.
4. It reads the position in a fresh statement after the locks, derives the cost basis only from authoritative rows, and inserts:
   - the movement's cost entry;
   - any companion records (sale snapshot, amendment snapshot, conversion loss);
   - any diagnostic residuals.

Completeness is checked twice:

- `inventory_movements_cost_verify` runs per row, immediately after capture. It requires the entry and the movement's companion record.
- The deferred constraint trigger `private.inventory_cost_entries_commit_check` runs at commit on every bounded-contract entry. It checks conversion conservation and that the position equals authoritative stock.

The deferred check is queued only when an activated shop posts, so unactivated shops carry no pending trigger events. Existing suites `ALTER` `inventory_movements` mid-transaction (suite 60), so this matters.

Every movement insert is costed by construction: the capture trigger fires for every row, whichever function inserts it. Separately, the writer registry (§5.4) refuses activation while the preflight's source scan finds an unregistered writer. That scan guards against known writer patterns. It does not prove that every possible future writer has been found.

Nothing that a caller supplies is trusted as proof of anything: no setting, advisory lock or cost basis.

## 2. Financial policies implemented

### 2.1 Executive approval

**Approved** for LUNA's initial costing contract (`luna.wac.bounded.v1`):

- weighted-average inventory costing;
- proportional depletion of mixed known/unknown stock, with incomplete cost coverage explicitly recorded (`PARTIAL`, coverage labels);
- rejection of negative stock;
- an Owner-declared opening cost basis, including an explicitly unknown cost;
- restoration of the original frozen cost for eligible sellable returns;
- immutable cost reversal and replacement for sale corrections;
- stock-count losses and write-offs classified separately from COGS;
- single-output conversion allocation, with the declared loss recorded separately;
- direct acquisition freight, only where authoritative purchase-line cost information supports it;
- general transport classified as an operating expense;
- bounded micro-minor postings with HALF_EVEN rounding and diagnostic signed residuals;
- no invented historical backfill.

**Deliberately unsupported; fails closed** (future functionality, each needing a new authoritative input or operation contract, §10):

| Unsupported                                                 | Fails with                                                                          |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Multi-output conversion that would need a known-cost split  | `CV001`                                                                             |
| Mixed-cost conversion inputs without an approved allocation | `CV001`                                                                             |
| Cost-only value adjustments                                 | no operation type or writer exists; a `cost_adjustment` entry has no posting path   |
| Known-cost count increase                                   | not accepted: a count increase posts `UNKNOWN` (no authoritative cost input exists) |
| Any other transaction lacking a verifiable cost basis       | `UNKNOWN` (never an estimate), or `0A000` for a movement class without a contract   |

The table below is the approved behaviour as implemented.

### 2.2 Implementation

| Policy           | Implementation                                                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Weighted average | Known pool (quantity K, value V) and a separate unknown pool U per product. Position = opening declaration + all `inventory_movement` and `cost_adjustment` entries.                                                                                                                                   |
| Unknown cost     | Unknown quantity is held in its own bucket. An unknown value is `NULL`, never zero. Entry states are `KNOWN`, `UNKNOWN` and `PARTIAL`.                                                                                                                                                                 |
| Mixed pool       | Pro-rata depletion: known quantity = HALF_EVEN(q·K/(K+U)); value = HALF_EVEN(V·k/K). A complete depletion takes exactly K and V. The result is labelled `PARTIAL`. Reporting coverage is `COMPLETE`, `PARTIAL`, `UNKNOWN` or `NO_STOCK`.                                                               |
| Negative stock   | An issue larger than the position is rejected (`CS001`, `NEGATIVE_STOCK_REJECTED`). Nothing is estimated.                                                                                                                                                                                              |
| Opening stock    | At activation, every product with stock needs an Owner opening declaration (`KNOWN` with a value, or explicitly `UNKNOWN`) and evidence text. A post-activation `inventory.opening_balance` carries no cost input, so it is `UNKNOWN`.                                                                 |
| Count increase   | `UNKNOWN`: the reconciliation writer has no authorised cost source.                                                                                                                                                                                                                                    |
| Count decrease   | Pro-rata issue from the authoritative pre-adjustment position. Movement type `count_adjustment`, separate from sales COGS.                                                                                                                                                                             |
| Write-off        | Pro-rata issue. Movement type `write_off`, separate from sales COGS.                                                                                                                                                                                                                                   |
| Returns          | A sellable return restores the original frozen snapshot by cumulative share, never today's WAC. A return of a sale made before activation (no snapshot) is restored as `UNKNOWN`. Damaged, expired and not-returned dispositions create no movement and recognise no inventory value.                  |
| Corrections      | A reversal restores the source snapshot (sale snapshot, or the snapshot of a prior replacement line). A replacement is issued at the current pool and frozen as its own snapshot. Originals are never modified.                                                                                        |
| Conversions      | Each input is issued; its declared loss is split off as an explicit loss record. The net input goes to a single output. Several outputs are allowed only when no known cost must be split. Inputs of mixed coverage are refused. All input lost is refused. Value is conserved: input = output + loss. |
| Freight          | Only cost recorded on the purchase line (`purchase_line_costs`) enters acquisition cost. General transport stays an operating expense (no change to expenses).                                                                                                                                         |
| Rounding         | Integer milli-units and micro-minor units, HALF_EVEN. Signed residuals go to `inventory_cost_rounding_residuals` with their entry as provenance. They are never read by positions or reports.                                                                                                          |
| Historical costs | No backfill. Activation is prospective, with an auditable opening declaration.                                                                                                                                                                                                                         |

## 3. Movement coverage matrix

All ten writers that insert movements are listed below. The latest defining migration is given in brackets. The registry table `private.inventory_cost_registered_writers` holds the same list. It is a table rather than function source, so the Sprint 13.2A credit catalog scan does not read writer names as credit consumers.

| Writer                                                          | Movement type      | Operation types                   | Cost basis                              | Companion              | Fails closed when             |
| --------------------------------------------------------------- | ------------------ | --------------------------------- | --------------------------------------- | ---------------------- | ----------------------------- |
| `public.inventory_opening_balance` (20261028010000)             | opening_balance    | inventory.opening_balance         | UNKNOWN                                 | —                      | bound exceeded                |
| `public.purchase_receive` (20261028013000)                      | receipt            | purchase.receive                  | line cost, cumulative share             | —                      | over-receipt (`CR001`), bound |
| `private.purchase_record_emergency_v1/_v2` (20261028011000)     | receipt            | purchase.record_emergency         | line cost or UNKNOWN when none recorded | —                      | bound (`22003`)               |
| `public.create_sale` (20261102060000; **lock amended**)         | sale               | sale.create                       | pool issue                              | sale snapshot + source | shortfall (`CS001`)           |
| `public.inventory_write_off` (20261028010000; **lock amended**) | write_off          | inventory.write_off               | pool issue                              | —                      | shortfall                     |
| `public.stock_reconciliation_decide` (20261028030000)           | count_adjustment ± | stock.reconciliation_decide       | decrease: pool issue; increase: UNKNOWN | —                      | shortfall                     |
| `public.correct_sale` (20261102040000)                          | correction_restore | sale.correct                      | source snapshot share                   | amendment snapshot     | over-restoration (`CR001`)    |
| `public.correct_sale`                                           | correction_replace | sale.correct                      | pool issue                              | replacement snapshot   | shortfall                     |
| `private.sale_refund_complete` (20261102070000)                 | refund_restore     | sale.refund.finalize / .authorize | source snapshot share                   | amendment snapshot     | over-restoration              |
| `public.inventory_convert` (20261028010000)                     | conversion_input   | inventory.convert                 | pool issue                              | explicit loss record   | shortfall                     |
| `public.inventory_convert`                                      | conversion_output  | inventory.convert                 | net input allocation                    | —                      | no allocation basis (`CV001`) |

Requirements A–K hold for every writer:

- **A. Authorization:** writer authorization is unchanged; only the lock modes of the two amended writers changed.
- **B, C, J. Same transaction and rollback:** the posting runs inside the inserting statement. Every posting error propagates. No writer traps it: the writers trap only `unique_violation`, re-raise unknown constraint names, and cost constraint names are never in their lists.
- **D, E. Provenance and linkage:** the Batch 1 provenance trigger checks operation, session, actor, product and quantity against the movement or sale line. New companion tables carry composite foreign keys to their sources.
- **F. Replay:** writer replay returns the stored result without inserting. A repeated posting returns the original entry. The unique index allows one entry per movement.
- **G. Direction:** checked against the policy table.
- **H. Basis:** derived only from authoritative rows (above).
- **I. Snapshots:** described in §4.
- **K. No historical mutation:** every cost relation is immutable, with TRUNCATE guarded.

## 4. Snapshot and correction model

- **Sale:**
  - a Batch 1 `sale_snapshot` entry: quantity, costed and uncosted quantity, value, state, operation, session, actor, contract and activation;
  - plus `sale_cost_snapshot_sources`: sale line, sale, movement, movement entry, unit price and line total.
  - Unique per (sale line, contract); immutable.
- **Amendment line** (`sale_amendment_cost_snapshots`): one row per costed reversed or replacement line, with:
  - source kind: `sale_snapshot`, `amendment_snapshot`, `none` or `issue`;
  - the source line;
  - the movement and its entry, activation, contract, state, quantities and value;
  - operation, session and actor.
- **Cumulative cap:** the restored quantity across refunds and corrections is summed per source line. A restoration beyond the source quantity raises `CR001`, on top of the writers' own effective-quantity checks. Because shares are cumulative, the full return of a line restores exactly the snapshot value.
- **Cross-sale and cross-shop linkage:** composite foreign keys on (shop, line, sale) prevent it.
- **Stale recomputation:** none. A restoration reads the frozen snapshot, never the pool.

## 5. Locking

### 5.1 Audited sequences (live bodies; after the amendment)

`begin_operation`: membership `SHARE` → operation advisory → operation row `UPDATE`.

| Writer                                         | Shop / session                                                 | Documents                          | Products (first access)                                                  |
| ---------------------------------------------- | -------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------ |
| sale.create                                    | shop `SHARE` (credit only); session `UPDATE` (cash) or `SHARE` | credit lock                        | **`FOR UPDATE`, ascending (amended from `FOR SHARE`)**                   |
| inventory.write_off                            | session `SHARE`                                                | —                                  | **`FOR UPDATE`, ascending (amended from `FOR SHARE`)**                   |
| purchase.receive                               | session `SHARE`                                                | purchase lines `UPDATE`, ascending | `FOR UPDATE`, ascending                                                  |
| purchase.record_emergency                      | session `UPDATE` (till) or `SHARE`                             | —                                  | `FOR UPDATE`, ascending                                                  |
| inventory.opening_balance, inventory.convert   | session `SHARE`                                                | —                                  | `FOR UPDATE`, ascending (inputs ∪ outputs)                               |
| stock.reconciliation_decide                    | shop `SHARE`, session `UPDATE`                                 | count rows                         | `FOR UPDATE`, ascending                                                  |
| sale.correct                                   | session                                                        | amendment subject                  | `FOR UPDATE`, ascending (sources ∪ replacements)                         |
| sale.refund.finalize                           | shop `SHARE`, session `UPDATE`                                 | authorization, sale, credit        | `FOR UPDATE`, ascending                                                  |
| **activation** (after its own operation claim) | session `KEY SHARE`                                            | —                                  | every product of the shop `FOR UPDATE`, ascending; then gate `EXCLUSIVE` |

After the products, the capture trigger takes the gate in `SHARE` mode, then the no-op product re-lock (`NOWAIT`).

### 5.2 Hierarchy and why it cannot cycle

The order is: operation → shop → session → documents → products (ascending, exclusive on first access) → cost gate → cost rows.

- **No share-to-exclusive upgrade remains:** no writer holds a product `FOR SHARE`.
- **Writers versus activation:** any transaction holding the shared gate already holds its product locks. Activation needs every product lock before the exclusive gate. So either the writer finishes first and its stock becomes declared history, or it waits behind the activation and is then costed.
- **Session:** activation takes the session `KEY SHARE` before products, so a writer holding the session `FOR UPDATE` makes activation wait before it holds anything the writer needs.
- **Model check:** `writerLockPlan`, `lockProtocolViolations` and `findLockCycles` in the domain model check every writer pair and the activation. The legacy `FOR SHARE` sale pattern is detected as an upgrade deadlock.

### 5.3 Integration obligations for future writers

- Lock products `FOR UPDATE` in ascending order before inserting any movement.
- Never trap a cost error.
- Run at `READ COMMITTED`; the posting refuses other isolation levels with `25000`.
- Register the writer in `private.inventory_cost_registered_writers` after review. Until then, activation of any shop is refused, provided the scan detects the writer (§5.4).

### 5.4 Writer registry: scope and limitation

The registry check in `cost_activation_preflight` scans `pg_proc.prosrc` of `public` and `private` functions for the literal text `insert into public.inventory_movements` (case-insensitive). It lists every match that is not in the registry. It is a **guard for known writer patterns**, not a discovery proof. It cannot see:

- dynamic SQL (`EXECUTE format(...)`) or any other spelling: an unqualified name, a quoted identifier, extra whitespace, or a column-list form split across lines;
- functions in other schemas, or `COPY`;
- writes by a role that bypasses functions altogether.

This limitation does not leave a movement uncosted: the capture trigger costs every inserted row, and the per-row and commit-time checks (§6) reject an uncosted movement. What an undetected writer escapes is **review of its lock protocol**. A non-conforming writer is still contained at runtime: the posting's `FOR UPDATE NOWAIT` re-lock fails fast with `55P03` instead of deadlocking. A new writer must therefore be registered as part of its own review (§5.3), whether or not the scan would find it. The registry is unchanged; no new discovery mechanism is introduced without a demonstrated defect.

## 6. Activation and completeness

- **Access:** `private.cost_activate_shop(shop, operation, contract, declarations)`. No application role can execute it.
- **Dedicated operation (provenance):** activation consumes an operation of the dedicated type `inventory.costing.activate` (payload version 1, registered in `public.operation_types`). It refuses (`42501`) unless all of the following hold:
  - the operation belongs to the shop;
  - it was claimed for execution by `private.begin_operation` **in the same transaction** (state `claimed`, with matching kernel claim and execute tokens);
  - its actor is an active Owner of the shop;
  - its session belongs to the shop;
  - its payload is exactly `{calculationContractVersion, declarations}` equal to the activation arguments, so the opening declaration is attested by the Owner's operation semantic hash.

  Any other Owner operation, a Worker's operation of this type, another shop's operation or an already-consumed one is refused. On success, activation completes the operation (`accepted`, `costing_activated`, with an entity reference to the activation), so the operation cannot be reused. It records `private.inventory_costing_activation_provenance`: activation, contract, operation and its type, session and Owner. Foreign keys bind that record to the operation, to the activation, and to the **release approval** of the contract. The record is immutable and Owner-readable only. No client command or execution policy exists for this type: activation remains a controlled release step.

- **Refusal:** it refuses (`CA001`) whenever `private.cost_activation_preflight` reports any code:
  - `RELEASE_NOT_APPROVED` (no row in `inventory_costing_release_approvals`, which is empty and unwritable by application roles)
  - `ALREADY_ACTIVATED`
  - `UNSUPPORTED_CONTRACT_VERSION`
  - `CAPTURE_TRIGGER_MISSING`
  - `WRITER_CONTRACT_INCOMPLETE` (a movement type without a policy, or an unregistered writer)
  - `INVALID_DECLARATION`
  - `DUPLICATE_DECLARATION`
  - `NEGATIVE_HISTORICAL_STOCK`
  - `HISTORICAL_STOCK_OUT_OF_BOUNDS`
  - `UNDECLARED_HISTORICAL_STOCK`
  - `DECLARATION_QUANTITY_MISMATCH`
  - `DECLARATION_WITHOUT_STOCK`
- **Per-row verification** (`inventory_movements_cost_verify`), for each movement of an activated shop:
  - exactly one cost entry, required for movements recorded at or after activation;
  - the mandatory sale snapshot and its source link;
  - the amendment snapshot;
  - the explicit loss record.
- **Commit-time check** (`private.inventory_cost_entries_commit_check`, deferred):
  - conversion value conservation, with no uncosted conversion line;
  - cost position quantity = authoritative stock (Σ movements).
  - A movement that escaped capture is caught at the latest by the product's next posting (suite 472).
- **Further guarantees:** valid provenance is enforced by the Batch 1 trigger, and a movement class without a contract raises `0A000`.

## 7. Precision

| Quantity                                          | Bound                                      |
| ------------------------------------------------- | ------------------------------------------ |
| Quantity per product position                     | ≤ 999 999 999 999 milli-units              |
| Value per product position                        | ≤ 99 999 999 999 999 999 micro-minor units |
| Reporting aggregate (`cost_shop_inventory_value`) | ≤ 22 digits                                |

- Any violation raises `22003`.
- The domain and SQL planners are integer-identical. `scripts/cost-posting-golden-vectors.mjs` derives the expected values from the domain engine and writes both:
  - `supabase/tests/fixtures/cost-posting-golden-vectors.json`, checked by vitest;
  - suite `473`, checked by pgTAP.
- The vectors cover HALF_EVEN ties, repeating thirds, mixed depletion, complete depletion, every bound, negative and fractional inputs, residual conservation, and a 200-step chain with 142 issues.

## 8. Security and privacy

- **Reads:** every new cost relation forces RLS and has an Owner-only `SELECT` policy. The release-approval table has no policy and no grant.
- **Writes:** no `INSERT`, `UPDATE`, `DELETE` or `TRUNCATE` is granted, and immutability triggers reject updates and deletes.
- **Functions:** all cost functions pin `search_path=''` and are revoked from `public`, `anon`, `authenticated` and `service_role`. The only `SECURITY DEFINER` one is the deferred commit check, because deferred triggers run as the session role.
- **Worker payloads:** writer results are unchanged and carry no cost; suite 472 asserts this for a Worker sale. Worker sync snapshots do not reference cost tables (suite 470).
- **SECURITY DEFINER manifest:** suite 130 now carries an explicit Phase 2 Sprint 1 manifest (`phase2_s1`). It contains `private.validate_inventory_cost_entry_provenance()` (Batch 1) and `private.cost_capture_commit_check()` (Batch 1B). It is added to the frozen-signature union and to the ACL manifest, which pins `search_path=''` and no `PUBLIC`, `anon`, `authenticated` or `service_role` execute. No existing assertion was removed or weakened.

## 9. Verification

- **Domain:** `costing-postings.test.ts` covers golden vectors, conservation, conversions, the reporting bound, coverage, the preflight and the lock model.
- **SQL:**
  - `472` runs every writer through production RPCs against an activated shop, including refunds, corrections, counts, conversions, replay, rollback, the escape check and privacy. It also covers activation provenance: the activation is claimed through the operation kernel, and the suite checks refusal of other operation types, Worker, cross-shop, payload-mismatch and consumed operations;
  - `473` holds the golden vectors;
  - `470`, `471` and `220` are updated where they pinned the pre-integration state:
    - only the two cost triggers exist on movements;
    - TRUNCATE is tested with `CASCADE`, because the new foreign keys now stop a plain TRUNCATE before the trigger;
    - sale and write-off take products `FOR UPDATE`.
  - The Sprint 13.2A capability assertion pins `create_sale`'s SHA-256. The migration re-pins it to the amended definition with the repository's anchored-replacement pattern (as in `20261103150000`), then runs `assert_sprint13_2a_capabilities()`.
- **Concurrency:** `scripts/cost-posting-concurrency.run.mjs` runs real writers on a disposable stack. Covered pairs:
  - sale vs sale;
  - sale vs receipt (both orders);
  - sale vs write-off;
  - receipt vs receipt (same purchase line);
  - six concurrent receipts;
  - refund vs sale;
  - correction vs sale;
  - conversion vs receipt;
  - opposite multi-product conversions (held and unheld);
  - concurrent idempotent replay;
  - activation after and before an in-flight writer;
  - count vs sale;
  - `NOWAIT` fail-fast;
  - REPEATABLE READ refusal;
  - a legacy-deadlock control.
- **Disposable database:** `scripts/cost-posting-verification.run.mjs` provisions a uniquely named full-schema stack (all migrations through the CLI, real auth and storage), runs the suites and destroys it.

## 10. Unresolved inputs and release prerequisites

These fail closed today. Each needs a new authoritative input or Owner workflow, not a policy guess:

1. A known cost for **post-activation opening balances** and **count increases**. This needs an Owner-entered basis with evidence on those writers' payloads (client contract change).
2. A **multi-output conversion** with known input cost. This needs an approved allocation basis, such as Owner-entered relative values or authoritative unit factors; none exists in the schema.
3. A **multi-input conversion** with mixed coverage. Same need as item 2.
4. **Insufficient stock** returns a database error (`CS001`), not a structured writer result. Clients need a mapped `insufficient_stock` code before release.
5. **Cost-only value adjustments.** The Batch 1 shape exists, but there is no operation type and no writer.
6. **Owner cost read models and reports:** a later batch.
7. **Activation operation client path.** `inventory.costing.activate` has no client command. The release procedure must claim it with the Owner's identity through `private.begin_operation` and call `cost_activate_shop` in the same transaction (suite 472 and the concurrency harness show the sequence).
8. **Release steps:**
   - independent review (done; findings corrected);
   - the suite 130 SECURITY DEFINER manifest (done, §8);
   - rerun the full regression on CI-equivalent infrastructure. The final migration has passed targeted verification only.
   - On a contended host, the concurrency harness's 20 s and 60 s waits can expire before a busy writer reaches its lock (no lock waits were observed). Run it on a quiet host or with longer waits;
   - an explicit release approval row per environment.

SEC-14 remains open.
