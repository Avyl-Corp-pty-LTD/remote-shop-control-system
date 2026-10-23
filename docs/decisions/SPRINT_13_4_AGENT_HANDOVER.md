# Sprint 13.4 — Agent Handover (state at 2026-10-23)

Read this first. Then read the frozen design and the evidence files listed in §6.

## Closure update (2026-10-23)

The three acceptance contradictions RES-T2, RES-T5 and RC-T1 were resolved by the targeted amendment and disposable
verification recorded in [`SPRINT_13_4_THREE_CONTRADICTION_AMENDMENT_AND_FINAL_CLOSURE_REPORT.md`](../evidence/sprint-13-4-g3-handover/SPRINT_13_4_THREE_CONTRADICTION_AMENDMENT_AND_FINAL_CLOSURE_REPORT.md).
Use [`SPRINT_13_4_THREE_CONTRADICTION_ACCEPTANCE_AMENDMENT.md`](SPRINT_13_4_THREE_CONTRADICTION_ACCEPTANCE_AMENDMENT.md)
for the corrected acceptance criteria. The status and blocker list below describe the handover before this closure
update; final independent Sprint 13.4 acceptance remains outstanding.

INC-13.4-1 remains contained with its records preserved. Cleanup is a separate database-maintenance decision and is
not authorized or executed. The isolation guard remains required and passed its targeted regression checks.

## 1. What Sprint 13.4 is

The Worker and Owner UI for Sprint 13.3's accepted "operation resolution" backend. The authoritative spec is
`docs/decisions/SPRINT_13_4_WORKER_OWNER_UI_TECHNICAL_DESIGN.md`. It is FROZEN at SHA-256
`c5f719aa06c34db634fcdbc99c9e23ec1012e79e3a4212dddecc61a7998098bb`. Do not edit it without explicit
authorisation.

- **Worker (offline-first tablet):**
  - saved items, with status from a shared settlement classifier;
  - a detail screen at `/worker/saved/:operationId`;
  - "Send to Owner" for LOCAL_RECOVERY rows (recovery claims).
- **Owner (online):**
  - an Attention list with `?item=` deep links;
  - a ResolutionPanel offering verify, acknowledge, withdraw and resend;
  - a read-only refund panel, a Home refund tile and Activity copy.
- **Core mechanics:**
  - a durable command journal in Dexie v16 (`resolutionCommandAttempts`), with send tokens, a 15 s lease, write-once evidence, integrity faults, and "send the same request again";
  - a frozen-envelope transport;
  - an outcome classifier with send classes A/B1/B2/C/D/E;
  - sticky observation faults;
  - same-refresh projection.

## 2. Status

Implementation is complete. Phases 0–9 are done. The verdict is **BLOCKED** on four frozen-design or
authorisation items (§4). Nothing is staged, committed or pushed (and must not be).

## 3. Where things are

**Shared packages**

- `packages/sync/src/settlement.ts`: the classifier. Also `projection.ts` (with `buildDeviceProjection`), `projection-primitives.ts` and `model.ts`.
- `packages/sync-contracts/src/owner-dashboard.ts`: fail-visible parsers and the refund tasks schema. Also `owner-refund-compat.ts`.

**Web app — journal, transport and adapters**

- Journal: `apps/web/src/data/local/resolution-journal.ts`, plus `sha256.ts` and `device-sequence.ts`.
- Observations and faults: `apps/web/src/data/local/resolution-observation.ts`.
- Transport: `apps/web/src/data/remote/resolution-transport.ts`.
- Domain modules in `apps/web/src/features/resolution/`:
  - `outcome.ts`
  - `presentation.ts`
  - `attempt-copy.ts`
  - `worker-presentation.ts`
  - `worker-claim.ts`
  - `owner-commands.ts`
  - `resolution-subject.ts`
  - `tablet-reference.ts`
  - `use-attention-search.ts`

**Web app — screens and coordination**

- Worker: `apps/web/src/routes/worker/saved-item-data.ts`, `WorkerSavedItemPage.tsx`, `SavedItemChip.tsx` and `WorkerHomePage.tsx`.
- Owner: `apps/web/src/routes/owner/ResolutionPanel.tsx`, `AttentionItemViews.tsx` and `OwnerPages.tsx` (the Attention page host).
- Coordination: `apps/web/src/offline/projection-coordinator.ts`.

**Tests**

- Unit and UI tests sit next to each source file (`*.test.ts(x)`).
- Gated disposable suite: `apps/web/src/features/resolution/resolution-client-stack.integration.test.ts` (8 tests). Run it with `pnpm supabase:test:resolution-client-stack`.
- DRIFT suite: `apps/web/src/data/remote/owner-dashboard-refund-contract.integration.test.ts`.
- E2E specs:
  - `tests/e2e/owner-resolution.spec.ts`
  - `tests/e2e/owner-resolution-two-tab.spec.ts` (E2E-T4: J-T44/46/49/52/56)
  - `tests/e2e/owner-refund-visibility.spec.ts` (E2E-T3)
  - `tests/e2e/worker-saved-item.spec.ts`
  - support module `tests/e2e/support/owner-resolution-browser.ts`
