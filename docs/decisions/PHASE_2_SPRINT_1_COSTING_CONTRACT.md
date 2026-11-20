# Phase 2 / Sprint 1 — Costing Contract and Inert Foundation

**Status:** Batch 1 implementation proposal; no shop is activated. Financial assumptions explicitly confirmed by the Phase 2 assignment are separated from algorithmic policies that still need independent validation.

## A. Purpose and scope

Establish an exact, testable cost-position model and private append-only schema for future prospective inventory valuation. This batch does not post costs from stock writers, add cost fields to sales, backfill historical cost, expose cost UI, or change existing financial behavior.

The assignment supplies the original E1–E8 values. The fixture records them explicitly; E1–E3 are executable arithmetic cases, while E4–E8 retain conditional or future-policy status where the examples cross unresolved contract boundaries. L1–L3 remain separate local examples.

## B. Approved financial contracts

- The shop is not VAT registered. Acquisition uses gross amounts paid, including non-recoverable acquisition taxes. No VAT registration, returns, recovery, or tax ledger is introduced.
- Ordinary interchangeable physical merchandise uses perpetual weighted-average cost (WAC), prospectively per shop and product. This resolves the method choice for design only; it does not authorize operation or reporting.
- Unknown cost is a separate state from known zero cost. Missing historical acquisition cost remains unknown; no retrospective cost is inferred.
- Historical sale-cost snapshots, when separately authorised and written, are immutable. Later catalogue, receipt, or cost adjustments cannot rewrite them.
- A complete shop gross-profit result requires complete cost coverage of all applicable physical and digital sales. A cost-covered subtotal must not be labelled total gross profit.
- Digital-sale cost policy, discount support, business valuation, tax accounting, and financial UI are out of scope.

### Reconciliation with Sprint 13.5

Sprint 13.5 M-29–M-33 and ED-03/04/14 explicitly deferred valuation/profit, noting that the old WAC sentence was insufficient and that snapshots, openings, conversions, adjustments, refunds, digital costs, and history required design. The current Phase 2 mandate resolves the method to WAC and commissions this inert design/schema only. M-29–M-33 remain unavailable in Sprint 13.5; this batch does not edit that catalogue, add metrics, authorize sale-writer amendments, or enable costing. The catalogue's complete-coverage and no-imputation requirements remain in force.

## C. Money and quantity representations

- Acquisition totals use integer South African cents at the current purchase-line boundary. The persisted model represents exact minor-unit values as a reduced rational `(numerator, denominator)` so WAC division and partial allocations do not lose fractions of a cent.
- Quantities are reduced rational values, not JavaScript numbers. A decimal input such as `1.25` is parsed exactly as `5/4`. Product/unit-specific decimal validation remains a required boundary check; quantity is never rounded to a generic integer unit.
- Rational components serialize to JSON as decimal integer strings. The domain uses `BigInt` internally and rejects numeric/floating-point inputs. PostgreSQL uses unconstrained exact `numeric` integer columns for numerator/denominator; its implementation digit limit is finite, so a future writer must reject an out-of-range rational before insert rather than round it.

### Sprint 0 vector reconciliation

The supplied E1–E8 values are compared below. Exact WAC and write-off calculations are executable; cases requiring return, conversion, negative-stock, discount, or digital-cost authority remain non-executable policy examples.

