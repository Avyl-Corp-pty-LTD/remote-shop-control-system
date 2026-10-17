# Sprint 12.0 mutation-style self-review trace

This trace records which high-risk behaviours of the Sprint 12.0 foundation are discriminated by permanent tests. Status words follow the review brief: `KILLED` means the named permanent assertion failed for the named reason; `KILLED (other assertion)` means a different permanent assertion or database backstop failed first; `SURVIVED` means no permanent test failed and the reason is stated; `PROVED BY INSPECTION` means the property was checked in the code and is not mutated. Nothing is recorded as killed unless the mutant was run.

## Method and environment

- **Level 2 (database)** mutants patch one function body or one grant on the local Supabase database, run the focused permanent suite, and restore the captured original. The harness compares `md5(pg_get_functiondef)` for every patched function after each restore and aborts on any mismatch. The grant and ACL mutants are reverted with explicit `revoke` and `alter` statements and were verified by the final full regression.
- **Level 3 (repository file)** mutants (`TS-*`) edit `packages/sync-contracts/src/owner-dashboard.ts` temporarily. The original is copied first, restored byte-exact, and the restore is checked by checksum.
- **Trigger bypass.** The local database role is not a superuser, so `session_replication_role` cannot be used. The accounting mutants use `alter table ... disable trigger user` around one write, then re-enable it. Check constraints remain active in those mutants.
- Every baseline suite was green before any mutant was judged: `cash-api`, `cash-concurrency`, `offline-ingestion-api`, `session-api`, pgTAP `360` and `10_business_sessions`, and the contract unit test.
- The cumulative mutation table contains **54 targets**: **48 KILLED** (including the CR-01b correction-pass kill), **6 KILLED (other assertion)**, **0 SURVIVED**. The five inspection-only properties and one not-applicable item are counted separately below.

## Production changes made during review and closure

**Aborted-attempt scope (divergence from the frozen design, now fixed).** `public.review_cash_variance` rejected counts whose closing attempt had been aborted, and it required the count to be the close-satisfying count. The frozen design (§12.1, §12.5) puts an effective canonical count in scope whatever state its attempt is in, so that a discrepancy from an aborted attempt can always be reviewed and its attention can close. Under the old rule such a discrepancy could never close.

- Change: `supabase/migrations/20261029010000_sprint_12_owner_control_foundation.sql`, review function. The attempt-status gate and the close-prerequisite requirement are removed. The effective-count, identity and non-zero variance guards are unchanged.
- Permanent tests aligned with the frozen rule: `scripts/cash-concurrency.test.mjs` (the aborted-attempt block now asserts `ACCEPTED` and a `REVIEWED` record) and `supabase/tests/360_sprint_12_owner_control.test.sql` (the assertion that encoded the old rule now asserts the gate is absent).

