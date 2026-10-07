# Sprint 7 — Inventory & Receiving Decisions

**Status:** Implementation and validation complete for final review.
**Baseline:** `3eddb797af2a82284926a29d7f4afe49432110e2`
**Authority:** This record implements the approved Sprint 7 architecture. It does not amend the Product Specification or Technical Architecture.

## Purpose and launch boundary

Sprint 7 adds an immutable, product-level physical inventory ledger, procurement records, receipts, conversions, write-offs, and owner-entered opening balances. It is a development foundation. There is no inventory UI, offline outbox, synchronization loop, valuation, cash/payment behavior, or launch checkout flow. Sales stay at payload version 1; accepted physical sale lines now post inventory movements in the sale transaction.

The repository baseline has Sprint 5 and Sprint 6 decision records. Separate Sprint 3 or Sprint 4 decision files were not present at inspection; Sprint 4 catalogue migrations and current constraints are the implementation source of truth.

## Ledger and quantity model

`inventory_movements` is the sole authoritative stock history. No mutable quantity-on-hand column or balance table is allowed. Expected quantity is the exact sum of signed movements. Negative quantities are valid and never clamped; insufficient expected inventory never rejects a sale, conversion, or write-off and never fabricates a receipt. A balance view reports `is_negative` as a derived condition.

Movement quantities use `numeric(14,3)` in PostgreSQL, integer thousandths strings on the wire, and `bigint` thousandths in the domain. Text views preserve exact signed quantities. Unit precision is checked against `units.max_decimals` in the database for every quantity-bearing inventory/procurement table and movement. Movement IDs are server-generated UUIDs.

The permanent signs are positive for `opening_balance`, `receipt`, and `conversion_output`; negative for `sale`, `conversion_input`, and `write_off`. Zero is invalid. Inventory is physical-only. Composite product provenance binds shop, product, physical kind, and base unit. Exactly one typed source FK is present per movement; source-specific movement type and sign must agree. Partial unique indexes prevent duplicate movement per source line, and deferred checks prove both source-to-movement and movement-to-source completeness.

Trusted typed transactions alone may insert movements, using transaction-local claim, execute, and inventory-write context plus the originating operation type. There is no generic ledger writer or adjustment RPC. All movement writers lock the session first and then all involved products in ascending UUID order before inserts. Ordinary writers take product `FOR SHARE`; opening takes `FOR UPDATE`. No balance locks are introduced.

## Sale integration and catalogue pricing mode

Add `pricing_mode = not_for_sale` for physical inventory-only products. Valid combinations remain constrained by the existing catalogue contract: physical products may be `fixed` or `not_for_sale`; digital services retain the existing unit and pricing combinations (`each` with `entered_at_sale` or `fixed`); digital `not_for_sale` is invalid. Fixed physical products require exactly one current price; `not_for_sale` products require zero price rows; entered-at-sale products retain the existing no-price-history rule. Pricing mode remains immutable.

`create_product` is forward-replaced without changing its required signature. Fixed products require price input; not-for-sale products accept no price input. Idempotency is preserved. `create_sale` checks not-for-sale after product resolution and before pricing-mode comparison, returning durable `rejected / product_not_sellable`, with no sale, lines, or movements. The operation remains v1 only. A database constraint makes a forged not-for-sale sale line impossible.

Each accepted physical sale line creates exactly one negative movement for its exact quantity in the same transaction, tied to sale line, operation, session, shop, product, unit, and actor. Digital service lines have none. Existing accepted physical sale lines receive deterministic, exact, source-proven movements in the foundation migration; the migration asserts completeness after backfill.

## Procurement, suppliers, costs, and receipts

Suppliers are small owner-managed records, changed only through narrow trusted online RPCs (`create_supplier`, `rename_supplier`, `set_supplier_active`). Purchases are client-ID, shop-scoped, immutable append-only facts with origin `owner_procurement` or `emergency_local`, supplier snapshot, purchase date, actor, operation, session, and server record time. No payment state, cash state, transport field, or mutable lifecycle status is stored. Purchase status is derived per line as purchased, received, outstanding, and over-received, and per purchase as in-transit, partially received, received, or over-received.

