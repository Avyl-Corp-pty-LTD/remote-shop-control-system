# Sprint 12.1 Mutation-Style Self-Review Trace

Date: 2026-10-15

This is a narrow self-review of the cumulative Sprint 12.1 read-model changes.
Every Level 3 SQL mutant ran only against the local Supabase database. The
temporary function definition was restored byte-for-byte by the harness and
verified with `pg_get_functiondef` after each run. No production migration or
runtime source was changed by a mutant.

## Executed mutants

| ID         | Invariant and dangerous behavior                                     | Level | Permanent test                       | Expected failure                                              | Observed result                                                                                                                                                                       | Production changed? / restored?             | Status |
| ---------- | -------------------------------------------------------------------- | ----- | ------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------ |
| AUTH-01    | Allow any active membership to call Owner windows                    | 3     | `pnpm supabase:test:session-api`     | Worker matrix returns 200                                     | Denial assertion failed on 200                                                                                                                                                        | No / exact restore verified                 | KILLED |
| AUTH-02    | Remove target-shop scope from Owner helper                           | 3     | `pnpm supabase:test:session-api`     | Wrong-shop Owner matrix returns 200                           | Wrong-shop denial assertion failed on 200                                                                                                                                             | No / exact restore verified                 | KILLED |
| AUTH-03    | Ignore revoked membership state                                      | 3     | `pnpm supabase:test:session-api`     | Revoked Owner matrix returns 200                              | Revoked denial assertion failed on 200                                                                                                                                                | No / exact restore verified                 | KILLED |
| MONEY-01   | Count card cents as cash in mixed-tender Sales                       | 3     | `pnpm supabase:test:sales-api`       | Exact cash aggregate differs                                  | Populated canonical split assertion failed (6000 vs 39795)                                                                                                                            | No / exact restore verified                 | KILLED |
| MONEY-02   | Add one cent to Cash Expected                                        | 3     | `pnpm supabase:test:cash-api`        | Exact Expected/count/variance coherence differs               | Canonical linked-cents assertion failed (40150 vs 40149)                                                                                                                              | No / exact restore verified                 | KILLED |
| UNKNOWN-01 | Convert no-basis Cash Expected from null to text zero                | 3     | `pnpm supabase:test:cash-api`        | No-basis Owner RPC must preserve unknown Expected             | Actual `0` differed from expected null                                                                                                                                                | No / exact restore verified                 | KILLED |
| MONEY-03   | Add one cent to Credit outstanding                                   | 3     | `pnpm supabase:test:credit-read-api` | Exact canonical obligation-minus-repayment total differs      | Initially survived; strengthened canonical-source comparison then failed at one cent                                                                                                  | No / exact restore verified after both runs | KILLED |
| STOCK-01   | Truncate stock thousandths by a factor of ten                        | 3     | `pnpm supabase:test:inventory-api`   | Exact fractional receiving summary differs                    | Initially survived; strengthened canonical receiving comparison then failed (12900 vs 129000)                                                                                         | No / exact restore verified after both runs | KILLED |
| ACT-01     | Remove one source branch's pre-merge `LIMIT lim+1`                   | 3     | `pnpm supabase:test:session-api`     | Structural source-bound assertion fails                       | Activity source 9 bound assertion failed                                                                                                                                              | No / exact restore verified                 | KILLED |
| ATT-01     | Escalate a proven-no-effect rejection to CRITICAL                    | 3     | `pnpm supabase:test:sales-api`       | No-effect severity must be INFORMATIONAL                      | Actual CRITICAL differed from expected INFORMATIONAL                                                                                                                                  | No / exact restore verified                 | KILLED |
| ATT-02     | Downgrade online rejected possible-effect operation to INFORMATIONAL | 3     | `pnpm supabase:test:sales-api`       | Severity must remain ACTION REQUIRED                          | Actual INFORMATIONAL differed from expected ACTION REQUIRED                                                                                                                           | No / exact restore verified                 | KILLED |
| ATT-03     | Give all operation subjects one colliding canonical ID               | 3     | `pnpm supabase:test:sales-api`       | Operation parent identity must remain addressable             | Closing operation parent was missing under collision                                                                                                                                  | No / exact restore verified                 | KILLED |
| ATT-04     | Derive total count from current page only                            | 3     | `pnpm supabase:test:sales-api`       | >100 set count must exceed page length and parse              | Strict response parser rejected null count; populated pagination did not pass                                                                                                         | No / exact restore verified                 | KILLED |
| HOME-01    | Replace Home Today gross sales with a fixed value                    | 3     | `pnpm supabase:test:session-api`     | No-session Home gross sales remains null                      | Actual `999` differed from expected null                                                                                                                                              | No / exact restore verified                 | KILLED |
| SESSION-01 | Replace legacy opened-time fallback with business date               | 3     | `pnpm supabase:test:session-api`     | Mixed legacy/modern sequence changes                          | Actual RPC order differed from expected timestamp order                                                                                                                               | No / exact restore verified                 | KILLED |
| SESSION-02 | Remove immutable session-ID tie-break                                | 3     | `pnpm supabase:test:session-api`     | Same-time legacy sequence changes                             | Actual RPC order differed from deterministic ID order                                                                                                                                 | No / exact restore verified                 | KILLED |
| FRESH-01   | Change inclusive 15-minute CURRENT boundary to exclusive             | 3     | `pnpm supabase:test:session-api`     | Frozen comparator guard rejects `<`                           | Comparator assertion failed                                                                                                                                                           | No / exact restore verified                 | KILLED |
| FRESH-02   | Change inclusive 60-minute RECENT boundary to exclusive              | 3     | `pnpm supabase:test:session-api`     | Frozen comparator guard rejects `<`                           | Comparator assertion failed                                                                                                                                                           | No / exact restore verified                 | KILLED |
| ACT-02     | Drop ID tie-break before global Activity candidate limit             | 3     | `pnpm supabase:test:session-api`     | Global merge guard rejects unstable candidate selection       | Initially survived because the selected index happened to return tied rows in the expected order; after adding the pre-limit merge-order guard, the same mutant failed that assertion | No / exact restore verified after both runs | KILLED |
| ATT-05     | Let a reviewed cash variance suppress independent deposit variance   | 3     | `pnpm supabase:test:cash-api`        | Active nonzero deposit remains in attention after cash review | Independent deposit attention assertion failed                                                                                                                                        | No / exact restore verified                 | KILLED |
| ATT-06     | Keep REVIEWED cash variance in the open set                          | 3     | `pnpm supabase:test:cash-api`        | REVIEWED subject is absent from current attention             | REVIEWED absence assertion failed                                                                                                                                                     | No / exact restore verified                 | KILLED |
| ATT-07     | Suppress REOPENED variance as if it were closed                      | 3     | `pnpm supabase:test:cash-api`        | REOPENED subject returns to attention                         | REOPENED attention assertion failed                                                                                                                                                   | No / exact restore verified                 | KILLED |

