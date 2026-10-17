# Sprint 12.3 Owner Home performance review

## Review boundary

This is a local engineering review boundary, not a production service-level promise. Owner Home is an interactive, bounded headline read; on this populated local fixture, a warmed median below one second is considered acceptable evidence for V1 review. A warmed median above one second triggers investigation, and repeated executions above three seconds are treated as a material local issue requiring a specific plan explanation. The three-second value is an investigation trigger inherited from the prior local timeout, not a production SLA. The existing ten-second `statement_timeout` remains only a hard safety ceiling.

## Target and fixture

The target was confirmed from this repository's `supabase/config.toml` (`project_id = remote-shop-control-system`, DB port 54332) and the local CLI stack name `remote-shop-control-system`. A canonical `pnpm supabase:reset` completed on branch `main` and applied all 83 migrations. The fixture was then populated through `pnpm supabase:test:session-api`, which runs the session API and Owner dashboard API tests against that local stack.

The measured shop had 45 products, 653 threshold-history rows, five sessions, four operation rows, no cash counts, and no stock counts. The fixture exercises the large threshold-history source used by Activity and the bounded product/stock and Owner reads. It is not a production-scale or fully populated cash/stock history benchmark.

## Command and result

The measured invocation ran as the fixture Owner in an authenticated transaction:

```sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '<fixture-owner-id>', true);
SELECT set_config('request.jwt.claims', '{"sub":"<fixture-owner-id>","role":"authenticated","aud":"authenticated"}', true);
EXPLAIN (ANALYZE, BUFFERS)
SELECT public.owner_home_summary('<fixture-shop-id>'::uuid);
ROLLBACK;
```

Five back-to-back executions after the fixture was populated returned these PostgreSQL execution times:

| Run                    | Execution time |         Shared buffers |
| ---------------------- | -------------: | ---------------------: |
| Initial (cold/warm-up) |     698.346 ms | 12,145 hits, 2 dirtied |
| 2                      |     149.345 ms |             3,456 hits |
| 3                      |     121.233 ms |             3,456 hits |
| 4                      |      96.544 ms |             3,282 hits |
| 5                      |      93.842 ms |             3,282 hits |

The warm median is 121.233 ms. No disk reads were reported by these warmed top-level plans. PostgreSQL represents the PL/pgSQL wrapper as a single `Result` node, so that outer plan does not expose its nested SPI statements. The seven canonical component reads were therefore also explained individually in the same authenticated session, after the five Home measurements, as separate sequential statements. They were not constituent timings captured inside any one of the timed Home executions. The session was already warmed by fixture setup and the preceding Home calls; these are warm, same-session diagnostic reads, not a cold-start sample. The Attention invocation used the Home reader's `p_limit = 100` and `p_cursor = null`. Their execution times were: session windows 6.494 ms; sales 11.063 ms; cash 15.995 ms; stock 116.972 ms; credit 4.767 ms; Attention page 186.482 ms; freshness 1.888 ms. Attention and Stock were the largest component reads in that pass. A separately executed component can exceed a warm Home total because it was measured in a different run/context: component-level planning/execution and cache state differ, while the measured Home result can benefit from PL/pgSQL/SPI and buffer-cache reuse. These separate figures are diagnostic and must not be summed or treated as a breakdown of one Home run. Each top-level function plan is itself a PL/pgSQL `Result` node; source-specific index/ordering evidence remains in the Sprint 12.1 performance record and its permanent source-query plans.

The large threshold-history source plan in the existing API fixture selected `thresholds_owner_activity_idx` for first, deep-cursor, and equal-timestamp pages, with no explicit sort. The first-page plan returned 101 rows in 0.112 ms with 104 buffer hits; the deep-cursor plan returned 101 in 0.162 ms with 106 hits; the tie-page plan returned one row in 0.048 ms with three hits. These are Activity source plans, not a claim that Home itself reads all threshold history.

## Decision

**ACCEPTABLE for this local review fixture.** The warmed Home median is approximately 0.12 seconds, materially below both the one-second investigation boundary and the three-second repeat-investigation trigger. The initial 0.70-second pass is also below the one-second boundary. The module breakdown shows bounded component reads and no component near the ten-second ceiling. The measurements do not identify an avoidable query-plan defect, sequential-scan pathology, or repeated Home-level N+1 round trips; Home invokes seven server-side component readers sequentially inside one PL/pgSQL call, not seven network requests.

No SQL/query change was justified. The `statement_timeout = 10s` remains a safety ceiling, not an expected response time. Hosted Development measurement is still required during independent implementation review/hosted validation; this local result does not establish production latency.
