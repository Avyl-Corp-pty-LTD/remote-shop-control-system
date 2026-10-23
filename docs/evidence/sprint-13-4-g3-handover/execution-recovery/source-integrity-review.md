# Sprint 13.4 evidence recovery — source integrity review

Recorded 2026-10-23. This is a read-only comparison; no historical SQL or configuration file was changed.

## Frozen evidence hashes

| Artifact | SHA-256 | Result |
|---|---|---|
| `docs/decisions/SPRINT_13_4_WORKER_OWNER_UI_TECHNICAL_DESIGN.md` | `c5f719aa06c34db634fcdbc99c9e23ec1012e79e3a4212dddecc61a7998098bb` | Matches frozen value |
| `docs/decisions/SPRINT_13_4_THREE_CONTRADICTION_ACCEPTANCE_AMENDMENT.md` | `dcaac8c840434b66aeeeda9ddcdf8d9387960f646bbb3da78696c23640c5568f` | Current amendment |
| `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json` | `38e414903c1cec1293e904fe9185ee2f818586fd07a31f3d20365f59075b733c` | Matches edit-log pin |
| `packages/sync/src/__fixtures__/projection-oracle-v1.ts` | `7fae64a4fbb1e384ddbac428af2cd9c809689298c7250d30359fc29ae7630bf3` | Matches manifest and edit log |
| `docs/evidence/sprint-13-4-g3-handover/full-implementation-edit-log.json` | `9e9eefc116da877927aeff33a1b2b20c6a1f7cba12a0f938deff2dee4ad4a09c` | Read and preserved |

The named independent implementation acceptance report was not found in the repository or available task scratchpad. Its user-supplied verdict (“FAIL — ONE EVIDENCE BLOCKER”) is retained as context; the report body and its source hashes are unavailable.

## Historical database/configuration sources

The dated Sprint 13.3 `final-repository-state-2026-10-22.txt` records these files as already modified at `2026-10-22T21:04:39Z`, on the same `HEAD` (`0cc474bd5a717545cf06a97dae6e310bf0237bb8`) and with no staged paths. The current hashes below match `final-working-tree-source-sha256-2026-10-22.txt`; the accepted migration manifests also pin the identity migration.

| File group | Current and recorded source result | Comparison/disposition |
|---|---|---|
| `supabase/config.toml` | `b777da381bfeb7373300ce6f8e8b7b7fe658fae8e6a0edfcf8bd362f68990582` | Matches the dated working-tree hash record. The replay workdir has its own `project_id`, ports (54441/54442), and analytics disabled; the working config uses its separately pinned project and ports (54331/54332), analytics enabled. These environment identity settings differ by design. The 13.3 README records analytics disabled only in the disposable replay. |
| `supabase/local/cash-faults.setup.sql` and `supabase/local/sales-faults.setup.sql` | `f7804158ac1ec02bf3213443334e03a4421e648340913b6ab384bc812e379d30`; `bf1e230a648b363faf9ff30b14cef5eb937eaa3007d7fc225617e5e3a4e1e454` | Match the accepted disposable replay copies and dated working-tree record. |
| `supabase/local/inventory-faults.setup.sql` | `bd976adff12ef21a6d7a4ea32f7f0afb0ebce72d7fcde159e2254b7cc4318d23` | Matches the dated working-tree record. The older replay-workdir copy lacks one local test-instrumentation line: `set_config('application_name','rcss-inventory-hold:'||(p_envelope->>'operationId'),true)`. This labels a test lock holder; it does not alter a financial writer or migration. The working-tree hash record is the source record for this newer fixture content. |
| `supabase/migrations/20261005010000_identity_foundation.sql` | `b153cf70b2c8fa8fa6d26e907055fad6585363bc1848a93968987d30a715c7e3` | Exact match to `source-identical-replay-108-migration-sha256.txt` and `final-sql-source-hashes-2026-10-23.json`. |
| Older modified SQL tests: `40_sales`, `60_procurement`, `100_sale_credit`, `110_repayments`, `130_credit_hardening`, `270_sprint_11_5_attestation`, `280_sprint_11_5_close_exception_integrity`, `340_sprint_11_5_manifest_completeness`, `370_sprint_12_owner_reads` | Current hashes match both the dated working-tree hash record and replay-workdir copies. | No source discrepancy found. These remain test files, not financial writers. |

The `source-identical-replay-108-migration-sha256.txt` and `final-sql-source-hashes-2026-10-23.json` remain unchanged. No broad SQL suite, working database query, reset, or cleanup was performed for this comparison.

## Current rerun source identities

These hashes describe the files used by the archived current runs (the tree was not edited between these checks and the reruns):

| Source | SHA-256 |
|---|---|
| `apps/web/src/features/resolution/resolution-client-stack.integration.test.ts` | `ad92deba22ce30341843169a5a4e87379e2e7fff3b62d3351d19152421c401f0` |
| `scripts/with-disposable-supabase.mjs` | `f74dd52044c8f9962b10c6b8887fb49c0c164dfaac60619b7dcabe811d0ba630` |
| `scripts/disposable-supabase-identity.mjs` | `f17eda60b7785083f579f44ef023f6420151d95559d9180e9ef4458c30b8010c` |
| `tests/e2e/worker-saved-item.spec.ts` | `a4917dc909abaaff3b02aebe9070b6012914301dc3ec11ebf5bf245d1820a28a` |
| `tests/e2e/owner-resolution.spec.ts` | `b5cf6b58764ab5320a1c471e2da64da82576b068f9d3a62ca671551d487b305b` |
| `tests/e2e/owner-refund-visibility.spec.ts` | `4631b0201c6b3bdee6467759a379df1e2e99af5e63270193c6d0394b5f6616ab` |
| `tests/e2e/owner-resolution-two-tab.spec.ts` | `6a15ca5d800f5ebb64f5d4b7710325ea29f1a307a8cf599ffa88615f5af8b10b` |
| `tests/e2e/owner-dashboard.spec.ts` | `2f6171c829375d9c5bacc42cab03c6c5e69aebcec7ce3921e88c2e63b9b5d09d` |
| `playwright.config.ts` | `d2db09166665e08ce87f7e3fb10c621cf9c967bf1521f46b3df47bbaaf9d526c` |
| `tests/e2e/support/disposable-target.ts` | `37dc92c9cb0def368a1e973f7b8ee717093289000c80159f71dc1ac1ebbaf9f2` |
| `apps/web/src/data/remote/owner-dashboard-refund-contract.integration.test.ts` | `503ef838978c356e90ae9f51caa857dde0a811db094e7200e40bc382e9c45e19` |