Totals: 22 valid Level 3 mutants; 22 ultimately KILLED; 0 surviving. Three
mutants (Credit cents, stock thousandths, Activity global tie ordering) first
survived and were killed after permanent proof was strengthened.

## Proof by inspection plus existing populated tests

| Invariant                                              | Inspection / permanent evidence                                                                                                                                                                                         | Status               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Rejected operations do not become Sales                | Sales summary reads canonical `sales` joined to their canonical operations; populated Sales API test compares aggregates to accepted canonical Sales and rejected-operation fixtures                                    | PROVED BY INSPECTION |
| Cash, Stock, Credit, Attention unavailable is not zero | Home preserves explicit module status/quality; strict module contracts distinguish unavailable, unknown and available facts; contract tests reject invalid/unsafe shapes                                                | PROVED BY INSPECTION |
| No current session is not zero Today                   | Actual session API checks Sales and Home return `NO_CURRENT_BUSINESS_SESSION` and null Today money/count; HOME-01 killed a fixed-value mutant                                                                           | PROVED BY INSPECTION |
| Stock summary cannot return detail arrays              | Fixed summary contract and actual RPC key/shape assertions; exact receiving and fractional facts compared to canonical sources                                                                                          | PROVED BY INSPECTION |
| Credit and Attention privacy envelopes are closed      | Strict schemas reject extra keys; Home contract has only headline credit facts, and Credit detail uses bounded privacy-safe references                                                                                  | PROVED BY INSPECTION |
| Activity page cap and source bounds                    | Oversized requested limit is capped at 100; 658-event API pagination checks adjacent pages, no duplicates, full reachability and equal-time IDs; per-source and global pre-limit guards are mutated above               | PROVED BY INSPECTION |
| Attention grouping and independent closing blockers    | Populated API fixture asserts one operation parent with dependency/closing child reasons, and separately checks an independent blocker; total item set has unique canonical IDs and count equals deduplicated paged set | PROVED BY INSPECTION |
| Inactive selling risk vs negative-stock integrity      | Populated Stock/Attention API tests cover inactive low/out-of-stock suppression and preserve inactive negative integrity attention                                                                                      | PROVED BY INSPECTION |

