# Phase 2 Sprint 1D — Inventory valuation reporting contract

**Status:** implemented for focused independent review. Costing activation and production release remain separately authorized decisions. SEC-14 remains **OPEN — DEFERRED, NOT WAIVED**.

## Known cost value

“Known cost value” is the sum of authoritative acquisition-cost positions for the known-cost portion of stocked physical products. It is not total inventory acquisition cost unless product-count coverage is complete. Unknown cost is never estimated, imputed, or represented as zero. The report shows counts of complete, partial, and unknown stocked products; it does not add physical quantities from unlike units.

Product rows show exact stock, costed, and unknown quantities in the product’s unit and permitted precision. Their coverage is COMPLETE, PARTIAL, UNKNOWN, or INTEGRITY_ERROR. A partial product’s average known cost per unit covers only its known-cost quantity. The cost attributable to unknown stock remains unknown until that stock is depleted. New known-cost receipts do not retroactively establish value for existing unknown quantities.

At shop level, cost coverage is COMPLETE only when all stocked products have reconciled known cost. PARTIAL means some products or quantities remain unresolved. UNKNOWN means stocked products have no known-cost quantity. NOT_ACTIVATED reports the costing activation boundary; it does not run activated-cost reconciliation. INTEGRITY_ERROR suppresses the shop cost total and coverage counts, and labels affected product coverage as INTEGRITY_ERROR. Independently valid retail data remains available through a cost integrity failure. UNAVAILABLE means the reader could not establish a report; it does not assert that costing is inactive.

The reader’s broad unexpected-error fallback marks both cost and retail UNAVAILABLE. Selectively retaining retail after an unclassified exception is deferred until bounded fault-injection can prove source separation without weakening the single-snapshot and retail-integrity guarantees.

## Retail value and exclusions

Stock at retail is current positive stock quantity multiplied by the current selling price. It is available before costing activation. Retail eligibility requires a physical product with positive stock, an active catalogue status, a fixed selling price, and a current price record.

Each excluded stocked product has exactly one reason, using this precedence: negative stock, inactive, not for sale, unsupported non-fixed pricing, or missing current price. Per-reason counts are mutually exclusive and sum to `totalExcludedProducts`. Excluded products make retail coverage PARTIAL while eligible retail value remains available. Negative stock is excluded and explained; it does not invalidate otherwise valid retail positions. Retail becomes unavailable only when its independent source or integrity cannot be verified.

## Rounding and exact arithmetic

The reader uses bounded exact NUMERIC arithmetic and the existing `private.cost_round_half_even` helper. It rounds cost value once after summing exact known-cost positions and rounds retail value once after summing exact eligible product values. Product-line display values use the same HALF_EVEN helper.

Rounding metadata stores **exact minus rounded**: `costExactMinusRoundedSubminor` and `retailExactMinusRoundedMilliCents`. The signed residual is diagnostic only; it is not added to inventory value or another financial result.

## Privacy and scope

Only an active Owner may read valuation for that Owner’s shop. Worker, revoked Owner, unrelated authenticated user, cross-shop, anon, and service-role callers receive no financial report. The helper remains private and unavailable to application roles. Valuation is a live read and is not stored in offline tables or operation metadata.

This decision does not authorize historical financial reporting, gross profit, margin, operating profit, valuation trends, estimated costs, activation in working/hosted shops, or production release.

## Reader work per call

The current reader performs up to three set-based `cost_report_positions` scans: one materialized scan for the product report, one scan to detect product-set mismatches, and one activated-shop scan for product-count coverage. Each groups authoritative movements, cost entries, and opening declarations. The activated path also checks for unposted movements with a movement-to-entry anti-join. The work grows with the shop’s movement, entry, declaration, and product counts; it does not issue a query per product. The bounded Owner Stock request is uncached and is recomputed on reads. No new cache was introduced for this workload.