- Isolation guard: `tests/e2e/support/disposable-target.ts`, tested by `apps/web/src/test/e2e-disposable-target.test.ts`.

## 4. Remaining blockers (decisions needed; do not "fix" by weakening assertions)

1. **RES-T2.** Under the accepted 13.3 classifier, no sale can close by an approved count alone: it always also carries an unresolved money or "unknown" row. The test asserts the observed behaviour. The frozen requirement needs a design decision.
2. **RES-T5.** The "residue-free verified claim match" cannot be created by a Worker claimant. A Worker non-till expense is `not_authorized`, and Owner claims are deferred (DQ-9). The residue branch, which stays unresolved per L-04, passes.
3. **RC-T1.** PostgREST v14 transparently retries 40001. The client never sees class D, and an aborted request can commit later. This is classification B (commit outcome unknown); the client handles it safely as E and the resend replays. The frozen RC-T1 wording needs re-specification, or the server would need a non-retried SQLSTATE (a 13.3 change). Both need authorisation.
4. **INC-13.4-1.** An older E2E smoke test wrote one auth user, one shop, one membership, a credit policy and a session counter into the **working** RCSS DB. It is now contained by the guard. Cleanup has NOT been done; it needs authorisation. See the proposal (Option A: quarantine, recommended; Option B: removal).

## 5. How to verify (safe commands)

- **Non-mutating:**
  - `pnpm exec vitest run` — last result 2,567 passed, 12 skipped (gated);
  - `pnpm typecheck`;
  - `git diff --check`;
  - `pnpm exec eslint apps/web/src packages tests/e2e`.
- **Disposable stack only** (identity `7699717563723075621`; API 54441, DB 54442, workdir `/tmp/rcss-sprint133-replay-20261021-2`):
  - `RCSS_TEST_DB_SYSTEM_IDENTIFIER=7699717563723075621 pnpm supabase:test:resolution-client-stack`
  - `RCSS_TEST_DB_SYSTEM_IDENTIFIER=7699717563723075621 node scripts/with-disposable-supabase.mjs pnpm exec playwright test tests/e2e/<spec> --project=desktop-chromium`
- **Never:**
  - target the working RCSS stack (54331/54332, system id `7699070262237757477`) except read-only (`PGOPTIONS='-c default_transaction_read_only=on'`);
  - run the 48-suite aggregate;
  - stage, commit, push, deploy or activate;
  - touch AVYL or hosted databases;
  - reopen 13.3.
- **Baseline lint:** 7 known errors in untouched 13.3 `scripts/*.mjs` files. Leave them.

## 6. Key evidence files

- `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json`: the G3 baseline. Do not edit.
- `docs/evidence/sprint-13-4-g3-handover/full-implementation-edit-log.json`: final hashes, windows, re-issues and the incident. Refresh it if you change files.
- `docs/evidence/sprint-13-4-g3-handover/INC-13.4-1-incident-evidence-and-cleanup-proposal.md`
- `docs/decisions/SPRINT_13_3_FINAL_ACCEPTED_CONTRACT_AND_SPRINT_13_4_HANDOVER.md`: file ownership classes and coordinated files.

## 7. Recorded deviations (disclose in any acceptance report)

- **Journal design:** journal fingerprints use a synchronous SHA-256, because Dexie transactions can only await Dexie operations.
- **Worker UI:**
  - Worker dialogs use a `role="dialog"` overlay, following the existing Worker pattern; Owner dialogs are native `<dialog>`.
  - `readOwnWorkerSavedItems` (the startup page) is unchanged; Home uses the new `readOwnWorkerSavedItemStatuses`.
  - An "underivable" stock effect is treated conservatively: never "Confirmed", and no stock line is shown.
- **Copy:**
  - Copy for `refund_attempt_not_executed`, and the claim-facts labels, are new wording.
  - "Sending is available only while the shop is trading." is new wording.
- **Coordinated-file re-issues:**
  - `outbox-repository.ts`: `claimConflictId` allowlist entry;
  - `package.json`: two `supabase:test:*` scripts;
  - `run-gated-vitest.mjs` and `integration-suite-manifest.json`: the client-stack suite entry.
- **A11Y-T1:** the Worker pages have a pre-existing nested `<main>` (moderate severity). The test asserts zero serious or critical violations, as the design requires.
- **Pre-existing defect corrected (CLS-D6):** a verified product with no kind reference used to throw in the 13.3 builders; the classifier now clears it first.
