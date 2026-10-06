# Sprint 6 — Core Sales Decisions

**Status:** Approved implementation decisions for Sprint 6
**Baseline:** `226586fee904759d6cae5926af95a4e539b07eb5`
**Authority:** This record applies the approved Sprint 6 design. It does not supersede or amend the Product Specification or Technical Architecture.

## Purpose and boundary

Sprint 6 implements the core commercial sale record on the Sprint 5 trusted-operation kernel. It owns `sale.create` payload version 1, the `public.create_sale(p_envelope jsonb)` typed RPC, immutable sales and sale-line snapshots, exact calculations, read views, authorization/RLS and the operation-to-sale invariant. There is no generic operation dispatcher. Sprint 6 does not implement inventory effects, purchasing/receiving/counts, payments, cash/card/banking/credit, refunds/corrections/discounts/evidence/outbox/sync, cost/profit, Worker checkout UI, Owner dashboard, Flash or terminal integration. Dexie is unchanged.

This is a development foundation, not an operational checkout flow. Do not expose it as the live shop selling workflow before downstream operational effects are implemented: Sprint 7 inventory, Sprint 8 cash/card/payment allocation, and Sprint 9 credit.

## Wire contract and identity

Register production operation type `sale.create`, with `min_payload_version = 1` and `max_payload_version = 1`. The TypeScript operation registry declares the same range. Payload v1 is strict JSON with exactly `{ saleId: UUID, lines: [...] }`, 1–100 lines, no unknown keys, customer data, names, SA ID numbers or payment allocation. Each line is one of:

- Fixed: exactly `lineId`, `productId`, `pricingMode: "fixed"`, positive exact decimal-string `quantityThousandths`, `priceId`, and positive exact cents-string `expectedLineTotalCents`.
- Entered at sale: exactly `lineId`, `productId`, `pricingMode: "entered_at_sale"`, `quantityThousandths: "1000"`, and positive exact cents-string `unitPriceCents`.

The line array order is semantic and is persisted as `line_number = array position + 1`. Never sort or normalize it. Reordering under the same operation identity changes the semantic hash and returns Sprint 5 `operation_id_conflict`. Duplicate products are allowed as distinct lines and are never aggregated automatically.

`saleId` and `lineId` are client-generated UUIDs independent of `operationId`. Authoritative sale identity is `(shop_id, sale_id)`; different shops may reuse a UUID. A same-shop sale ID owned by another operation produces durable `rejected / sale_id_conflict`, without disclosing foreign-shop existence. Line IDs are shop-scoped, unique across lines, and address individual future line records; collision produces durable `rejected / line_id_conflict`. `line_number` is unique within a sale.

## Immutable records and provenance

The minimal sale header contains `id`, `shop_id`, `operation_id`, `shop_session_id`, server-derived `actor_user_id`, `total_cents`, and `recorded_at`. It has no status, subtotal, discount, payment status or duplicate client-created timestamp. Sale lines contain `id`, `shop_id`, `sale_id`, `line_number`, `product_id`, historical `product_name`, `product_kind`, `unit_code`, `pricing_mode`, exact `quantity numeric(14,3)`, `unit_price_cents bigint`, `line_total_cents bigint`, and nullable `product_price_id`. No cost, inventory or payment fields are added.

All authoritative sale and line data is immutable. A sale exists only after acceptance; later refunds/corrections must be linked append-only records, never status mutation. Additive composite product uniqueness/FKs prove that `(product_id, shop_id, product_kind, unit_code, pricing_mode)` matches the authoritative product row; product name is intentionally a historical text snapshot. Fixed price provenance is proven through a composite FK binding price ID, product, shop and amount to `product_prices`; caller-supplied fixed price is never authoritative. Entered-at-sale lines require a null price ID.

## Pricing, quantities and exact arithmetic

The Sprint 4 exact quantity wire/domain/database definitions remain authoritative: decimal integer thousandths on the wire, bigint thousandths in TypeScript, and `numeric(14,3)` in PostgreSQL. Quantities must be positive; whole-unit products reject fractional quantities and litre products permit up to three decimal places. Entered-at-sale quantity is exactly `1000` thousandths, its unit price is positive, and its line total equals that unit price. There is no arbitrary commercial maximum beyond exact technical representation/range limits.