**Prohibited session lock removed.** The review function no longer locks or declares an unused session row; it still validates the canonical session identity. The structural guard rejects row-lock syntax on `shop_sessions`, including `FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, and `FOR KEY SHARE` forms.

**NULL/no-basis command semantics corrected to §12.5/§12.6.** A canonical count with NULL expected cash and/or NULL variance now stores a terminal `REJECTED` command result with `no_expected_basis`. Same-ID/same-request retries return that stored result; changed requests conflict. No review revision is created and accounting remains unchanged.

**Safe-text production validation aligned.** Review notes and device labels reject control and Unicode format characters through the existing canonical SQL helper; bounded note and label limits remain enforced.

**Worker check-in claims are validated server-side.** The canonical writer enforces bounds and safe text for pass sequence, pending count, app version, and device label; claim rejection leaves the current head unchanged. The client now derives app version from `apps/web/package.json` through the existing Vite define and reports the generic `Web browser` device label.

## Mutant results

Level column: L2 = database patch; L3 = repository-file patch.

| ID                | Dangerous behaviour                                                               | Level | Permanent test        | Observed                                                                                                           | Status                   |
| ----------------- | --------------------------------------------------------------------------------- | ----- | --------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| CR-01             | Owner check removed from both review checks (Worker can review)                   | L2    | cash-api              | "Worker cannot review a cash variance"                                                                             | KILLED                   |
| CR-01b            | Locked Owner re-check removed after the unlocked snapshot check                   | L2    | cash-concurrency      | revoke Owner while blocked at shop lock; expect no authorization/write                                             | KILLED                   |
| CR-LOCK-01        | Review takes a prohibited shop-session row lock                                   | L2    | pgtap-360             | source guard rejects session row-lock forms including UPDATE and NO KEY UPDATE                                     | KILLED                   |
| CR-NOTE-CF        | Review note accepts control or Unicode format characters                          | L2/L3 | cash-api, contracts   | U+0001, U+202E and U+200B rejected before command result or review row                                             | KILLED                   |
| CR-NULL-API       | NULL/no-basis command is not terminally stored or creates a review revision       | L2    | cash-api              | terminal `REJECTED/no_expected_basis`; exact replay, changed-request conflict, no review row, unchanged accounting | KILLED                   |
| CR-REVOKED-OWNER  | Revoked Owner can submit review                                                   | L2    | cash-api              | exact `not_authorized`; no review/command row; accounting unchanged                                                | KILLED                   |
| CR-02             | Shop binding removed from membership checks (Owner of another shop reviews)       | L2    | cash-api              | "Owner of another shop cannot review this shop"                                                                    | KILLED                   |
| CR-REVSTATE-OWNER | Owner check removed from review-state read                                        | L2    | cash-api              | "Worker cannot read the review state"                                                                              | KILLED                   |
| CR-03             | Command-ledger replay branch disabled                                             | L2    | cash-api              | command-ledger uniqueness backstop, `23505`, HTTP 409                                                              | KILLED (other assertion) |
| CR-04             | Changed request under a reused command identity accepted                          | L2    | cash-api              | `review_command_conflict`                                                                                          | KILLED                   |
| CR-05             | Stale expected revision not enforced                                              | L2    | cash-api              | `disposition_stale`                                                                                                | KILLED                   |
| CR-06             | Canonical subject lock removed                                                    | L2    | cash-concurrency      | "second Owner review waits on canonical subject lock"                                                              | KILLED                   |
| CR-07             | Revision number reused                                                            | L2    | cash-api              | revision/supersedes CHECK constraint, `23514`                                                                      | KILLED (other assertion) |
| CR-08             | Accepted review rewrites prior revision (trigger disabled)                        | L2    | cash-api              | "earlier Owner review remains immutable after later revisions"                                                     | KILLED                   |
| CR-09             | Accepted review changes counted cash and variance (trigger disabled, checks held) | L2    | cash-api              | "review lifecycle leaves count, cash movement, deposit and close accounting unchanged"                             | KILLED                   |
| CR-19             | Accepted review deletes a revision (trigger disabled)                             | L2    | cash-api              | first assertion, "REVIEWED closes current operational attention"                                                   | KILLED (other assertion) |
| CR-10             | REVIEWED still reports operational attention OPEN                                 | L2    | cash-api              | "REVIEWED reports the attention as closed"                                                                         | KILLED                   |
| CR-11             | REOPENED reports resolved (CLOSED)                                                | L2    | cash-api              | "REOPENED restores current operational attention"                                                                  | KILLED                   |
| CR-12             | Zero canonical variance allowed into review                                       | L2    | cash-api              | "a zero canonical variance is not a review subject"                                                                | KILLED                   |
| CR-13             | NULL (no expected basis) variance allowed by guard helper                         | L2    | pgtap-360             | "unknown canonical variance cannot enter review lifecycle"                                                         | KILLED                   |
| CR-14             | Superseded (ineffective) count allowed as subject                                 | L2    | cash-api              | "a superseded count is not a review subject"                                                                       | KILLED                   |
| CR-15             | Review writes a cash count table                                                  | L2    | pgtap-360             | structural accounting guard                                                                                        | KILLED                   |
| CR-16             | Review writes a cash movement table                                               | L2    | pgtap-360             | structural accounting guard                                                                                        | KILLED                   |
| CR-17             | Review writes a bank deposit table                                                | L2    | pgtap-360             | structural accounting guard                                                                                        | KILLED                   |
| CR-18             | Review writes a session close table                                               | L2    | pgtap-360             | structural accounting guard                                                                                        | KILLED                   |
| ACL-01            | anon EXECUTE granted on the review RPC                                            | L2    | pgtap-360             | "cash review RPC is authenticated-only"                                                                            | KILLED                   |
| ACL-02            | Direct INSERT on review history granted to authenticated                          | L2    | pgtap-360             | "API roles have no direct control-table privileges"                                                                | KILLED                   |
| ACL-03            | Private review-state helper exposed to authenticated                              | L2    | pgtap-360             | "review private helpers are not callable by API roles"                                                             | KILLED                   |
| ACL-04            | Direct UPDATE on review history granted to authenticated                          | L2    | pgtap-360             | "API roles have no direct control-table privileges"                                                                | KILLED                   |
| SD-01             | Review RPC switched to SECURITY INVOKER                                           | L2    | pgtap-360             | "cash review RPC is SECURITY DEFINER with fixed empty search_path"                                                 | KILLED                   |
| SD-02             | Review RPC search_path not fixed                                                  | L2    | pgtap-360             | same as SD-01                                                                                                      | KILLED                   |
| SD-03             | Worker check-in RPC search_path not fixed                                         | L2    | pgtap-360             | "Worker check-in RPC is SECURITY DEFINER with fixed empty search_path"                                             | KILLED                   |
| RS-01             | Resume restored to the legacy regime-conditional rule                             | L2    | pgtap-10              | "same-shop Worker cannot resume a legacy shop"                                                                     | KILLED                   |
| RS-01b            | Same regression observed through the API                                          | L2    | session-api           | "same-shop Worker cannot resume a legacy session"                                                                  | KILLED                   |
| RS-02             | Wrapper shop binding removed only                                                 | L2    | session-api           | "foreign and unknown session transitions are externally identical"                                                 | KILLED (other assertion) |
| RS-03             | Wrapper and transition shop bindings removed                                      | L2    | session-api           | same anti-enumeration assertion                                                                                    | KILLED (other assertion) |
| RS-04             | Denied Worker resume silently returns instead of raising                          | L2    | pgtap-10              | "same-shop Worker cannot resume a legacy shop"                                                                     | KILLED                   |
| CI-01             | Check-in role gate widened to any active member (Owner token accepted)            | L2    | offline-ingestion-api | `device_binding_invalid` where `not_authorized` was required                                                       | KILLED                   |
| CI-02             | Revoked membership accepted for check-in                                          | L2    | offline-ingestion-api | "revoked Worker cannot advance freshness"                                                                          | KILLED                   |
| CI-03             | Shop binding removed from check-in membership lookup                              | L2    | offline-ingestion-api | `device_binding_invalid` where `not_authorized` was required                                                       | KILLED                   |
| CI-04             | Enrollment matched without its membership                                         | L2    | offline-ingestion-api | "a re-added membership cannot reuse old enrollment"                                                                | KILLED                   |
| CI-05             | Freshness time taken from the replaced head                                       | L2    | offline-ingestion-api | the accepted-result assertion (replacement rate-limited)                                                           | KILLED (other assertion) |
| CI-06             | Lower pass counter replaces newer head                                            | L2    | offline-ingestion-api | "delayed lower pass cannot replace the newer head"                                                                 | KILLED                   |
| CI-07             | Replay of stored check-in not recognized                                          | L2    | offline-ingestion-api | `check_in_identity_conflict`                                                                                       | KILLED                   |
| CI-08             | Sixty-second replacement bound removed                                            | L2    | offline-ingestion-api | "new head replacement is bounded to one per 60 seconds"                                                            | KILLED                   |
| CI-09             | Authority leak: review command reads the freshness head table                     | L2    | pgtap-360             | "only the Worker check-in writer names the freshness head table"                                                   | KILLED                   |
| CI-10             | Check-in accepts out-of-range or malformed claims                                 | L2    | offline-ingestion-api | claim boundary matrix; rejected calls leave existing head unchanged                                                | KILLED                   |
| CI-11             | Device label accepts control/format or ID-like text                               | L2    | offline-ingestion-api | control, U+200B, length and ID-like denials preserve the head                                                      | KILLED                   |
| TS-01             | Envelope not strict (arbitrary top-level payload)                                 | L3    | vitest-contract       | "rejects arbitrary payloads"                                                                                       | KILLED                   |
| TS-02             | Child reasons unbounded                                                           | L3    | vitest-contract       | "rejects arbitrary payloads"                                                                                       | KILLED                   |
| TS-03             | Typed parameters not strict (raw payload in params)                               | L3    | vitest-contract       | "keeps typed parameters closed"                                                                                    | KILLED                   |
| TS-04             | Identity-like digit guard removed                                                 | L3    | vitest-contract       | "rejects arbitrary payloads"                                                                                       | KILLED                   |
| TS-05             | Control-character guard removed                                                   | L3    | vitest-contract       | "keeps typed parameters closed"                                                                                    | KILLED                   |
| TS-06             | Attention identity pattern loosened                                               | L3    | vitest-contract       | "keeps typed parameters closed"                                                                                    | KILLED                   |

### Notes on the non-direct kills

- **CR-03, CR-07.** The mutant reaches a database backstop before the intended assertion. The backstop is the command-ledger uniqueness key and the revision CHECK constraint. Both are real protections, so the permanent test still fails for the dangerous case.
- **CR-19.** The mutant deletes the revision it has just inserted, so the first state assertion fails. The history assertion is not reached in that run.
- **RS-02, RS-03.** These were recorded as an expected survivor, which was wrong. Removing the wrapper's shop-scoped membership lookup breaks the anti-enumeration guarantee: a foreign Owner's denial becomes distinguishable from an unknown session. The shop scoping in the wrapper is therefore load-bearing, and the existing assertion protects it.
- **CI-05.** The mutant inherits the replaced head's time, so the replacement is rate-limited and the accepted-result assertion fails first. The explicit server-time assertion is not reached in that run.

### CR-01b correction-pass mutation

- **Historical result:** the initial harness removed the second check without racing a revocation. The first Owner check still denied Workers, so that run was recorded as `SURVIVED (explained)`.
- That initial classification is historical and superseded: the correction-pass race mutation is killed, and the current table status is `KILLED`.
- **Correction:** the permanent cash-concurrency fixture now blocks review at the shop lock after the unlocked Owner snapshot, revokes the Owner, and releases the blocker. It asserts exact `not_authorized`, no review row, no command result, and unchanged accounting.
- **Correction-pass mutation:** removing the locked re-check makes this test fail because the revoked Owner is accepted. CR-01b is now killed; it is not a surviving redundant-defense mutant.
- **Observed run:** the temporary mutant installed successfully, and `pnpm supabase:test:cash-concurrency` failed at the new race assertion with HTTP 200/`ACCEPTED` where exact HTTP 403/`not_authorized` was required. The canonical migration was then restored with `pnpm supabase:reset`.

## Inspection-only properties (PROVED BY INSPECTION)

Count: **5 properties proved by inspection**.

| Property                                                          | Basis                                                                                                                                                                 |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Activity actor is the authenticated Owner, never UI state         | Review row actor comes from `auth.uid()`, with a `actor_role = 'owner'` check and a composite membership foreign key. The cash-api provenance assertion is permanent. |
| Check-in freshness uses server time, never a device timestamp     | The check-in signature has no time parameter. Time is `clock_timestamp()` read under the lane lock and made non-decreasing.                                           |
| Check-in claims (app version, pending count, label) grant nothing | Claims are stored and returned. No authority path reads the head table (CI-09 guard).                                                                                 |
| Client cannot supply an accounting amount                         | The review signature has no amount argument. The existing pgTAP argument-name guard in `360` covers this.                                                             |
| Historical variance stays visible after review                    | The review writes only the review tables (CR-15 to CR-18 guard). Count and close accounting equality is asserted in `cash-api` (CR-09).                               |

## Not applicable

Count: **1 item not applicable**.

- Realtime or BroadcastChannel authority: no Sprint 12.0 path uses either.

## Permanent tests strengthened in this pass

- `scripts/cash-api.test.mjs`
  - Worker denial asserts status 403 and the `not_authorized` message.
  - Wrong-shop denial uses a real Owner of a different shop, not a random shop identifier. The random identifier was rejected by an existing shop-row check before the membership check ran, so it could not discriminate.
  - REVIEWED asserts `status = CLOSED`.
  - Review-state read is asserted for the Owner and denied for a Worker.
  - Superseded-count subject is refused with no revision written.
  - A zero-variance subject is refused. The fixture is a fresh zero-movement session with a zero counted basis, counted at its exact expected amount.
- `scripts/cash-api.test.mjs` (independent-review corrections)
  - U+0001, U+202E RIGHT-TO-LEFT OVERRIDE and U+200B ZERO WIDTH SPACE return exact `invalid_review_note`, with no review row or command result; the ordinary bounded note remains the positive control.
  - A V2 no-basis cash-count API fixture stores NULL expected cash and NULL variance; review returns HTTP 200 with terminal `REJECTED/no_expected_basis`, stores one immutable command result, replays that exact result, conflicts on changed request, creates no review row, and preserves the accounting snapshot.
  - A valid Owner membership is revoked before review; its still-authenticated token returns exact `not_authorized`, with no review/command row and unchanged accounting.
- `scripts/cash-concurrency.test.mjs`: aborted-attempt count is reviewable and closes on REVIEWED (frozen-design alignment).
- `scripts/cash-concurrency.test.mjs` (independent-review corrections): a shop-row barrier makes review block after the snapshot Owner check; revocation is observed before release; the locked re-check denies without history, command, or accounting effects. The canonical subject-lock race still returns one accepted revision and one stale result.
- `scripts/offline-ingestion-api.test.mjs`
  - Accepted replacement must take server receipt time, not the replaced head's time.
  - A re-added membership on the same device is denied `device_binding_invalid` and leaves the head unchanged. The block sits before any enrollment for the new membership exists.
- `scripts/offline-ingestion-api.test.mjs` (independent-review corrections): accepts minimum and maximum valid pass sequence, pending count, app version, and device-label values; rejects negative/out-of-range values, malformed app version, empty/overlength labels, control/format characters, and ID-like device-label text as exact `invalid_check_in`, preserving the existing head.
- `apps/web/vite.config.ts` and `apps/web/src/data/remote/sync-pull.ts`: check-in app version now comes from the web package metadata through a Vite build define; device label remains the truthful generic `Web browser` claim.
- `scripts/session-api.test.mjs`: wrong-shop Owner resume writes no state history.
- `supabase/tests/360_sprint_12_owner_control.test.sql`
  - Replaced the assertion that encoded the old aborted-attempt rule.
  - Added: review-state read is SECURITY DEFINER with fixed search_path; review private helpers are not callable by API roles; exact-set guard on which functions name the freshness head table; exact-set guard on which functions name the review history table; structural guard that review and review-state functions write no accounting, deposit, close or movement table.
  - Added a bounded structural assertion rejecting session row locks (`FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, and `FOR KEY SHARE`) while preserving the session identity query.
  - Fixed a defect in the file itself, described below.
