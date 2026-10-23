# Sprint 13.5 Executive Approval Record

**Approval authority:** User directive dated 2026-10-23, `SPRINT 13.5 — COMPLETE PRODUCT IMPLEMENTATION`.

**Status:** Authorized for one coordinated implementation assignment. The directive explicitly supersedes the earlier proposed 13.5-A/B/C/D/E approval cycles and the draft pending-decision language in the source design.

## Approved decisions

| ID | Approved decision |
|---|---|
| ED-01 | Calendar Day, Monday-based Week, and Month using the shop business timezone and canonical session opening business date; custom ranges excluded; identify incomplete/in-progress periods. |
| ED-02 | Attribute corrections and completed refunds to their canonical event session; retain original sale reference and use corrected historical as-of rules. |
| ED-03 | Costing method deferred; no FIFO, weighted-average, or latest-cost accounting. |
| ED-04 | Cost capture deferred; no sale-line cost snapshots, Worker per-sale service costs, or accepted sale-writer changes. |
| ED-05 | Preserve canonical expense-category flags; merchandise purchase payments are not automatically operating expenses; avoid duplicate classifications. |
| ED-06 | Net completed sales = original-sale gross + signed correction effects − completed refund principal; approved event-session attribution; no invented discount metric. |
| ED-07 | Credit sales contribute to sales; repayments reduce receivables and are not new sales; accurately represent refund credit reductions; no write-offs. |
| ED-08 | Count original sale transactions; show refunded transactions separately; use approved net-sales basis for net basket. |
| ED-09 | Preserve distinct `return_disposition`, `inventory_effect_state`, and `stock_effect_ack`; disposition alone does not prove a stock movement. |
| ED-10 | Use canonical server event time for Activity ordering/display; preserve actor role and provenance; expose no unapproved personal information. |
| ED-11 | Notifications excluded. |
| ED-12 | Deposit due/in-transit/near-due and additional deposit-slip evidence categories deferred. |
| ED-13 | CSV/PDF exports and scheduled report delivery excluded. |
| ED-14 | Phase 3 profitability and valuation deferred; no COGS, margin, profit, or inventory valuation. |
| ED-15 | Record representative small-shop workload and conditions; 10-second initial verification ceiling is an engineering acceptance threshold, not a production SLA. |
| ED-16 | Use the 605-path protected manifest boundary; preserve historical hash-lineage limitations; do not update historical hashes to conceal accepted-contract changes; no baseline commit. |

This record records the approved substance without expanding it. No deployment, activation, staging, commit, push, incident cleanup, or hosted database change is authorized.