## Test hardening in this pass

- `scripts/credit-read-api.test.mjs` independently derives outstanding and
  overdue totals from obligations and repayment allocations.
- `scripts/inventory-api.test.mjs` independently derives exact in-transit
  thousandths and receiving exceptions from purchase and receipt lines.
- `scripts/owner-dashboard-api.test.mjs` guards every Activity source cursor and
  pre-merge limit, the globally ordered candidate limit, inclusive freshness
  boundaries, and no-session Home/Sales semantics. Its legacy fixture uses
  conflicting timestamp and ID order, reverses insertion order for a tied pair,
  and verifies the actual Owner RPC.
- `scripts/cash-api.test.mjs` verifies a reviewed count does not suppress a
  nonzero deposit variance in a later active session, across the complete
  paginated attention set.

## Restoration

All executed SQL mutants were restored exactly by the temporary harness. Each
run compared the restored `pg_get_functiondef` with its captured original.
Invalid mutation setup attempts that failed before a behavior test ran are not
counted as mutants. No temporary production mutation remains; no mutant residue,
disabled assertion, or debug bypass was retained.

## TARGETED RE-REVIEW AFTER INDEPENDENT REVIEW

This section is separate from the FIRST PASS above. Every Level 3 mutation below
ran only in the local Supabase database. The harness restored and compared the
exact original function definition, then reran the focused suite green.