- `packages/sync-contracts/src/owner-dashboard.test.ts`
  - The child-reasons assertion previously used an invalid reason code, so it threw for the wrong reason and could not discriminate the size bound. It now uses a valid code, with a ten-entry positive control and an eleven-entry negative.
  - Added: unknown keys inside typed parameters are rejected; control characters are rejected; the attention identity must be canonical.

## Defects in the review's own test infrastructure (investigated and corrected)

- **Suspected pgTAP silent-green behavior.** Investigation with a scratch probe showed a SQL error makes the existing runner exit non-zero. The runner itself was not changed. The repository correction was to the pgTAP `360` guard/test content: it now reads `prosrc` for plain functions in project schemas, avoiding the failing aggregate over `pg_get_functiondef`. CI-09 failed under the corrected permanent guard.
- **Zero-variance fixture.** The first attempt assumed an existing zero-variance count. The fixture now creates one deliberately.
- **Re-add membership test.** Placed earlier, it changed the state the later revoked-sale scenario depends on. It now runs at the point where the new membership has no enrollment. This interaction is the Sprint 10 membership-history ambiguity (a documented zero-effect LOW): preservation for a revoked actor selects the latest membership.
- **Asynchronous component assertions.** The full Vitest run exposed two tests that awaited a heading but immediately checked asynchronously loaded list rows. They now await the row/amount before checking the remaining content; no product UI behavior changed.

