# Sprint 4D — Owner Financial Performance screen

**Route:** `/owner/financial-performance` (Owner shell; sidebar and drawer label **Financials**, before Reports; Owner search terms such as "gross profit", "cogs", "compare periods").
**Source contract:** Sprint 4B `public.owner_financial_performance_v1(uuid,date,date)` through `ownerDashboardReads.financialPerformanceV1` and `ownerFinancialPerformanceV1Schema`. No SQL, migration or financial engine is changed. Sprint 4C position reporting is not used by this screen.
**Security status:** SEC-14 remains OPEN.

## Contract use

- Every figure is one field of the validated 4B response, displayed only when its own 4B availability allows: `AVAILABLE` → confirmed; `PARTIAL` with a value → partial figure; `PARTIAL` without a value → incomplete; `UNKNOWN`, `UNAVAILABLE`, `INTEGRITY_ERROR` → no number (never R0.00), even where the reader returns one (credit repayments return `"0"` with `UNAVAILABLE` when a period has no sessions).
- Headline figures: physical net sales, physical COGS, physical gross profit, operating expenses, digital transaction value. No result after expenses, net profit or margin is shown; the screen states that gross profit and expenses are not subtracted.
- Digital transaction value is separate from physical sales and gross profit; digital cost is shown as not recorded.
- Completed refund principal is shown as deducted; pending refunds are not in the 4B contract, are stated as not deducted, and link to Refunds.
- Credit repayments are shown as collections, not revenue; customer-credit tender is shown as already counted in sales.
- The reader's `limitations`, completeness components, reconciliation states and provenance are shown in full on the page.

## Periods

Business dates are Africa/Johannesburg ISO dates, computed on UTC midnights so browser timezones never shift a date. Periods are half-open as the reader requires.

| Preset                | Period                                       |
| --------------------- | -------------------------------------------- |
| Today                 | `[today, today+1)` (live)                    |
| Previous business day | `[today-1, today)`                           |
| Last 7 / 30 days      | the 7 / 30 complete days before today        |
| This month            | `[1st of month, today+1)` (live)             |
| Previous month        | the previous calendar month                  |
| Custom range          | inclusive From/To, ≤366 days, ending ≤ today |

Invalid custom ranges are refused before any request. The selection is in the URL (`?period=`, `&from=&to=`).

## Comparison

The preceding period of equal length is requested separately from the same reader. Only two confirmed figures from periods without an open session (`period.status ≠ INCOMPLETE`) are compared. Differences use exact BigInt cents; a percentage (one decimal, half away from zero) is shown only against a positive previous value. Changes are described as increased/decreased/unchanged, never as favourable.

## Trend

Each bar is an independent reader call: one per business date for periods up to 31 days, otherwise one per calendar month (≤13 calls, partial months marked). Calls start only after the selected period has loaded, run at most three at a time, and are not polled. Missing figures are drawn as hatched gaps, not zero; each bucket's figure and state is listed in a table.

## Failure handling

The 4B adapter now classifies a resolved postgrest-js network failure (`status 0`, empty code) and gateway 502/503/504 as `TRANSIENT_READ_FAILURE`, and `PGRST301`/`PGRST303`/HTTP 401 as `AUTHENTICATION_EXPIRED` (the live PostgREST 14 stack returns `PGRST303` for an expired JWT). Errors carry a log-only `diagnostic` (code, status, or schema issue paths — never values). Only transient failures are retried automatically. A server denial (`NOT_AUTHORIZED`) or expired sign-in on either read withholds every figure on the page, including figures loaded before the denial, and stops polling; the Owner is offered sign-in instead of a futile retry. A transient refresh failure keeps same-period figures with an explicit as-of alert. Live periods poll every 60 seconds; settled periods do not poll and refresh on focus, the Owner refresh control and session signals. A response is accepted only for the requested shop and period, so a late response cannot be displayed for another selection.

## Verification environment note

The approved disposable stack was advanced from ledger 163 to 187 (`20261107110000`) with the official CLI. Its applied `private.profitability_period_facts` is a pre-acceptance Sprint 2 revision (its R-P1 check rejects any cost entry with `value_minor_denominator <> 1`), so pgTAP suites 476 and 481 cannot be certified on that stack; suite 4C-492 depends on a clean closing-regime gate the shared stack no longer has. A canonical clean replay remains a release gate.

## Accepted trade-offs

- Settled periods are not polled, so figures for a settled period stay until window focus, the Owner refresh control or a session signal triggers a read; any server denial on that read then withholds them.
- "Last 30 days" costs 32 reader calls per load (selected, comparison, 30 daily buckets, three at a time), and session signals invalidate every loaded bucket.
- Costed COGS display is covered by unit fixtures; the live spec uses a shop without activated costing because the shared disposable stack carries a pre-acceptance Sprint 2 profitability function.

Independent review: first pass CHANGES REQUIRED (figures persisted after a server denial; untested error-with-data, offline and guard paths), corrected and re-verified as **SPRINT 4D DEVELOPMENT ACCEPTED**.