Owner procurement requires a supplier ID and server-derived supplier-name snapshot. Emergency procurement has no supplier ID and accepts a bounded `supplierName`: trim outer whitespace, require 1–120 characters, reject controls and any run of 13 or more consecutive digits, collapse internal whitespace, and preserve case. Raw operation payload remains retained and hashed as submitted. No other free-text business field is accepted.

`purchase_line_costs` is owner-only and stores only positive `line_cost_cents` as integer bigint. Unit cost is derived for display. Normal owner procurement requires one cost per line. Emergency cost is optional; NULL means unknown and never means zero. Sprint 7 stores no transport cost; Sprint 8 expense records link to stable purchase IDs.

Purchases do not affect stock. Every normal receipt references one purchase and each receipt line references one purchase line; its product is derived from the purchase line. Each receipt line creates exactly one positive movement. Unlimited partial receipts are append-only. Short receipts leave outstanding quantity unresolved without loss/write-off. Over-receipt is accepted in full and derived as `over_received`; no clipping or attention state is added. Replay is exactly-once; competing receipt IDs have one winner, while two distinct receipts may jointly over-receive. A receipt can await an explicit purchase-record dependency; absent dependency and purchase returns `purchase_not_found`.

Emergency stock atomically creates one emergency purchase, its lines and optional cost rows, one receipt, receipt lines, and positive movements. Owner and Worker may record it in an ACTIVE session; it has no payment effect.

## Conversion, write-off, and opening balance

`inventory.convert` records a client-ID header and 1–10 input plus 1–10 output lines, all distinct physical products and unit-valid quantities. A product cannot occur in both roles. Each input has one negative movement; each output has one positive movement. Declared loss is nonnegative input-line metadata no greater than input quantity; output loss is zero. Loss does not create another movement or write-off. No conservation equation is imposed across heterogeneous products or units.

`inventory.write_off` records immutable lines with reason `damaged`, `expired`, or `lost`; each creates one immediate negative movement. Owner and Worker are allowed, including when expected stock is insufficient. There is no pre-post approval or editable review state; future acknowledgement or disagreement must be append-only and use typed compensating movement.

`inventory.opening_balance` is Owner-only bootstrap of physical stock that existed before AVYL ledger operation. It creates opening/header/lines and positive movements only, with no purchase, receipt, supplier, or cost. It is allowed only where no movement of any type has ever existed for each target shop/product. If any line was initialized, the whole operation returns `opening_already_initialized`. Opening lines are unique by shop/product; deferred assertions require an opening movement to be earliest by `(recorded_at, id)`.

Opening concurrency protocol: lock session, lock every target product `FOR UPDATE` in ascending UUID order, then in a separate SQL statement query movement history, then insert. Ordinary movement writers lock products `FOR SHARE` in the same order. This post-lock history query uses a fresh READ COMMITTED statement snapshot. It handles sale/opening, receipt/opening, conversion/opening, write-off/opening, and opening/opening races without balance locks.

## Session, actor, and product state

`shop_session_id` remains required provenance. `purchase.receive`, `purchase.record_emergency`, `inventory.convert`, and `inventory.write_off` require ACTIVE; otherwise durable `needs_attention / session_not_active`. `purchase.record` and `inventory.opening_balance` require the envelope session to be the current non-closed same-shop session when one exists, otherwise the most recently opened/closed same-shop session; otherwise `needs_attention / session_not_current`. Opening rejects CLOSING as `session_not_active`, and may use OPEN, ACTIVE, or CLOSED when current/latest. `purchaseDate`, not the kernel session, is the procurement business date.

Only kernel/auth context supplies actor and role. Purchase record, opening, and supplier management are Owner-only; receiving, emergency purchase, conversion, and write-off allow Owner and Worker. Stock operations accept inactive physical products because physical events remain true. Sale policy remains inactive → `product_inactive`, not-for-sale → `product_not_sellable`. No inactive-product worker picker is added; operational deactivation of stocked items remains a launch risk until a later workflow exists.

## Reads, RLS, and transport boundary

Authenticated active shop members may read operational quantity structures and views required for inventory, with cross-shop isolation and no reads for revoked members or anon. Suppliers, purchase costs, and cost view are Owner-only. Workers never receive purchase economics through inventory views. Direct authenticated/anon writes are revoked; service role is explicitly SELECT-only. Immutable facts reject UPDATE, DELETE, and TRUNCATE; suppliers alone are mutable. Security-definer functions use empty `search_path` and qualified references.