## Restore verification

- Database mutants: each of the seven patched definitions was checksummed against its baseline after every restore. The harness aborts on any mismatch, and all 48 runs completed.
- The independent-review CR-01b mutant was a separate targeted run after that harness pass; it was killed by the new race test, and the database was reset from the canonical 80-migration chain afterward.
- Grants and ACL changes: reverted with explicit statements. The final full regression, run after a clean reset, passed.
- Repository-file mutants (`TS-01` to `TS-06`): restored byte-exact. The harness recorded `restored=true` for each.
- Trigger disables inside mutant functions were scoped to one write and re-enabled. The database was reset before the final regression, so mutant-run fixture writes are not carried into it.
- `git diff --check`: clean. Nothing was staged, committed or pushed.

## Final regression (after clean `supabase:reset`)

| Command                                         | Result                                                                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `pnpm supabase:reset`                           | exit 0 (all migrations including `20261029010000`, plus seed)                            |
| `pnpm typecheck`                                | exit 0                                                                                   |
| `pnpm lint`                                     | exit 0                                                                                   |
| `pnpm format:check`                             | exit 0 after formatting the final closure edits                                          |
| `pnpm supabase:types:check`                     | generated types match the local schema                                                   |
| `pnpm test`                                     | 75 files passed, 2 env-gated skipped; 923 tests passed, 2 skipped; 15 Node guards passed |
| `pnpm supabase:test` (pgTAP, after clean reset) | 39 files, 2286 tests, PASS                                                               |
| `pnpm test:integration`                         | all 32 dedicated suites passed, including activation race and migration stop paths       |
| `pnpm supabase:test:cash-api`                   | exit 0                                                                                   |
| `pnpm supabase:test:cash-concurrency`           | exit 0                                                                                   |
| `pnpm supabase:test:offline-ingestion-api`      | exit 0 (rerun after formatting)                                                          |
| `pnpm supabase:test:session-api`                | exit 0                                                                                   |
| `git diff --check`                              | clean                                                                                    |