| ID        | Escaped target / invariant                    | Temporary mutation                                  | Permanent discriminating proof                                                | Observed failure                                                                                                                         | Restored                   | Status |
| --------- | --------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------ |
| TRR-H1-01 | Attention severity order                      | Make `openedAt` primary                             | `pnpm supabase:test:session-api` full-key page walk                           | Ordering/count assertion failed                                                                                                          | Exact; focused rerun green | KILLED |
| TRR-H1-02 | Attention category rank                       | Put time before category                            | `pnpm supabase:test:sales-api` grouped operation parent and ordering checks   | Operation parent ordering assertion failed                                                                                               | Exact; focused rerun green | KILLED |
| TRR-H1-03 | Full cursor key                               | Omit category from continuation tuple               | `pnpm supabase:test:sales-api` page walk                                      | Duplicate operation parent detected                                                                                                      | Exact; focused rerun green | KILLED |
| TRR-H1-04 | Canonical ID tie-break                        | Omit ID before bounded candidate limit              | `pnpm supabase:test:session-api` SQL guard for full cursor and pre-limit sort | Initially survived due the selected index's incidental order; after adding the full-key SQL guard, the same mutant failed that assertion | Exact; focused rerun green | KILLED |
| TRR-H1-05 | Stable synthetic `openedAt`                   | Use request `asOf` for missing-threshold subject    | `pnpm supabase:test:session-api` successive real RPC reads                    | Stable-openedAt assertion differed across reads                                                                                          | Exact; focused rerun green | KILLED |
| TRR-H2-01 | Uninitialised stock is not out of stock       | Remove `is_initialized` from out-of-stock aggregate | `pnpm supabase:test:session-api` populated Stock counts                       | `outOfStock` became 42 instead of 0                                                                                                      | Exact; focused rerun green | KILLED |
| TRR-H2-02 | Uninitialised stock has no selling-risk alert | Remove initialized-stock guard from W2/W3 source    | `pnpm supabase:test:session-api` Attention response                           | W2/W3 appeared for unknown stock                                                                                                         | Exact; focused rerun green | KILLED |
| TRR-H2-03 | Not-initialised summary count                 | Force `notInitialized` to zero                      | `pnpm supabase:test:session-api` Stock/Home assertions                        | `notInitialized` was 0 instead of 42                                                                                                     | Exact; focused rerun green | KILLED |
| TRR-H3-01 | Activity event machine codes                  | Uppercase session event code                        | `pnpm supabase:test:cash-api` real RPC parsed with `ownerActivityPageSchema`  | Schema rejected uppercase event types                                                                                                    | Exact; focused rerun green | KILLED |
| TRR-M1-01 | Home action badge                             | Count all open severities                           | `pnpm supabase:test:sales-api` mixed-severity fixture                         | Home badge differed from actionable total                                                                                                | Exact; focused rerun green | KILLED |
| TRR-M1-02 | Grouped severity totals                       | Count ACTION REQUIRED in CRITICAL                   | `pnpm supabase:test:sales-api` Attention total assertions                     | Severity/actionable relation failed                                                                                                      | Exact; focused rerun green | KILLED |
| TRR-M1-03 | Attention total beyond page                   | Cap `count` at requested limit                      | `pnpm supabase:test:sales-api` >100 fixture                                   | Total failed the >page-cap assertion                                                                                                     | Exact; focused rerun green | KILLED |
| TRR-M2-01 | Home quality precedence                       | Put INCOMPLETE ahead of NEEDS_ATTENTION             | `pnpm supabase:test:session-api` Home quality CASE guard                      | Frozen precedence guard failed                                                                                                           | Exact; focused rerun green | KILLED |
| TRR-M2-02 | Rejected Sale quality                         | Downgrade possible-effect rejection to INCOMPLETE   | `pnpm supabase:test:sales-api` populated rejected Sale summary                | Expected NEEDS_ATTENTION, received INCOMPLETE                                                                                            | Exact; focused rerun green | KILLED |
| TRR-M2-03 | Cash awaiting quality                         | Map incomplete Cash state to NEEDS_ATTENTION        | `pnpm supabase:test:session-api` Cash quality guard                           | Awaiting-operation state guard failed                                                                                                    | Exact; focused rerun green | KILLED |
| TRR-M2-04 | Open A6 quality outside CLOSING               | Require CLOSING for reconciliation quality          | `pnpm supabase:test:session-api` Stock quality guard                          | Ungated canonical reconciliation predicate guard failed                                                                                  | Exact; focused rerun green | KILLED |
| TRR-M3-01 | Cash/Stock possible-unsynced                  | Force shared helper false                           | `pnpm supabase:test:session-api` pending/stale Home facts                     | Expected possible-unsynced true, received false                                                                                          | Exact; focused rerun green | KILLED |
| TRR-M3-02 | Pending work signal                           | Ignore positive `pending_count`                     | `pnpm supabase:test:session-api` pending Home fixture                         | Expected possible-unsynced true, received false                                                                                          | Exact; focused rerun green | KILLED |
| TRR-M3-03 | Stock possible-unsynced independently         | Set only Stock flag false                           | `pnpm supabase:test:session-api` pending Stock/Home assertion                 | Stock possible-unsynced assertion failed while Cash remained unchanged                                                                   | Exact; focused rerun green | KILLED |
| TRR-M4-01 | Canonical reconciliation count                | Include superseded lines as required                | `pnpm supabase:test:inventory-api` comparison to `list_stock_reconciliation`  | Summary 2688 differed from canonical 187                                                                                                 | Exact; focused rerun green | KILLED |
| TRR-M5-01 | Credit headroom exactness                     | Add one cent to headroom                            | `pnpm supabase:test:credit-read-api` comparison to canonical position helper  | Actual 1 differed from canonical 0                                                                                                       | Exact; focused rerun green | KILLED |
| TRR-M5-02 | Recent Credit Sales filter                    | Include non-credit payments                         | `pnpm supabase:test:credit-read-api` exact recent Sale list                   | Cash Sale appeared in Credit results                                                                                                     | Exact; focused rerun green | KILLED |
| TRR-M5-03 | Credit eligibility reason                     | Return a generic wrong code                         | `pnpm supabase:test:credit-read-api` canonical customer comparison            | Wrong reason differed from canonical reason                                                                                              | Exact; focused rerun green | KILLED |
| TRR-M6-01 | Negative-stock episode identity               | Drop episode movement ID                            | `pnpm supabase:test:inventory-api` episode-opening fixture                    | Expected canonical episode ID was absent                                                                                                 | Exact; focused rerun green | KILLED |
| TRR-M6-02 | Episode openedAt                              | Use latest negative movement time                   | `pnpm supabase:test:inventory-api` same-episode movement fixture              | Stable episode timestamp changed                                                                                                         | Exact; focused rerun green | KILLED |
| TRR-M6-03 | New episode after recovery                    | Always select first crossing                        | `pnpm supabase:test:inventory-api` recovery/re-entry fixture                  | Second episode returned first movement ID                                                                                                | Exact; focused rerun green | KILLED |
| TRR-M7-01 | Malformed payment effect risk                 | Bypass array-type guard                             | `pnpm supabase:test:sales-api` object/string/null payment fixtures            | Malformed payload became POSSIBLE_PHYSICAL_GOODS instead of UNKNOWN_EFFECT                                                               | Exact; focused rerun green | KILLED |
| TRR-M8-01 | Needs-attention blocker folding               | Fold closing child only for awaiting operations     | `pnpm supabase:test:sales-api` needs-attention and rejected blockers          | Required closing child reason was missing                                                                                                | Exact; focused rerun green | KILLED |
| TRR-M8-02 | Rejected blocker folding                      | Exclude rejected operations from child reasons      | `pnpm supabase:test:sales-api` rejected blocker fixture                       | Required closing child reason was missing                                                                                                | Exact; focused rerun green | KILLED |
| TRR-M8-03 | Awaiting-dependency blocker folding           | Exclude awaiting operations from child reasons      | `pnpm supabase:test:sales-api` dependency/closing fixture                     | Expected both dependency and closing child reasons; closing reason was absent                                                            | Exact; focused rerun green | KILLED |
| TRR-M8-04 | Independent closing blocker                   | Suppress closing prerequisite source                | `pnpm supabase:test:cash-api` independent blocker fixture                     | Independent A3 parent was missing                                                                                                        | Exact; focused rerun green | KILLED |

