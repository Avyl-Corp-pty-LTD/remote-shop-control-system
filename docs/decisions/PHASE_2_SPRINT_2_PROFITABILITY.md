# Phase 2 / Sprint 2 — Owner Profitability Policy

**Status:** Implementation authorized. Production release, costing activation, and hosted writes are not authorized. SEC-14 remains **OPEN — DEFERRED, NOT WAIVED**.

## Approved financial presentation

- Report physical product gross profit separately and label it **Physical product gross profit**. State **Excludes digital services** wherever it is shown. Digital net sales remain a separate revenue line. Digital costs and commissions are deferred.
- Never assign historical costs to sales before costing activation. A missing pre-activation cost is unknown, not zero.
- Count-absorbed and deferred refund restorations do not produce hypothetical COGS reversals. Report **No COGS reversal posted** and preserve original-cost coverage limitations.
- Unknown does not equal zero. Known zero requires an actual cost fact. No estimated historical COGS, invented digital commission, partial gross profit labelled as total, cash-as-revenue, duplicate purchase-payment/COGS counting, inventory losses in COGS, or business valuation.

## Source and calculation contract

- Revenue follows `owner_report_sales_v1` and its session business-date selection. Original sales, correction events, and completed refunds retain their event-session attribution. Physical and digital net sales reconcile to `netCompletedSalesCents`.
- COGS is the exact signed value from `private.inventory_cost_entries` with `entry_purpose='inventory_movement'`, joined through authoritative movement rows. Sale snapshots are reconciliation evidence only. Cost adjustments, write-offs, count/conversion losses, procurement payments, and unrelated cash movements are excluded from COGS.
- Aggregate exact values before rounding once at the reporting boundary with HALF_EVEN. Retain exact-minus-rounded residual metadata. Use bounded integer arithmetic; do not use floating point.
- Gross profit is available only with complete required physical cost coverage and passing reconciliation. Margin is separately available only when physical net sales are positive. Zero and negative sales have explicit undefined-margin states; a complete negative-sales period can still show gross profit.
- Inventory write-offs, negative stock adjustments, and conversion losses are shown separately when cost-supported. Unknown loss value remains unknown.

## Data quality and safety

The report uses one stable SQL statement snapshot and an Owner-only SECURITY DEFINER boundary with an empty search path. Material integrity failures suppress affected profit values without reconciliation plugs. In-progress is a period-status qualifier independent of financial availability. No reporting cache, writes, operation metadata, writer change, activation, backfill, deployment, or working/hosted database mutation is introduced.