### Final closure verification

- `pnpm supabase:reset`: passed on the full 80-migration chain.
- `pnpm supabase:test`: 39 files, 2,286 assertions, PASS (includes strengthened `360`).
- `pnpm test:integration`: all 32 dedicated suites passed; migration-stop paths restored and verified 80 migrations.
- `pnpm test`: 75 files passed, 2 env-gated skipped; 923 tests passed, 2 skipped; all 15 Node guards passed.
- `pnpm supabase:types:check`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, and `pnpm build`: PASS.
- `pnpm supabase:test:cash-api`, `pnpm supabase:test:cash-concurrency`, and `pnpm supabase:test:offline-ingestion-api`: PASS after final fixture and command-result changes.
- The package-version build define was exercised by typecheck and production build; the sync-pull unit suite passed in `pnpm test`.
- `git diff --check`: clean; nothing staged, committed, or pushed.

Browser (Playwright) suites were not rerun, because no UI path changed.

## Residual gaps

- **Deposit, close and movement immutability** are covered structurally (CR-15 to CR-18), not behaviourally. The review point in the fixture has no deposit or close row to mutate.
- **Membership-history ambiguity** after re-add, a Sprint 10 zero-effect LOW, was observed again. Behaviour is unchanged; it is recorded here, not fixed.

## Verdict inputs

- No dangerous surviving mutant is unresolved. CR-01b was killed by the deterministic revocation race; RS-02 and RS-03 are killed by the anti-enumeration assertion.
- Temporary production mutations are fully restored, verified by checksum or byte-exact comparison.
- Permanent discriminating tests exist for every high-risk path in scope.
- Earlier cash-review eligibility and no-basis command-path defects were corrected to conform to the frozen design; their permanent tests pass.
- Focused and full regression are green.
- Nothing is staged, committed or pushed.