Targeted re-review totals: 31 valid Level 3 mutants; 31 KILLED; 0 SURVIVED.
Two initially surviving mutants (Attention ID tie-break and non-credit Sale
inclusion) led to stronger permanent checks/fixtures and were killed on rerun.
One attempted W5 request-time mutation was interrupted after it destabilized the
large cursor walk; it is explicitly not counted. The stable I1 mutation above
provided the valid openedAt discriminator instead. One Sales mutation setup
anchor did not match and is likewise not counted.

### Targeted proof by inspection

| Invariant                                 | Permanent evidence                                                                                                          | Status               |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Live Activity contract gate               | `cash-api.test.mjs` parses actual Activity RPC pages with `ownerActivityPageSchema`; event type case failure is shown above | PROVED BY INSPECTION |
| No-effect rejection remains Activity-only | `sales-api.test.mjs` asserts the operation is absent from open Attention and remains in canonical operation Activity        | PROVED BY INSPECTION |
| Zero variance is not an open review       | `cash-api.test.mjs` parses the real Cash RPC and asserts `NOT_APPLICABLE`; rejected review writes no review row             | PROVED BY INSPECTION |
| Activity actor provenance                 | Activity branches read stored actor role or use neutral `unknown`; no current Owner lookup supplies provenance              | PROVED BY INSPECTION |
| No-session windows are not available-zero | Real Owner Session/Sales API parses no-session RPC payloads; no-session Today metrics are null                              | PROVED BY INSPECTION |

Permanent tests strengthened during targeted re-review:

- `scripts/owner-dashboard-api.test.mjs`: assert Attention's full cursor and
  pre-limit key; enforce Home precedence, Cash awaiting quality and ungated
  Stock reconciliation quality; existing actual-RPC fixtures cover unknown
  stock, pending work and all-session pagination.
- `scripts/sales-api.test.mjs`: assert rejected possible-effect Sales set
  `NEEDS_ATTENTION` quality while remaining excluded from gross sales.
- `scripts/credit-read-api.test.mjs`: compare customer headroom and eligibility
  with the canonical Credit state helper; create a non-credit Sale so the
  Credit-only filter is discriminating.

No production migration or runtime source was changed in the targeted
re-review. Temporary database functions were restored exactly, and every valid
mutant's focused test passed after restoration.

## N1–N5 CLOSURE MUTATIONS

This final section records only the five findings from the narrow correction
pass. It does not replace or alter the FIRST PASS or TARGETED RE-REVIEW totals
above. One N3 predicate mutant initially survived because the older fixture
also had a later count line that independently superseded the discrepancy. The
fixture was isolated to make `inactive_zero_expected` the only later evidence;
the same mutant then failed the exact line-state assertion. One first N4
mutation attempt changed the child-reason filter instead of the aggregate I1
predicate and is not counted. One N5 filter attempt was rerun after moving the
structural guard behind the populated result assertion so the payload equality
test itself discriminates the filter.

