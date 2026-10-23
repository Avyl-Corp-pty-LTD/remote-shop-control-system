# Sprint 13.5 implementation characterization

## XH-01 — Confirmed reporting inconsistency

The established `public.owner_sales_summary` calculates `grossSalesCents` from committed original `sales.total_cents`, while other existing aggregates include amendment tender/product effects. Its output therefore is not the approved net completed sales headline when corrections or completed refunds exist. The additive `owner_report_sales_v1` uses the approved formula: original gross + signed correction line effects − completed refund principal. The existing reader and writers remain unchanged.

The Sprint 13.5 report API test verifies sale identity, original-sale count, correction attribution, and R1 for a value-neutral accepted correction. A non-neutral correction or completed-refund reporting fixture has not yet been verified; M-02/M-03 and R7 acceptance remain incomplete.

## XH-03 — Activity source mutability

`operations` is not freely mutable: its trusted guard permits `claimed → awaiting_dependencies|accepted|rejected|needs_attention` and `awaiting_dependencies → accepted|rejected|needs_attention`, then forbids updates to terminal `accepted`, `rejected`, or `needs_attention` rows (`20261008010000_operation_foundation.sql`, `private.guard_operation_write`). Activity v2 emits operation exception/terminal rows only for those immutable terminal states and uses server `processed_at`.

Stock count evidence (`stock_counts`, count lines, exclusions, decisions) is immutable after trusted insertion (`20261028016000_sprint_11_4b_stock_count_foundation.sql`, `private.guard_stock_count_evidence`). Activity v2 emits the canonical count submission without filtering by its current validity, so later validity changes cannot remove the event. Source review found no demonstrated historical mutation defect for these two sources. This is source characterization; comprehensive transition and repeat-read mutation tests remain incomplete.

## XH-01 through XH-17 disposition at this checkpoint

| Risk | Disposition | Evidence/status |
|---|---|---|
| XH-01 | Confirmed defect; partially corrected | Additive sales report and R1/R7 integrity checks; no non-neutral/refund fixture yet. |
| XH-02 | Protected baseline boundary | No edits to the legacy Attention/Activity SQL reader definitions. ED-16 comparison pending final pass. |
| XH-03 | Characterization only; no defect demonstrated | Operation terminal and stock-count evidence immutability source review above; integration mutation tests incomplete. |
| XH-04–XH-17 | Approved risk register requirements not fully implemented or verified | Cross-system, role, retry, historical, reconciliation and performance coverage remains incomplete. |

## Performance

No representative small-shop benchmark was run. ED-15's 10-second initial verification ceiling, dataset profile, and test conditions are therefore unverified.