`inventory_balance_view` is security-invoker and includes every physical product, including zero-history products, with exact expected quantity text, movement count, last movement time, initialization, negative, active, and sellability indicators. `inventory_movement_view` exposes identity, source/provenance, signed exact text quantity, type, time, and write-off reason, never money. `purchase_line_fulfilment_view` derives exact text quantities and contains no costs. `purchase_line_cost_view` is Owner-only. `conversion_line_view` keeps declared loss separate from write-offs. `inventory_item_view` includes active physical products regardless of sellability and contains no prices. `shop_catalogue_current` preserves its current columns while excluding `not_for_sale`.

There is no generic operation dispatcher or client movement-ID requirement. Six strict v1 operation payloads are registered exactly at 1..1. Result entity refs contain only durable accepted header entities. Offline compatibility is limited to stable client entity/operation IDs, exact quantity strings, and dependency references; Sprint 7 adds no outbox or sync loop. No Dexie schema change is permitted. Only minimum pricing-mode and signed-quantity compatibility changes belong in domain, sync contracts, generated types, and catalogue narrowing.

## Operation/entity and source/movement invariants

Deferred triggers re-query authoritative rows and prove both directions. Accepted purchase record owns exactly one owner purchase, at least one line, exactly one cost per line, and no receipt or movement. Accepted receipt owns one receipt and at least one line, each with one positive movement. Emergency purchase owns one emergency purchase and one paired receipt with movements. Conversion owns one header, inputs and outputs, movement per line. Write-off and opening similarly own one nonempty header and one movement per line. Any source line requiring a movement has exactly one matching movement with correct type, sign, quantity, product, shop, operation, session, and actor. Digital sale lines have zero; physical sale lines have one. Movements must point to a valid source and accepted matching operation.

## Risk register

| Risk                                     | Status at decision lock                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| S7-R1 Ledger sum cost as history grows   | Exact indexed aggregation; no cached authoritative balance; monitor before optimizing.              |
| S7-R2 Movement/source invariant drift    | Two-way deferred assertions plus real API and pgTAP coverage required.                              |
| S7-R3 Opening race snapshot correctness  | Separate post-lock history statement and deterministic lock order required; prove controlled races. |
| S7-R4 Sale backfill correctness          | Exact deterministic source backfill and post-backfill assertion required.                           |
| S7-R5 Receipt over-fulfilment            | Accepted by design; derived over-received quantity must remain exact.                               |
| S7-R6 Worker supplier/cost leakage       | Owner-only RLS and explicit grants; test API reads as both roles.                                   |
| S7-R7 Inactive stocked product selection | Worker cannot yet read inactive products; avoid operational deactivation until a future workflow.   |
| S7-R8 Unknown emergency cost             | NULL remains unknown; never coalesce to zero in views or calculations.                              |
| S7-R9 Session selection semantics        | Current/latest provenance must be tested with OPEN, ACTIVE, CLOSING, CLOSED, and stale sessions.    |
| S7-R10 Local fault fixture escape        | Hard local-host/port guard, allow-listed faults, and clean-reset production absence.                |
| S7-R11 Exact aggregate transport         | Wide numeric sum to text; no float or narrow aggregate cast.                                        |
| S7-R12 No valuation allocation           | Conversion value allocation, inventory valuation, COGS, FIFO, and weighted average are deferred.    |
| S7-R13 Operation payload retention       | Raw payload/hash retention policy remains a launch concern; no cleanup is introduced.               |

The implementation and validation evidence for these risks is covered by the Sprint 7 SQL, API, and package test suites. The remaining inactive-product selection, valuation, and payload-retention items are documented scope risks, not completed workflows.

## Launch sequence

1. Configure catalogue and suppliers.
2. Create the first shop session.
3. Keep the session OPEN.
4. Record opening stock.
5. Activate the session.
6. Begin trading.

Once any movement exists for a shop/product, opening-balance bootstrap is permanently unavailable for that product.

## Non-goals

No payment/cash ledger, supplier AP, transport expense, credit, count workflow, refunds, correction workflow, purchase cancellation/short-close, evidence, notifications, valuation, COGS, FIFO, weighted average, lot tracking, conversion recipes, outbox/sync, UI, Dexie inventory data, generic stock adjustment, or Sprint 8+ work is included.
