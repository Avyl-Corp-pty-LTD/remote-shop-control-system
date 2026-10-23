# Sprint 13.5 baseline run manifest

All times are local `Africa/Johannesburg` (`SAST`, UTC+02:00), 2026-10-23. Source checkout identity for every run: HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8`; relevant dirty source files are identified by SHA-256 in `SHA256SUMS.txt`. Captured outputs are in this directory.

| Time | Command | Target | Exit/result |
|---|---|---|---|
| 13:25:17 (Vitest-reported start) | `pnpm exec vitest run apps/web/src/app/App.test.tsx apps/web/src/data/remote/owner-dashboard.test.ts apps/web/src/routes/owner/OwnerAttentionResolution.test.tsx apps/web/src/routes/owner/OwnerAttentionRefund.test.tsx apps/web/src/routes/owner/RefundPresentation.test.tsx` | Local jsdom/Vitest; no DB | 0; 5 files, 65 tests passed (`focused-vitest.log`) |
| 13:21:36 | `pnpm supabase:test:session-api` | Refused by target guard before test execution | 1; expected DB system ID differed from live DB; no connection by test (`session-api.log`) |
| 13:21:51 | `RCSS_TEST_DB_SYSTEM_IDENTIFIER=7699717563723075621 node scripts/with-disposable-supabase.mjs node scripts/disposable-identity-evidence.mjs` | Explicit disposable RCSS; API 54441, DB 54442; PostgreSQL 17.11 | 0; project/workdir/container labels/ports and DB identity matched (`disposable-identity.json`) |
| 13:22:02 | Guarded read-only `psql` migration count/min/max query via `with-disposable-supabase.mjs` | Same disposable RCSS identity | 0; `112|20261005000000|20261102230000` (`disposable-migration-state.txt`) |
| 13:22:24 | `RCSS_TEST_DB_SYSTEM_IDENTIFIER=7699717563723075621 pnpm supabase:test:session-api` | Same disposable RCSS identity; suite manifest says mutates fixtures, no DB rebuild | 0; session and Owner dashboard API checks passed; nine-RPC authority matrix; Activity cursor/index checks (`session-api-verified.log`) |
| 13:22:35 | `pnpm exec eslint apps/web/src/routes/owner/OwnerPages.tsx apps/web/src/data/remote/owner-dashboard.ts packages/sync-contracts/src/owner-dashboard.ts` | Local static check | 0 (`eslint.log`) |
| 13:22:44 | `pnpm typecheck` | Four workspace projects | 0 (`typecheck.log`) |
| 13:23:49 | `RCSS_TEST_DB_SYSTEM_IDENTIFIER=7699717563723075621 node scripts/with-disposable-supabase.mjs pnpm exec playwright test tests/e2e/owner-dashboard.spec.ts tests/e2e/owner-resolution.spec.ts tests/e2e/owner-refund-visibility.spec.ts tests/e2e/owner-resolution-two-tab.spec.ts --project=desktop-chromium --grep 'real local Supabase Owner Home smoke|Owner resolution|refund|two-tab|two tab'` | Desktop Chromium against local disposable RCSS where required | 0; 11 passed, 0 skipped (`owner-browser.log`) |

The timestamps for captured output files are file modification times, except Vitest's start time which is printed by Vitest. The API/migration outputs may contain generated fixture IDs; those are from the disposable stack only.