| Source case                         | Comparison available                                     | Local reference / disposition                                                                                                                                    |
| ----------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1 basic WAC                        | Exact match; all acquisition values known                | 10 @ R8 + 20 for R190 gives 30/R270, average R9; sale 12 gives COGS R108, revenue R144, GP R36 and 18/R162. Receipt 10/R104 gives 28/R266, average R9.50.        |
| E2 unknown opening                  | Exact example; proportional issue remains a candidate    | Unknown 10 + 30 @ R9; issue 8 allocates candidate 6/R54 known and 2 unknown. Ending known 24/R216, unknown 8; period-wide GP unavailable.                        |
| E3 damaged stock                    | Exact arithmetic; loss classification specified          | Write off 2 at R9.50 = R19 inventory loss, not COGS. Fixture checks full depletion and value.                                                                    |
| E4 refund/original-cost restoration | Values match; sellable physical return is a condition    | Original sale cost R9 is restored, not current R9.50 WAC; refund alone does not prove sellable return.                                                           |
| E5 repacking/conversion             | Values match; output/loss allocation unresolved          | 20 L @ R18 = R360 into 38 half-litre bottles; alternatives are R360 outputs or R342 outputs + R18 loss. Neither is approved for posting.                         |
| E6 discounted sale hypothetical     | Hypothetical values match; discount unsupported          | Catalogue R12, sale R10, cost R9.50 implies hypothetical GP R0.50; no discount behavior is implemented.                                                          |
| E7 negative inventory               | Candidate values match; negative-stock policy unresolved | 2 @ R9.50 then sell 5 gives candidate estimated shortfall 3/R28.50; receipt 10 @ R10 yields candidate R1.50 variance. No estimated cost is operationally posted. |
| E8 digital service costing          | Hypothetical values match; digital policy deferred       | R50 airtime at 5% commission implies hypothetical R47.50 cost and R2.50 GP; not implemented.                                                                     |

The initial fixture reused E1–E3 identifiers for invented local numeric values. Those examples remain L1–L3; E1–E8 now use the supplied amounts. Fixture tests check settled arithmetic and preserve candidate/future-policy labels.

## D. WAC formula

For one product/unit position, let `Qk` be costed quantity, `Vk` exact known inventory value in minor units, and `Qu` uncosted quantity. `Qtotal = Qk + Qu`. When `Qk > 0`, `AverageCost = Vk / Qk`. For known receipt quantity `q` and gross acquisition amount `c`, `Qk' = Qk + q`, `Vk' = Vk + c`, and `Qu' = Qu`. An unknown-cost receipt changes only `Qu`. Thus later replenishment never silently assigns its cost to earlier unknown units.

The WAC quotient is exact; it is not rounded at each receipt. A known zero-value receipt has positive `Qk`, zero `Vk`, and known coverage. An unknown receipt has positive `Qu` and null cost value.

## E. Known and unknown cost handling

Coverage is explicit: `NO_STOCK` for zero total quantity; `UNKNOWN` when only `Qu` exists; `PARTIAL` when both `Qk` and `Qu` exist; `COMPLETE` when positive stock has only `Qk`. `AverageCost` is null when `Qk` is zero. `Vk=0` with positive `Qk` is known zero cost, never missing cost.

The domain returns the costed value of a reduction as null if the reduced quantity is wholly uncosted; a known numeric zero remains a rational zero. Partial reductions expose costed and uncosted quantities plus `PARTIAL` coverage. A partial estimate may not be represented as verified actual cost or complete gross profit.

## F. Costed and uncosted stock quantities

The position maintains `Qk >= 0`, `Qu >= 0`, `Vk >= 0`, and `Qk=0 ⇒ Vk=0`. Total quantity is their exact sum. Historical missing-cost stock is represented by `Qu`; a later known receipt increases only `Qk` and `Vk`.

## G. Inventory movement conservation

For every candidate movement, `quantity_delta = costed_quantity_delta + uncosted_quantity_delta`, with exact rational equality. Known value deltas plus ending known value must equal beginning known value plus known receipts and adjustments. Unknown cost carries null value, not zero. The domain's reduction returns positive consumption magnitudes; a future append-only inventory ledger row stores signed deltas (`-` for depletion).

The future invariant is one authoritative cost movement per applicable post-activation inventory movement. Batch 1 creates no movement rows and no writer dependency; the invariant remains dormant until a separately authorised activation and writer regime exists.

## H. Historical sale-cost immutability

The future `sale_snapshot` record ties to its original shop-scoped sale line and calculation version. It is immutable and does not update the sale line or inventory movement. Historical sale lines remain unknown unless a separately approved, evidenced process can establish a truthful basis; this batch performs no such backfill.