| ID    | Finding / invariant                                                | Mutation                                                     | Permanent proof and intended failure                                                | Observed failure                                                                                      | Restored                                                                                      | Status |
| ----- | ------------------------------------------------------------------ | ------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------ |
| N1-01 | No-effect rejected Sale does not poison Cash quality               | Remove the effect-risk exclusion from Cash quality           | Owner RPC rejected service-only Credit Sale; expected Cash quality assertion        | Cash returned `NEEDS_ATTENTION`; Attention remained absent and Activity retained `operation.rejected` | Exact RPC definition restored; Owner API rerun green                                          | KILLED |
| N2-01 | `pending_investigation` remains an A6 parent                       | Restrict A6 source to `pending`                              | Inventory API blocked discrepancy page-walk; expected one canonical parent          | Parent count was 0 for the blocked discrepancy                                                        | Exact RPC definition restored; Inventory API rerun green                                      | KILLED |
| N2-02 | Blocked discrepancy reason remains distinct                        | Replace blocked child reason with ordinary unresolved reason | Inventory API child-reason assertion                                                | `stock_discrepancy_blocked` child reason was absent                                                   | Exact RPC definition restored; Inventory API rerun green                                      | KILLED |
| N3-01 | Owner summary does not use full historical reconciliation          | Replace bounded helper with `list_stock_reconciliation`      | pgTAP 370 structural guard on Stock, Attention and Home composition                 | Bounded shared-read assertion failed                                                                  | Exact RPC definition restored; Owner-read pgTAP file passed                                   | KILLED |
| N3-02 | Inactive-zero exclusion supersedes the exact older line            | Change the canonical exclusion predicate                     | Isolated Inventory API count pair; expected the exact older line to be `superseded` | Mutant returned `pending` for that exact line                                                         | Exact helper restored; Inventory API rerun green                                              | KILLED |
| N4-01 | Uninitialised thresholdless stock does not create I1               | Remove `is_initialized` from the I1 aggregate predicate      | Owner RPC before-initialisation Attention assertion                                 | I1 appeared before stock initialization                                                               | Exact RPC definition restored; Owner API rerun green; post-initialization I1 remains asserted | KILLED |
| N5-01 | Recent Credit Sales do not sort all tender history before limiting | Join/aggregate all credit payments before `LIMIT 20`         | Credit API structural guard after the populated exact-list proof                    | Full-history aggregate/sort shape matched the forbidden pattern                                       | Exact helper restored; Credit API rerun green                                                 | KILLED |
| N5-02 | Recent list contains only Credit-tender Sales                      | Change per-Sale tender probe from credit to cash             | 120-Sale mixed fixture exact newest-20 list                                         | Returned cash Sales differed from the canonical newest 20 Credit Sales                                | Exact helper restored; Credit API rerun green                                                 | KILLED |
| N5-03 | Recent Credit Sales are newest-first                               | Reverse the returned JSON array                              | 120-Sale mixed fixture exact ordered list                                           | Returned list was the reverse of the expected newest-first order                                      | Exact helper restored; Credit API rerun green                                                 | KILLED |

N1–N5 closure totals: 9 valid mutants; 9 ultimately KILLED; 0 unexplained
survivors. Invalid mutation setup attempts are excluded from this count.

## N9 FINAL CLOSURE MUTATIONS

Provenance clarification: the N9 implementation is in the existing cumulative,
untracked Sprint 12.1 migration `20261030010000_sprint_12_owner_read_models.sql`.
It is not present in HEAD and remains part of the uncommitted Sprint 12 work. No
new migration was added for N9. The earlier “no production SQL/runtime changes
were required” wording means that the immediately preceding correction pass
needed no additional SQL change after the implementation was already present in
that migration; it did not mean that the cumulative worktree contained no SQL
implementation.

A diagnostic mutation that only removed the resumed-attempt predicate did not
recreate the reviewed defect: the bounded candidate result still retained the
older line through another candidate path. It is not counted as a valid
dangerous mutant. The exact prior regression—using the newest valid count as
the sole Owner reconciliation scope—was then installed and killed by the
behavioral fixture.