For fixed lines, the server loads the immutable price row and derives unit price. It calculates each line using positive integer arithmetic equivalent to `(quantityThousandths * unitPriceCents + 500) / 1000`, with exact integer division (half-up). A positive input rounding to zero is `rejected / line_amount_invalid`. Check wide intermediate ranges before bigint casts; an unrepresentable line or sale total is `rejected / amount_out_of_range`. Sum line totals in an exact wide representation, check bigint range, and store `sales.total_cents`. TypeScript domain helpers are the authoritative TS mathematical definition; SQL independently enforces parity. Shared golden vectors pin at least `1000×2000→2000`, `1500×2000→3000`, `333×2500→833`, `334×2500→835`, `500×1→1`, zero-rounded `1×499` and `1×1` rejection, and near-overflow rejection.

The stored sale total must equal the exact sum of stored line totals at commit. Deferred checks also enforce 1–100 lines and contiguous line numbers `1..n`, re-querying authoritative rows at deferred execution. pgTAP forces those deferred guards for wrong totals, zero lines, a line number starting at two, a gap, and a valid contiguous control. Direct row inserts exercise product and price provenance FKs, exact line amount, pricing reference coupling, and mutation guards by their owning database protections.

## Catalogue state and session policy

Fixed payload against an entered-at-sale product, or entered-at-sale payload against a fixed product, is `rejected / line_pricing_mode_mismatch`. Missing and foreign-shop products are indistinguishable: `rejected / product_not_found`. Missing, foreign-shop or wrong-product price IDs are indistinguishable: `rejected / price_reference_invalid`; do not leak foreign details. A fixed expected-total mismatch is `needs_attention / line_total_mismatch` and creates no sale.

A current fixed price is evaluated normally. A superseded price always produces `needs_attention / price_superseded`; `clientCreatedAt` is evidence only and never authorizes historical price use. An existing inactive product produces `needs_attention / product_inactive`, because no activation history exists to disprove a legitimate offline event. No stock availability is queried or used to reject a sale.

The typed RPC locks the resolved same-shop session `FOR SHARE`. New sale execution requires state `active`; any resolved non-active session gives durable `needs_attention / session_not_active`. Unknown/foreign unresolved sessions retain Sprint 5 `awaiting_dependencies / session_unresolved` behavior. Terminal operation replays do not revalidate session state.

## Operation and transaction invariants

`sales` uses a composite FK to `operations` over the stable operation/shop/session/actor relationship, with any required unique key added forward-only. Deferred authoritative re-query constraints enforce both directions: every accepted `sale.create` operation has exactly one sale, and a sale may commit only when its originating operation exists, is accepted `sale.create`, and has matching shop, session and actor. An operation cannot own multiple sales. This closes Sprint 5 risk R4 without rewriting earlier migrations.

All sale rows must be inserted in the same transaction as the matching operation claim and accepted finish. Validate the entire payload and all lines before business inserts. Deterministic validation results are durable; unexpected DB failures roll back claim and effects, allowing same-ID retry. Catch unique violations only in a subtransaction and map only named sale-ID and line-ID constraints to their stable business codes; unknown unique failures raise and roll back.

## Registry amendment

Amend the Sprint 5 append-only operation registry guard forward-only. Permit only an increase to `max_payload_version` while operation code and `min_payload_version` remain identical and maximum never decreases. Code/minimum changes and DELETE remain forbidden. Add strong pgTAP coverage. This is generic registry hardening for future version compatibility, not implementation of a later sprint.

## Authorization, immutability and reads

Use the Sprint 5 kernel's authenticated `auth.uid()`, live active membership, role snapshot, execute token and trust context; permit only Owner and Worker, with no caller-supplied role authority. Sales and lines reject UPDATE, DELETE and TRUNCATE. Direct authenticated/anon writes are forbidden; service role remains SELECT-only where consistent with the authoritative-record model. Trusted insert is limited to the correct `sale.create` execute context. RLS permits Owners to read all shop sales/lines and Workers to read only their own sales and associated lines while active members; revoked members and anon cannot read. Read views use `security_invoker`, show stored historical snapshots, return quantity thousandths as text (never JSON float), and return cents as exact text where required by the transport architecture.

