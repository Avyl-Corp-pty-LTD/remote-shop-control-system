# Sprint 3F Conditional Development Acceptance

**Project:** LUNA — Phase 2 / Sprint 3F
**Independent verdict:** CONDITIONAL DEVELOPMENT ACCEPTANCE APPROVED
**Accepted parent:** `be416c5f9f6b8b52c7010331cc809d04ebee9e79`
**Branch:** `feature/phase-2-s3f-refund-integration`
**Date:** 2026-11-03
**Security status:** SEC-14 remains OPEN.

> This records CONDITIONAL DEVELOPMENT ACCEPTANCE only. It is not merge, deployment, production, or pilot approval.

## Accepted engineering scope

Sprint 3F integrates the established canonical refund lifecycle into Owner and Worker applications. The Owner can find a sale, inspect server-authoritative refund eligibility and plan previews, authorize, cancel where allowed, and finalize through existing operation envelopes. Workers can execute attempts only for authorized refunds and report `executed`, `not_executed`, or `uncertain`. Timeout recovery preserves operation and attempt identities and does not issue a second physical payout prompt.

The preview is read-only and advisory. Authorization revalidates the complete plan. Existing cash, card, credit, stock, reservation, session, and conservation semantics remain canonical. Refund authorization, physical attempt execution, and completion are distinct states.

## Migration chain and source identity

All three forward migrations remain in this branch. They were applied to the isolated PostgreSQL 17.11 verification database through the guarded migration runner. The final disposable database identity is `luna_s3a_c1c7_clean_s3f_refund_20261103`, system identifier `7703966084372582439`, ledger head `20261106220000` (185 rows).

| Version                                                                       | Purpose                                                                                                                  | SHA256                                                             |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 183 — `20261106200000_phase_2_sprint_3f_refund_preview.sql`                   | Read-only Owner refund eligibility and plan preview; registry entry and contract                                         | `0d040b2bf51886982ff846b9ea1979b7c482fed8b9dcf65deff401fcb69256ed` |
| 184 — `20261106210000_phase_2_sprint_3f_ck19_reference_normalization.sql`     | Normalize the CK19 checker’s canonical reference expression without removing its fail-closed catalog comparison          | `8a02346823b1f9860936b0cd8900cf1e2f3f79421a08361168bc0796d36ad8df` |
| 185 — `20261106220000_phase_2_sprint_3f_refund_preview_product_kind_cast.sql` | Explicitly cast `product_kind` to text for the preview plan comparison; pins exact predecessor and successor definitions | `9b726a3bfcc0900f0d12f76e76c852df252998c7e4e88675e39253f3b8151516` |

Migration 183 is not to be deployed independently of this chain.

## CK19 and ledger provenance

CK19’s accepted inclusive length predicate and the restored constraint have the same business behavior. PostgreSQL 17.11’s raw expression tree differed only in boolean nesting for `BETWEEN 1 AND 200` versus equivalent explicit lower and upper bounds. The constraint was validated; columns, types, operators, casts, and NULL behavior matched. Ten positive and negative behavior cases matched. The checker still compares exact catalog semantics and rejects missing, unvalidated, weakened, or altered constraints. Suite 490’s positive and negative proofs pass.

The ledger-181 row `20261106180000` contains an empty `statements` array in the preserved source ledger-182 dump (`ledger182-consistent.dump`, SHA256 `a2eaafd23ef79fb7715102b1b34ea59b16654a8c885643ec2aea30f5630ebcd7`). The preserved Sprint 3E ledger-181 identity record shows the same state before restoration, so this is inherited from the accepted predecessor, not introduced by restoration. Its accepted Sprint 3E source migration hash is `15d94fc304cbbf4033a611f0e413903e853b40d054352655dbd4623e2e58df41`. This empty array is distinct from ledger 182’s `NULL` statements metadata.

The accepted Sprint 3E record states that migration 182 SQL was applied and installed function hashes were checked, but the ledger-182 row was then inserted manually with null statements metadata. Canonical CLI replay remains unverified. This limitation is preserved; no metadata was fabricated, and no full historical migration replay was performed.

## Refund SQL and client verification

All targeted SQL suites completed their full TAP plans with process exit code 0 and no failing assertions:

| Suite                                            |      Result |
| ------------------------------------------------ | ----------: |
| 494 — refund preview and canonical authorization |       57/57 |
| 445 — refund lifecycle security                  |       34/34 |
| 446 — refund review corrections                  |       36/36 |
| 490 — CK19 and capability proofs                 |       32/32 |
| **Total**                                        | **159/159** |

Suite 494 retained 57 authored assertions. The final fixture runs canonical cash and credit operations, checks the preview’s zero-write snapshot, validates authorization rechecks and reservation limits, completes a partial refund, and forces deferred constraints immediate before rolling the fixture back. Final post-test checks found no fixture rows or identity test keys persisted.

Focused Owner and Worker refund UI/client tests: **29 passed across 5 files**, reusing the previously accepted client test evidence. These tests use mocked transport and are client evidence only. HTTP/Auth integration remains blocked because no approved identity-verified endpoint is available.

## Restricted evidence

Restricted evidence is stored outside Git under:

`/Users/siyazingcaqithi/Library/Application Support/AvylDigitalLabs/maintenance/s3f-isolated-pg1711-20261103/`

It includes the final raw TAP logs for Suites 494, 445, 446, and 490; migration-183/184 runner output; the uniquely named migration-185 runner log; pre/post migration identity manifests; CK19 catalog and behavior proofs; final capability, ownership, ACL, and storage checks; the original `SHA256SUMS`; and checksum addenda. The earlier temporary migration-185 log and identity manifest were copied into this restricted folder under unique names without replacing their originals. No credentials, database dumps, or raw logs are included in this Git change.

**Known lost-log disclosure:** An earlier migration-184 runner invocation used a fixed log path and overwrote the former migration-183 rehearsal-log file. Its prior checksum remains in the original `SHA256SUMS`, but the old log body was not recovered. The preserved combined migration-183/184 CLI output records ordered application, and migration 185 has a separate preserved log. This evidence limitation remains visible for reviewers.

## Remaining gates

The following remain OPEN and are not waived:

- HTTP/Auth integration.
- Full canonical migration replay and migration-182 null statements metadata.
- Migration-105 replay blocker.
- Suite 170 performance issue and Suite 480 resource issue.
- Full regression matrix and regime-mode closing tests.
- L-2/L-3 custody blockers and L-4/L-5 limitations.
- SEC-14.

Authorization-expiry behavior, multi-line refunds, a true two-connection concurrency test, and live Worker physical-payout recovery were not established by these targeted SQL suites. CK19’s restored constraint behavior and checker passed, but independent review of this evidence remains required.

## Closure state

The independent verdict authorizes conditional development closure on the feature branch. The implementation may be committed and pushed to `origin/feature/phase-2-s3f-refund-integration` after the closure report verifies scope, evidence checksums, and the Git diff. No PR, merge, deployment, pilot, or Sprint 4 implementation is included in this acceptance.