| ID    | Invariant                                                               | Exact mutation                                                                               | Permanent behavioral proof / intended assertion                                                                   | Observed failure                                                                                                                          | Restored                                                        | Status |
| ----- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------ |
| N9-01 | A resumed/aborted newest count cannot hide an older pending discrepancy | Replace bounded candidate selection with nonzero lines from only the newest valid shop count | Inventory API aborted-attempt fixture; expected exactly one older `stock_discrepancy:<count>:<product>` A6 parent | Public canonical projection still had both lines `pending`; bounded result had only the newer count; A6 assertion received 0 instead of 1 | Exact candidate selector restored; focused Inventory API passed | KILLED |
| QP-01 | Home `NEEDS_ATTENTION` outranks `INCOMPLETE`                            | Move the Home `INCOMPLETE` branch ahead of `NEEDS_ATTENTION`                                 | Real competing-state Home RPC fixture; expected `NEEDS_ATTENTION` while Stock is `INCOMPLETE`                     | Home returned `INCOMPLETE`; the RPC assertion expected `NEEDS_ATTENTION`                                                                  | Exact CASE order restored; focused Owner API passed             | KILLED |

After restoration, the Inventory API proof also passed the opposite
successful-supersession case and deep-equal unresolved reconciliation output
against the shared canonical projection. The boundedness guard still verifies
the Owner helper candidate-domain path and its indexed latest-applicable count
lookup; no public full-history reader was introduced. The separate Home fixture
continues to prove `UNKNOWN` outranks `NEEDS_ATTENTION` behaviorally.

N9 final closure totals: 2 valid mutants; 2 KILLED; 0 unexplained survivors.
The clause-only diagnostic attempt above is excluded as an insufficient mutant
setup, and is not included in these totals.

## N10/N11 FINAL TWO-MUTANT CLOSURE

Each mutant was applied to the migration source, followed by `supabase db reset` and the permanent suite. The source was then restored from a saved copy; its SHA-1 was verified identical to the pre-mutation file before the next step.

| ID     | Finding                                                                      | Invariant                                                                                              | Exact mutation                                                                                                                                                                                                                       | Permanent test                                                                            | Expected failing assertion                                                          | Observed failure                                                                                                                                                         | Restore                                                                                                                     | Status |
| ------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------ |
| N10-01 | Bounded and canonical supersession treated every scope exclusion as evidence | Only an `inactive_zero_expected` exclusion supersedes an older discrepancy; `not_initialized` does not | Removed `and x.exclusion_reason='inactive_zero_expected'` from the exclusion branch of `private.stock_supersession_evidence`                                                                                                         | Inventory API `not_initialized` fixture (isolated shop) via `inventory-api.test.mjs`      | Canonical older line expected `pending` after a later `not_initialized` exclusion   | `AssertionError: canonical reconciliation keeps the older discrepancy pending after a not_initialized exclusion` — actual `superseded`, expected `pending`               | Exact source restored (hash verified); reset; Inventory API passed, including the `inactive_zero_expected` positive fixture | KILLED |
| N11-01 | `countState` derived from the unresolved-only Owner set                      | `countState` is derived from the full one-count canonical projection, never the unresolved-only set    | In `owner_stock_summary`, derived count state from the matching document in `reconciliation_doc` (unresolved-only) instead of `private.stock_reconciliation_counts(shop, array[count_id])`; absent document defaulted to `SUBMITTED` | Inventory API Stock lifecycle fixture; pgTAP `370_sprint_12_owner_reads` definition guard | Live `owner_stock_summary.countState` expected `RECONCILED` after all lines decided | `AssertionError: countState reads terminal canonical lines, which the unresolved Owner set omits` — actual `SUBMITTED`, expected `RECONCILED`; pgTAP test 10 also failed | Exact source restored (hash verified); reset; Inventory API and pgTAP passed                                                | KILLED |

The earlier lifecycle steps (`NO_CLOSING_IN_PROGRESS`, `NOT_SUBMITTED`, `SUBMITTED`, `RECONCILIATION_REQUIRED`) and `BLOCKED` passed under N11-01, as expected: pending lines are in the unresolved set. Only the terminal `RECONCILED` state discriminates, which is why the fixture decides every line.

`DISCREPANCY` is accepted by design: it is unreachable through the live current Stock summary under the current V1 lifecycle (the current CLOSING attempt's count always has the shop's highest ordinal, so none of its lines can be superseded). The rule stays in the contract and is tested against the real canonical superseded-count document and pgTAP priority cases. No live `DISCREPANCY` is emitted or fabricated.

N10/N11 final closure totals: 2 valid mutants; 2 KILLED; 0 SURVIVED.