Accepted result code is `sale_recorded`, with metadata `entity_refs: [{type:"sale", id:saleId}]`. Never reference an input line as a persisted `sale_line` on rejected or needs-attention outcomes. Stable machine codes suffice. Needs Attention is terminal; future resolution uses linked operations.

## Locking and concurrency

Lock product rows in deterministic product-ID order and review the global ordering against session closing, activation and price changes. Preserve the existing global lock order and avoid arbitrary per-line locks. Prove real API concurrency: ten identical same-operation requests yield exactly one non-replayed result and nine replays, one accepted operation, one sale, exact line count, one payload and the same sale entity reference. Concurrent distinct operations sharing a sale ID yield one sale/accepted operation and durable conflicts for the rest, with no partial lines. Changed payload under one operation ID yields Sprint 5 operation conflict and leaves original facts unchanged.

Race `create_sale` against `set_product_price`; valid outcomes are acceptance against the current old price before supersession or `price_superseded` attention, with no forged amount, torn provenance or duplicate. Race against `begin_shop_closing`; valid outcomes are sale locking ACTIVE first and recording before close, or closing winning and sale attention. An accepted sale's server record ordering must agree with session transition history. Use real PostgREST requests, not mocked concurrency.

## Validation precedence and result codes

Use stable deterministic machine codes and deterministic precedence. Validation follows the implemented validation sequence; no partial sale is created. Evaluate line-specific deterministic checks in semantic line order. Rejections include `invalid_payload`, `product_not_found`, `price_reference_invalid`, `line_pricing_mode_mismatch`, `quantity_invalid_for_unit`, `line_amount_invalid`, `amount_out_of_range`, `sale_id_conflict`, and `line_id_conflict`. Needs Attention includes `product_inactive`, `price_superseded`, `line_total_mismatch`, and `session_not_active`. Awaiting outcomes inherit Sprint 5 unresolved behavior; auth/type/version envelope errors remain raised/non-durable. No untrusted human text becomes machine state.

## Migration, tests and generated types

Add forward-only migrations `20261009010000_sales_foundation.sql`, `20261009011000_sales_functions.sql`, and `20261009012000_sales_rls_policies.sql`. Add `supabase/tests/40_sales.test.sql` and real local API coverage at `scripts/sales-api.test.mjs`, rerunnable without reset due to its own prior data. Synthetic shops/users/memberships use real Auth and PostgREST, with a local URL guard and trusted test inspection. Any fault-injection fixture is local-only and absent from production migrations. Add the sales API gate after operation API in CI. Regenerate database types only after a clean production-migration-only reset; never hand-edit generated types.

Do not modify Dexie or add sale draft persistence, outbox, enqueue, sync or retry. Do not add Worker checkout UI, Owner dashboard or receipt UI. The existing catalogue cache already provides fixed price IDs/prices for a future Worker flow.

## Review risks carried forward

| Risk                                              | Sprint 6 handling                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| S6-R1 — Sales before payment allocation           | Development foundation only; no production checkout exposure.                                                            |
| S6-R2 — Registry version widening                 | Narrow monotonic maximum-only amendment and strong pgTAP.                                                                |
| S6-R3 — Superseded prices                         | Always Needs Attention until stronger sync evidence exists.                                                              |
| S6-R4 — No activation history                     | Inactive products become Needs Attention.                                                                                |
| S6-R5 — Deferred Sprint 5 operation invariant     | Regression-test operation kernel.                                                                                        |
| S6-R6 — Rounding becomes historical money         | One test-only JSON vector file drives domain and real RPC vectors.                                                       |
| S6-R7 — SQL/TS arithmetic parity                  | Domain and RPC parity is pinned to that shared vector file.                                                              |
| S6-R8 — PostgREST numeric float                   | Read view returns thousandths as text.                                                                                   |
| S6-R9 — Needs Attention terminality               | Future resolution uses linked operations.                                                                                |
| S6-R10 — Unique constraint mapping                | Map only known constraint names; raise unknown failures.                                                                 |
| S6-R11 — Lock ordering                            | Review session/product/price transition interactions and races.                                                          |
| S6-R12 — Fault injection                          | Local-only line/finish/deferred faults prove rollback; clean production-reset absence is checked before type validation. |
| S6-R13 — Duplicate sale data in operation payload | Retention remains a launch concern.                                                                                      |
| S6-R14 — Worker read scope                        | Own sales only; later widening is policy-only.                                                                           |