## I. Cost snapshot and rounding rules

The domain snapshot copies exact quantity, known-value, unknown-quantity, contract version, and coverage into a frozen JSON-safe value. Subsequent positions cannot mutate it. The exact rational model remains the reference calculation. For the bounded candidate, HALF_EVEN is the specified rounding rule at its declared micro-minor posting boundary and at the aggregate reporting boundary. Each signed rounding difference is retained as diagnostic metadata only. Residuals are never accumulated into COGS, inventory value, or profit. This candidate remains inert; no per-sale posting depends on it in Batch 1.

### Exact arithmetic growth and production policy — activation blocker

All fractions are normalized, but normalization does not bound denominator growth. A deterministic domain simulation starts with 1.000 unit valued at one minor unit, then repeats a known receipt of 0.001 unit costing one minor unit followed by a 0.001 unit reduction. Each cycle preserves quantity and value exactly while multiplying the remaining value denominator by 1001. After 1,000 actual domain cycles, the denominator is 3,001 decimal digits. The exact recurrence projects 30,005 digits after 10,000 cycles; at 43,684 cycles it is 131,071 digits, and at 43,685 cycles it is 131,074 digits.

PostgreSQL 17 `numeric` supports at most 131,072 digits before the decimal point and 16,383 after it ([PostgreSQL 17 numeric types](https://www.postgresql.org/docs/17/datatype-numeric.html)). The current inert rational columns therefore cannot represent an indefinitely long exact history; eventual insert or intermediate arithmetic can fail. This failure is explicit rather than rounded, but its timing makes the current representation unsuitable as an activated production contract.

The approved bounded candidate limits and HALF_EVEN rule below constrain that candidate's representation and arithmetic. The domain keeps exact `BigInt` rationals as the reference calculation. Before any activation, finance and engineering must approve the operational movement semantics, SQL/domain integration, and any separate rules needed for receipts, conversions, corrections, returns, and mixed or negative stock:

1. Use the bounded integer micro-minor candidate for operational postings, with explicit residual metadata and no residual accumulation; or
2. Retain a bounded exact-rational operational encoding, with an explicit maximum rational size, tested fail-closed limit, and a migration path that preserves every snapshot.

The current `numeric` schema and HALF_EVEN helper remain a design scaffold only. The bounded candidate's target limits and tie rule are approved for design and validation, but its adoption for live postings and the exact residual metadata storage contract still require financial and engineering sign-off. An activation preflight must reject this calculation contract until the selected storage and every applicable movement boundary are implemented and validated.

### Bounded monetary posting comparison and recommendation

**Bounded exact rational option.** Keep each monetary value as a reduced numerator/denominator. This preserves the exact unrounded WAC result, but does not bound denominator growth: a valid receipt/reduction stream exceeds PostgreSQL `numeric` capacity after 43,685 cycles in the documented example. A rational-size cap would eventually reject otherwise valid inventory movements. It is safe only if such rejection is an approved operational limit with a recovery path that never changes historical snapshots.

**Bounded rounded posting candidate — approved limits and arithmetic for the inert design.** One currency minor unit is one South African cent; one micro-minor unit is 1/1,000,000 of a cent (R0.00000001). Quantities use integer milli-units (0.001 product units), matching the existing `numeric(14,3)` movement scale. Each per-product inventory value is bounded to 17 decimal digits of non-negative integer micro-minor units (maximum `99,999,999,999,999,999`, just under R1 billion); quantity is bounded to 12 decimal digits of non-negative integer milli-units (maximum `999,999,999,999`, just under 1 billion product units). A reporting aggregate is bounded to 22 decimal digits of integer micro-minor units (maximum `9,999,999,999,999,999,999,999`), sufficient for 100,000 maximum-sized product positions. Inputs beyond these exact inclusive maxima fail closed.

For a complete known-cost pool with value `V` micro-minor, available quantity `Q` milli-units, and issue `q` milli-units, compute `N=V*q`, divide by `Q`, and round `N/Q` to an integer using deterministic HALF_EVEN. Post that integer and subtract the same amount from inventory value. When `q=Q`, consume the exact remaining integer value. Thus `ending value + issued value = starting value` in the bounded book unit for every movement, and complete depletion leaves zero. Persist each movement's exact signed residual `(N - posted*Q) / Q` micro-minor units as diagnostic metadata. Its magnitude is at most half a micro-minor unit. Do not accumulate or recognize these residuals in COGS, inventory value, or profit, and do not combine them into a running rational denominator. At the reporting boundary, sum booked integer micro-minor values, HALF_EVEN round the aggregate to cents, and retain the signed reporting difference (at most 500,000 micro-minor units) as separate metadata; never present rounded cents as exact.

The 17-digit value and 12-digit quantity ceilings allow less than R1 billion and less than 1 billion units per product position, respectively, leaving substantial headroom for ordinary retail use while rejecting pathological values. Their multiplication requires at most 29 decimal digits. A 100,000-position report at the per-position value cap fits within 22 digits. The 100,000-receipt/100,000-issue simulation reached a maximum inventory value of 999,999,500 micro-minor units, a maximum residual denominator of 1,001, and an exact sum of absolute per-movement residuals of `46,405,393/1,001` micro-minor units, below the `50,000` micro-minor upper bound. `opening value + receipts - issues = ending inventory value` held exactly in posted units, including complete depletion. The exact rational model remains the reference calculation; the bounded candidate is not wired to stock writers.

These bounds apply only to the bounded posting candidate. The inert `inventory_cost_entries` schema stores exact rational numerator/denominator values in minor units and also supports unknown-cost states, cost-only adjustments, and future versioned snapshots. Applying the candidate's micro-minor limits globally to those columns would restrict legitimate exact-rational, historical, or future-policy records. Therefore this migration does not add general SQL magnitude checks. Before a bounded posting contract is activated, its version-specific storage or SQL entry point must enforce the same 17/12/22-digit bounds and prove SQL/domain agreement. Mixed known/unknown allocation, negative stock, returns, conversions, and corrections remain separate policy decisions.

Conditions that fail closed include negative/zero issue quantities, issues larger than on-hand known-cost quantity, input quantities finer than 0.001 units, values or quantities over the selected cap, multiplication/aggregation outside declared bounds, and unsupported negative report inputs. Mixed known/unknown allocation, negative stock, returns, conversions, corrections, and the operational use of the candidate remain separate policy decisions. SQL/domain golden arithmetic is paired on a `2,000,000 / 1,001` micro-minor-per-milli-unit case: rounded issue cost `1,998`, exact movement residual `2/1,001`, and ending value `1,998,002`.

## J. Activation and cutover rules

Activation is per shop and prospective from one recorded cutover instant. It must never infer historical cost, and any opening stock declaration must distinguish known from unknown quantities. This migration inserts no activation rows, exposes no activation function or UI, and grants no insert/update/delete rights to application roles. Activation needs an independently authorised migration/maintenance procedure, preflight, owner acknowledgement, writer amendment, and separate release gate.

## K. Negative-stock policy — unresolved and activation-blocking

Current stock operations can create negative physical quantity. This model deliberately rejects a reduction larger than available non-negative stock. No shortfall value is estimated, even if a last-known average exists; later receipts do not retroactively resolve a historical sale snapshot. The investigation's estimated-shortfall/later-variance proposal is not proven or approved. Until an explicit deficit queue, multiple-deficit matching, receipt allocation, concurrency, and immutable-snapshot policy is approved, any shop that can post an uncovered negative sale cannot safely activate this costing contract.

## L. Returns, refunds, and corrections — unresolved

A refund/payment does not prove goods returned to sellable inventory. A future restoration may use the original immutable sale snapshot only after canonical return disposition establishes quantity and condition; otherwise it is a new known/unknown movement or loss. Sale corrections append compensating events and never rewrite the original cost snapshot. Existing refund and correction stock-effect semantics remain authoritative; this batch does not equate a refund with stock restoration.

## M. Repacking and conversions — unresolved allocation; Batch 1B

Conversion must conserve value: value removed from inputs equals value assigned to outputs plus separately recognised loss/adjustment. Selling-price proportions are not accepted as a cost allocator.

Worked boundary example: input A, 3 each at R20.00 has R60.00 input value; 2 output packs plus declared normal yield loss require an approved allocation totalling exactly R60.00. One valid future contract could assign R54.00 to outputs and R6.00 to normal yield loss, but those proportions are illustrative only. For damaged stock, input value should be separately classified as loss rather than hidden in output price. A unit transfer between equivalent measures must conserve total value while converting exact quantity (for example, 1 litre to 1,000 millilitres); existing units do not yet define cross-product conversion factors. No posting is implemented here.

## N. Write-offs and inventory losses

Damaged, expired, or lost stock reduces the exact position. A fully costed quantity can carry its WAC value to a later loss account; mixed/unknown quantity remains explicitly partial/unknown. Normal conversion yield loss, damaged waste, quantity-count corrections, and transfers are distinct event types and cannot be combined or double-counted. Loss-account presentation and mixed coverage remain future reporting policy.

## O. Concurrency requirements and inspected locks

Sprint 1C activation's actual lock order is: the claimed operation's active shop-session row `FOR UPDATE`; all shop product rows `FOR UPDATE` in ascending product UUID; then the per-shop costing advisory transaction lock; then the selected unused release-authorization row `FOR UPDATE`. The session lock prevents a concurrent close/transition, product locks serialize stock writers, and the advisory lock serializes activation with cost-gated writers. Activation reads preflight after acquiring the stock locks. It does not acquire purchase-line or reconciliation rows. The Sprint 1C real-writer checks covered activation against sale, receipt, declaration revision, and another activation without observing a deadlock. This records the implementation and focused evidence; it is not a proof that every unrelated command is cycle-free.

The lock descriptions that follow are the historical Sprint 1 starting-point audit. Sprint 1B strengthened the sale, write-off and correction stock writers to exclusive sorted product locks. They must not be used as the current operational lock model; the Sprint 1C order above plus current writer definitions are authoritative.

The inventory ledger sequence is a global PostgreSQL sequence assigned by a `BEFORE INSERT` trigger. It is unique but non-transactional, can contain gaps, and is not itself a product-position lock or commit-order guarantee. Existing database behavior is READ COMMITTED; after a lock wait, a subsequent statement obtains a fresh snapshot, as the opening-balance writer's comment explains.

- `sale.create` (historical pre-1B): shop session `FOR SHARE`; each product `FOR SHARE`, sorted by product UUID.
- `purchase.receive`: purchase-line rows `FOR UPDATE` in sorted order, then product rows `FOR UPDATE` sorted. Receipt and sale product locks conflict; after waiting the cost read must be a separate statement.
- `purchase.record_emergency`: emergency-v2 locks products `FOR UPDATE`; shop session `FOR UPDATE` only for till-cash payment, otherwise `FOR SHARE`.
- `inventory.opening_balance`: product rows `FOR UPDATE` sorted; opening-existence check is a later statement after the lock.
- `inventory.convert`: all input/output product rows `FOR UPDATE` sorted (the 11.4 lock proof records the strengthened mode).
- `inventory.write_off` (historical pre-1B): product rows `FOR SHARE`.
- `stock.reconciliation_decide`: session `FOR UPDATE`, then product rows `FOR UPDATE` sorted.
- `sale.correct`: deterministic current-session lock (`FOR UPDATE` on active session; `FOR SHARE` for the relevant closed-session path), then sorted product `FOR UPDATE`; count lines and price provenance are subsequently locked.
- Refund completion/finalization: session, refund authorization/attempt, sale and credit obligation rows are locked; when stock adjustment is needed, product rows are locked `FOR UPDATE` sorted. Refund authorization/payment attempts themselves do not create stock.

Sprint 1B supplied the common exclusive per-product serialization point for cost-affecting movement writers. Sprint 1C activation adds its session/product/advisory/release-authorization sequence above. Do not add only an entry-table lock: absent-row locking is insufficient. Multi-product commands must acquire product locks sorted by `(shop_id, product_id)` before cost reads.

Within the product set, the shared helper's sorted UUID order reduces product-to-product deadlock cycles. Other resources are acquired in command-specific order (for example purchase lines, sessions, refund rows, then products), so this source audit does not establish global deadlock freedom. A later common exclusive-cost-lock protocol must document its position relative to those existing locks and test concurrent receipt/sale, sale/sale, correction/receipt, and refund/receipt cases. Under READ COMMITTED, a cost read in a later SQL statement after waiting for a row lock sees a fresh statement snapshot; a value read before the serialization point or in the lock-acquiring statement can be stale. Batch 1 changes no lock behavior and executes no database concurrency tests.

## P. Worker privacy

Both tables live in `private`, have forced RLS, and grant only `SELECT` to `authenticated`. Owner read policies require an active Owner membership for that row's shop. No write grants exist for `anon`, `authenticated`, `service_role`, or `PUBLIC`; no service-role policy or SECURITY DEFINER reader is added. The schema is not PostgREST exposed. No existing Worker RPC/sync payload is modified or references these relations. Future Owner RPCs need a separately reviewed SECURITY DEFINER boundary, explicit `search_path=''`, shop authorization, and a fixed output contract.

### Sprint 1C Worker emergency-purchase cost policy

Worker-created emergency purchases record acquisition cost as `UNKNOWN`. Supported Owner purchase flows may record a known acquisition cost when the Owner has verified it. Unknown-cost quantities reduce inventory cost coverage; Sprint 1C has no mechanism to resolve those historical unknown values retroactively. Worker workflows and general Worker readers must not expose acquisition cost, weighted-average cost, inventory value, or profit information. The device count in a checkpoint is an Owner attestation; it is not verified against registered devices and does not prove that every offline device has synchronized.

## Q. Data completeness

The exact contract version, source kind/id/line, shop, product kind/unit, actor, operation, session, movement id and movement ledger sequence are recorded. Composite foreign keys scope the row to product, operation, movement, sale line, session and shop. An insert-only SECURITY DEFINER provenance trigger with an empty search path compares product, unit, quantity, operation, session, actor, and shop to the immutable movement or the sale line plus its sale header. Cost-only adjustment rows bind their source id to their operation. A unique partial index allows at most one movement cost entry per inventory movement; it does not require one while costing is inactive. Exact numerator/denominator pairs and local checks preserve quantity decomposition and known/unknown states. Snapshots reference original sale lines without mutating them.

The database state set is `KNOWN`, `UNKNOWN`, and `PARTIAL`. `ESTIMATED` was removed: Batch 1 has no approved estimate semantics, and estimated negative-stock cost is explicitly unresolved. A future estimate needs a separately approved data-quality and measurement contract before its own state is introduced.

## R. Unresolved future-sprint decisions

1. Proportional mixed-cost consumption and its physical assumptions.
2. Negative stock and estimated shortfall treatment.
3. Whether and how the bounded HALF_EVEN candidate applies to sale snapshots and other movement types, including the persistence contract for diagnostic residual metadata.
4. Refund return disposition, correction restoration, and historical snapshot eligibility.
5. Conversion output and normal-yield/damage loss allocation and unit conversion factors.
6. Freight/transport and other landed acquisition costs versus operating expenses.
7. Digital-service costs, discounts, revenue basis, and reporting contract.
8. Safe per-product exclusive locks and lock order across every writer.
9. Recovery/repair behavior for missing or duplicated future cost movements.
10. Independently review the reconciled E1–E8 numerical fixture, including its candidate-only and future-policy boundaries.

## S. Proposed algorithmic policies awaiting validation

### Mixed-cost depletion candidate

For available `Q=Qk+Qu` and reduction `q<=Q`, allocate `qk=q*Qk/Q`, `qu=q*Qu/Q`, and `v= q*Vk/Q`. New position is `(Qk-qk, Vk-v, Qu-qu)`. This exactly conserves total quantity and known value. It preserves the known/unknown ratio; later known receipts alter that ratio only by adding to `Qk` and `Vk`. It does not convert remaining unknown stock to known, including on complete depletion of the known sub-pool. With physically indistinguishable interchangeable goods, this is an average-pool attribution, not proof of the acquisition cost of a particular physical item. Any partial sale/write-off stays visibly `PARTIAL`; the model never calls it complete actual cost. This is suitable as an exact candidate calculation but needs finance review before posting or describing it as actual per-sale acquisition cost.

### Rounding candidate

Retain the exact rational model as the reference calculation. For a separately versioned bounded posting, use deterministic HALF_EVEN at its defined micro-minor posting boundary and at the reporting aggregate boundary. Keep each exact signed difference as diagnostic metadata; never accumulate it into COGS, inventory value, or profit. The target bounds and tie rule are approved for this inert candidate, while activation and complete per-movement integration require separate review.

## T. Explicit non-goals

No VAT accounting, cost UI, procurement UI, stock valuation/profit views, sale-cost writer changes, discount implementation, digital-sale cost policy, conversion posting, negative-stock posting, activation RPC/button/trigger, automatic activation, seeded activation, historical backfill, migration against any live database, worker payload change, or changes to existing stock/sale behavior.

## U. Implementation closeout and release condition

Batch 1 implementation is complete as an inert development foundation. Prior recorded isolated-disposable pgTAP runs passed the costing foundation test 470 (59/59 assertions) and lock-audit test 471 (10/10 assertions); conservation test 457 also passed (16/16 assertions) on a restored disposable target. These results do not establish the clean-baseline CK19 regression gate. Tests 420, 445, and 455 remain unverified against an identity-verified clean 156-migration template followed by migration 157. Do not begin operational integration or activate costing until that clean-baseline regression gate passes and receives independent review. This closeout does not claim the full regression suite passed or authorize deployment.

## V. Amendment 2026-11-20: the Owner device attestation is no longer part of activation

Decision (CEO): costing activation no longer requires an Owner device attestation. This supersedes every earlier statement in this document that an activation needs a recent checkpoint (including the fresh-checkpoint window and the `OWNER_ATTESTATION_REQUIRED` completeness marker).

Why: the attestation was an Owner-supplied statement. The server never compared the device count with a device registry or any local operation queue, and neither the count nor the explanation feeds any costing calculation, so it did not establish that offline work had been synchronised. The Owner's deliberate press of Activate costing is the explicit decision.

What changed (migration `20261120120000_luna_costing_remove_device_attestation_requirement`): `private.cost_activate_shop` no longer reads attestations, and `inventory_costing_status_v1` no longer reports `checkpointReady` or `offlineCompleteness` or lets a missing attestation block readiness.

What did not change, and remains enforced on the server: Owner-only operation, a payload bound to the claimed operation, an open or active session, no other active or closing session, no unreconciled stock count, no claimed or awaiting operation, global release, per-shop hold and single-use shop authorisation, product locks and the per-shop cost gate lock, the exact declaration-versus-ledger preflight, current-revision binding, single-use activation, and prospective-only costing. Late offline sales that reach the server after activation are costed once at the server inventory-movement boundary; a day containing both pre- and post-activation sales reports partial cost coverage.

What this does not claim: a server-visible pending-operation check is not proof that every device has synchronised, and agreement between declarations and the recorded ledger is not proof of the physical shelf quantity. Work saved only on a disconnected device is invisible to the server until it syncs.

Audit: activation evidence is the immutable `inventory_costing_activations` row (shop, Owner, activation time, operation, session, contract version), its `inventory_costing_activation_provenance` row, and the accepted `inventory.costing.activate` operation. Historical rows in `inventory_costing_checkpoint_attestations` are kept and remain immutable. `inventory_costing_checkpoint_attest` stays callable but is deprecated and unread; revoking its execute grant is a separate follow-up once no client calls it.
