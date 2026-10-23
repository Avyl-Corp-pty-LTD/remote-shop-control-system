# Sprint 13.4 — Worker/Owner UI: Technical Design (Rev 5)

**Status (2026-10-22):** Design only. **Implementation is NOT authorised.** Sprint 13.3 is still under final
independent correction and acceptance; every part of this design that depends on a 13.3 contract is gated on local
Sprint 13.3 acceptance and a frozen contract handover (§17.2). Revision 2 resolved the review blockers RV-01…RV-09 and
DQ-1 and adopted the MC-1…MC-6 dispositions (§13.6). Revision 3 made the targeted corrections R2-01…R2-04 and
recorded F-10 as a confirmed Sprint 13.3 defect. Revision 4 resolves the final review findings R3-01 (attempt-level
outcome certainty), R3-02 (send ownership and response fencing) and R3-03 (intentional oracle differences). Revision 5
corrects the two design-freeze blockers of the Revision 4 review, R4-01 (stale send status) and R4-02 (journal
evidence immutability and the terminal outcome matrix), and its three drafting corrections R4-N1 (G3 manifest location
and oracle hash), R4-N2 (J-T50 event model) and R4-N3 (`NOT_SENT` proof). The R4 identifiers are assigned by this
document for traceability. All other accepted content is unchanged.

**Repository policy:** Sprint 13 remains uncommitted until expressly authorised. Sprint 13.4 implementation never
requires or performs a commit.

**Developer:** AVYL Digital Labs. **Product:** Remote Shop Control System (RCSS).

**Revision history (non-normative):**

| Rev | Date | SHA-256 | Summary |
|---|---|---|---|
| 1 | 2026-10-22 | `1f8477003438c41295274df58729673598d3250e6299978001c50d0473ff4d29` | First complete investigation and design |
| 2 | 2026-10-22 | `edd905af33222279543aaf4f250c7ec66a2d0a8ddb6be6bbb67602daef516de8` | Durable command journal and same-envelope resend (RV-01); persistent integrity faults (RV-02); one shared settlement classifier for Worker status and projection clearing (RV-03); F-2 confirmed as a 13.3 acceptance dependency (RV-04); refund contract drift and fail-visible parsing (RV-05); bounded Attention deep-link search (RV-06); evidence moved to a later slice (RV-07); claim adapter hardening and added tests (RV-08, RV-09); DQ-1 recovery code adopted; new finding F-10 (dual-subject Worker observations) |
| 3 | 2026-10-22 | `35d58f186525408f38e5d03c19ef43c889b5a17cfc786940ec63229c1ad60cb9` | R2-01 dependency model without any commit requirement and with file ownership windows (§17.2); R2-02 outcome taxonomy A–E and trusted database error contract (§8.5); R2-03 complete settlement classifier, effective-observation selection and same-refresh application (§8.3.1, §9.4); R2-04 journal test completeness and atomic sequence coordination across the outbox and both journals (§11.2, §16.4); F-10 recorded as CONFIRMED EXISTING DEFECT — OWNER: SPRINT 13.3; refund link suppression and non-selectable placeholders (§12.1) |
| 4 | 2026-10-22 | `fc579e398e86c0bc1e7fffe9c5fafac60854ba73378ecc13cb5c17abeba6b4b4` | R3-01 attempt-level outcome certainty with a per-send uncertainty ledger and allow-list corrected against raise sites (§8.5, §11.2); R3-02 monotonic send tokens, owner-only lease release and token-fenced result recording (§11.2.2–§11.2.4); R3-03 intentional oracle differences and oracle independence (§16.2.1); J-T29/J-T30 wording, BLD-T1, J-T36…J-T55, E2E-T4 |
| 5 | 2026-10-22 | this file (predecessor: Rev 4 `fc579e39…b6b4b4`) | R4-01 send status bound to the current send token, reset on every new send, `result_not_recorded` only for the current send (§8.5.1, §8.5.4, §11.2, §11.2.3); R4-02 write-once send evidence, complete terminal outcome matrix, persisted terminal evidence and append-only first-fault-preserving journal integrity faults (§11.2.3, §11.2.5, §11.2.6); R4-N1 G3 manifest path and explicit oracle SHA-256 field (§16.2.1, §17.1); R4-N2 J-T50 event model; R4-N3 `NOT_SENT` only on proven synchronous pre-submission failure; J-T16, J-T42, J-T50, J-T52, E2E-T4 updated; J-T56…J-T73, W-T19, O-T37 added |

The independent review records are not stored in this repository. Revisions 2–5 apply the review findings and
dispositions exactly as stated in their assignments; Appendix B maps the Revision 2 findings, Appendix C the
Revision 3 and Revision 4 corrections and Appendix D the Revision 5 corrections to the sections changed.

**Labels used throughout:**

| Label | Meaning |
|---|---|
| **[APPROVED]** | A frozen or approved decision in an existing record (cited), or an approval stated in the Revision 2 assignment. Not reopened. |
| **[EXISTING]** | Verified in the current repository source (cited by path and line). |
| **[PROPOSED]** | A normal technical design decision made by this document, justified by repository evidence. |
| **[PROPOSED — AWAITING APPROVAL]** | A product/UX decision that repository evidence cannot justify on its own. Listed in §19. |
| **[MISSING CAPABILITY MC-n]** | An approved workflow that cannot be built on the current API; disposition in §13.6. Not implemented. |
| **[FINDING F-n]** | A defect or contract gap discovered during investigation or review (§3.6). |
| **[13.3 DEPENDENCY]** | Must be satisfied inside Sprint 13.3 correction/acceptance before the dependent 13.4 phase starts. |

---

## 1. Executive summary

Sprint 13 made operational uncertainty a first-class canonical concept: append-only resolution records with
verified / acknowledged / unresolved tiers (13.3), preserved device LOCAL_RECOVERY claims (13.3 D6), private
supplementary evidence (13.1), and append-only corrections and refunds (13.0C, 13.2B). None of it is visible in the
UI yet: the 13.3 client adapters (`apps/web/src/data/remote/operation-resolution.ts`,
`apps/web/src/data/local/resolution-observation.ts`) exist but no screen calls them, and no screen calls any
correction, refund or evidence RPC.

Sprint 13.4 makes this uncertainty **understandable and actionable** without inventing authority or proof:

- **Owner:** the existing Attention page (`/owner/attention`) gains a **Resolution panel** for C1/A1 operation items
  and `local_claim:` items. It shows the latest canonical resolution record row by row, and lets an active Owner
  record a canonical check (`resolution.verify`), an acknowledgement (`resolution.acknowledge`) or a withdrawal
  (`resolution.withdraw`). Every command is a **durable journal attempt** with an immutable operation id, device
  sequence and payload; an uncertain send is resolved only by **re-sending the same request** after explicit Owner
  confirmation, and a conclusively rejected request (including `resolution_seq_stale`) can never be re-sent as a new
  decision (§11). Acknowledgement is always "Owner acknowledged — not verified".
- **Worker:** the existing Home "Your saved items" list and a new **Saved item detail** screen show each item's
  status. Status is derived from the **same pure settlement classifier that decides projection clearing** (§8.3), so
  a label such as "This tablet no longer counts it" is true exactly when the projection stopped counting it. A Worker
  can send a LOCAL_RECOVERY item to the Owner as a recovery claim through the same durable journal, using a
  deterministic human locator code such as `7F3A91-000042` that carries no authority (§11.6). Conflicting or
  regressing canonical observations raise a **persistent integrity fault** that survives reload and is never cleared
  automatically (§9.3).
- **Shared:** a presentation layer that maps exact backend names to labels, copy and permitted actions; fail-visible
  parsing so an unrecognised attention or activity value is shown as an unrecognised item instead of crashing or
  disappearing (§12.1).

Findings that shape the plan (§3.6):

1. **F-1 (HIGH, client contract drift):** the strict client schemas reject the refund items and events the 13.2B
   migration already emits. Phase 0 aligns the contract, adds **server-derived drift tests** and per-item
   fail-visible parsing.
2. **F-2 (HIGH) — CONFIRMED BACKEND DEFECT — SPRINT 13.3 ACCEPTANCE DEPENDENCY:** operation-subject evidence intents
   cannot succeed. Evidence UI is no longer in 13.4 (RV-07).
3. **F-10 (HIGH) — CONFIRMED EXISTING DEFECT — OWNER: SPRINT 13.3:** `worker_resolution_observations` returns an
   operation-subject observation and a claim-subject observation for the same `operationId` without canonical
   subject identity, and the client collapses them. A persistent integrity fault (RV-02) must not ship until the
   reader returns `subjectKind` and `subjectId` and the client keys observations by that identity (§9.4).
4. **F-3, F-11 … F-15 (MEDIUM/LOW, client):** stale-sequence classification, non-sticky faults, claim adapter
   without abort/timeout, a registration helper without a LOCAL_RECOVERY guard, the coordinator's same-refresh double
   merge (F-14) and database provenance assumed for any error object (F-15) — all fixed by this design in client code.

Command outcomes are classified into five classes (§8.5): confirmed accepted, confirmed rejected, trusted conclusive
database rejection, retryable stale-state conflict, and unknown. Every unknown outcome keeps the attempt SUBMITTED with
its frozen request, and is never described as "nothing was changed". Status copy belongs to exactly one send: every
new send clears the previous send's signal, so a later send never inherits an earlier "not saved". Each send's
evidence is write-once. A contradictory authoritative response never overwrites the first terminal result; it is kept
as a durable, append-only journal integrity fault (§11.2.3–§11.2.6).

Missing readers are disclosed and dispositioned (MC-1…MC-6). Sprint 13.4 remains shippable in reduced form: latest
record only (no history), no evidence UI, no refund/correction actions, no linked-operation acknowledgements.

**Readiness:** ready for final targeted confirmation of Revision 5. Implementation remains unauthorised. Every phase
requires authorisation (G1), local Sprint 13.3 acceptance including the F-10 correction (G2), a frozen-contract
handover (G3) and single-owner windows for the shared files it edits (G4, §17.2). No phase requires or performs a
commit.

---

## 2. Scope and explicit non-goals

### 2.1 Mandatory Sprint 13.4 scope

| ID | Item | Roles |
|---|---|---|
| S-1 | Refund contract alignment for Home `refundLifecycle`, Attention `actionRoute`, `canonicalRef` kinds and `saleId`, all refund reason codes and Activity kinds; server-derived drift tests; fail-visible item parsing (F-1, RV-05) | Owner |
| S-2 | Shared presentation-state derivation for operations, resolutions, claims and command outcomes | Both |
| S-3 | Owner Resolution panel inside Attention for `operation:` (C1/A1) and `local_claim:` items | Owner |
| S-4 | Owner resolution commands (verify, acknowledge, withdraw) on the durable command journal with same-envelope resend (RV-01) | Owner |
| S-5 | Corrected copy for 13.3 child reasons | Owner |
| S-6 | Activity copy for resolution, claim and refund events | Owner |
| S-7 | Shared pure settlement classifier used by projection builders **and** Worker status (RV-03) | Both (shared package) |
| S-8 | Worker saved-item status and Saved item detail screen, including generic operation-type labels | Worker |
| S-9 | Worker LOCAL_RECOVERY → recovery claim submission on the durable journal, with tablet reference (DQ-1, RV-08) | Worker |
| S-10 | Persistent integrity faults `resolution_regression_observed` and `resolution_observation_conflict` (RV-02) | Worker |
| S-11 | Read-only refund lifecycle visibility (Attention detail, Home tile) | Owner |
| S-12 | Bounded `?item=` deep-link search through paginated Attention results (RV-06) | Owner |
| S-13 | Accessibility, responsive, offline, security and contract tests for all of the above | Both |

### 2.2 Deferred to later slices (not in Sprint 13.4)

| Slice | Content | Entry criteria |
|---|---|---|
| **Evidence slice** | Worker claim photo (`local_recovery_claim_support`/1); operation-subject evidence (`operation_resolution_support`/2); Owner evidence list, view, review, revoke | F-2 closed in 13.3; MC-3 Owner evidence reader delivered; a dedicated persistent upload journal (request id, evidence id, object path, expiry, upload and finalize state); safe finalize retry; evidence visibility rules; privacy and cross-tenant access tests (§10.4) |
| **Refund/correction slice** | Refund authorisation, cancel, execution tasks (start/report/finalise), sale correction entry, `correction_support` evidence | MC-6 readers; contracts in §12.3 |
| **Resolution history** | Full per-subject timeline | MC-2 |
| **Linked acknowledgements** | `corrected_by_separate_command` with 1–10 links | MC-5 |
| **Owner-on-device claim** | Owner submitting a claim from the holding tablet for a revoked Worker | DQ-9 |

No operation journal in 13.4 stores evidence request identities; evidence persistence belongs only to the evidence
slice's own journal.

### 2.3 Explicit non-goals

- No migration, RPC, RLS, trigger or capability change in 13.4. Backend corrections that 13.4 depends on (F-2, F-10)
  are 13.3 work and are only specified here.
- No change to D1–D8, RC-4, L-04, C4-PG17-1, 13.2B-D1…D4 or any frozen Sprint 13 policy.
- No reporting work and no new attention categories, severities or ordering (13.3 §14; Sprint 13.5 owns reporting).
- No new visual direction, component library, state library or icon set. No dark theme (the app is light-only,
  `apps/web/src/styles/global.css:1-21`).
- No local financial ledger, no local "resolved" flag, no client-side proof derivation.
- No hosted RCSS or AVYL activity; F-V, P-1 and F-NET remain 13.3 activation gates.

---

## 3. Repository inventory with references

### 3.1 Repository state

- Branch `main`, HEAD `0cc474b`. Nothing staged.
- 169 working-tree entries before this design existed (170 including it): all Sprint 13 work (13.0A–13.3m migrations
  20261102010000…20261102220000, tests 390–458, scripts, docs) is modified or untracked and uncommitted.
- Sprint 13.3 evidence index: `docs/evidence/sprint-13-3-corrections-2026-10-21/README.md` (111 migrations; "Senior
  Engineer acceptance and independent final confirmation remain outstanding").

### 3.2 Application architecture (EXISTING)

| Concern | Implementation | Reference |
|---|---|---|
| Framework | React 19, react-router-dom 7, TanStack Query 5, Dexie 4, zod 4, lucide-react, react-hook-form | `apps/web/package.json` |
| Routing / role gates | `OwnerRoute` (`canAccessOwnerOnlineRoutes`), `WorkerRoute`, `WorkerSaleRoute`, `WorkerOnlineInventoryRoute` | `apps/web/src/app/App.tsx:217-284, 320-357` |
| Owner routes | `/owner`, `/owner/attention`, `/owner/sales`, `/owner/cash`, `/owner/stock`, `/owner/credit`, `/owner/activity`, `/owner/catalogue` | `App.tsx:322-333` |
| Worker routes | `/worker`, `/worker/sale`, `/worker/expense`, `/worker/stock`, `/worker/stock-count`, `/worker/cash-count`, `/worker/receive`, `/worker/emergency` | `App.tsx:334-356` |
| Access context | `account` (`shopId`, `userId`, `membershipId`, `deviceId`, `role`, `authGeneration`), `capabilities` (`canSync`, `canAccessOwnerOnlineRoutes`, `canViewOperationalProjection`, `canUseCachedWorkerShell`) | `apps/web/src/auth/useAccess.ts`; used at `routes/owner/OwnerStockReconciliation.tsx:91-100` |
| Owner reads | `useOwnerRead(module, params, load)` with monotonic `acceptOwnerSnapshot` (`asOf`), keys `['owner', shopId, generation, module, params]`, 60 s visible polling, `networkMode: 'online'` | `routes/owner/use-owner-read.ts`; `data/remote/owner-dashboard.ts:102-146` |
| Owner online guard | `useOwnerOnlineGuard()` throws `owner_offline` | `features/owner/assert-owner-online.ts` |
| Owner command pattern | `CashVarianceReview`: subject + state queries, `useMutation({retry:false})`, expected revision, post-command invalidation | `routes/owner/CashVarianceReview.tsx` |
| Online attempt journal | Dexie `inventoryOperationAttempts`: `prepareInventoryAttempt` (actor check, device sequence allocation from `deviceStates.nextLocalSequence`, frozen envelope, recovery index) → `markInventoryAttemptSubmitted` (PREPARED → SUBMITTED only) → `recordInventoryAttemptTerminal` / `recordInventoryAttemptUnresolved` (stays SUBMITTED); `closeNeverSentInventoryAttempt`; sign-out inspection | `data/local/inventory-attempts.ts:96-190, 217-310, 351-395, 410-433`; `data/local/database.ts:132-157` |
| Offline outbox | `OutboxRecord` with `deliveryState` (`QUEUED`, `LEASED`, `AWAITING_DEPENDENCIES`, `DELIVERED`, `LOCAL_RECOVERY`), `businessOutcome` (`NONE`, `ACCEPTED`, `REJECTED`, `NEEDS_ATTENTION`), and 13.3 fields `resolutionObservation`, `resolutionObservationFault`, `claimRegisteredId` | `packages/sync/src/model.ts:3-47`; `packages/sync/src/state-machine.ts` |
| LOCAL_RECOVERY classification | `classifyLocalRecovery(..., code)` | `data/local/outbox-repository.ts:1261-1300, 1306-1373`; `offline/sync-coordinator.ts:253-392` |
| Projection | Inline per-builder clearing: `resolutionVerifiesDomain/Product`, `selectProjectionRelevantOperations`, `buildInventoryProjection`, `buildCashProjection`; only `sale.create`/`expense.record` v2 enter the projection | `packages/sync/src/projection.ts:79-84, 397-436, 465-518, 520-600`; `offline/projection-input-repository.ts:24-80` |
| Observation pull | `readResolutionObservations` (≤200 ids per call), `mergeWorkerResolutionObservations` under the identity fence; a stored regression fault makes the projection ignore the observation | `data/remote/sync-pull.ts:268-273, 464-489`; `offline/projection-coordinator.ts:433-452, 563-615`; `data/local/resolution-observation.ts:12-45`; `projection-input-repository.ts:61-64` |
| Design tokens | `--avyl-green #173b35`, `--avyl-ground #f4f5f2`, `--avyl-border #d6ddd8`, `--avyl-ink #182723`, `--avyl-muted #52635d`, `--avyl-amber #896727`, `--avyl-amber-ground #fbf8f0` | `styles/global.css:1-21` |
| Breakpoints | Owner 600/900/1024/1200 px; Worker ≤540/560/640 px; reduced-motion blocks | `global.css:323, 332, 384, 453, 549, 681, 2435` |
| Touch targets | Owner `2.75rem`; Worker `3rem`, primary `3.4–3.5rem` | `global.css:57, 895-913, 932, 1614, 1840` |
| Tests | Vitest (`web` jsdom, `shared-packages` node), Testing Library, `fake-indexeddb`; Playwright `desktop-chromium`, `android-chrome`, `tablet-chromium` (900), `tablet-768-chromium`; `@axe-core/playwright`; gated Vitest integration runner with an allowlist | `vitest.config.ts`; `playwright.config.ts`; `scripts/run-gated-vitest.mjs:6-9` |
| Test target guard | `requireDisposableSupabase` (approved project, workdir, ports 54441/54442, marker, live `pg_control` id) | `scripts/local-supabase-env.mjs:3-18`; `scripts/disposable-supabase-identity.mjs:7-110` |

### 3.3 Existing surfaces Sprint 13.4 extends

| Surface | File:line | 13.4 extension |
|---|---|---|
| Owner Attention page | `routes/owner/OwnerPages.tsx:805-1096` | `?item=` with bounded search; Resolution panel; refund panel; fail-visible items |
| Attention list rows | `OwnerPages.tsx:248-333` | Panel host when expanded |
| Attention master-detail | `OwnerPages.tsx:335-474` | Panel in detail pane |
| Attention copy tables | `OwnerPages.tsx:64-174` | Corrected 13.3 copy (F-4), refund copy, claim title |
| Activity feed | `OwnerPages.tsx:781-803`, `1435-1505` | Copy and fail-visible items |
| Owner Home | `routes/owner/OwnerHomePage.tsx`; `OwnerPages.tsx:476+` | Refund tile from `refundLifecycle` (schema `owner-dashboard.ts:756`, server `…13_2b…:2430-2445`) |
| Owner Shell badge | `routes/owner/OwnerShell.tsx:9-57` | Benefits from fail-visible attention parsing |
| Worker Home saved items | `routes/worker/WorkerHomePage.tsx:355-381`; `routes/worker/worker-home-data.ts:13-125` | Settlement-backed status, generic types, LOCAL_RECOVERY rows kept visible |
| Worker Home attention card | `WorkerHomePage.tsx:464-490` | Counts faulted rows and uncertain claim attempts |
| 13.3 remote adapter | `data/remote/operation-resolution.ts` (untracked, 13.3 WIP) | Frozen-envelope submit, abort for claims, outcome classification |
| 13.3 local adapter | `data/local/resolution-observation.ts` (untracked, 13.3 WIP) | Sticky faults, LOCAL_RECOVERY registration guard |
| Projection | `packages/sync/src/projection.ts` (modified, 13.3 WIP) | Builders call the shared classifier |

One Worker route is added (§5.3); the Owner gains no new route.

### 3.4 Backend contracts that the UI consumes (EXISTING)

| Contract | Signature / shape | Reference |
|---|---|---|
| Owner subject reader | `owner_resolution_subject(p_shop_id, p_subject_kind, p_subject_id) → jsonb|null`: `subjectKind, subjectId, resolutionSeq, recordId, recordKind, reasonCode, note, closesSubject, ackActive, classifierVersion, dispositions[{lineNo, domain, productId, tier, code, classificationCode, detail, proofCountId, proofDecisionLineId}], links[]`. Owner-only. `null` when missing, cross-shop or ineligible. Dispositions from the **latest record only**; `[]` when `resolutionSeq = 0` | `supabase/migrations/20261102140000_sprint_13_3e_attention_and_observation.sql:69-94`; `operation-resolution.ts:22-37` |
| Owner claims page | `owner_local_recovery_claims_page(p_shop_id, p_limit 1..100, p_cursor {recordedAt, claimId})` → `claims[{claimId, deviceId, originalOperationId, originalLocalSequence, operationType, payloadVersion, parseStatus, actorProvenanceStatus, submittedBy, submittedRole, recordedAt}], hasMore, nextCursor` | `…13_3e…:96-123`; `operation-resolution.ts:39-55` |
| Worker observations | `worker_resolution_observations(p_shop_id, p_device_id, p_operation_ids ≤200)` → `[{operationId, recordId, resolutionSeq, classifierVersion, verifiedDomains, verifiedProducts}]` — a `UNION ALL` of the latest operation-subject record and the latest claim-subject record keyed by the claim's `original_operation_id`, ordered by `operation_id, seq`; **no subject kind is returned** (F-10) | `…20261102180000_sprint_13_3i…:209-264` |
| Verify | `resolution_verify(p_envelope)`; payload `{subjectKind, subjectId, expectedResolutionSeq, reasonCode ∈ initial_review|recheck_after_count_decision|recheck_after_new_operation|recheck_other}` | 13.3 design §10.1; `…13_3h…:391` |
| Acknowledge | `resolution_acknowledge(p_envelope)`; payload `{subjectKind, subjectId, expectedResolutionSeq, reasonCode ∈ investigated_cause_unknown|owner_believes_effect_occurred|owner_believes_effect_did_not_occur|corrected_by_separate_command|awaiting_external_information|other_reviewed, note|null (≤200), linkedOperationIds (0–10)}` | 13.3 §7.3, §10.1; `…13_3c…:587` |
| Withdraw | `resolution_withdraw(p_envelope)`; payload `{subjectKind, subjectId, expectedResolutionSeq, reasonCode ∈ acknowledgement_entered_in_error|new_information, note}` | `…13_3c…:660` |
| Claim submit | `recovery_claim_submit(p_envelope)`; payload exactly `{claimEnvelope, deviceRecoveryCode}`; code `^[A-Z0-9]{4,12}(-[A-Z0-9]{4,12}){1,3}$` | `…20261102130000_sprint_13_3d…:204-268` (regex `:219`) |
| Rejection codes | `not_authorized`, `invalid_payload`, `resolution_session_stale`, `resolution_subject_not_found`, `resolution_subject_ineligible`, `resolution_seq_stale`, `resolution_closed`, `resolution_unchanged`, `acknowledgement_not_active`, `linked_operation_invalid`, `claim_shop_mismatch`, `claim_device_mismatch`, `claim_actor_not_authorized`, `claim_already_registered` (+ claim ref), `claim_key_conflict` (+ claim ref) — all returned as `kind:'result', state:'rejected'` outcomes | 13.3 §10.1; `…13_3c…`; `…13_3d…:221-247`; `packages/sync-contracts/src/index.ts:148-172` |
| Kernel replay | Same operation id + same payload → stored result with `replayed:true`; same id + different payload → `kind:'conflict'`, `operation_id_conflict` | 13.3 §10.1 ("kernel's, unchanged"); 13.2B §16 |
| Session requirement | Envelope session must be the latest session and `active`, else `resolution_session_stale` | `…13_3c…:218-230`; `…13_3d…:112-128` |
| RC-4 signal | SQLSTATE `40001` / `resolution_concurrent_canonical_state_changed` → typed `concurrent_state_changed`; same-envelope retry only after the failed transaction ended; `57014`/`55P03` require confirming before re-sending; client abort 7 s (`RESOLUTION_COMMAND_TIMEOUT_MS`) | `SPRINT_13_3_RC4_WAIT_SEMANTICS_AMENDMENT_V1.md`; `operation-resolution.ts:85-145` |
| Attention integration | Operation items omitted only when the latest record `closes_subject`; child reasons `owner_acknowledged`, `partially_verified`, `device_claim_registered`; claim items `local_claim:<id>` | `…20261102160000_sprint_13_3g…:409-446` |
| Activity integration | `operation_resolution.<kind>`, `local_recovery.claim_registered` | `…13_3g…:448-461` |
| Refund attention | `refund:<id>`: type A1, ACTION_REQUIRED, `canonicalRef {kind:'refund_authorization', id, saleId}`, `params.reasonCode ∈ refund_attempt_unresolved|refund_financial_finalization_pending|refund_authorizer_revoked`, children `refund_attempt_<outcome>` for outcomes `unresolved|executed` (`kind:'refund_attempt'`), `actionRoute:'refund'` | `…20261102070000_sprint_13_2b…:2473-2497` |
| Refund activity | `sale.refund.<to_state>`, `sale.refund.attempt_started`, `sale.refund.attempt_reported` (summary `refund_attempt_<reported_outcome>`), `canonicalRef.kind:'refund_authorization'` | `…13_2b…:2448-2466` |
| Home refund counts | `refundLifecycle {unresolvedAttempts, executedNotCompleted, revokedAuthorizerUntouched, nearExpiry}` | `…13_2b…:2430-2445`; client `owner-dashboard.ts:756-763` |
| Refund tasks | `refund_execution_tasks(p_shop_id)` → `{status, asOf, tasks[…]}` | `…13_2b…:2346-2374` |
| Evidence (deferred) | intent, finalize Edge function, retrieval handle, review, revoke | `…13_1…:484-830`; `supabase/functions/finalize-evidence/index.ts` |
| Correction (deferred) | `correct_sale(p_envelope)` | `…13_0c…:701-760` |

### 3.5 Dependency status

| Dependency | Status | 13.4 use |
|---|---|---|
| 13.0A, 13.0B, PRE-13.0C | **IMPLEMENTED** (uncommitted) | Indirect |
| 13.0C correction command | **IMPLEMENTED**; no revision/context reader | Deferred (MC-6) |
| 13.1 evidence foundation | **IMPLEMENTED** (accepted); no web client | Deferred (evidence slice) |
| 13.2A | **IMPLEMENTED — CLOSED — VERIFIED — UNCOMMITTED** | None |
| 13.2B refund lifecycle | **IMPLEMENTED — CLOSED — VERIFIED — UNCOMMITTED**; `owner_refund_authorizations` reader **NOT SUPPORTED** | Read-only status (S-11) |
| 13.3 operation resolution (13.3a–m) | **UNDER CORRECTION** — awaiting independent confirmation and Senior Engineer acceptance | S-3, S-4, S-7–S-10 |
| C-4 amendment, RC-4 V1, L-04 | **APPROVED**, implemented within 13.3 | Error handling, claim rows |
| F-2 evidence intent gate | **CONFIRMED BACKEND DEFECT — SPRINT 13.3 ACCEPTANCE DEPENDENCY** | Evidence slice entry criterion |
| F-10 dual-subject observation | **CONFIRMED EXISTING DEFECT — OWNER: SPRINT 13.3** (independently confirmed in the Revision 2 review); Sprint 13.3 acceptance dependency | Blocks S-10 persistence and S-7 clearing correctness |
| Resolution history / evidence list / linkable ops / refund readers | **NOT SUPPORTED** (MC-2, MC-3, MC-5, MC-6) | Reduced 13.4 or deferred |
| F-V, P-1, F-NET | **PLANNED** (production activation gates) | Copy only (§7.10) |

### 3.6 Findings

| ID | Severity | Finding | Evidence | Disposition |
|---|---|---|---|---|
| **F-1** | HIGH | Strict client schemas reject server-emitted refund values: `actionRoute 'refund'`, `canonicalRef.kind 'refund_authorization'|'refund_attempt'`, `canonicalRef.saleId`, reason codes `refund_attempt_unresolved`, `refund_financial_finalization_pending`, `refund_authorizer_revoked`, `refund_attempt_executed`; Activity `canonicalRef.kind 'refund_authorization'`. Whole-page parsing makes Attention, the shell badge, Home attention and Activity unavailable once any refund exists | `packages/sync-contracts/src/owner-dashboard.ts:47-94, 127-140, 299-311, 409-450`; `…13_2b…:2448-2497` | Phase 0 (§12.1): contract alignment, fail-visible items, server-derived drift tests |
| **F-2** | HIGH | **CONFIRMED BACKEND DEFECT — SPRINT 13.3 ACCEPTANCE DEPENDENCY.** `create_evidence_upload_intent` keeps the 13.1 predicate `operation_row.state = 'accepted'` (else `evidence_operation_incompatible`, `…13_1…:510-515`). For `operation_resolution_support`/2 the bound operation is the subject itself (`resolve_evidence_subject`, `…13_1…:469-477`), and `evidence_binding_valid` requires `resolution_subject_eligible`, i.e. `state ∈ {needs_attention, rejected}` and not rejected `NO_EXTERNAL_EFFECT` (`…13_3f…`). The two predicates are mutually exclusive, so no eligible subject can receive evidence. 13.3 §16.2 ("a kind-specific state gate for the two new kinds") was not implemented; 13.3f only changed version selection | as cited | Narrow 13.3 correction (§10.5); disposable tests F2-T1…T5 (§16.9). Not implemented here |
| **F-3** | MEDIUM | Rejections (including `resolution_seq_stale`) are outcomes, but `ResolutionApiError` classifies stale sequence only from a thrown error code | `operation-resolution.ts:96-118` | `classifyResolutionOutcome` (§8.5) |
| **F-4** | MEDIUM | `reasonCopy.owner_acknowledged` "evidence is still pending" implies evidence resolves | `OwnerPages.tsx:112` | Replaced (§7.8) |
| **F-5** | MEDIUM | Subject reader exposes latest record only, no actor/time, ack reason, claimed amounts, proof operation/movement ids, operation type/state, or pre-record classification | `…13_3e…:69-94` | Reduced UI; MC-1/MC-2 deferred |
| **F-6** | MEDIUM | No Owner evidence list reader; no web evidence client | function inventory | MC-3; evidence slice |
| **F-7** | MEDIUM | `owner_refund_authorizations` (13.2B §18) absent; no sale amendment context reader | migrations; generated types | MC-6; refund/correction slice |
| **F-8** | LOW | `deviceRecoveryCode` derivation undefined | `…13_3d…:219` | Resolved by DQ-1 (§11.6) |
| **F-9** | LOW (UX) | Resolution and claim commands require the latest session to be `active` | `…13_3c…:218-230` | DQ-2 decided: accepted, explicit copy |
| **F-10** | HIGH | **CONFIRMED EXISTING DEFECT — OWNER: SPRINT 13.3** (independently confirmed). `worker_resolution_observations` emits up to two rows with the same `operationId` (operation subject and claim subject) with no canonical subject identity. `mergeWorkerResolutionObservations` processes them sequentially against one stored value: equal seq + different record → `resolution_observation_conflict`; a higher-seq record of the other subject lacking a stored verified product → `resolution_regression_observed` (persisted). The coordinator `Map` keyed by `operationId` collapses the two rows to the last one | `…13_3i…:224-258`; `resolution-observation.ts:27-41`; `projection-coordinator.ts:563-565` | Sprint 13.3 corrects the reader (`subjectKind`, `subjectId`) and the client keying; contract and acceptance criteria in §9.4; client tests OBS-T1…T6, disposable OBS-API-T1/T2 |
| **F-14** | HIGH | Same-refresh double merge: the coordinator persists the incoming observation through `mergeWorkerResolutionObservations`, then re-reads the row and merges the same observation again; the second merge sees equal seq and record and returns `ignored`, so the refresh builds its projection from the stale `safeInput` and the new clearing appears only on a later refresh | `projection-coordinator.ts:563-615` | The persistent merge returns the effective observation and the coordinator applies it in the same refresh (§8.3.1 step 3); CLS-T7 |
| **F-15** | MEDIUM | `ResolutionApiError` labels every RPC error object `provenance: 'database'` and uses `error.code ?? 'request_failed'`, so gateway, PostgREST (`PGRST…`) and fetch failures are indistinguishable from database SQLSTATEs | `operation-resolution.ts:96-125` | Trusted database error contract (§8.5.2); J-T21, P-T5 |
| **F-16** | INFO | The existing builders treat "unresolved physical" asymmetrically: the cash builder counts `LOCAL_RECOVERY` rows as unresolved; the inventory builder uses only the result policy (`isPhysicalUnresolved`) | `projection.ts:385-394, 516, 561-565` | Preserved exactly; the classifier exposes both flags separately (§8.3.1); any change needs its own review |
| **F-17** | LOW | Attention rows render `Open {actionRoute}` as `/owner/${actionRoute}`; for `refund` that route does not exist and falls through to `/` | `OwnerPages.tsx:324-328, 461-469` | Link suppressed for `refund` and unknown routes (§12.1) |
| **F-11** | MEDIUM | A stored regression fault is cleared by the next stored observation (`resolutionObservationFault: undefined`); conflict faults are never persisted | `resolution-observation.ts:37-40` | Sticky faults (§9.3) |
| **F-12** | MEDIUM | `submitWorkerRecoveryClaim` has no `AbortSignal`/timeout; `operationEnvelopeV1Schema.parse` throws on a malformed stored envelope | `operation-resolution.ts:148-159` | Hardened adapter (§11.5) |
| **F-13** | LOW | `recordLocalRecoveryClaimRegistration` does not require `deliveryState = 'LOCAL_RECOVERY'` and overwrites an existing different `claimRegisteredId` | `resolution-observation.ts:48-69` | Guard (§11.5) |

No finding is a material policy conflict requiring executive authorisation.

---

## 4. User personas and operational workflows

### 4.1 Personas

| Persona | Context | Needs | Must never be led to believe |
|---|---|---|---|
| **Worker** | Shared Android tablet in the shop, often offline, serving customers | One clear status per saved item; "do not enter again"; one obvious action when one exists | That a tablet entry is a shop record; that a dismissed warning resolved anything; that the Owner verified something |
| **Owner** | Remote, phone or desktop, online | Exact view of canonical facts, claims and open uncertainty; safe, fenced, confirmable decisions | That an acknowledgement, evidence file, device claim or tablet reference proves anything |

### 4.2 Worker workflows

**W-WF1 Offline sale confirmation uncertainty** — Source: local outbox state and stored result. Main: "Saved on this
tablet" → sync → "Recorded" → "Confirmed by shop records" once the movements are observed (§8.3). Failure:
"Not recorded. Tell the Owner." / "Needs Owner review." Offline: fully viewable. Persistent uncertainty: the
projection keeps counting unsettled domains (shared classifier). Audit: none from viewing.

**W-WF2 Pending versus accepted** — `QUEUED` "waiting to send"; `LEASED`/`AWAITING_DEPENDENCIES`/`attemptCount > 0`
"checking with the server" (as `savedItemState`, `worker-home-data.ts:20-41`).

**W-WF3 Rejected operations** — no retry control; re-entry is the Owner's decision; may remain an Owner C1/A1 item
unless effect risk is `NO_EXTERNAL_EFFECT` (F-V).

**W-WF4 Local recovery and recovery claim submission (S-9)**
- Trigger: own row in `LOCAL_RECOVERY`.
- Intent: let the Owner see the entry without re-entering it.
- Source: local row (claim facts); canonical claim registration result.
- Authority **[APPROVED 13.3 §6.2, §8]:** the active Worker who is the claimed actor, from the holding device.
- Preconditions: online; `canSync`; own row (`actorId`, `deviceId`, shop) under the active Worker binding; latest
  session `active`; stored envelope parses (`operationEnvelopeV1Schema`); no `claimRegisteredId`; no open or
  accepted claim attempt for this row.
- Main: detail → "Send to Owner for review" → confirmation → `prepareResolutionAttempt` (subject key
  `claim_source:<operationId>`) → `runResolutionSend` → accepted `recovery_claim_registered` →
  `recordLocalRecoveryClaimRegistration` → "Sent to the Owner. Still kept on this tablet."
- Failure: uncertain send → "We could not confirm whether this was sent." with "Send the same request again"
  (§11.3); `claim_already_registered` → registered; `claim_key_conflict` → persistent `claim_conflict` integrity state;
  `resolution_session_stale` → conclusively not sent; malformed stored envelope → `claim_envelope_unreadable` (no
  RPC, no attempt).
- Offline: disabled with "Connect to the internet to send this to the Owner."
- Success: canonical claim row; **projection unchanged** (13.3 §13).
- Audit: `recovery.claim_submit` operation, claim row, Activity `local_recovery.claim_registered`.

**W-WF5 Evidence submission** — **deferred to the evidence slice** (§2.2). 13.4 shows no upload control.

**W-WF6 Sync status** — existing (`WorkerHomePage.tsx:308-353`).

**W-WF7 Device projection clearing** — a merged, fault-eligible observation feeds the shared classifier; a domain
leaves the device totals exactly when the classifier says `cleared_by_verified_resolution` or `settled_by_movement`,
and the detail line says so in the same words (§8.3). Nothing else clears.

**W-WF8 Duplicate prevention** — "Do not enter it again" on every uncertain state; one open claim attempt per row;
journal lease across tabs; server claim fences.

**W-WF9 Error and retry guidance** — §8.5, §11.

**W-WF10 Correction/refund status** — deferred to the refund/correction slice.

### 4.3 Owner workflows

**O-WF1 Remote attention** — existing list; severity and ordering unchanged (13.3 §14).

**O-WF2 Canonical operation review (S-3)** — select a C1/A1 `operation:` item or a `local_claim:` item, directly or by
`?item=` deep link (bounded search, §7.1). Source: `owner_resolution_subject`, attention envelope, stock
reconciliation list for count labels, claims page for claim facts. Authority: active Owner. With no record yet: "Not
yet checked."

**O-WF3 Record a canonical check (verify)** — §11.4, §11.7.

**O-WF4 Administrative acknowledgement** — §11.4; replacement of an active acknowledgement is a new acknowledge record
(RES-T6).

**O-WF5 Withdrawal / supersession** — §11.4; every record supersedes its predecessor; history beyond "Review #n is the
latest" needs MC-2.

**O-WF6 Claim investigation** — claim facts and the derived tablet reference (§11.6); "Find by tablet reference"
searches loaded claims of the current shop only and never auto-selects when several match.

**O-WF7 Late-sale / count overlap (D8)** — goods rows with §5 codes link to `/owner/stock`; after deciding, "Re-check
after count decision" (`recheck_after_count_decision`). Zero difference, pending or rejected decisions never verify.

**O-WF8 Financial-effect visibility** — per-domain rows; cash, external payment, credit and service always unresolved
in v1 (13.3 §3.4).

**O-WF9 Correction/refund status (S-11)** — read-only refund panel, Home tile, Cash totals; actions deferred.

**O-WF10 Activity and audit history** — Activity copy (S-6); per-subject history deferred (MC-2).

### 4.4 Authority matrix (no invented authority)

| Act | Owner (active) | Worker (active) | Source |
|---|---|---|---|
| View Attention / Resolution panel | Yes | No (route gate + `require_owner_dashboard`) | `App.tsx:234-243`; `…13_3e…:73` |
| verify / acknowledge / withdraw | Yes | No (`not_authorized`) | 13.3 §8 |
| Submit recovery claim | Yes, holding device (deferred, DQ-9) | Own claims, holding device | 13.3 §6.2, §8 |
| Read Worker observations | Shop (unused by Owner UI) | Own operations/claims, own device | `…13_3i…:209-262` |
| Tablet reference | Display/search aid only | Display only | §11.6 |
| Evidence, refund, correction acts | unchanged backend rules | unchanged | deferred slices |

---

## 5. Screen and navigation map

### 5.1 Navigation integration

```
Owner (online only)                          Worker (offline-first)
/owner ─ Home ─ refund lifecycle tile        /worker ─ Home
/owner/attention ─ list                       ├─ Your saved items ── tap ──▶ /worker/saved/:operationId  [NEW]
   ?item=<attentionId> (bounded search)       │                                 └─ Send to Owner (claim)
   ├─ A4 → CashVarianceReview (existing)      └─ Needs Owner review card ── "View items" ──▶ first item detail
   ├─ C1/A1 operation → ResolutionPanel [NEW]
   ├─ local_claim → ResolutionPanel (claim)
   ├─ refund:<id> → RefundStatusPanel [NEW, read-only]
   └─ unrecognised item → UnrecognisedAttentionItem [NEW, fail-visible]
/owner/activity ─ resolution/claim/refund copy; unrecognised events shown generically
/owner/stock ─ reconciliation (linked from goods rows)
```

### 5.2 Owner — no new route **[PROPOSED]**

The panel lives where `CashVarianceReview` already renders (`OwnerPages.tsx:308-322, 447-460`); selection is
`?item=<attentionId>` (search params are already used by Sales, `OwnerPages.tsx:1099-1100`). Absence of the item from
loaded pages is never treated as closure (§7.1).

### 5.3 Worker — one new route **[PROPOSED]**

`/worker/saved/:operationId`, guarded like `/worker/sale` (`App.tsx:268-275`). It reads only the current actor's own
row under the identity fence used by `readOwnWorkerSavedItems`. Any other id renders "This item is not on this tablet
for your account." without revealing existence.

### 5.4 Screens and panels

| ID | Screen / panel | Status | Role |
|---|---|---|---|
| O-1 | Attention list + master-detail with `?item=` bounded search | EXTEND | Owner |
| O-2 | ResolutionPanel (operation subject) | NEW | Owner |
| O-3 | ResolutionPanel (claim subject) incl. claim facts and tablet reference | NEW | Owner |
| O-4 | Acknowledge / Withdraw dialogs; Pending request panel and resend confirmation | NEW | Owner |
| O-5 | RefundStatusPanel (read-only) | NEW | Owner |
| O-6 | Activity copy + unrecognised-event row | EXTEND | Owner |
| O-7 | Home refund lifecycle tile | EXTEND | Owner |
| O-8 | UnrecognisedAttentionItem | NEW | Owner |
| O-9 | Device reports list with "Find by tablet reference" (Attention secondary section) | OPTIONAL (DQ-8) | Owner |
| W-1 | Home saved items with settlement-backed status | EXTEND | Worker |
| W-2 | Saved item detail | NEW route | Worker |
| W-3 | Send-to-Owner confirmation and pending request state | NEW | Worker |

Removed in Revision 2: Worker claim photo (Rev 1 W-4) and the Owner evidence section (Rev 1 O-8) — moved to the
evidence slice.

---

## 6. Worker interface specifications

### 6.1 W-1 Home "Your saved items" (extend)

- Data: extend `WorkerSavedItem` (`worker-home-data.ts:13-18`) with `operationId`, `typeLabel` (§8.9), `presentation`
  (§8.3), `settlement` (classifier output or `null`), `fault` (§9.3), `claimRegistered`.
- Rows included: the actor's 20 newest rows of any operation type **plus** every own row in `LOCAL_RECOVERY`, with a
  persistent fault, or with an open claim attempt, regardless of age **[PROPOSED]**.
- Each row links to `/worker/saved/:operationId`; status chip + one status sentence; no dismiss/hide/clear control.

```
┌──────────────────────────────────────────┐
│ Your saved items                          │
├──────────────────────────────────────────┤
│ Sale                         R 120.00  ›  │
│ 22 Oct, 10:14     ● Needs Owner review     │
│                   Do not enter it again.   │
├──────────────────────────────────────────┤
│ Sale                          R 45.00  ›  │
│ 22 Oct, 09:58     ◐ Kept on this tablet    │
│                   Send it to the Owner.    │
├──────────────────────────────────────────┤
│ Stock delivery                         ›  │
│ 22 Oct, 09:50     ▲ Records do not agree   │
│                   Tell the Owner.          │
├──────────────────────────────────────────┤
│ Expense                       R 30.00  ›  │
│ 22 Oct, 09:40     ✓ Confirmed by shop      │
│                     records                │
└──────────────────────────────────────────┘
```

### 6.2 W-2 Saved item detail (new)

1. **Header:** `{typeLabel} · {total if any} · {local time}`; back link "Home".
2. **Status card** (`role="status"`): chip, headline, explanation, "Do not enter it again" when applicable (§8.3).
3. **What this tablet saved** — dashed frame, label **"On this tablet only — not a shop record"**; type, time, lines,
   payment methods from the local payload. For types without a supported payload parser: "Details for this kind of
   entry are not shown on this tablet."
4. **This tablet's totals** — one line per domain from the shared classifier (§8.3.2). Omitted when the entry is
   outside the projection.
5. **Next step** — at most one primary action: "Send to Owner for review" (eligible LOCAL_RECOVERY), "Send the same
   request again" (open uncertain claim attempt), or guidance only.
6. **Tablet reference** (LOCAL_RECOVERY): code (§11.6) with "Tell the Owner this reference if they ask. It only helps
   them find this report."
7. **Integrity notice** for any persistent fault or claim conflict: amber `role="alert"`: "This tablet found shop
   records that do not agree. This item stays counted on this tablet. Do not change anything. Tell the Owner."
   For a journal integrity fault on this row's claim attempt (§11.2.6), the notice reads: "This tablet received
   answers about sending this report that do not agree. The first answer is kept. Show this screen to the Owner. Do
   not enter it again." It never changes `claimRegisteredId`, the outbox row or this tablet's totals.

```
┌───────────────────────────────────────────────────────────┐
│ ‹ Home                                                     │
│ Sale · R 45.00 · 22 Oct 09:58                              │
├───────────────────────────────────────────────────────────┤
│ ◐ Kept on this tablet                                      │
│ AVYL could not send this sale safely. It is kept here so   │
│ nothing is lost. Do not enter it again.                    │
├ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┤
│ ON THIS TABLET ONLY — NOT A SHOP RECORD                    │
│ 1 × Bread loaf           R 18.00                           │
│ 3 × Milk 1 L             R 27.00                           │
│ Paid: Cash R 45.00                                         │
├ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┤
│ This tablet's totals                                       │
│ Cash: this tablet still counts R 45.00, pending review     │
│ Stock for Bread loaf, Milk 1 L: still counted              │
├───────────────────────────────────────────────────────────┤
│ Tablet reference:   7F3A91-000042                          │
├───────────────────────────────────────────────────────────┤
│ [        Send to Owner for review        ]                 │
│ Sending does not record the sale. The Owner decides.       │
└───────────────────────────────────────────────────────────┘
```

Uncertain claim variant:

```
│ ◌ Not sure it was sent                                     │
│ We could not confirm whether this reached the Owner.       │
│ Sending the same request again is safe: if it already      │
│ arrived, AVYL shows the saved result instead of sending a  │
│ second report.                                             │
│ [   Send the same request again   ]                        │
```

### 6.3 W-3 Send-to-Owner confirmation (new dialog)

- Native `<dialog>`, `.worker-dialog-actions`; focus to heading; Escape/Cancel return focus.
- Copy: **"Send this entry to the Owner?"** · "The Owner will see what this tablet saved. This does not record it and
  does not change cash or stock. Keep this tablet's saved items." · **Send** / **Cancel**.
- Sending: buttons disabled; "Sending…"; a second send is impossible (journal subject guard + lease, §11.2).
- Resend confirmation (open uncertain attempt): **"Send the same request again?"** · "This sends exactly the same
  report. If it already arrived, nothing is sent twice." · **Send again** / **Cancel**.

### 6.4 Worker Home attention card (extend)

Keep `WorkerHomePage.tsx:476-489` wording; the count includes persistent faults and open uncertain claim attempts;
"View items" links to the first such item.

---

## 7. Owner interface specifications

### 7.1 O-1 Attention (extend) and bounded deep-link search (RV-06)

**Selection.** `selectedId` initialises from `?item=`; `onSelect` writes `?item=` with `replace: true`.

**Bounded search algorithm [PROPOSED]:**

1. Render the first page (existing read, limit 50).
2. If `item` is in the loaded items → select it and focus its heading.
3. Else if the last loaded page has `hasMore` → fetch following pages with `fetchAttentionPageAfter`
   (`OwnerPages.tsx:40-62`), one at a time, appending through the same path as `more()` (`OwnerPages.tsx:967-1002`),
   including its totals-consistency check. Stop at the first of: item found; `hasMore = false`; **5 additional pages**
   (≤300 items total); a totals change; a read failure; navigation away (effect-scoped abort flag).
4. Status line (`role="status"`), never implying closure:

| Outcome | Copy | Controls |
|---|---|---|
| Searching | "Looking for the linked item…" | — |
| Found | (none; item selected) | — |
| Exhausted (`hasMore = false`) | "Not found in the loaded items." | Refresh |
| Bound reached (`hasMore = true`) | "Not found in the loaded items. More items are available." | "Keep looking" (5 more pages), Refresh |
| Totals changed | existing "The list changed while loading — Refresh" | Refresh |
| Read failed | "Couldn't load more items to look for the linked item." | "Try again" |

5. While not found, the detail pane shows the first item (existing default) and the status line stays visible.

**Closure is never inferred from page absence.** After a resolution command, the panel re-reads the subject:
`closesSubject = true` → announce "Closed — verified by shop records. {n} items need action." and, if the item is gone
from the refreshed list, select the next item. Otherwise announce "Review recorded. This item is still open." If the
still-open item is not in the refreshed first page, keep it selected and run the bounded search; if not found, show
"Not found in the loaded items." The existing cash-review settlement path is unchanged.

**Panels.** `canonicalRef.kind === 'operation'` with `type ∈ {C1, A1}`, or `kind === 'local_recovery_claim'` →
`ResolutionPanel`; `kind === 'refund_authorization'` → `RefundStatusPanel`; an item that failed strict parsing →
`UnrecognisedAttentionItem` (§12.1). Claim items are titled "Device recovery claim".

**Destination links (F-17).** The existing `Open {destination}` link is rendered only for `actionRoute ∈ {attention,
cash, stock, credit, sales, system}`. It is suppressed for `refund` (no `/owner/refund` route exists; the item is
already on Attention) and for unrecognised items. Unparseable placeholders are not selectable and never appear in
`?item=` (§12.1). The count line and badge keep using the server `totals`.

### 7.2 O-2 ResolutionPanel — operation subject

Regions:

1. **Status banner** (§8.2) with "Review #{seq}" (no time; F-5).
2. **Exposure table**, one row per disposition: Effect (domain + product name), Status (tier text + icon), Why (code
   copy; for acknowledged rows also the server classification), Proof (verified rows only, §10.2). Desktop `<table>`
   with `<caption>`; phone one `<article>` per row.
3. **Summary:** "{v} of {n} effects verified. {u} still open." / closed: "All effects verified. This item is closed."
4. **Latest review:** kind, reason, note (plain text), acknowledgement state, linked ids.
5. **Pending request panel** when an open journal attempt exists for this subject (§11.2).
6. **Actions** (§7.5).
7. **History:** "Review #{seq} is the latest. Earlier reviews: {seq − 1} (history view not yet available)."

```
┌ Open attention items ───────────┐┌──────────────────────────────────────────────────────────┐
│ ■ Critical  Operation needs…  › ││ Operation needs attention                    ■ Critical    │
│ ▲ Action    Device recovery…    ││ May involve cash and goods · Opened 22 Oct 10:15          │
│ ▲ Warning   Cash count short…   ││ ┌ Status ───────────────────────────────────────────────┐ │
└─────────────────────────────────┘│ │ ◐ Owner acknowledged — not verified       Review #2   │ │
                                   │ │ You recorded a statement. Effects below stay open      │ │
                                   │ │ until shop records prove them.                         │ │
                                   │ └───────────────────────────────────────────────────────┘ │
                                   │ Effect              Status            Why          Proof  │
                                   │ Stock: Bread loaf   ✓ Verified        Count adj.   Count #14│
                                   │ Stock: Milk 1 L     ◐ Acknowledged    Decision     —      │
                                   │                       not verified    pending             │
                                   │ Cash                ◐ Acknowledged    No proof     —      │
                                   │                       not verified    possible            │
                                   │ 1 of 3 effects verified. 2 still open.                     │
                                   │ Latest review: Acknowledged — "Waiting for outside info"   │
                                   │ [Record canonical check] [Replace acknowledgement…]        │
                                   │ [Withdraw acknowledgement…] [Open stock reconciliation]    │
                                   └──────────────────────────────────────────────────────────┘
```

Pending request variant (replaces the action row):

```
│ ┌ Request not confirmed ─────────────────────────────────────┐ │
│ │ Your "Record acknowledgement" request (Waiting for outside  │ │
│ │ information) was sent but AVYL could not confirm the        │ │
│ │ result. Sending the same request again is safe: if it was   │ │
│ │ already saved, AVYL shows the saved result and saves        │ │
│ │ nothing twice.                                              │ │
│ │ [ Send the same request again ]                             │ │
│ └─────────────────────────────────────────────────────────────┘ │
```

### 7.3 O-3 ResolutionPanel — claim subject

Adds **Claim facts** labelled **"Reported by a device — not a shop record"**: submitter role, received time,
operation type label + version, original local sequence, parse status, actor provenance, device id (first 8
characters, full id in a disclosure), and the **tablet reference** derived from `deviceId` and `originalLocalSequence`
(§11.6). Facts come from a bounded `owner_local_recovery_claims_page` lookup (≤5 pages of 100); if not found: "Claim
details are unavailable." `claim_tracked_by_operation` copy: "This claim follows the original operation's review."

**Find by tablet reference** (optional section O-9): input normalised per §11.6; searches the loaded claim pages of
the current shop only; zero matches → "No loaded report has this reference."; several → list every match with device
id, time and type; the Owner chooses. It is a convenience filter only.

### 7.4 O-4 Dialogs

Native `<dialog>`, labelled, Escape = Cancel, focus returns to trigger (`OwnerShell.tsx:121-129` pattern).

**Acknowledge / Replace acknowledgement**

```
Acknowledge without verifying?
This records your statement. It does not verify any effect and does not
close the item. Effects that shop records cannot prove stay open:
  • Cash
  • Stock: Milk 1 L
Reason (required)
  ( ) I investigated; the cause is unknown
  ( ) I believe the effect happened
  ( ) I believe the effect did not happen
  ( ) Waiting for outside information
  ( ) Other — reviewed
  ( ) Corrected by a separate entry   [disabled: "Linking records is not available yet."]
Note (optional, 200 characters)  [__________________________] 0/200
                         [Cancel]  [Record acknowledgement]
```

Replacement copy adds: "This replaces your current acknowledgement. The earlier one stays in history."

**Withdraw**

```
Withdraw your acknowledgement?
The acknowledgement stays in history. The item returns to "Checked — still open".
Reason (required)   ( ) Entered in error   ( ) New information
Note (optional, 200 characters)
                         [Cancel]  [Withdraw acknowledgement]
```

**Record canonical check** — no dialog **[PROPOSED]**; helper "Adds a permanent review record using current shop
records." Reason: `initial_review` at seq 0; otherwise a select defaulting to `recheck_other`, preselecting
`recheck_after_count_decision` when a goods row has a §5 code.

**Send the same request again** — confirmation dialog: "Send the same request again?" · shows the frozen request
(kind, reason, note) read-only · "This sends exactly the same request. If it was already saved, nothing is saved
twice." · **Send again** / **Cancel**.

### 7.5 Action availability (Owner)

| Condition | Record canonical check | Acknowledge / Replace | Withdraw | Send same request again |
|---|---|---|---|---|
| Offline / `!canSync` | Disabled — "Connect to make this change." | Disabled | Disabled | Disabled |
| Subject reader loading/failed | Disabled — "Review details are unavailable." | Disabled | Disabled | Enabled if an open SUBMITTED attempt exists (resend does not need the reader) |
| Reader `null` | Hidden — "This item is no longer eligible for review." | Hidden | Hidden | Enabled if open attempt (to obtain its conclusive result) |
| `closesSubject` | Hidden — "Closed by verified records." | Hidden | Hidden | Enabled if open attempt |
| No active latest session (F-9) | Disabled — "Reviews can be recorded only while the shop is trading." | Disabled | Disabled | Enabled (server returns a conclusive result) |
| Open attempt for this subject | Hidden | Hidden | Hidden | Shown (SUBMITTED) / "Send" + "Discard — never sent" (PREPARED) |
| Send in flight (lease) | Hidden | Hidden | Hidden | Disabled — "Sending…" |
| `ackActive = false` | Enabled | Enabled | Hidden | — |
| `ackActive = true` | Enabled | "Replace acknowledgement…" | Enabled | — |

### 7.6 O-5 RefundStatusPanel (read-only)

Source: attention item and `refund_execution_tasks` rows for its `authorizationId` (new strict zod schema). Reason
banners: `refund_attempt_unresolved` "A refund was started but nobody has reported whether money was handed over or the
card refund went through."; `refund_financial_finalization_pending` "Every refund step was reported as done. The
refund still has to be finalised in AVYL."; `refund_authorizer_revoked` "The Owner who approved this refund no longer
has access. Cancel it or let it expire, then approve again if needed." Footer: "Approval is not proof that a refund
happened. Only a reported and finalised refund changes cash, card or credit records." (13.2B-D3). No actions. Task
read failure → "Refund steps are unavailable." with the attention data still shown.

### 7.7 O-6 Activity copy

| `eventType` / `summaryCode` | Copy |
|---|---|
| `operation_resolution.verify` | "Canonical check recorded" |
| `operation_resolution.acknowledge` | "Owner acknowledgement recorded (not verification)" |
| `operation_resolution.withdraw` | "Owner acknowledgement withdrawn" |
| `local_recovery.claim_registered` | "Device recovery claim received" |
| `sale.refund.authorized` | "Refund approved (not yet carried out)" |
| `sale.refund.executing` | "Refund being carried out" |
| `sale.refund.executed` | "Refund steps reported done" |
| `sale.refund.completed` | "Refund completed" |
| `sale.refund.cancelled` | "Refund cancelled" |
| `sale.refund.attempt_started` | "Refund step started" |
| `sale.refund.attempt_reported` + `refund_attempt_executed|not_executed|uncertain` | "Refund step reported: done" / "not done" / "unsure" |
| any other / unrecognised item | "Shop activity recorded" (+ actor role and time when parseable) |

### 7.8 Attention reason copy

| Code | Copy |
|---|---|
| `owner_acknowledged` | "Owner acknowledged — not verified. Effects remain open." |
| `partially_verified` | "Some effects verified by shop records; others remain open." |
| `device_claim_registered` | "A tablet reported this entry. The report is not a shop record." |
| `refund_attempt_unresolved` | "Refund started; outcome not reported" |
| `refund_financial_finalization_pending` | "Refund steps done; not yet finalised" |
| `refund_authorizer_revoked` | "Approving Owner no longer has access" |
| `refund_attempt_executed` | "A refund step was reported done" |

### 7.9 O-7 Home refund tile

Renders `refundLifecycle` as "Refunds needing action" (unresolved attempts, done-not-finalised, approver revoked, near
expiry) with "Open Attention"; all zero → "No refunds need action." If `refundLifecycle` fails its isolated parse, the
tile shows "Refund status unavailable." and the rest of Home renders (§12.1).

### 7.10 F-V honesty

Empty state stays "No open attention items." 13.4 never renders "Nothing at risk" or "All exposures resolved"
(rejected credit-only/service-only sales are not attention items under frozen Sprint 12 §7.1; 13.3 §3.5).

---

## 8. Canonical / local / presentation state matrix

### 8.1 Three state layers

| Layer | Owner of truth | Exact names |
|---|---|---|
| **Backend** | Postgres | `operations.state`: `claimed`, `awaiting_dependencies`, `accepted`, `rejected`, `needs_attention` · `record_kind`: `verify`, `acknowledge`, `withdraw` · `tier`: `verified`, `acknowledged`, `unresolved` · `domain`: `none`, `cash`, `external_payment`, `credit_receivable`, `goods`, `service`, `unknown`, `integrity` · codes §8.7 · claim `parse_status`, `actor_provenance_status` · refund states `authorized`, `executing`, `executed`, `completed`, `cancelled`; attempts `unresolved`, `executed`, `not_executed` |
| **Derived presentation** | Pure client functions | `UNRESOLVED`, `CLASSIFIED`, `ACKNOWLEDGED`, `CLOSED_VERIFIED` (13.3 §7.1); settlement states (§8.3.1); command outcome classes (§8.5) |
| **Local-only device** | Dexie | `deliveryState`, `businessOutcome` · observations (per subject after F-10) · structured fault (§9.3) · `claimRegisteredId`, `claimConflictId` · resolution journal `PREPARED`, `SUBMITTED`, `TERMINAL`, `CANCELLED_NEVER_SENT` |

No new canonical state is introduced.

### 8.2 Owner resolution presentation

```
deriveResolutionState(subject):
  subject == null             → INELIGIBLE (presentation only)
  subject.resolutionSeq == 0  → UNRESOLVED
  subject.closesSubject       → CLOSED_VERIFIED
  subject.ackActive           → ACKNOWLEDGED
  otherwise                   → CLASSIFIED   (recordKind 'withdraw' adds "acknowledgement withdrawn")
```

| Presentation | Label | Copy | Permitted | Disabled/hidden | Refresh | Tests |
|---|---|---|---|---|---|---|
| Loading | "Loading review…" | — | resend if open attempt | others | query | O-T1 |
| Reader failed | "Review details are unavailable." | "Refresh to try again." | Refresh; resend | others | manual/reconnect | O-T2 |
| Permission denied | "Owner access is required." | — | none | all | — | O-T3 |
| INELIGIBLE | "No longer eligible for review" | "This item has no reviewable record in this shop." | resend if open | others | list | O-T4 |
| UNRESOLVED | "Not yet checked" | "Record a canonical check to see what shop records can prove." | Check, Acknowledge | Withdraw | subject/attention | O-T5 |
| CLASSIFIED | "Checked — still open" | "{u} effects have no proof in shop records." | Check, Acknowledge | Withdraw | as above | O-T6 |
| ACKNOWLEDGED | "Owner acknowledged — not verified" | "You recorded a statement. Effects stay open until shop records prove them." | Check, Replace, Withdraw | — | as above | O-T7 |
| CLASSIFIED after withdraw | "Acknowledgement withdrawn — still open" | "Your earlier acknowledgement remains in history." | Check, Acknowledge | Withdraw | as above | O-T8 |
| CLOSED_VERIFIED | "Closed — verified by shop records" | "Every effect is proven by shop records." | resend if open | all others | — | O-T9 |
| Partially verified | adds "{v} of {n} verified" | — | base | base | base | O-T10 |
| Open attempt PREPARED | "Request not sent yet" | "A request was prepared on this device but never sent." | Send, Discard — never sent | new decisions | journal | J-T6 |
| Open attempt SUBMITTED, uncertain | "Request not confirmed" | §7.2 pending variant | Send same request again | new decisions | journal | J-T8…J-T12 |
| Journal integrity fault (any attempt state, §11.2.6) | "Answers for this request disagree" | "AVYL returned answers for this request that do not agree. The first answer is kept: {first-result copy, §8.5.4}. Contact support." Shown in the pending request region; the canonical subject regions above are rendered from the subject read exactly as without the fault | Send same request again only if the attempt is still SUBMITTED | no dismiss or clear control; new decisions while the attempt is open | journal | O-T37, J-T73 |

### 8.3 Worker status from the shared settlement classifier (RV-03)

#### 8.3.1 Shared pure classifier and effective observation **[PROPOSED]**

**Consumers of projection decisions today (complete inventory, `packages/sync/src/projection.ts` unless noted):**

| # | Consumer | Decision it makes today | Reference |
|---|---|---|---|
| C-1 | `resolutionVerifiesDomain` / `resolutionVerifiesProduct` | Verified cash / product from `operation.resolutionObservation` | `:79-84` |
| C-2 | `selectProjectionRelevantOperations` | Pull scope: inventory unsettled (unverified physical products, movement not observed) or cash unsettled (non-zero cash, no movement/domain proof, not verified) | `:397-436` |
| C-3 | `projectionProductReferenceIds` | Product references to request: products of operations without inventory movement proof, minus verified products (kind not yet known) | `:442-463` |
| C-4 | `buildInventoryProjection` | Quantity overlay per unverified physical product; `unresolvedOperationIds` when any unverified product exists and `isPhysicalUnresolved` | `:465-518` |
| C-5 | `isPhysicalUnresolved` / `physicalResolutionPolicy` | `unresolved_physical` for `REJECTED`/`NEEDS_ATTENTION` sale/expense; `pending` for `NONE`; `accepted`; `settled_nonphysical` | `:258-274, 385-394` |
| C-6 | `buildCashProjection` | Skip zero cash, verified cash, observed cash; current-session overlay vs historical totals by session; `currentUnresolvedCashCents` when `unresolved_physical` **or** `LOCAL_RECOVERY`; `unresolvedOperationIds` for unresolved, pending or accepted-unobserved | `:520-600` |
| C-7 | `toSanitizedProjectionInput` | Drops the observation whenever any fault exists; only `sale.create`/`expense.record` v2 enter | `apps/web/src/offline/projection-input-repository.ts:24-80` |
| C-8 | Coordinator merge and projection input | Persists observations, then re-merges per row before building (F-14); `observationsById` keyed by `operationId` (F-10) | `apps/web/src/offline/projection-coordinator.ts:563-615` |
| C-9 | Worker detail presentation | (new) per-domain lines and headline | §8.3.2–§8.3.3 |
| C-10 | Worker Home cash card | `currentUnresolvedCashCents`, `historicalUnresolvedCashCents` from C-6 | `routes/worker/worker-home-data.ts:137-139, 194-195`; `WorkerHomePage.tsx:440-462` |

After the refactor every one of C-1…C-10 obtains verification, settlement and unresolved-physical decisions from the
two functions below. No consumer reads `resolutionObservation`, `resolutionObservations` or the fault field directly.

**Step 1 — effective observation (single source of verification truth):**

```ts
type SubjectKey = `operation:${string}` | `local_claim:${string}`;   // canonical subject identity (F-10)

interface EffectiveObservation {
  readonly source: 'none' | 'subjects';
  readonly verifiedDomains: ReadonlySet<'cash' | 'inventory'>;
  readonly verifiedProducts: ReadonlySet<string>;
  readonly contributingSubjects: readonly { key: SubjectKey; recordId: string; resolutionSeq: number }[];
  readonly fault: StructuredFault | null;     // §9.3
}

selectEffectiveObservation(row: {
  resolutionObservations?: Readonly<Record<SubjectKey, Observation>>;   // per subject, after F-10
  resolutionObservation?: Observation;                                    // legacy single value (pre-F-10 rows)
  resolutionObservationFault?: StructuredFault | LegacyFaultString;
}): EffectiveObservation
```

Rules, in order:
1. Any fault with `code: 'resolution_regression_observed'` on any subject of the row, any legacy string fault, or any
   unparseable fault value → `source: 'none'`, empty sets (13.3 M6, fail-closed; no regression-fault bypass through
   another subject).
2. Otherwise, for each subject: a subject with a `resolution_observation_conflict` fault contributes its frozen
   stored observation (13.3 M4 "keep stored; no clearing change"); a healthy subject contributes its stored
   observation; observations with a classifier version other than `rcss.resolution.exposure.v1` contribute nothing.
3. A legacy single `resolutionObservation` without subject identity contributes as one subject `operation:<unknown>`
   only while no keyed observation exists for the row; once keyed observations arrive it is discarded by the F-10
   client migration (§9.4), never unioned with them.
4. Verified sets are the **union** across contributing subjects (§9.4 basis). Clearing is set membership, so the same
   domain or product verified by two subjects clears exactly once and is never lost when one subject's sequence
   advances without it (the per-subject monotonic rule M5/M6 governs each subject independently).

**Step 2 — settlement classification:**

```ts
type DomainSettlement =
  | 'settled_by_movement'            // canonical movement observed (base movementOperationIds or observedPhysicalDomains)
  | 'cleared_by_verified_resolution' // EffectiveObservation verifies the domain/product
  | 'outstanding'                    // still counted by this device
  | 'reference_pending';             // product kind unknown; operation stays in pull scope; builders fail closed

interface DeviceSettlement {
  readonly operationId: string;
  readonly sessionId: string;                               // the operation's shopSessionId
  readonly resolutionPolicy: 'pending' | 'accepted' | 'unresolved_physical' | 'settled_nonphysical';   // C-5
  readonly deliveryLocalRecovery: boolean;
  readonly cashUnresolvedPhysical: boolean;                 // policy unresolved_physical OR LOCAL_RECOVERY (C-6, F-16)
  readonly inventoryUnresolvedPhysical: boolean;            // policy unresolved_physical only (C-4, F-16)
  readonly cash: { readonly effect: 'none' }
    | { readonly effect: 'present'; readonly deltaCents: string;
        readonly state: Exclude<DomainSettlement, 'reference_pending'> };
  readonly inventory: { readonly effect: 'none' }
    | { readonly effect: 'underivable' }                    // derivePhysicalEffects returned null (invalid input)
    | { readonly effect: 'present'; readonly products: readonly {
          readonly productId: string; readonly state: DomainSettlement; readonly deltaThousandths: string | null }[] };
  readonly referenceCandidates: readonly string[];          // C-3: product ids needing references
  readonly countedByDevice: boolean;                        // any 'outstanding' or 'reference_pending'
  readonly anyClearedByResolution: boolean;
  readonly observation: EffectiveObservation;
}

classifyDeviceSettlement(
  operation: ProjectionOperation,                           // carries the row's EffectiveObservation (step 3)
  context: { inventoryMovementOperationIds: ReadonlySet<string>; cashMovementOperationIds: ReadonlySet<string>;
             productKinds: ReadonlyMap<string, ProductKind> | null },   // null: kinds not yet known (C-3 stage)
): DeviceSettlement | null   // null: not a projection operation (not sale.create/expense.record v2)
```

Rules (exactly today's semantics, centralised):
- Cash: `none` when `deriveCashDelta = '0'`; `settled_by_movement` when the id is in the cash movement set or
  `observedPhysicalDomains` contains `cash`; else `cleared_by_verified_resolution` when the effective observation
  verifies `cash`; else `outstanding`. (Today the cash builder checks verification before movement; both outcomes mean
  "not counted", and movement takes label precedence because it is the stronger canonical fact.)
- Inventory: if the id is in the inventory movement set or `observedPhysicalDomains` contains `inventory` → every
  product `settled_by_movement`. Otherwise each physical product id is `cleared_by_verified_resolution` when verified;
  else, with `productKinds = null`, it is a `referenceCandidate`; with kinds known, a non-physical kind drops out,
  an unknown kind is `reference_pending`, a physical kind is `outstanding`. `derivePhysicalEffects` returning `null` →
  `underivable` (today such an operation contributes no inventory effect; preserved).
- `cashUnresolvedPhysical` and `inventoryUnresolvedPhysical` are reported separately so that F-16's existing
  asymmetry is preserved exactly; neither is recomputed by any consumer.
- `external_payment`, `credit_receivable` and `service` are not device-projected and never appear here.

**Consumer contract:**

| Consumer | Uses |
|---|---|
| C-2 pull scope | relevant iff `countedByDevice` or any `referenceCandidates` |
| C-3 references | union of `referenceCandidates` (classification with `productKinds = null`) |
| C-4 inventory builder | add `deltaThousandths` for each product with state `outstanding`; `reference_pending` throws `MissingProjectionReferenceError` exactly as `derivePhysicalEffects` does today; `unresolvedOperationIds` iff any product `outstanding` and `inventoryUnresolvedPhysical` |
| C-6 cash builder | add `deltaCents` iff cash state `outstanding`; to the current overlay when `sessionId` equals the base session, else to `historicalUnresolvedCashBySession[sessionId]`; `currentUnresolvedCashCents` iff current-session and `cashUnresolvedPhysical`; `unresolvedOperationIds` iff `outstanding` and (`cashUnresolvedPhysical` or `resolutionPolicy ∈ {pending, accepted}`) |
| C-7 projection input | carries `EffectiveObservation` (not the raw stored value); faults no longer silently drop data — step 1 decides |
| C-8 coordinator | step 3 below |
| C-9 Worker detail | §8.3.2–§8.3.3 read the same `DeviceSettlement` computed for the projection in the same refresh |
| C-10 Worker cash card | unchanged source (C-6 output) |

**Step 3 — same-refresh application (fixes F-14):** inside the coordinator's refresh,
`mergeWorkerResolutionObservations` becomes the **only** merge. It runs once per refresh inside the outbox `rw`
transaction, persists per-subject results and faults, and returns, per row, the resulting `EffectiveObservation`
(`selectEffectiveObservation` over the post-merge row). The coordinator replaces each selected operation's
observation with that returned value before calling the builders; the second `mergeResolutionObservation` call and
the re-read at `projection-coordinator.ts:589-615` are removed. Projection snapshot, Worker detail and Home therefore
reflect a new verifying observation in the same refresh (CLS-T7), and a regression or conflict detected in this
refresh takes effect in this refresh.

#### 8.3.2 Per-domain lines (detail screen)

| Classifier state | Cash line | Stock line (per product) |
|---|---|---|
| `settled_by_movement` | "Cash: included in the shop's cash records." | "Stock for {name}: included in the shop's stock records." |
| `cleared_by_verified_resolution` | "Cash: accounted for in shop records after Owner review. This tablet no longer counts it." | "Stock for {name}: accounted for in shop records after Owner review. This tablet no longer counts it." |
| `outstanding` | "Cash: this tablet still counts {amount} in its till total, pending review." (accepted rows: "Cash: recorded; this tablet will match the shop total after the next sync.") | "Stock for {name}: this tablet still counts it, pending review." (accepted: "…will match after the next sync.") |
| `reference_pending` | — | "Stock for {name}: waiting for product details." |
| classifier `null` | "Stock and cash effects for this kind of entry are not shown on this tablet." | |

#### 8.3.3 Headline precedence

1. Persistent fault, `claimConflictId`, or a non-empty `journalIntegrityFaults` on this row's claim attempt (§11.2.6)
   → `integrity_alarm`.
2. `LOCAL_RECOVERY`, stored envelope unreadable → `claim_envelope_unreadable`.
3. `LOCAL_RECOVERY`, open SUBMITTED claim attempt → `claim_unconfirmed`.
4. `LOCAL_RECOVERY`, `claimRegisteredId` set → `claim_submitted`.
5. `LOCAL_RECOVERY` → `local_recovery`.
6. `DELIVERED/ACCEPTED`, classifier non-null and **every present domain `settled_by_movement`** →
   `confirmed_by_shop_records`.
7. `DELIVERED/ACCEPTED` → `accepted`.
8. `DELIVERED/REJECTED` → `rejected`; `DELIVERED/NEEDS_ATTENTION` → `needs_attention`.
9. `AWAITING_DEPENDENCIES` → `awaiting_dependency`; `LEASED` or `QUEUED` with `attemptCount > 0` → `pending_check`;
   `QUEUED` → `pending_sync`.

Modifiers (chips, never headlines): `anyClearedByResolution && countedByDevice` → "Partly accounted for";
`anyClearedByResolution && !countedByDevice` → "No longer counted on this tablet".

**"Confirmed by shop records" is used only in rule 6.** A non-accepted entry never receives a confirmed or resolved
headline, even when every device-projected domain is cleared, because card, credit and service exposure are not
device-projected and the Worker reader does not expose closure. The Rev 1 keys `verified_by_records`,
`partially_verified` (as a headline) and `claim_matched` are **removed**: the Worker reader does not say which code
verified a domain, so a "match" cannot be inferred.

| Key | Label | Copy | Actions | Source | Tests |
|---|---|---|---|---|---|
| `pending_sync` | "Saved on this tablet" | "Waiting to send. Do not enter it again." | view | Dexie | W-T1 |
| `pending_check` | "Checking with the server" | "AVYL is confirming this. Do not enter it again." | view | Dexie | W-T2 |
| `awaiting_dependency` | "Waiting for related work" | "This will be checked after an earlier item. Do not enter it again." | view | Dexie | W-T3 |
| `accepted` | "Recorded" | "Saved in the shop records. This tablet will update its totals after the next sync." | view | outcome | W-T4 |
| `confirmed_by_shop_records` | "Confirmed by shop records" | "The shop's records include this entry." | view | outcome + classifier | W-T5 |
| `rejected` | "Not recorded" | "Tell the Owner. Do not enter it again." | view | outcome | W-T6 |
| `needs_attention` | "Needs Owner review" | "Do not enter it again. The Owner will check it." | view | outcome | W-T7 |
| `local_recovery` | "Kept on this tablet" | "AVYL could not send this safely. It is kept here so nothing is lost. Do not enter it again." | Send to Owner | Dexie | W-T8 |
| `claim_unconfirmed` | "Not sure it was sent" | §6.2 variant | Send the same request again | journal | W-T9 |
| `claim_submitted` | "Sent to the Owner" | "Still kept on this tablet. The Owner decides what happened." | view | `claimRegisteredId` | W-T10 |
| `claim_envelope_unreadable` | "Can't send from this tablet" | "This saved item could not be read for sending. Show this screen to the Owner. Do not enter it again." | view | parse failure | W-T11 |
| `integrity_alarm` | "Records do not agree" | §6.2 integrity notice | view | fault / conflict / journal fault | W-T12, W-T19 |
| Offline modifier | — | "Connect to the internet to send this." | view | `navigator.onLine`, `canSync` | W-T13 |
| Not own / missing | "Not on this tablet for your account" | — | Home | identity fence | W-T14 |

The Worker never sees `owner_acknowledged` (DQ-4).

### 8.4 LOCAL_RECOVERY reason lines

| `lastTransportMessageCode` | Secondary line |
|---|---|
| `membership_provenance_unavailable`, `legacy_membership_provenance_missing` | "The account that saved this could not be confirmed." |
| `revoked_preservation_unavailable`, `revoked_actor_unavailable_owner_verified` | "The account that saved this no longer has access." |
| `local_sequence_conflict` | "This tablet's numbering did not match the server." |
| `operation_id_conflict` | "A different entry already uses this number." |
| other | "AVYL kept this safely for review." |

### 8.5 Command outcome classes (both roles)

#### 8.5.1 Outcome taxonomy — attempt-level certainty (R2-02, R3-01)

Two questions are kept separate:

- **Per send:** what this one HTTP request proves about its own database transaction.
- **Per attempt:** what is known about the frozen request across every send that was begun (§11.2, uncertainty
  ledger).

A thrown exception does not, by itself, prove anything about an earlier send. In particular, the kernel raises `42501`
(`not_authorized`, `actor_mismatch`) and `22023` (`operation_type_mismatch`) **before** its replay lookup
(`private.begin_operation`, `supabase/migrations/20261028015000_sprint_11_4_emergency_version_gate_hardening.sql:64-91`).
A retry of a request that already committed can therefore be refused before the kernel ever finds the stored result.

Per-send evidence classes, produced by `classifyResolutionOutcome(response)` from the raw transport result (HTTP status
or none, parsed body or parse failure, supabase-js error object or none, abort/timeout signal):

| Send class | What this send proves | How it is established |
|---|---|---|
| **A. Canonical acceptance** | The frozen request committed as `accepted` (first execution or replay) | HTTP 2xx, body parses as `operationOutcomeSchema` with `kind:'result'`, `state:'accepted'` and `operationId` equal to the attempt's frozen `operationId` |
| **B. Conclusive canonical rejection** | The kernel's single stored outcome for this operation id is a rejection, or the id is held by a different payload. Either way the frozen request can never be accepted later | (B1) HTTP 2xx `kind:'result'` with `state ∈ {rejected, needs_attention}` and `operationId` equal to the frozen id. The kernel persists exactly one terminal result per operation id and replays it, so this cannot contradict an earlier acceptance. (B2) HTTP 2xx `kind:'conflict'` (`operation_id_conflict`) for the frozen id. This writes an `operation_conflicts` row but **no operation row for this request**; because the payload is frozen, an earlier commit of this request would have replayed rather than conflicted |
| **C. Rollback of this send only** | This send's transaction rolled back (a database error aborts the RPC transaction, including any rows it had inserted), and the frozen request deterministically fails at the same raise site | Trusted database error (§8.5.2) whose SQLSTATE **and raise site** are on the allow-list (§8.5.3) |
| **D. Rollback of this send, retryable** | RC-4: canonical state changed after the snapshot; this send's whole transaction rolled back | Trusted database error with SQLSTATE `40001` and message exactly `resolution_concurrent_canonical_state_changed` (`…20261102190000_sprint_13_3j_rc4_retry_signal.sql:26`) |
| **E. Unknown for this send** | This send may or may not have committed | Everything else: no HTTP status (network), 502/503/504 or any gateway/HTML body, `PGRST…` codes, missing or malformed code, `request_failed`, abort or timeout (possibly after commit), 2xx with an unparseable body or a mismatched `operationId`, 401 session/JWT errors, a 403 without a PostgREST error body, `57014`, `55P03`, a trusted SQLSTATE that is not allow-listed (including `23505 local_sequence_conflict`), or any error lacking database provenance |

Attempt-level resolution (applied in `recordResolutionSendResult`, §11.2.3):

| Attempt outcome | Condition | Journal effect | Presentation |
|---|---|---|---|
| **Committed acceptance** | Any send of the attempt returns A, from any sender token, while SUBMITTED, and that token's entry was unclassified or `UNRECORDED` (§11.2.3 step 2) | TERMINAL `ACCEPTED`; terminal evidence persisted (§11.2.3 step 4) | "Review recorded." / "Sent to the Owner." |
| **Conclusive rejection** | Any send returns B, from any sender token, while SUBMITTED, under the same entry condition | TERMINAL `REJECTED` / `NEEDS_ATTENTION` / `CONFLICT`; terminal evidence persisted (§11.2.3 step 5). Copy distinguishes a stored rejection (B1, "AVYL recorded that this request was refused") from an id conflict (B2, integrity copy) | §8.5.4 |
| **Proven not saved** | The **current send** (the latest begun send, `sendNo = sendCount`, §11.2.2) returns C, **and** every other send of the attempt is classified rollback-certain (C, D or `NOT_SENT`), so `possiblyCommittedSends = 0` (§11.2.3) | TERMINAL `DB_REJECTED` (+ SQLSTATE and raise-site message) | "AVYL refused this request. It was not saved." |
| **Refused after an uncertain send** | The current send returns C, but at least one other send is possibly committed | Stays SUBMITTED; `lastSignal: 'refused_after_uncertain_send'`, `lastSignalToken` = that send's token | "The latest send was refused before AVYL could check an earlier send. That earlier send may have been saved. Send the same request again once the cause is fixed (for example after signing in again)." Never "not saved" |
| **Retryable conflict** | The current send returns D | Stays SUBMITTED; `lastSignal: 'concurrent_state_changed'`, `lastSignalToken` = that send's token | "Shop records changed while saving. This send was not saved. Send the same request again to apply it to the latest records." Adds "An earlier send may still have been saved; sending again will show it" when `possiblyCommittedSends > 0`. Shown only while that send is still the current send (§8.5.4) |
| **Ambiguous** | The current send returns E; or the current send was begun and its result was never durably classified (`UNRECORDED`, `lastSignal: 'result_not_recorded'`); or the current send is unclassified and its lease has expired. This includes a new send begun after an earlier D, B or C signal: the earlier send's status is never carried over | Stays SUBMITTED; that send is counted possibly committed | "We could not confirm whether this was saved. Sending the same request again is safe: if it was already saved, AVYL shows the saved result and saves nothing twice." |

Rules:

- Only committed acceptance, conclusive rejection and proven-not-saved are terminal. Every other state keeps the
  attempt SUBMITTED with its frozen request; the envelope is never rebuilt.
- "Not saved" appears only for a proven-not-saved attempt without a journal integrity fault, or for the current send
  when all four conditions of §8.5.4 hold (signal bound to the current send token, that exact send classified D in the
  ledger, the entry still D, no inference about any other send). It never describes an attempt that has a possibly
  committed send, and it never describes an earlier send.
- **A new send never inherits an earlier send's status.** `beginResolutionSend` sets `lastSignal = null` and
  `lastSignalToken = null` in the same transaction that increments `sendCount` (§11.2). The earlier send's evidence
  stays in its own ledger entry and only contributes to `possiblyCommittedSends` / `rollbackCertainSends`.
- A later C or D never reduces the uncertainty created by an earlier send. Only that earlier send's own late
  authoritative result (A, B, C or D arriving for its token while its entry is `UNRECORDED`) reclassifies it; no other
  reclassification exists (§11.2.3 step 2).
- After the attempt is TERMINAL, every further result is handled by the terminal outcome matrix (§11.2.5): equivalent
  outcomes are idempotent, stale transport information changes only its own entry, and contradictory authoritative
  outcomes are preserved as journal integrity faults without changing the first result.
- `resolution_seq_stale` is a B1 outcome: conclusive and TERMINAL. A new decision needs a fresh subject read and new
  Owner intent (new attempt id, new operation id, new `expectedResolutionSeq`).
- HTTP 401 (PostgREST JWT/session errors, e.g. `PGRST301`/`PGRST303`) is a session problem: class E, with "Sign in
  again, then send the same request again". HTTP 403 carrying a PostgREST error body with code `42501` is a trusted
  database authorisation error (class C candidate). A 403 without such a body is class E. The two are never
  conflated.
- The attempt is actor-scoped; only the same actor can resend it (§11.2).

#### 8.5.2 Trusted database error contract

An error is a **trusted database error** only when all of the following hold; otherwise it is class E:

1. The transport reached the configured Supabase REST endpoint and returned an HTTP status (no network/abort error).
2. The status is not 401, 502, 503 or 504.
3. The response body parsed as a PostgREST error object (`code`, `message`, `details`, `hint`; strings or null),
   i.e. supabase-js `PostgrestError` populated from the JSON body rather than from a fetch exception.
4. `code` matches `^[0-9A-Z]{5}$` and does not start with `PGRST`.
5. The adapter records the provenance explicitly as `{provenance: 'database', sqlstate, message, httpStatus}`; any other
   error is recorded as `{provenance: 'transport' | 'gateway' | 'postgrest' | 'session' | 'client' | 'unknown', ...}`
   (F-15).

Database provenance proves rollback of **that send's** RPC transaction. PostgREST runs each RPC call in one
transaction and an error aborts it. It does not prove anything about other sends, and it makes the send class C only
through §8.5.3.

#### 8.5.3 Allow-listed rollback sites (corrected against source)

A trusted error is class C only when both its SQLSTATE and its message match a confirmed raise site on the resolution
or claim command path. Any other combination is class E.

| SQLSTATE | Message (raise site) | Source | Why the frozen request deterministically fails here |
|---|---|---|---|
| `42501` | `not_authorized`: `auth.uid()` is null | `private.begin_operation` (`…20261028015000…:66`) | The request is evaluated without an authenticated user. Note: this also occurs after a session loss, which is why C closes the attempt only when no earlier send is possibly committed |
| `42501` | `actor_mismatch`: envelope `actorId` ≠ `auth.uid()` | `begin_operation` (`…:73`) | The frozen actor differs from the caller; only another identity could pass |
| `42501` | `not_authorized`: replayed operation owned by another actor | `begin_operation` (`…:174`) | The id is held by another actor's operation |
| `22023` | `invalid_envelope`, `payload_too_large` | `private.parse_operation_envelope` (`20261023020000_row_scoped_revoked_membership_provenance.sql:10-27`, which converts every internal cast failure to `22023`) | Frozen envelope shape |
| `22023` | `operation_type_mismatch` | `begin_operation` (`…:75`) | Frozen type vs RPC |
| `22023` | `unsupported_operation_type`, `payload_version_unsupported` | `begin_operation` (`…:110-111`) | Frozen type/version not registered |
| `23514` | `resolution_record_pre_finish_invalid` **only when no `40001` signal was raised**, plus `resolution_record_commit_invalid` and `resolution_record_link_missing` | `resolution_verify` / `resolution_acknowledge` / `resolution_withdraw` assertions (`…13_3c…:205, 499, 575, 648, 702`; `…13_3h…:456`; `…13_3j…:23-27`) | RC-4 V1: "any other failed record assertion remains a non-retryable integrity failure" |

**Removed from Revision 3:**

- `22P02`. No reachable invalid-cast site exists on these command paths. `parse_operation_envelope` re-raises every
  cast failure as `22023`, and the resolution commands validate `subjectId` and `expectedResolutionSeq` by regex
  before casting (`…13_3h…:404-413`). A `22P02` is therefore unexplained and is class E.
- Generic `23514` from other sites. For example, the immutability triggers `resolution_records_are_immutable` and
  `recovery_claim_payload_pair_invalid` (`…13_3d…:74, 99`) are class E.

`42501` with `resolution_writer_role_required`, `resolution_transaction_authority_invalid`,
`resolution_operation_claim_invalid` or `resolution_append_context_invalid` (`…13_3d…:42, 64`; `…13_3c…:210, 357`) are
boundary or configuration failures. They are class E: a later resend after correction may legitimately execute or
replay.

`40001` with the exact RC-4 message is class D. Every other `40001`, and `40P01`, `57014`, `55P03`, `53xxx`, `08xxx`,
`XX000`, `P0001` (including `resolution_boundary_changed`, `…13_3c…:179`) and `23505` (`local_sequence_conflict`), is
class E.

Adding a site to the allow-list requires a design review entry naming the raise site.

#### 8.5.4 Presentation mapping

| Attempt state / code | Copy | Next step |
|---|---|---|
| ACCEPTED | Owner "Review recorded." / Worker "Sent to the Owner." | refresh |
| B1 `resolution_seq_stale` | "Someone else updated this item first. Your request was refused. Review the latest state before deciding again." | re-read; new decision = new attempt |
| B1 `resolution_unchanged` | "Nothing has changed since the last check." | — |
| B1 `resolution_closed` | "This item is already closed by verified records." | refresh |
| B1 `resolution_session_stale` | "Refused: reviews and reports can be sent only while the shop is trading." | new attempt when trading |
| B1 `resolution_subject_not_found`, `resolution_subject_ineligible` | "This item is no longer eligible for review." | refresh |
| B1 `acknowledgement_not_active` | "There is no active acknowledgement to withdraw." | refresh |
| B1 `linked_operation_invalid` | "A linked record is not an accepted shop record." | — |
| B1 `not_authorized`, `claim_actor_not_authorized` | Owner "Owner access is required." / Worker "Only the person who made this entry can send it. Ask the Owner." | — |
| B1 `claim_already_registered` + ref | "Already sent to the Owner." (register the returned claim id) | — |
| B1 `claim_key_conflict` + ref | integrity copy; set `claimConflictId` | — |
| B1 `claim_shop_mismatch`, `claim_device_mismatch` | "This entry belongs to a different shop or tablet." | — |
| B1 `invalid_payload` | "AVYL refused this request. Contact support." | — |
| B1 `needs_attention` state | "The request needs attention and was not recorded as a review." | refresh |
| B2 conflict | "This request conflicts with an earlier one. Contact support." | — |
| DB_REJECTED `42501` | "AVYL refused this request: access is required. It was not saved." | — |
| DB_REJECTED `22023` | "AVYL refused this request as invalid. It was not saved. Contact support." | — |
| DB_REJECTED `23514` | "This request was not saved because shop records do not agree. Contact support." | — |
| SUBMITTED `refused_after_uncertain_send` | see §8.5.1 | explicit resend after fixing the cause |
| SUBMITTED `concurrent_state_changed` (only under conditions 1–4 below) | see §8.5.1 | explicit resend |
| SUBMITTED `result_not_recorded` (current send `UNRECORDED`) | ambiguous copy (§8.5.1) | explicit resend |
| SUBMITTED ambiguous (any E cause, unclassified current send with an expired lease, or a signal not bound to the current send) | see §8.5.1 (+ "Sign in again first." for session causes) | explicit resend |
| SUBMITTED, current send unclassified with an unexpired lease | "Sending…" (this tab) / "Sending on another screen…" | none until the lease ends |
| Any state with a journal integrity fault (§11.2.6) | Alarm "Answers for this request disagree" + "First recorded result: {copy of the terminal outcome, or of the current SUBMITTED state}". Certainty sentences ("It was not saved", "saves nothing twice") are withheld while a fault exists | resend only if still SUBMITTED; no clear control |
| Offline before send | "Connect to make this change." (attempt stays PREPARED; nothing was sent) | reconnect |

**Presentation derivation (R4-01) [PROPOSED].** `deriveAttemptPresentation(row, now, thisTabToken)` is a pure
function of the persisted row. It is the only source of journal status copy for both roles. Let `currentToken =
${attemptId}:${sendCount}` (null when `sendCount = 0`) and `current` = the entry with `sendNo = sendCount`.

1. `journalIntegrityFaults` non-empty → the alarm row above. The first-result copy is computed by steps 2–5 with
   certainty sentences removed.
2. `TERMINAL` → the terminal row for `terminalOutcome` / `resultCode`. `PREPARED` → "Request not sent yet".
3. `current` unclassified and `leaseOwnerToken = currentToken` with an unexpired lease → "Sending…".
4. A stored `lastSignal` is **used only if `lastSignalToken = currentToken`**. Any other signal is ignored, and the
   attempt is presented as ambiguous. This mismatch cannot arise under §11.2, so ignoring the signal is a defensive
   fallback. It never shows the older signal's copy.
5. Otherwise, by the current entry and its bound signal: D + `concurrent_state_changed` → retryable conflict;
   C + `refused_after_uncertain_send` → refused after an uncertain send; everything else (E, `UNRECORDED`,
   `result_not_recorded`, unclassified with an expired lease, or a signal that disagrees with the entry's class) →
   ambiguous.

**"This send was not saved" is permitted only when all of the following hold:**

1. `lastSignal = 'concurrent_state_changed'` and `lastSignalToken = currentToken`.
2. That exact send has authoritative rollback evidence: `current.evidence = 'D'`, recorded from a trusted database
   error with the exact RC-4 message (§8.5.3).
3. The ledger entry is still class D (entries are write-once, §11.2.3 step 2, and no journal integrity fault exists).
4. The copy says nothing about any other send being unsuccessful. When `possiblyCommittedSends > 0` it adds "An
   earlier send may still have been saved; sending again will show it".

A send begun after a D starts with `lastSignal = null`. Until its own result is recorded it is "Sending…". If its
result is never recorded, it is ambiguous. It never shows the previous send's "not saved" copy (J-T56…J-T58).

The Revision 1 "Check status" copy remains withdrawn. No status reader exists for these commands. The only safe
confirmation is re-sending the identical request, which the kernel answers from its stored result when the request
was already applied.

### 8.6 Domain copy

| Domain | Label | Unresolved explanation (v1) |
|---|---|---|
| `none` | "No goods, money or service (by type)" | — |
| `cash` | "Cash" | "Shop records cannot prove cash for a single entry. Stays open." |
| `external_payment` | "Card or external payment" | "Shop records cannot prove an outside payment. Stays open." |
| `credit_receivable` | "Customer credit (debt)" | "Shop records cannot prove unrecorded credit. Stays open." |
| `goods` | "Stock: {product}" | per §5 code |
| `service` | "Service: {product}" | "Shop records cannot prove a service was provided. Stays open." |
| `unknown` | "Effect unknown" | "AVYL could not work out what this entry did. Stays open." |
| `integrity` | "Record integrity problem" | "Shop records are inconsistent for this entry. Contact support. Stays open." |

### 8.7 Code copy

| Code | Tier | Copy |
|---|---|---|
| `no_external_effect_by_type` | verified | "This kind of entry never moves goods, money or service." |
| `represented_by_count_adjustment` | verified | "A later approved stock count adjustment includes this." |
| `claim_matches_accepted_operation` | verified | "Matches an entry already recorded in the shop." |
| `count_decision_pending` | unresolved | "A later stock count is waiting for your decision." |
| `no_valid_approved_count_decision` (`rejected`) | unresolved | "The later count difference was not adjusted." |
| `no_valid_approved_count_decision` (`superseded_undecided`) | unresolved | "The later count was replaced before a decision." |
| `zero_difference_no_inference` | unresolved | "The later count matched expected stock. That does not prove this sale." |
| `count_evidence_incomplete` | unresolved | "The count approval is incomplete in shop records." |
| `session_order_unknown` | unresolved | "AVYL cannot tell whether the count came after this sale." |
| `no_later_count` | unresolved | "No later stock count covers this product yet." |
| `no_canonical_proof_available` | unresolved | domain explanation §8.6 |
| `exposure_unknown` | unresolved | "Effect unknown." |
| `canonical_residue_present` | unresolved | "Shop records are inconsistent for this entry." |
| `claim_tracked_by_operation` | unresolved | "Handled with the original operation's review." |
| `canonical_operation_not_terminal` | unresolved | "The original entry is still being processed." |
| `operation_id_held_by_different_operation` | unresolved | "A different entry already uses this number." |
| `device_sequence_held_by_different_operation` | unresolved | "A different entry already uses this tablet position." |
| `no_canonical_operation` | unresolved | "The shop has no record of this entry." |
| `claim_unparseable` | unresolved | "The tablet's report could not be read." |
| `owner_acknowledged` | acknowledged | "Owner acknowledged — not verified." + classification line |
| any unlisted | — | "Status not recognised — still open." |

Reason copy: `initial_review` "First check"; `recheck_after_count_decision` "Re-check after a count decision";
`recheck_after_new_operation` "Re-check after a new entry"; `recheck_other` "Re-check"; `investigated_cause_unknown`
"Investigated; cause unknown"; `owner_believes_effect_occurred` "Owner believes it happened";
`owner_believes_effect_did_not_occur` "Owner believes it did not happen"; `corrected_by_separate_command` "Corrected by
a separate entry"; `awaiting_external_information` "Waiting for outside information"; `other_reviewed` "Other —
reviewed"; `acknowledgement_entered_in_error` "Entered in error"; `new_information` "New information".

### 8.8 Evidence presentation

None in 13.4. The evidence slice adopts this mapping: no row = nothing shown; `PENDING_UPLOAD` "Upload not finished";
`COMMITTED` "Attached"; reviews "Owner accepted/rejected the file" (never "verified"); `EXPIRED` "Upload expired —
attach again"; `INVALID` "File could not be used"; `REVOKED` "Removed from use by the Owner"; `evidence_unavailable`
"File unavailable".

### 8.9 Operation-type labels (Worker)

| `operationType` | Label |
|---|---|
| `sale.create` | "Sale" |
| `expense.record` | "Expense" |
| `credit.repayment.record` | "Credit repayment" |
| `bank_deposit.record` | "Bank deposit" |
| `purchase.receive` | "Stock delivery" |
| `purchase.record_emergency` | "Emergency purchase" |
| `stock.count_submit` | "Stock count" |
| `cash.count` | "Cash count" |
| `inventory.write_off` | "Stock write-off" |
| `inventory.convert` | "Stock conversion" |
| `sale.correct` | "Sale correction" |
| anything else | "Saved entry" |

Totals are shown only for types with a validated payload parser (`savedItemTotal`, `worker-home-data.ts:43-72`).

---

## 9. Offline-first behaviour

### 9.1 Verified device model (EXISTING)

Immutable envelope fields (`database.ts:686-700`); LOCAL_RECOVERY terminal and counted (`state-machine.ts:13-24`;
`projection.ts:561-565`); observation merge under the identity fence (`resolution-observation.ts:12-45`).

### 9.2 Behaviour by situation

| Situation | Worker | Owner |
|---|---|---|
| Offline | Items, totals lines, reference visible; send controls disabled | Owner routes online-only |
| Reconnection | Sync + pull; presentation recomputed from Dexie; open journal attempts are **not** auto-resent | Queries refetch; open attempts not auto-resent |
| Pending outbox commands | `pending_sync` / `pending_check` | n/a |
| Unknown command outcome | Journal SUBMITTED → explicit "Send the same request again" | same |
| Duplicate submissions | Subject guard, lease, `useIsMutating`, server fences | same |
| Delayed observations | Status from stored state only; no time-based assumption | n/a |
| Rebase / monotonic merge | Per-subject M1–M6; sticky faults (§9.3) | Subject accepted monotonically by `resolutionSeq` |
| Multi-device | Own rows on this tablet only; never "all clear for the shop" | All devices |
| Canonical resolution arrival | Classifier changes; lines and totals change in the same refresh | Item leaves list only on `closesSubject` |
| Safe clearing | Only classifier `cleared_by_verified_resolution` or `settled_by_movement` | n/a |

### 9.3 Persistent integrity faults (RV-02)

**Storage representation [PROPOSED]** — replace the single optional string with a sticky structured fault on the
outbox row (not indexed, so no Dexie version bump for this field):

```ts
resolutionObservationFault?: {
  readonly code: 'resolution_regression_observed' | 'resolution_observation_conflict';
  readonly subjectKind: 'operation' | 'local_claim' | 'unknown';   // 'unknown' until F-10 lands
  readonly storedRecordId: string | null; readonly storedSeq: number | null;
  readonly incomingRecordId: string | null; readonly incomingSeq: number | null;
  readonly firstObservedAt: string;                                  // ISO, device clock, display only
}
```

Legacy compatibility: a stored string `'resolution_regression_observed'` (current 13.3 WIP shape, `model.ts:44`) is
read as `{code: 'resolution_regression_observed', subjectKind: 'unknown', ids null}`; a value failing the zod schema is
treated as a regression fault, never as healthy.

**Fault types and projection effect (coordinated with 13.3 §13 M4/M6):**

| Fault | Trigger | Effective observation | Rationale |
|---|---|---|---|
| `resolution_regression_observed` | M6: higher seq lacks a stored verified domain/product | **None** (all effects counted again) | 13.3 §13 M6 "restore the affected effect (fail-closed visibility)"; existing behaviour (`projection-input-repository.ts:61`) |
| `resolution_observation_conflict` | M4: equal seq, different record id | The **stored** value, frozen | 13.3 §13 M4 "keep stored; no clearing change"; only persistence is added |

Fault effects are applied only by `selectEffectiveObservation` (§8.3.1 step 1), which `projection-input-repository.ts`
and every other consumer call: a regression fault on **any** subject of a row suppresses clearing from **every**
subject of that row (no bypass through the other subject); a conflict fault freezes only its own subject's stored
observation. Faults are stored per subject (`subjectKind` + `subjectId`) once F-10 lands.

**Merge rejection:** while a fault exists on a row (for that subject after F-10), `mergeWorkerResolutionObservations`
stores nothing for that row and reports `resolution_observation_faulted`; the write that currently clears the fault
(`resolution-observation.ts:38`, `resolutionObservationFault: undefined`) is removed (F-11).

**UI visibility:** `integrity_alarm` headline (§8.3.3) on the Home list and detail; the Home attention card counts
faulted rows; sign-out inspection reports faulted rows as needing attention.

**Reload persistence:** stored in Dexie on the outbox row; survives reload, re-sign-in of the same actor, and app
update.

**Cross-device boundaries:** device-local; never synced or sent to the server; other tablets are unaffected; the
Owner works from canonical records and is told by the Worker ("Tell the Owner").

**Rebase behaviour:** pull/rebase writes (`projection-coordinator.ts:563-615`) carry the fault forward and do not
re-merge a faulted row; the coordinator's alarm-specific branching reads the stored fault.

**Clearing authority:** **none in Sprint 13.4.** No Worker action, Owner action, dismissal, later observation or timer
clears a fault. A future supported recovery procedure needs its own design. The fault's projection effect is always the
more conservative of the two possibilities, so leaving it in place never hides uncertainty.

**Prerequisite:** F-10 must be resolved first; otherwise legitimate dual-subject observations would raise permanent
false faults.

**Journal integrity faults (R4-02).** The resolution journal's `journalIntegrityFaults` (§11.2.6) follow the same
rules: stored in Dexie on the attempt row, never synced, never cleared by any action, observation or timer, counted by
the Home attention card and reported by sign-out inspection. They change presentation only (§8.5.4, §8.3.3 rule 1);
they never change the attempt's terminal outcome, the outbox row, claim registration or any projection.

### 9.4 F-10 contract — CONFIRMED EXISTING DEFECT — OWNER: SPRINT 13.3

Independently confirmed in the Revision 2 review. Sprint 13.3 owns the correction; Sprint 13.4 does not modify the
backend and starts Phase 3 only after the correction is accepted. The contract below is what 13.4 builds against.

**Reader contract (13.3):**
1. Each row of `worker_resolution_observations` carries `subjectKind` (`'operation' | 'local_claim'`) and `subjectId`
   (the operation id, or the claim id) in addition to the existing fields; `operationId` remains the device row key
   (the claim's `original_operation_id` for claim subjects).
2. Rows are ordered by `operation_id, subject_kind, subject_id, seq`; at most one (latest) row per subject.
3. Scope rules are unchanged (Worker: own operations and own claims on the named device).

**Client contract:**
1. Observations are keyed by canonical subject identity `${subjectKind}:${subjectId}` within the device row
   `${shopId}:${operationId}`; stored as `resolutionObservations: Record<SubjectKey, Observation>` (non-indexed).
2. The coordinator's map is keyed by `SubjectKey`, never by `operationId` alone; distinct operation and claim
   observations are never collapsed.
3. M1–M6 run per subject against that subject's stored value only. Sequences of different subjects are never compared;
   a lower or higher sequence on one subject relative to another is not a conflict or regression.
4. Faults are recorded per subject (§9.3).
5. Migration of a legacy single `resolutionObservation`: when the first keyed observation for the row arrives, a legacy
   value whose `recordId` equals the incoming operation-subject `recordId` is re-keyed to that subject; otherwise the
   legacy value is discarded (it never contributes after keyed data exists, and it is not treated as a fault, because
   the keyed reader is the canonical source). Discarding can only restore counted effects, never clear them, until the
   keyed observation re-establishes clearing in the same refresh.
6. Verified sets are combined only by §8.3.1 step 1: per subject, latest stored, fault rules applied, then union.

**Basis for the union (corrects Revision 2).** Revision 2 claimed that an operation subject and a claim subject
cannot both verify for the same operation id. That claim is withdrawn; the design does not rely on mutual exclusivity.
The union is sound because each subject's verified dispositions are **independent canonical verifications**: a
`verified` tier exists only when the server derived proof for that specific domain or product
(`represented_by_count_adjustment`, `claim_matches_accepted_operation`, or `no_external_effect_by_type`; 13.3 §4), the
database enforces per-subject monotonicity (13.3 §7.4), and each verified effect proves canonical representation of
that effect regardless of which subject carried it (D3). Clearing is set membership, so a domain or product verified by
both subjects is cleared once, and one subject's later record cannot remove clearing established by the other.

**Client unit tests (13.4 Phase 3, after the 13.3 correction):**

| ID | Test |
|---|---|
| OBS-T1 | Two rows with the same `operationId` and different `subjectKind` are stored separately; no fault |
| OBS-T2 | Per-subject M1–M6: operation seq 3 and claim seq 1 coexist without a fault (sequence disagreement across subjects) |
| OBS-T3 | Equal seq, different record id **within one subject** → conflict fault for that subject only |
| OBS-T4 | Union: operation verifies product A, claim verifies cash → both cleared; a later operation record (superset for its own subject) keeps the claim's cash clearing |
| OBS-T5 | Regression on one subject suppresses all clearing for the row (no bypass) |
| OBS-T6 | Legacy single observation migration per client contract item 5 |

**Disposable API acceptance criteria (13.3 correction):**

| ID | Criterion |
|---|---|
| OBS-API-T1 | Before the correction: a fixture with a Worker-owned non-accepted operation that has a resolution record **and** a claim for the same `original_operation_id` with a record produces two rows that the current client merges into a false alarm (reproduces F-10) |
| OBS-API-T2 | After the correction: each row carries `subjectKind`/`subjectId`; the client stores both subjects; no fault; projection clearing equals the union of independently verified sets; another Worker, another device and another shop receive no rows |

### 9.5 Actions that require online canonical authorisation

| Action | Online | Active latest session |
|---|---|---|
| Recovery claim submit / resend | Yes | Yes (server decides; a resend obtains a conclusive result) |
| Owner verify / acknowledge / withdraw / resend | Yes | Yes |
| Evidence, refund and correction acts | Yes | per backend (deferred slices) |
| Viewing local items, totals lines, reference, faults | No | No |

### 9.6 No alternate ledger

The UI computes no balances; Worker figures come only from `loadWorkerOperationalProjection`, whose builders use the
shared classifier. Presentation is recomputed on every read and never persisted as a resolution fact. New local writes:
resolution journal records, `claimRegisteredId`, `claimConflictId`, structured faults, per-subject observations.

---

## 10. Evidence and proof presentation

### 10.1 Vocabulary rules (enforced by COPY-T1)

| Concept | Required wording | Forbidden wording |
|---|---|---|
| Canonical fact | "shop records", "recorded" | — |
| Local device claim | "On this tablet only — not a shop record" / "Reported by a device — not a shop record" | "recorded", "confirmed" |
| Device clearing | "accounted for in shop records after Owner review", "no longer counts it" | "confirmed", "resolved", "matched" |
| Verified outcome | "Verified by shop records" + proof | "Verified" without proof |
| Administrative acknowledgement | "Owner acknowledged — not verified" | "resolved", "approved", "confirmed", "cleared" |
| Unresolved | "Still open", "Stays open" | "pending evidence" |
| Superseded | "Earlier review" | "deleted", "undone" |
| Refund approval | "approved (not yet carried out)" | "refunded" before `completed` |
| Tablet reference | "tablet reference" | "code to approve", "PIN", "password", "verification code" |
| Uncertain send | "could not confirm", "send the same request again" | "check status" |

### 10.2 Proof references (verified rows only)

| Code | Proof display |
|---|---|
| `represented_by_count_adjustment` | "Stock count #{countOrdinal} · {date} · approved adjustment" (join `proofCountId` to `loadStockReconciliation`, `features/inventory/stock-reconciliation-client.ts:68-76`; fallback "Stock count (details unavailable)") |
| `claim_matches_accepted_operation` | "Matches recorded entry" |
| `no_external_effect_by_type` | "By entry type" |

### 10.3 What evidence can and cannot do (D7)

Evidence never verifies, closes or clears. 13.4 renders no evidence UI and issues no evidence RPC (test EV-N1).

### 10.4 Evidence slice entry criteria (RV-07)

1. F-2 corrected and accepted in 13.3 (F2-T1…T5 green).
2. MC-3 Owner evidence reader (narrow, per subject, no path/hash).
3. A dedicated evidence upload journal (not the resolution or inventory journal): `requestId` (stable per intended
   file), `evidenceId`, `objectPath`, `expiresAt`, states `INTENT_REQUESTED → UPLOADING → UPLOADED → FINALIZING →
   COMMITTED|INVALID|EXPIRED`, finalize attempt count; reload recovery; same-`evidence_id` finalize retry; expired
   intents never resurrected (13.1 §27.7, §27.15).
4. Safe finalize retry semantics per the Edge statuses (`finalize-evidence/index.ts:159-295`).
5. Visibility: Worker own uploads only; Owner via MC-3; no paths, hashes or signed URLs rendered or logged.
6. Privacy and access tests including cross-tenant, cross-Worker and revoked-member reads (EV-API-T1).

### 10.5 F-2 narrow correction (13.3 scope; specified, not implemented)

- In `create_evidence_upload_intent`, replace the unconditional `operation_row.state <> 'accepted'` predicate with a
  kind-specific predicate: `operation_resolution_support` requires
  `rcss_resolution.resolution_subject_eligible(shop, 'operation', operation_id)`; `local_recovery_claim_support` and all
  13.1 kinds keep `state = 'accepted'`.
- Unchanged: kind enablement, subject resolution, membership `FOR SHARE`, Worker rule (operation actor = caller, role
  `worker`), tenant derivation from canonical rows, request-id binding, path generation.
- Re-pin the function fingerprint in `assert_evidence_capabilities` (as 13.3f did for version selection).
- Must not change any financial, inventory or resolution derivation.

---

## 11. Resolution interaction contracts

### 11.1 Common envelope

```
{ envelopeVersion: 1, operationId (uuid v4, minted once at prepare), operationType, payloadVersion: 1,
  shopId, actorId, actorMembershipId, deviceId, localSequence (allocated once at prepare),
  shopSessionId (latest active session at prepare), clientCreatedAt (prepare time), timezone: 'Africa/Johannesburg',
  dependencyIds: [], payload }
```

Validated by `operationEnvelopeV1Schema` before persistence. Never rebuilt after prepare.

### 11.2 Durable command journal (RV-01) **[PROPOSED]**

**Table.** New Dexie table `resolutionCommandAttempts` (Dexie version 16), primary key `[shopId+actorId+attemptId]`,
indexes `[shopId+operationId]`, `[shopId+deviceId+localSequence]`, `[shopId+actorId+state]`,
`[shopId+actorId+subjectKey]`. A dedicated table is chosen over widening `inventoryOperationAttempts` because that
table's Owner recovery index lets an Owner close another actor's attempts and is rendered by `InventoryRecoveryPanel`
with an exhaustive type label map (`routes/owner/InventoryRecoveryPanel.tsx:10`), which would misrepresent resolution
commands. Device sequence allocation is extracted from `prepareInventoryAttempt` (`inventory-attempts.ts:132-150`) into
a shared `allocateDeviceLocalSequence(tx, shopId, deviceId, at)` used by both journals inside their transactions; the
inventory journal's tests must stay green.

**Record:**

```ts
interface ResolutionSendEntry {
  readonly sendNo: number;                    // 1..sendCount; the send token is `${attemptId}:${sendNo}`
  readonly startedAt: string;
  readonly envelopeDigest: string;            // digest verified by beginResolutionSend for this send; equals the row's
  // Classification (write-once, §11.2.3 step 2). null → class, null → UNRECORDED, null → NOT_SENT, or
  // UNRECORDED → its own late A/B1/B2/C/D. No other transition exists.
  classifiedAt: string | null;                // null until this send's own result is durably recorded
  evidence: null | 'A' | 'B1' | 'B2' | 'C' | 'D' | 'E' | 'UNRECORDED' | 'NOT_SENT';   // per-send class (§8.5.1)
  possiblyCommitted: boolean;                 // true for E and UNRECORDED; false for A/B1/B2/C/D/NOT_SENT
  code: string | null;                        // outcome code (A/B1), 'operation_id_conflict' (B2) or SQLSTATE (C/D/E)
  message: string | null;                     // trusted raise-site message (C/D) only
  provenance: null | 'database' | 'transport' | 'gateway' | 'postgrest' | 'session' | 'client' | 'unknown';
  httpStatus: number | null;
  outcomeState: null | 'accepted' | 'rejected' | 'needs_attention';   // A/B1
  payloadHash: string | null;                 // A/B1 outcome `payloadHash` (stored semantic hash); null otherwise
  metadataHash: string | null;                // sha256(canonicalJson(outcome.metadata)) for A/B1
  replayed: boolean | null;                   // A/B1; transport information, never part of the canonical fingerprint
  canonicalFingerprint: string | null;        // A/B1/B2 only (§11.2.5)
  evidenceFingerprint: string | null;         // every classified entry (§11.2.3 step 2); compared on re-record
}

interface JournalIntegrityFault {             // §11.2.6; append-only; never rewritten or removed
  readonly faultNo: number;                   // 1, 2, 3 … in append order
  readonly code: 'contradictory_canonical_result' | 'payload_hash_mismatch' | 'send_evidence_rewrite_conflict'
               | 'uncertainty_counter_regression' | 'send_limit_reached';
  readonly sendToken: string | null;          // token whose incoming evidence raised the fault
  readonly establishedToken: string | null;   // token of the retained evidence it was compared with
  readonly establishedFingerprint: string | null;
  readonly incomingFingerprint: string | null;
  readonly incoming: null | { sendClass: string; code: string | null; provenance: string | null; httpStatus: number | null };
  readonly observedAt: string;                // device clock, display only
}

interface ResolutionCommandAttemptRecord {
  // Frozen identity (immutable after prepare)
  readonly shopId: string; readonly actorId: string;
  readonly attemptId: string;                 // stable per intended command; minted when the user commits to the decision
  readonly subjectKey: string;                // 'operation:<id>' | 'local_claim:<id>' | 'claim_source:<operationId>'
  readonly intentDigest: string;              // sha256(canonicalJson({operationType, payload})) for same-intent checks
  readonly envelopeDigest: string;            // sha256(canonicalJson(envelope)); verified before every send (J-T26)
  readonly operationId: string;
  readonly operationType: 'resolution.verify' | 'resolution.acknowledge' | 'resolution.withdraw' | 'recovery.claim_submit';
  readonly payloadVersion: 1;
  readonly deviceId: string; readonly localSequence: number;
  readonly shopSessionId: string; readonly membershipId: string;
  readonly envelope: Readonly<Record<string, unknown>>;
  // Lifecycle
  state: 'PREPARED' | 'SUBMITTED' | 'TERMINAL' | 'CANCELLED_NEVER_SENT';
  // Send ownership (§11.2.2)
  sendCount: number;                          // sends begun; monotonic; never decremented
  leaseOwnerToken: string | null;             // `${attemptId}:${sendNo}` of the current owner, or null
  leaseStartedAt: string | null;
  inFlightUntil: string | null;
  // Uncertainty ledger (§11.2.3)
  sends: ResolutionSendEntry[];               // one entry per begun send, in sendNo order (bounded: 100)
  possiblyCommittedSends: number;             // count of entries with possiblyCommitted = true (maintained in the same transaction)
  rollbackCertainSends: number;               // count of entries with evidence C, D or NOT_SENT
  lastSignal: null | 'concurrent_state_changed' | 'refused_after_uncertain_send' | 'cancelled_or_timed_out'
            | 'lock_wait_timeout' | 'request_timeout' | 'network_unknown' | 'gateway_unavailable' | 'postgrest_error'
            | 'session_expired' | 'missing_sqlstate' | 'untrusted_sqlstate' | 'response_unreadable' | 'result_not_recorded';
  lastSignalToken: string | null;             // token of the CURRENT send whose result set lastSignal; reset to null
                                              // (with lastSignal) by every beginResolutionSend (R4-01)
  // Terminal canonical outcome — every field below is write-once: set in the transaction that makes the row
  // TERMINAL and never changed afterwards (§11.2.3, §11.2.5)
  terminalOutcome: null | 'ACCEPTED' | 'REJECTED' | 'NEEDS_ATTENTION' | 'CONFLICT' | 'DB_REJECTED';
  terminalToken: string | null;               // token whose result closed the attempt
  terminalSendClass: null | 'A' | 'B1' | 'B2' | 'C';
  resultCode: string | null;                  // outcome code (A/B1), 'operation_id_conflict' (B2) or SQLSTATE (C)
  resultMessage: string | null;               // C only: the allow-listed raise-site message
  resultState: null | 'accepted' | 'rejected' | 'needs_attention';   // A/B1
  resultPayloadHash: string | null;           // A/B1 outcome payloadHash; null for B2 and C
  resultMetadataHash: string | null;          // A/B1
  resultEntityId: string | null;
  resultReplayed: boolean | null;             // provenance only
  resultCanonicalFingerprint: string | null;  // A/B1/B2 (§11.2.5); the value every later A/B is compared with
  resultProvenance: null | {                  // where the retained terminal evidence came from
    sendToken: string; sendNo: number; provenance: string; httpStatus: number | null;
    receivedAt: string | null; processedAt: string | null; recordedAt: string };
  // Journal integrity (§11.2.6) — replaces the Revision 4 single-valued journalIntegrityFault
  journalIntegrityFaults: JournalIntegrityFault[];   // append-only, first-fault-preserving; at most 32 stored
  journalIntegrityFaultOverflow: number;      // faults not stored because the cap was reached; monotonic
  readonly createdAt: string; submittedAt: string | null; closedAt: string | null;
}
```

**API.** Every state change runs in exactly one Dexie `rw` transaction over `resolutionCommandAttempts` (plus
`deviceStates`, `syncMetadata` and `authContexts` for prepare). Each function re-reads the row inside its transaction
and decides only from persisted state and its arguments.

| Function | Transaction and rules | Refusals |
|---|---|---|
| `prepareResolutionAttempt(db, input)` | Re-check the signed-in actor. If `attemptId` exists: the same `intentDigest` returns `existing`, otherwise `attempt_conflict`. If another **open** (PREPARED/SUBMITTED) attempt has the same `subjectKey`: `subject_attempt_open` with that attempt. Otherwise allocate `localSequence` (§11.2.1), mint `operationId`, build and validate the envelope, store `envelopeDigest`, and write PREPARED with `sendCount = 0` and empty `sends` | `not_signed_in`, `device_not_enrolled`, `sequence_exhausted`, `attempt_conflict`, `subject_attempt_open`, `envelope_invalid` |
| `beginResolutionSend(db, key, now) → { sendToken, envelope }` | One `rw` transaction. Re-check the signed-in actor and `envelopeDigest`; require PREPARED or SUBMITTED; require the lease to be free (§11.2.2); require `sendCount < 100` (otherwise append a `send_limit_reached` fault once, §11.2.6, and refuse). In this order: (1) if the previous send's entry is still unclassified (`evidence = null`), mark it `evidence: 'UNRECORDED'`, `possiblyCommitted: true`, counted once. It is no longer the current send after step 2, so no signal is written for it. (2) `sendCount += 1` (atomic: the read, the increment and the write are in this transaction) and append a new unclassified entry with this send's `envelopeDigest`. (3) Set `lastSignal = null` and `lastSignalToken = null`. (4) Set `leaseOwnerToken = sendToken = ${attemptId}:${sendCount}`, `leaseStartedAt = now`, `inFlightUntil = now + 15 s`, and PREPARED → SUBMITTED. Earlier entries, their evidence and the counters derived from them are not otherwise touched. Return the stored envelope object exactly as persisted. **The only path to a network send** | `not_signed_in`, `attempt_missing`, `attempt_closed`, `send_in_flight`, `envelope_digest_mismatch`, `send_limit_reached` |
| `recordResolutionSendResult(db, key, sendToken, evidence)` | Single entry point for every response handler (`evidence` = class A, B1, B2, C, D or E plus code, message, provenance, HTTP status and, for A/B1, state, payloadHash, metadata, replayed, entityId). It applies the entry rule (§11.2.3 step 2), then the attempt rules (§11.2.3 steps 3–7 and the matrix of §11.2.5), and appends any fault (§11.2.6), all in one `rw` transaction. The two operations below are its internal steps; they are not separately callable by UI code | `attempt_missing`, `unknown_token` |
| ↳ `recordResolutionTerminal` (internal) | Applies A/B from any token while SUBMITTED (when the entry rule accepted the evidence), and C only under the §11.2.3 step 6 conditions; persists the terminal evidence | — |
| ↳ `recordResolutionSendSignal` (internal) | Applies D/E and C-after-uncertainty to `lastSignal`/`lastSignalToken` only when `sendToken` is the current send token (`${attemptId}:${sendCount}`); releases the lease only when `leaseOwnerToken === sendToken` | — |
| `releaseResolutionSendLease(db, key, sendToken)` | Clears the lease only if `leaseOwnerToken === sendToken`; otherwise it is a no-op returning `not_owner`. It classifies the entry `NOT_SENT` (rollback-certain, `possiblyCommitted: false`) **only** when the transport adapter proves that its failure happened synchronously, in the same call, before it invoked `supabase.rpc`, `fetch` or any other transport submission (R4-N3, §11.5), and only while the entry is still unclassified (`evidence = null`). An entry already `UNRECORDED` is never changed to `NOT_SENT`, so it stays possibly committed. Without that proof the entry is classified E. A fetch `TypeError`, a supabase-js `request_failed`, any rejected promise and any failure after submission began are class E `network_unknown`, never `NOT_SENT` | `not_owner`, `attempt_missing`, `not_unclassified` |
| `reconcileUnrecordedSends(db, key, now)` | One `rw` transaction, run on mount, reload and each journal read by the UI. Any entry with `evidence = null` whose token is not the current unexpired lease owner becomes `UNRECORDED`, `possiblyCommitted: true`. That covers non-current entries and the current entry whose lease has expired. If the entry so marked is the **current send** (`sendNo = sendCount`), also set `lastSignal = 'result_not_recorded'` and `lastSignalToken` to its exact token. Before this write `lastSignalToken` must be null or already equal that token; otherwise nothing is written for the signal, so a newer signal is never overwritten. If the current owner's lease has expired, clear the lease. A non-current entry never writes any signal. Classified entries are never touched | — |
| `closeNeverSentResolutionAttempt(db, key)` | Requires PREPARED (therefore `sendCount = 0`); → CANCELLED_NEVER_SENT; sequence stays consumed | `not_prepared` |
| `listOpenResolutionAttempts(db, shopId, actorId, subjectKey?)` | read; PREPARED/SUBMITTED | — |
| `inspectResolutionAttemptsForActor(db, actorId)` | read for sign-out: PREPARED discardable, SUBMITTED unresolved | — |
| `runResolutionSend(db, key, transport)` | `beginResolutionSend` → `transport(envelope)` → `classifyResolutionOutcome` → `recordResolutionSendResult(sendToken, …)`. The transport is called with no `await` between `beginResolutionSend` resolving and the submission call. If `transport` throws synchronously and reports `submissionStarted: false` (§11.5), the send is released as `NOT_SENT`; every other failure is classified E. If the local write after a server response fails, the entry stays unclassified, `reconcileUnrecordedSends` later marks it UNRECORDED, and a resend replays | propagates refusals |

(`NOT_SENT` is an extra value of `ResolutionSendEntry.evidence`, allowed only through `releaseResolutionSendLease`
under the synchronous pre-submission proof above.)

There is deliberately **no** API to abandon a SUBMITTED attempt, to replace its envelope, to decrement any counter,
to reclassify a classified entry, to change terminal evidence, or to remove or edit a journal integrity fault.

**Actor isolation.** Every function takes the actor-scoped key `[shopId, actorId, attemptId]` and re-checks the
current signed-in actor inside its transaction; listing, inspection and resend never return or act on another
actor's attempts on a shared tablet. Sign-out keeps SUBMITTED attempts bound to their actor (existing sign-out rule).

**Dexie v15 → v16 upgrade.** Version 16 only adds the `resolutionCommandAttempts` store and its indexes; it declares
every v15 store unchanged and has no `upgrade()` that rewrites existing rows. New optional outbox fields
(`resolutionObservations`, structured fault, `claimConflictId`) are not indexed and are introduced lazily on write, so
existing outbox, attempt and projection data are untouched (J-T23).

#### 11.2.1 Atomic device sequence coordination (R2-04)

Four call sites allocate from the single per-device counter `deviceStates[shopId:deviceId].nextLocalSequence`: outbox
enqueue (`outbox-repository.ts:597-654`), the offline-session enqueue path (`outbox-repository.ts:790-807`), the
inventory journal (`inventory-attempts.ts:132-181`) and the new resolution journal.

Protocol every allocator must follow (the three existing ones already do; the new one is specified to):
1. Run inside one Dexie `rw` transaction whose scope includes `deviceStates` and `syncMetadata` (and the target row
   store).
2. Read the `deviceStates` row, validate it, use `nextLocalSequence` as the sequence, write `nextLocalSequence + 1`,
   write `syncMetadata['local_sequence:<shop>:<device>']`, and insert the row that carries the sequence — all in that
   transaction.
3. Await only Dexie operations inside the transaction (no `fetch`, timers or non-Dexie promises), so the transaction
   cannot commit between the read and the write.

**Why this is atomic (proof obligation):** IndexedDB never runs two `readwrite` transactions with overlapping scopes
concurrently — across tabs and connections of the same origin they are serialised — and each allocator's read and
increment of the same `deviceStates` row happen in one such transaction. Therefore no two allocators can read the
same `nextLocalSequence`. The design does not assume this informally; it is proven by J-T29 (interleaved allocations
from all four paths over two Dexie connections) and J-T30 (uniqueness), and guarded at runtime by extending the
existing startup integrity check (`data/local/local-integrity.ts:95-140`, which today checks outbox sequences only) to
require that the union of sequences in `outbox`, `inventoryOperationAttempts` and `resolutionCommandAttempts` for each
device is duplicate-free and below `nextLocalSequence` **[PROPOSED]**. The shared helper
`allocateDeviceLocalSequence(tx, shopId, deviceId, at)` is used by the inventory and resolution journals; the outbox
paths keep their existing code (no outbox refactor in 13.4) and are covered by the same tests.

#### 11.2.2 Send ownership: tokens and lease (R3-02)

- **Send token.** `beginResolutionSend` returns `sendToken = ${attemptId}:${sendCount}`, computed after the increment
  in the same transaction. Tokens are monotonic per attempt and never reused. `leaseOwnerToken` persists the current
  owner. Every response handler is closed over its own `sendToken` and passes it to `recordResolutionSendResult`.
- **Lease free.** The lease is free when `leaseOwnerToken` is null; or when `now ≥ inFlightUntil` (expiry exactly at the
  boundary frees it); or when `now < leaseStartedAt` (the device clock moved backwards).
- **Current send.** The current send is always the latest begun send, `currentToken = ${attemptId}:${sendCount}`.
  Lease ownership and "current send" coincide while a lease is held; after the current send's result releases the
  lease, that send stays current until the next `beginResolutionSend`. Signals (`lastSignal`, `lastSignalToken`) are
  written only for the current send and are reset by every new send (R4-01).
- **Taking an expired lease.** A new `beginResolutionSend` may take over an expired lease. It first marks the previous
  owner's unclassified entry `UNRECORDED`/possibly committed. Taking over is the only way a lease changes hands; it is
  not a release.
- **Release.** Only the lease owner may release the lease (`releaseResolutionSendLease` with a matching token, or the
  owner's own result recorded through `recordResolutionSendResult`). A stale token, for example from a suspended tab,
  can never clear or replace a newer tab's active lease.
- **Wall-clock independence.** Correctness never depends on wall-clock expiry. Expiry only decides when another tab
  may start a new identical send. Overlapping identical sends are safe because they carry one operation id, and the
  kernel executes it at most once and replays it otherwise. Every response is recorded against its own token, and
  terminal outcomes come only from canonical evidence.
- **UI.** Presentation is derived only from the persisted row, read through a Dexie live query. "Sending…" is shown
  while a lease is held and unexpired. Final status comes only from `deriveAttemptPresentation` (§8.5.4) over `state`,
  `terminalOutcome`, the current send entry, `lastSignal` bound by `lastSignalToken` to the current send, and
  `journalIntegrityFaults`. A pending promise in a tab never drives final status; its only effect is the journal write
  it performs.

#### 11.2.3 Result recording and attempt-level rules (R3-01, R3-02)

`recordResolutionSendResult(db, key, sendToken, evidence)` runs in **one** Dexie `rw` transaction over
`resolutionCommandAttempts`. Every entry transition, terminal write, signal write, lease change and fault append below
happens in that transaction; if any write fails, none of them persists (J-T72). Let `currentToken =
${attemptId}:${sendCount}`.

1. **Load and bind to the frozen envelope.** Load the row; reject an `unknown_token` (one not in `sends`). An A, B1 or
   B2 counts as authoritative only if `outcome.operationId` equals the frozen `operationId` and the entry's
   `envelopeDigest` equals the row's `envelopeDigest`. The classifier already maps a mismatched `operationId` to E,
   and this re-check downgrades any such A/B to E (defence in depth). Compute the incoming `evidenceFingerprint` =
   sha256(canonicalJson({class, code, message, provenance, httpStatus, operationId, outcomeState, payloadHash,
   metadataHash, replayed, signal})) and, for A/B1/B2, the `canonicalFingerprint` of §11.2.5.
2. **Entry rule — send evidence is write-once (R4-02).** Exactly one of:
   - (a) **Unclassified** (`evidence = null`): classify it. Set `evidence`, `code`, `message`, `provenance`,
     `httpStatus`, the A/B1 outcome fields, both fingerprints, `classifiedAt` and `possiblyCommitted` (true for E,
     false for A/B1/B2/C/D).
   - (b) **`UNRECORDED` + its own late authoritative result** (A, B1, B2, C or D): reclassify the entry once, as in (a).
     This is the **only** transition that may lower `possiblyCommittedSends`.
   - (c) **`UNRECORDED` + its own late E:** the entry stays `UNRECORDED` and possibly committed. This is not a
     reclassification and raises no fault. If the entry is the current send and `lastSignal = 'result_not_recorded'`
     with `lastSignalToken` equal to it, the signal may be refined to the specific E cause, which has the same
     certainty. Stop.
   - (d) **Classified** (A, B1, B2, C, D, E or `NOT_SENT`) **+ identical evidence** (equal `evidenceFingerprint`): an
     idempotent no-op. Nothing is written: no fault, no counter, signal, lease or terminal change. Returns
     `no_change`.
   - (e) **Classified + different evidence:** the entry is left exactly as stored. Append a
     `send_evidence_rewrite_conflict` fault (§11.2.6) and stop. The incoming evidence is **not** applied to the
     attempt: it closes nothing, signals nothing and releases no lease.

   Then recompute `possiblyCommittedSends` and `rollbackCertainSends` from `sends`. If the recomputed
   `possiblyCommittedSends` is lower than the stored value and the transition was not (b), abandon every change of
   this call except an appended `uncertainty_counter_regression` fault, and stop. Earlier possibly committed sends can
   therefore never be forgotten.
3. **If the row is already TERMINAL:** never change `state`, `terminalOutcome` or any terminal evidence field. Apply
   the terminal outcome matrix (§11.2.5) to the evidence accepted by step 2. It either records nothing beyond the
   token's own entry (equivalent outcome, stale transport information, unknown result) or appends one fault
   (`contradictory_canonical_result` or `payload_hash_mismatch`). Stop.
4. **Class A from any token while SUBMITTED** → TERMINAL `ACCEPTED`. Persist, write-once: `terminalToken`,
   `terminalSendClass: 'A'`, `resultCode`, `resultState: 'accepted'`, `resultPayloadHash`, `resultMetadataHash`,
   `resultEntityId`, `resultReplayed`, `resultCanonicalFingerprint`, `resultProvenance`. Clear the lease. A confirmed
   canonical acceptance is never discarded because its sender holds an older token.
5. **Class B from any token while SUBMITTED** → TERMINAL `REJECTED` / `NEEDS_ATTENTION` (B1) or `CONFLICT` (B2), only
   when step 1 bound the outcome to the frozen envelope. Persist, write-once, the exact applicable evidence:
   - **B1:** `terminalSendClass: 'B1'`, `resultCode` = the outcome `code`, `resultState`, `resultPayloadHash` = the
     outcome `payloadHash`, `resultMetadataHash`, `resultEntityId` (claim id for `claim_already_registered` /
     `claim_key_conflict`), `resultCanonicalFingerprint`, `resultProvenance`.
   - **B2:** `terminalSendClass: 'B2'`, `resultCode: 'operation_id_conflict'`, `resultPayloadHash: null` (the
     conflict outcome carries no hash), `resultCanonicalFingerprint`, `resultProvenance`.

   B1 is the kernel's single stored result for that id; B2 shows the id holds a different payload. Neither can
   legitimately follow an acceptance of the frozen request. Every later response is compared with these persisted
   fields (§11.2.5). Clear the lease.
6. **Class C** → TERMINAL `DB_REJECTED` only when all of the following hold:
   - the error is trusted and allow-listed (§8.5.2–§8.5.3);
   - `sendToken = currentToken` (no later send has begun) and `leaseOwnerToken` is `sendToken` or null;
   - every **other** entry is rollback-certain (`C`, `D` or `NOT_SENT`, so `possiblyCommittedSends = 0`).

   It persists, write-once, `terminalSendClass: 'C'`, `resultCode` = SQLSTATE, `resultMessage` = the raise-site
   message, `resultProvenance` and `resultCanonicalFingerprint: null`. Otherwise:
   - if the token is the current send, keep SUBMITTED, set `lastSignal: 'refused_after_uncertain_send'` with
     `lastSignalToken = sendToken`, and release the lease if `leaseOwnerToken = sendToken`;
   - if the token is not current, change only its own entry (step 2).
7. **Class D / E:** if `sendToken = currentToken`, set `lastSignal` (`concurrent_state_changed` or the specific E
   cause) and `lastSignalToken = sendToken`, and release the lease if `leaseOwnerToken = sendToken`. If the token is
   not current (stale), change only its own entry. A stale token never changes `state`, `lastSignal`,
   `lastSignalToken`, the lease, `leaseOwnerToken`, `terminalOutcome`, any terminal evidence field or any other
   entry. Its only other possible write is an appended fault under step 2(e) or §11.2.5.

#### 11.2.4 Multi-tab and ordering behaviour

| Situation | Behaviour |
|---|---|
| Tab A freezes mid-send (token `t1`) | Lease held until `inFlightUntil`; Tab B shows "Sending on another screen…" |
| Lease expires; Tab B resends | B's `beginResolutionSend` marks `t1` UNRECORDED (possibly committed) and takes the lease as `t2` |
| Tab A resumes and its `t1` response arrives | `t1` is `UNRECORDED`, so its late A/B1/B2/C/D reclassifies only `t1` (step 2(b)). A or B → may close a SUBMITTED attempt (steps 4–5), or is checked against the terminal outcome by the §11.2.5 matrix. C/D/E → only `t1`'s entry changes; B's lease and signal are untouched. A C for `t1` reclassifies `t1` rollback-certain but cannot close the attempt (`t1` is not the current send) |
| Responses arrive in reverse order (`t2` before `t1`) | Each is recorded against its own entry. Terminal is decided by the first A or B to arrive, whichever token; every later A/B is compared by §11.2.5. C closes only for the current send with no possibly committed other entry |
| `t2` returns D, then `t3` begins | `t3`'s `beginResolutionSend` resets `lastSignal`/`lastSignalToken` to null; `t2`'s entry keeps D. The UI shows "Sending…", never `t2`'s "not saved" |
| `t2` returned D, `t3` begins, the browser crashes before `t3` resolves | On reload `reconcileUnrecordedSends` marks `t3` `UNRECORDED` with `lastSignal: 'result_not_recorded'` bound to `t3`; the UI is ambiguous; `t2`'s "not saved" copy is never shown (J-T56) |
| Response arrives after a reload | Impossible for the old page (its promise is gone). Its entry is UNRECORDED after `reconcileUnrecordedSends`; the next explicit resend replays the canonical result |
| Early lease expiry → overlapping identical sends | One server execution (one operation id, kernel advisory lock), the other replays; both responses are recorded; the replay is an equivalent outcome (§11.2.5 M-6), so no integrity fault; no duplicate canonical command (J-T52, J-T68) |
| A duplicate delivery of an already recorded response | Same token, identical evidence → no-op (step 2(d)); different evidence → `send_evidence_rewrite_conflict`, entry unchanged (step 2(e)) |
| Crash with a send in flight | Entry unclassified → UNRECORDED on reload; the attempt stays SUBMITTED; no false terminal state |

#### 11.2.5 Terminal outcome and contradiction matrix (R4-02)

**Canonical facts versus transport information.** Fresh and replayed results are both built from the stored
`operations` row by `private.operation_result_json`
(`supabase/migrations/20261008011000_operation_functions.sql:154-160`). Only `replayed` reflects the request that
carried them. The accepted outcome contract is re-pinned in the G3 manifest (§17.1), and the fingerprint fields are
re-verified against it there. The comparison key for authoritative results is therefore:

- `canonicalFingerprint` (A, B1) = sha256(canonicalJson({kind: 'result', operationId, state, code, payloadHash,
  metadataHash})).
- `canonicalFingerprint` (B2) = sha256(canonicalJson({kind: 'conflict', operationId, code: 'operation_id_conflict'})).
- **Excluded as transport information:** `replayed`, HTTP status, headers, `receivedAt` / `processedAt` formatting,
  response timing and the sending token. These are kept in `resultProvenance` / the entry, but a difference in them
  is never a contradiction.

**Categories.** Every incoming result falls into exactly one category:

| Category | Meaning | Effect |
|---|---|---|
| **Equivalent outcome** | An A/B1/B2 whose `canonicalFingerprint` equals `resultCanonicalFingerprint`. This includes the legitimate same-envelope concurrent replay | Entry recorded; no fault |
| **Stale transport information** | C, D or E from any token after TERMINAL; C, D or E from a non-current token while SUBMITTED. These describe one send's transaction or transport, not the canonical outcome | Entry recorded; no fault; no attempt change |
| **Unknown result** | E or `UNRECORDED` | Entry possibly committed; never closes, never contradicts |
| **Actual canonical inconsistency** | Two authoritative results for the same frozen operation id that cannot both be true: a different `canonicalFingerprint`, or a different class among A/B1/B2. Also any re-record of a classified token with different evidence | First evidence retained unchanged; one fault appended (§11.2.6); attempt state unchanged |

**Matrix.** "Established" is the attempt's retained terminal evidence. "Incoming" is evidence for another token that
step 2 accepted (a or b), unless the row says same token. Every incoming A/B is bound to the frozen envelope by step 1.

| Case | Established | Incoming | Category | Journal effect | Fault | Test |
|---|---|---|---|---|---|---|
| M-1 | none (SUBMITTED) | A | — | TERMINAL `ACCEPTED`, terminal evidence persisted | — | J-T46 |
| M-2 | none (SUBMITTED) | B1 | — | TERMINAL `REJECTED` / `NEEDS_ATTENTION`, evidence persisted | — | J-T13, J-T25 |
| M-3 | none (SUBMITTED) | B2 | — | TERMINAL `CONFLICT`, evidence persisted | — | J-T25 |
| M-4 | none (SUBMITTED) | C | — | §11.2.3 step 6 | — | J-T36…J-T40 |
| M-5 | none (SUBMITTED) | D / E | — | §11.2.3 step 7 (current send only) | — | J-T44, J-T56…J-T58 |
| M-6 | A | A, equal fingerprint (`replayed` may differ) | Equivalent | entry only | none | J-T52, J-T59, J-T68 |
| M-7 | A | A, different `payloadHash` | Inconsistency | entry only; `resultPayloadHash` unchanged | `payload_hash_mismatch` | J-T60 |
| M-8 | A | A, same `payloadHash`, different `code` / `metadataHash` | Inconsistency | entry only | `contradictory_canonical_result` | J-T60 |
| M-9 | A | B1 | Inconsistency | `ACCEPTED` retained | `contradictory_canonical_result` | J-T47, J-T61 |
| M-10 | A | B2 | Inconsistency (an accepted id replays for the identical payload; it cannot conflict) | `ACCEPTED` retained | `contradictory_canonical_result` | J-T61 |
| M-11 | A | C | Stale transport (the allow-listed sites precede the replay lookup) | entry only | none | J-T45 |
| M-12 | A | D | Stale transport (that send executed before the accepted execution and rolled back; arrival order may be reversed) | entry only | none | J-T68 |
| M-13 | A | E | Unknown | entry only | none | J-T68 |
| M-14 | B1 | B1, equal fingerprint | Equivalent (identical B replay) | entry only | none | J-T62 |
| M-15 | B1 | B1, different `state`, `code` or `metadataHash` | Inconsistency | first B1 retained | `contradictory_canonical_result` | J-T62 |
| M-16 | B1 | B1, only `payloadHash` different | Inconsistency | `resultPayloadHash` unchanged | `payload_hash_mismatch` | J-T62 |
| M-17 | B1 | A | Inconsistency | B1 terminal retained | `contradictory_canonical_result` | J-T63 |
| M-18 | B1 | B2 | Inconsistency (a stored rejection replays for the identical payload) | B1 terminal retained | `contradictory_canonical_result` | J-T62 |
| M-19 | B1 | C / D / E | Stale transport / unknown | entry only | none | J-T69 |
| M-20 | B2 | B2 (the conflict shape has no further fields, so equal by construction) | Equivalent | entry only | none | J-T62 |
| M-21 | B2 | A | Inconsistency | `CONFLICT` retained | `contradictory_canonical_result` | J-T63 |
| M-22 | B2 | B1 | Inconsistency | `CONFLICT` retained | `contradictory_canonical_result` | J-T62 |
| M-23 | B2 | C / D / E | Stale transport / unknown | entry only | none | J-T69 |
| M-24 | `DB_REJECTED` | anything | `DB_REJECTED` requires every entry already classified rollback-certain, and `beginResolutionSend` refuses afterwards. Every incoming result is therefore a same-token re-record and is decided by M-27 / M-28 | M-27 / M-28 | M-28: `send_evidence_rewrite_conflict` (A, B1 or B2 incoming also means "It was not saved" is withheld, §8.5.4) | J-T64 |
| M-25 | any | same token, `UNRECORDED` → own late A/B1/B2/C/D | Authoritative reclassification (step 2(b)); then the row for the reclassified class applies | as that row | as that row | J-T57, J-T70 |
| M-26 | any | same token, `UNRECORDED` → own late E | Unknown (step 2(c)) | entry stays `UNRECORDED` | none | J-T16 |
| M-27 | any | same token, classified, identical evidence | Equivalent (step 2(d)) | nothing written | none | J-T66 |
| M-28 | any | same token, classified, different evidence | Inconsistency (step 2(e)) | entry unchanged; attempt untouched | `send_evidence_rewrite_conflict` | J-T65 |

A differing transport response alone (for example `replayed: true` against an earlier `replayed: false`, a different
HTTP status, or a C/D/E after acceptance) is never treated as a contradictory canonical fact. An established terminal
outcome is never overwritten.

#### 11.2.6 Journal integrity faults (R4-02)

- **Storage.** `journalIntegrityFaults` is an append-only list on the attempt row. It replaces the Revision 4
  single-valued `journalIntegrityFault`; the store is new in Dexie v16, so no migration is needed. A fault is appended
  in the same `rw` transaction as the evidence that raised it. Existing faults are never rewritten, reordered or
  removed.
- **First-fault preservation.** At most 32 faults are stored. When the list is full, further faults increment
  `journalIntegrityFaultOverflow` instead, so the first 32, including the first fault, never disappear. A second fault
  never overwrites the first.
- **Fault idempotence.** A fault with the same `code`, `sendToken` and `incomingFingerprint` as a stored fault is not
  appended again. Re-delivering the same contradictory response therefore produces one fault, not a growing list.
  Different contradictions each append their own fault.
- **Codes.**
  - `contradictory_canonical_result`: an authoritative A/B for the frozen operation id whose class or canonical fields
    contradict the retained terminal evidence (M-8 to M-10, M-15, M-17, M-18, M-21, M-22).
  - `payload_hash_mismatch`: same class and fields but a different `payloadHash` (M-7, M-16).
  - `send_evidence_rewrite_conflict` **[new in Revision 5]:** a re-record of an already classified send token with
    different evidence (M-24, M-28).
  - `uncertainty_counter_regression` **[new in Revision 5]:** a transition that would lower `possiblyCommittedSends`
    without a valid `UNRECORDED` reclassification (§11.2.3 step 2).
  - `send_limit_reached`: as in Revision 4.
- **Contents.** Codes, tokens, classes, provenance, HTTP status and fingerprints only. Never the envelope, payload,
  note, amounts, products or customers (SEC-T7).
- **Effect.** A fault never changes `state`, `terminalOutcome`, any terminal evidence field, any entry, the lease, the
  outbox row, claim registration, projections or device totals. A fault on a SUBMITTED attempt does not block the
  same-request resend, because that resend is how the canonical result is obtained. A fault on a TERMINAL attempt
  never reopens it.
- **Display.** The Owner panel shows the §8.2 row "Answers for this request disagree"; the Worker headline becomes
  `integrity_alarm` with the journal variant of the §6.2 notice. Both show the first recorded result labelled "First
  recorded result", and withhold the certainty sentences (§8.5.4). The canonical subject read is rendered unchanged.
  No control clears a fault (§9.3 clearing rule). The Home attention card counts it, and sign-out inspection reports
  it.

### 11.3 Send, resend and outcome rules

| Situation | Rule |
|---|---|
| First send | Only after PREPARED is durable; `beginResolutionSend` must succeed before any network call; if it throws, nothing is sent. If the transport adapter then fails synchronously before submission (`submissionStarted: false`), the send is `NOT_SENT`; any later failure, including a fetch `TypeError`, is class E (R4-N3) |
| New send after an earlier signal | `beginResolutionSend` clears `lastSignal`/`lastSignalToken`; the earlier send's evidence remains only in its own entry and in the counters; the new send shows "Sending…" and then only its own result (R4-01) |
| Resend of SUBMITTED | Same stored envelope (same operation id, sequence, session, payload, `clientCreatedAt`); explicit user confirmation (§7.4, §6.3); never on focus, reconnect, interval or mount |
| Reload / crash before `beginResolutionSend` | Attempt is PREPARED → definitely never sent → offer "Send" or "Discard — never sent" |
| Reload / crash after send | Attempt is SUBMITTED; `reconcileUnrecordedSends` marks the lost send UNRECORDED (possibly committed); if another tab holds an unexpired lease → "Sending on another screen…" and disabled until it expires; then the ambiguous state with resend |
| Timeout / abort | Client `AbortSignal.timeout(7_000)`; abort does not stop the server (8 s deadline) and may happen after commit, so the result is class E; lease 15 s > 7 s + margin |
| Send class D (trusted `40001` + exact RC-4 message) | That send's transaction rolled back (RC-4); stays SUBMITTED with `concurrent_state_changed` bound to that token when it is the current send; the panel refreshes the subject read; resend of the **same** envelope is offered and re-derives fresh canonical state server-side. Earlier possibly committed sends keep their status. A `40001` without database provenance or with another message is class E |
| Send class E (any cause in §8.5.1) | That send becomes possibly committed; stays SUBMITTED with the frozen request and the specific `lastSignal` (current send only); the resend is the confirmation: kernel replay returns the stored result if it committed, otherwise executes once. Copy never says nothing was changed |
| Send class C after an earlier possibly committed send | Stays SUBMITTED, `refused_after_uncertain_send`; never "not saved" (§8.5.1, J-T36…J-T39) |
| Crash after server commit, before the client recorded the result | The attempt is still SUBMITTED after reload with that send UNRECORDED; the explicit resend returns the stored result with `replayed: true` and the journal records it then (J-T32). If the resend instead fails before the replay lookup (for example `42501` after sign-out), the attempt stays SUBMITTED (J-T41) |
| Send class A (any token) | TERMINAL `ACCEPTED`; post-command refresh |
| Send class B (any token; stored rejection including `resolution_seq_stale`, `resolution_session_stale`, or id conflict), or send class C closing under §11.2.3 step 6 | TERMINAL (`REJECTED`, `NEEDS_ATTENTION`, `CONFLICT` or `DB_REJECTED`); `beginResolutionSend` refuses forever; a new decision requires a new `attemptId`, a fresh subject read, new Owner (or Worker) intent and a new `expectedResolutionSeq` |
| Expected sequence changed while SUBMITTED | No new attempt is permitted (subject guard); the panel says "Records changed. Send the same request again to find out whether your request was saved." The resend returns either the replayed acceptance (it was ours) or `resolution_seq_stale` (someone else's) — both conclusive |
| Idempotent replay | `replayed: true` recorded; UI identical to acceptance; after TERMINAL it is an equivalent outcome (§11.2.5 M-6/M-14/M-20) and raises no integrity fault |
| Contradictory authoritative result after TERMINAL | First terminal evidence retained; fault appended (§11.2.6); never resendable, never reopened |
| Duplicate prevention | One open attempt per `(shop, actor, subjectKey)`; token-owned lease across tabs (§11.2.2); server fences (`expectedResolutionSeq`, operation id, claim device keys); `useIsMutating` is only an in-tab hint, never a source of status |
| Sign-out | SUBMITTED attempts count as unresolved work in the existing confirmation (`App.tsx:47-80`) |

### 11.4 Owner command contracts

| Item | verify | acknowledge | withdraw |
|---|---|---|---|
| Canonical evidence | none supplied; server re-derives | none; statement only (D3) | none |
| Pairing | server only (L-04 for claims) | server sets `acknowledged`/`owner_acknowledged` on non-verified rows | server clears acknowledgement |
| Authority | active Owner via `begin_operation` | same | same |
| Confirmation | button + helper | dialog §7.4 | dialog §7.4 |
| `expectedResolutionSeq` | from the read that enabled the action; dialogs re-read on open and disable submit if the seq changes while open ("This item changed. Review it again.") | same | same |
| Validation | reason auto/select | reason required; note trimmed ≤200, `null` if empty; links `[]` (MC-5) | reason required; note ≤200 |
| Subject key | `operation:<id>` / `local_claim:<id>` | same | same |
| Pending | panel `aria-busy`, actions hidden | dialog buttons disabled | same |
| Post-command | re-read subject; invalidate `attention`, `home`, `activity`; announce from the subject read (§7.1) | same | same |

### 11.5 Worker claim adapter (RV-08) **[PROPOSED]**

- **Precheck (no RPC, no attempt):** load the own row under the identity fence; require `deliveryState =
  'LOCAL_RECOVERY'`; parse the stored envelope fields with `operationEnvelopeV1Schema.safeParse`; failure →
  `claim_envelope_unreadable`.
- **Prepare:** `prepareResolutionAttempt` with `operationType 'recovery.claim_submit'`, `subjectKey
  claim_source:<operationId>`, payload `{claimEnvelope: <parsed original envelope>, deviceRecoveryCode: <§11.6>}`.
- **Transport:** `submitFrozenRecoveryClaim(client, envelope)` sends the stored submit envelope as-is to
  `recovery_claim_submit` with `.abortSignal(AbortSignal.timeout(RESOLUTION_COMMAND_TIMEOUT_MS))` and returns the raw
  transport result (HTTP status, body or parse failure, error object, abort signal) to `classifyResolutionOutcome`
  (§8.5); AbortError / TimeoutError → class E `request_timeout`; an error object is a database error only under the
  trusted contract (§8.5.2); a 2xx body failing `operationOutcomeSchema` → class E `response_unreadable`. Owner commands use the matching `submitFrozenResolution(client,
  envelope)`, which sends the stored envelope without rebuilding it.
- **Pre-submission proof (R4-N3):** both transports run their preconditions synchronously, set `submissionStarted =
  true` immediately before calling `client.rpc(...)`, and report `{submissionStarted: false}` only for an exception
  thrown synchronously before that call. Only that report allows `NOT_SENT` (§11.2). Anything else is class E,
  including a rejected promise, a supabase-js `request_failed`, a fetch `TypeError`, an abort, or a failure inside
  supabase-js before its own `fetch`. Such a failure does not prove the request never left the client. No `await`
  is allowed between `beginResolutionSend` and the `client.rpc` call.
- **No false submission claim:** "Sent to the Owner" only after `accepted` or `claim_already_registered` **and** the
  local registration write succeeds; a local write failure leaves the attempt SUBMITTED and shows `claim_unconfirmed`.
- **Registration guard (F-13):** `recordLocalRecoveryClaimRegistration` additionally requires `deliveryState =
  'LOCAL_RECOVERY'`, a lower-case UUID `claimId`, and either no `claimRegisteredId` or the same value; a different
  existing value refuses and records `claimConflictId` instead.
- **`claimConflictId`:** optional outbox field, validated by a lower-case UUID zod schema on every read; an invalid
  stored value is treated as `integrity_alarm`, never ignored.
- **Errors:** dedicated user-visible states `claim_envelope_unreadable`, `claim_unconfirmed`, `claim_conflict`
  (§8.3.3); console logs carry codes only, never the envelope.

### 11.6 Tablet reference (recovery code, DQ-1) **[APPROVED format]**

**Derivation (deterministic, pure):**

```
hex6 = first six hexadecimal characters of the original envelope deviceId (hyphens removed), uppercase
seq  = decimal localSequence of the original envelope, left-padded with zeros to at least 6 digits
code = seq.length <= 12 ? `${hex6}-${seq}`
                        : `${hex6}-${seq.slice(0, seq.length - 12).padStart(4, '0')}-${seq.slice(-12)}`
example: deviceId 7f3a91c2-…, localSequence 42  →  7F3A91-000042
```

The 13-to-16-digit split keeps every code within the server regex `^[A-Z0-9]{4,12}(-[A-Z0-9]{4,12}){1,3}$`; sequences
above 999,999,999,999 are not expected in practice but remain well-formed.

| Aspect | Rule |
|---|---|
| Storage | None new: derived on demand from the outbox row (Worker) and frozen into the claim submit payload at prepare |
| Owner derivation | From `owner_local_recovery_claims_page` `deviceId` + `originalLocalSequence` (canonical claim fields), not from the submitted string (which no reader exposes) |
| Offline | Available offline on the tablet (Dexie only) |
| Collisions | Not unique: the 24-bit device prefix can repeat across tablets. "Find by tablet reference" lists every loaded match with device id, time and type; never auto-selects |
| Input formatting | Trim; uppercase; remove spaces; convert en/em dashes to `-`; if no hyphen and ≥12 characters, insert one after 6; validate against the regex; else "Enter the reference as shown on the tablet, for example 7F3A91-000042." |
| Display | Monospace, large on the tablet; screen-reader label reads characters individually; Owner side has a copy button (`navigator.clipboard`; on failure no "Copied" message is shown) |
| Privacy / tenant scope | Contains no personal data; reveals only a device-id prefix and a counter; shown only to the device's own actor and to Owners of the same shop; search operates only on the current shop's loaded claims |
| Never | authentication, authorisation, idempotency key, unique canonical identifier, cross-shop lookup credential; never placed in a URL or used to select a record without the Owner choosing |

### 11.7 Append-only presentation

New record → "Review #{seq}"; predecessor → "Earlier review"; a replacement acknowledgement shows "Replaces your
earlier acknowledgement"; a withdrawal shows "Acknowledgement withdrawn". Full chain deferred (MC-2).

---

## 12. Correction/refund integration

### 12.1 Phase 0 refund contract alignment and fail-visible parsing (RV-05)

**Enum alignment (`packages/sync-contracts/src/owner-dashboard.ts`):**

| Contract | Additions |
|---|---|
| `attentionEnvelopeSchema.actionRoute` | `'refund'` (no destination link is rendered; the item is already on Attention and `/owner/refund` does not exist, F-17) |
| `attentionCanonicalRefSchema.kind` | `'refund_authorization'`, `'refund_attempt'` |
| `attentionCanonicalRefSchema` | optional `saleId: uuid` |
| `attentionReasonCodeSchema` | `refund_attempt_unresolved`, `refund_financial_finalization_pending`, `refund_authorizer_revoked`, `refund_attempt_executed`, and every other `refund_attempt_<outcome>` the outcome CHECK domain allows, as discovered by DRIFT-T2 |
| Activity `canonicalRef.kind` | `'refund_authorization'` |
| `ownerHomeSummarySchema.refundLifecycle` | already aligned (four keys); parsed in isolation (below) |

**Fail-visible parsing [PROPOSED]:** the page envelope (`asOf`, `status`, `totals`, `count`, cursor) stays strict.
Items are parsed individually: strict `attentionEnvelopeSchema` first; on failure a minimal safe schema `{attentionId
(existing regex), severity (enum), openedAt (instant)}` with all other fields discarded; if that fails too, a
placeholder with severity "Unknown". The item is **kept** and rendered as `UnrecognisedAttentionItem`: "Attention item
this version of AVYL can't show yet. It is still open. Update AVYL or refresh." — no params text, no actions, no
destination link. A minimally parsed item (valid `attentionId`) is selectable and deep-linkable. A placeholder with no
valid `attentionId` uses the React key `unparsed:<pageIndex>:<itemIndex>`, is rendered as a static (non-button,
non-selectable) row, never enters `?item=` and is never matched by the deep-link search. Server `totals` remain the
source of the count line and the badge; they are never recomputed from parsed items, and closure is never inferred
from an item's absence on a page. Activity items follow the same rule ("Shop activity recorded"). `refundLifecycle` is
parsed separately from the rest of Home; failure shows "Refund status unavailable." Each fallback logs only `{code:
'contract_item_unrecognised', module, attentionId?}`. Unknown values are never dropped and never crash a page.

**Server-derived drift tests:**

| ID | Kind | Method |
|---|---|---|
| DRIFT-T1 | Gated Vitest integration on the disposable stack (`apps/web/src/data/remote/owner-dashboard-refund-contract.integration.test.ts`, added to the `run-gated-vitest.mjs` allowlist and the integration manifest) | Create real refund lifecycle states through the 13.2B RPCs (authorised with legs; executing with an unresolved attempt; `uncertain` and `not_executed` reports; executed-not-finalised; completed; cancelled; zero-leg completed; authoriser revoked untouched); read every page of `owner_attention_page` and `owner_activity_page` and `owner_home_summary` as the Owner; parse with the **strict** client schemas; assert zero fallback items and totals consistent with item counts |
| DRIFT-T2 | Read-only catalog literal scan on the disposable stack | `pg_get_functiondef` of `owner_attention_page`, `owner_activity_page`, `owner_home_summary`; extract the literals that follow `'actionRoute',`, `'kind',`, `'reasonCode',`, `'titleCode',`, `'type',` and concatenation prefixes such as `'refund_attempt_'||`, expanded with the CHECK domains of the referenced columns; assert every value is in the client enums. Fails when the server adds a value before the client |
| DRIFT-T3 | Unit (fixtures) | Secondary regression: representative refund items/events parse; unknown values route to fallback |

**UI tests with refund data:** Home tile (O-T32), shell badge count (O-T33), Attention list and RefundStatusPanel
(O-T31), Activity rows (O-T34) — jsdom with responses in DRIFT-T1 shapes, plus Playwright
`owner-refund-visibility.spec.ts` on the disposable stack (E2E-T3).

### 12.2 Not delivered in 13.4

Refund authorisation, cancellation, execution tasks, correction entry and correction evidence move to the
refund/correction slice (MC-6, DQ-3).

### 12.3 Refund execution contract for the later slice (informative)

`refund_execution_tasks` cards; start (`{authorizationId, method, expectedAmountCents}`), report (`executed |
not_executed | uncertain`), finalise; card-before-cash ordering; online, active session, a durable journal following
the §11.2 pattern, no auto-retry; never "refunded" before `completed`.

---

## 13. API/component architecture

### 13.1 Route integration map

| Route | Guard | Component | Reads | Commands |
|---|---|---|---|---|
| `/owner/attention?item=` | `OwnerRoute` | `OwnerAttentionPage` → panels | `owner_attention_page` (paged search), `owner_resolution_subject`, `owner_local_recovery_claims_page`, `owner_session_windows`, `list_stock_reconciliation`, `refund_execution_tasks` | `resolution_verify|acknowledge|withdraw` via journal |
| `/owner` | `OwnerRoute` | Home + `RefundLifecycleTile` | `owner_home_summary` | — |
| `/owner/activity` | `OwnerRoute` | `OwnerActivityPage` | `owner_activity_page` | — |
| `/worker` | `WorkerRoute` | `WorkerHomePage` | Dexie | — |
| `/worker/saved/:operationId` | `WorkerSavedItemRoute` | `WorkerSavedItemPage` | Dexie (row, result, observations, journal), `useShopSession` | `recovery_claim_submit` via journal |

### 13.2 Component tree

```
OwnerAttentionPage (existing; ?item= bounded search; subject-based announcements)
├── AttentionRows / AttentionMasterDetail (existing hosts)
│   ├── CashVarianceReview (existing)
│   ├── ResolutionPanel                       [NEW]
│   │   ├── ResolutionStatusBanner            [NEW shared]
│   │   ├── ClaimFacts + TabletReference      [NEW]
│   │   ├── ExposureTable → DispositionRow → ProofReference   [NEW shared]
│   │   ├── LatestReview, HistorySummary      [NEW]
│   │   ├── PendingRequestPanel               [NEW shared] (journal state, resend confirmation)
│   │   ├── ResolutionActions → AcknowledgeDialog, WithdrawDialog   [NEW]
│   │   └── CommandOutcomeNotice              [NEW shared]
│   ├── RefundStatusPanel                     [NEW]
│   └── UnrecognisedAttentionItem             [NEW]
└── AttentionSearchStatus                     [NEW]
WorkerSavedItemPage                           [NEW]
├── WorkerShell (existing)
├── SavedItemStatusCard, DeviceTotalsLines    [NEW] (shared classifier output)
├── LocalClaimFacts                           [NEW shared]
├── TabletReference                           [NEW shared]
├── SendToOwnerAction + dialogs, PendingRequestPanel   [NEW]
├── IntegrityNotice                           [NEW]
└── CommandOutcomeNotice                      [shared]
```

State ownership: Owner server data in TanStack Query; Worker data from Dexie; command state in the durable journal
(source of truth) with `useMutation` only as an in-flight indicator; dialogs in component state; selection in the URL.

### 13.3 New and changed client modules

| Module | Responsibility | Pure | 13.3 WIP file? |
|---|---|---|---|
| `packages/sync/src/settlement.ts` | `selectEffectiveObservation`, `classifyDeviceSettlement` (§8.3.1) | Yes | New |
| `packages/sync/src/__fixtures__/projection-oracle-v1.ts` | Frozen copy of the pre-refactor builders, test-only oracle for CLS-T6 | Yes | New (test only) |
| `apps/web/src/data/local/local-integrity.ts` | Device sequence union check across outbox and both journals (§11.2.1) | No | No |
| `packages/sync/src/projection.ts` | builders call the classifier | — | **Yes** |
| `packages/sync/src/model.ts` | structured fault, per-subject observations, `claimConflictId` | — | **Yes** |
| `apps/web/src/data/local/resolution-journal.ts` | §11.2 API | No | New |
| `apps/web/src/data/local/device-sequence.ts` | shared allocator | No | New (extracted from `inventory-attempts.ts`) |
| `apps/web/src/data/local/database.ts` | Dexie v16 table | — | No |
| `apps/web/src/data/local/resolution-observation.ts` | sticky faults, per-subject merge, registration guard | No | **Yes** |
| `apps/web/src/offline/projection-input-repository.ts`, `projection-coordinator.ts` | effective observation via `selectEffectiveObservation`; single merge per refresh applied in the same refresh (F-14); `SubjectKey` map (F-10) | No | **Yes** |
| `apps/web/src/data/remote/operation-resolution.ts` | frozen-envelope transports with abort | No | **Yes** |
| `apps/web/src/features/resolution/presentation.ts`, `outcome.ts`, `tablet-reference.ts` | §8, §11.6 | Yes | New |
| `apps/web/src/features/resolution/use-resolution-subject.ts`, `use-claim-lookup.ts`, `use-attention-search.ts` | queries and bounded search | No | New |
| `apps/web/src/routes/worker/saved-item-data.ts` | fenced single-row read | No | New |
| `packages/sync-contracts/src/owner-dashboard.ts` | F-1 enums, fail-visible parsers | — | **Yes** (modified) |

### 13.4 Interface table

| Interface | Existing RPC / reader | Input | Output | Role/tenant | Error mapping | Offline | Refresh |
|---|---|---|---|---|---|---|---|
| Subject read | `owner_resolution_subject` | `(shopId, kind, subjectId)` | strict schema or `null` | Owner; `account.shopId` only | 42501 → permission; parse → unavailable | blocked | focus/reconnect/after command; seq-monotonic |
| Attention pages | `owner_attention_page` | `(shopId, 50, cursor)` | strict envelope, per-item fail-visible | Owner | page failure → unavailable; item failure → fallback | blocked | existing |
| Claim facts | `owner_local_recovery_claims_page` | `(shopId, 100, cursor)` | strict | Owner | `invalid_cursor` → restart | blocked | per panel |
| Owner commands | `resolution_verify|acknowledge|withdraw` | frozen envelope | `OperationOutcome` | Owner; envelope actor = `auth.uid()` | §8.5 | blocked | journal + invalidation |
| Claim submit | `recovery_claim_submit` | frozen envelope | `OperationOutcome` | Worker own, holding device | §8.5 | blocked | journal + Dexie |
| Worker observations | `worker_resolution_observations` | ids ≤200 | per-subject after F-10 | Worker own device | existing pull errors | pull only | existing sync |
| Session | `owner_session_windows` | shopId | existing | Owner | unavailable → disable | blocked | existing |
| Count labels | `list_stock_reconciliation` | shopId | existing | Owner | fallback label | blocked | per panel |
| Refund tasks | `refund_execution_tasks` | shopId | new strict schema | Owner | "Refund steps are unavailable." | blocked | 60 s visible |

### 13.5 Error mapping summary

Every command response (HTTP status, body, error object, abort) → `classifyResolutionOutcome` → per-send class A–E (§8.5)
→ `recordResolutionSendResult(sendToken, …)` applies the attempt-level rules (§11.2.3);
only errors meeting the trusted database contract (§8.5.2) carry `provenance: 'database'`; page-envelope parse failure →
"unavailable"; item parse failure → fail-visible fallback; network/abort → class E (commands) or "unavailable" (reads).

### 13.6 Missing capabilities — adopted dispositions

No broad database reader is proposed. Each capability, if built, is a narrow Owner-only (or own-Worker) reader for
one subject, with no payloads, paths, hashes or credentials.

| ID | Capability | Disposition | 13.4 reduced form |
|---|---|---|---|
| **MC-1** | Additive fields on the existing subject reader (operation type/state, latest record actor role/time, ack reason, display-only claimed amounts, proof operation/movement ids, claim facts) | **Deferred; not required for 13.4.** Any future change is additive keys on `owner_resolution_subject` only | Omit those fields; claim facts via a bounded paged lookup |
| **MC-2** | Per-subject resolution history reader | **Deferred to the resolution-history slice** | "Review #n is the latest; {n−1} earlier" |
| **MC-3** | Per-subject Owner evidence list | **Deferred; required entry criterion of the evidence slice** | No evidence UI |
| **MC-4** | Kind-specific evidence intent gate (= F-2) | **Sprint 13.3 correction; acceptance dependency of the evidence slice** | No evidence UI |
| **MC-5** | Narrow linkable accepted-operations reader | **Deferred** | `corrected_by_separate_command` disabled with explanation |
| **MC-6** | `owner_refund_authorizations` + sale amendment context | **Deferred to the refund/correction slice** | Read-only refund status |

---

## 14. Security and privacy requirements

| Requirement | Rule | Verification |
|---|---|---|
| No client role authority | UI hides controls only; the server authenticates every command | SEC-T1, SEC-T2 |
| No cross-shop tenancy | `shopId` from `account` only; `?item=` carries an attention id; reader returns `null` cross-shop; tablet reference search limited to the current shop's loaded claims | SEC-T3, REF-T5 |
| No private evidence exposure | No evidence UI or RPC in 13.4 | EV-N1 |
| No unproven outcome shown as canonical | Tier→copy pure; Worker device lines from the shared classifier; "Confirmed by shop records" only for accepted + movement-settled | P-T1, CLS-T1…T4, COPY-T1 |
| Fencing never bypassed | `expectedResolutionSeq` frozen in the envelope; conclusively rejected attempts never resendable | J-T13, J-T14, STALE-T1 |
| No claim provenance leakage | Envelope never logged; identity fence; Owner sees no payload | SEC-T5, SEC-T6, SEC-T7 |
| No duplicate financial posting encouraged | "Do not enter it again"; no re-entry control | W-T copy assertions |
| No automatic financial retry | Resend only by explicit confirmation; no timers | RC-T3, J-T17 |
| Uncertainty never hidden | No dismiss; sticky faults; acknowledgement keeps the item listed; unknown items kept | W-T15, FLT-T1…T10, O-T27, O-T35 |
| Tablet reference grants nothing | Display/search only; never in URLs; never selects records alone | REF-T1…T6 |
| Backend not weakened | No backend change in 13.4 | E2E on the disposable stack |
| Logging | Codes only | SEC-T7 |
| Notes | Rendered as text nodes only | SEC-T8 |

---

## 15. Accessibility and responsiveness

### 15.1 Layout

| Viewport | Owner | Worker |
|---|---|---|
| ≤599 px | Single column; bottom nav; panel inside expanded row; exposure cards; full-width dialogs | Single column; primary action full width above the safe-area inset **[PROPOSED]** |
| 600–1023 px | Two-column cards; rail ≥900 px; panel inside expanded row | Phone layout, wider margins |
| ≥1024 px | Master-detail; `inert` toggling preserved (`OwnerPages.tsx:1053-1086`) | Not targeted |

Tier treatments use existing tokens with icon + text (never colour alone): verified green check; acknowledged amber
half-circle on `--avyl-amber-ground`; unresolved outline circle; integrity/fault the existing critical treatment.

### 15.2 Requirements

- Contrast ≥ 4.5:1 for body text (axe verifies; `--avyl-amber` text only at ≥0.9 rem bold if below 4.5:1).
- Touch targets: Owner ≥ 2.75 rem; Worker ≥ 3 rem, primary 3.5 rem.
- Tables with `<caption>` and `scope="col"`; phone cards `<article aria-labelledby>`.
- One polite live region per panel; blocking errors `role="alert"`; the deep-link search status is polite.
- Dialogs native, labelled, Escape closes, focus returns; radio groups in `<fieldset>`/`<legend>`; note counter linked
  by `aria-describedby`.
- Tablet reference: `aria-label` spelling characters individually.
- Keyboard: master rows are buttons; `?item=` updates never steal focus; post-command focus per §7.1.
- Reduced motion honoured (existing).

### 15.3 Long lists and slow connectivity

Exposure rows ≤400 per record; collapse verified rows behind "Show {n} verified effects" when there are more than 10
rows. Deep-link search ≤5 extra pages per user action; claim lookup ≤5 pages. Commands abort at 7 s →
class E (unknown) with resend guidance.

---

## 16. Test and acceptance matrix

Vitest tests use jsdom/node and `fake-indexeddb` and touch no database. Every API-backed, gated-integration or E2E test
runs only through `node scripts/with-disposable-supabase.mjs …` (`requireDisposableSupabase`); the gated Vitest runner
accepts only allowlisted files (`scripts/run-gated-vitest.mjs:6-9`). **No test may target port 54332 or any hosted
URL**; guard test GRD-T1 asserts the E2E build resolves to the disposable API port.

### 16.1 Presentation and copy

| ID | Test |
|---|---|
| P-T1 | Exhaustive `deriveResolutionState` |
| P-T2 | Exhaustive Worker headline precedence over legal `(deliveryState, businessOutcome)` × classifier output × fault × claim state × journal state |
| P-T3 | Copy completeness for every domain/code/tier; unknown → "Status not recognised — still open" |
| P-T4 | Action availability §7.5 |
| P-T5 | `classifyResolutionOutcome` per-send table test with hand-written expected classes (not derived from the implementation): 2xx accepted (fresh and replayed) with the frozen `operationId` → A; with a different `operationId` → E; 2xx rejected for every §3.4 rejection code and `needs_attention` → B1; 2xx `kind:'conflict'` → B2; trusted errors at every §8.5.3 raise site (`42501` `not_authorized`/`actor_mismatch`, `22023` `invalid_envelope`/`operation_type_mismatch`/`unsupported_operation_type`/`payload_version_unsupported`, `23514` listed assertion messages) → C; the same SQLSTATEs with unlisted messages (`resolution_writer_role_required`, `resolution_records_are_immutable`, …) → E; trusted `22P02` → E; trusted `40001` with the exact RC-4 message → D; `40001` with another message or without provenance → E; `23505 local_sequence_conflict` → E; gateway 502 and 504 (HTML and JSON bodies) → E; `PGRST116`, `PGRST202`, `PGRST301`, `PGRST303` → E; HTTP 401 → E (session) and HTTP 403 with a PostgREST `42501` body → C, while 403 without a PostgREST body → E (401 and 403 never conflated); error object without `code`, with an empty code or with a non-SQLSTATE code → E; supabase-js `request_failed`/fetch TypeError → E; 2xx malformed or truncated body → E; AbortError/TimeoutError after the request was sent → E; trusted `57014`, `55P03`, `40P01`, `P0001` → E. Asserts copy: no class E presentation contains "not saved", "not changed" or "nothing" |
| COPY-T1 | Forbidden-word scan (§10.1) over copy tables and rendered states |

### 16.2 Shared settlement classifier and agreement (RV-03)

| ID | Test |
|---|---|
| CLS-T1 | Hand-written truth table (expected values written in the test, not computed by the classifier) for every combination of cash effect {none, present} × cash proof {none, movement, observedPhysicalDomains, verified} × products {0, 1, 2} × per-product {movement, verified, unverified, unknown-kind, non-physical} × fault {none, regression, conflict} × delivery/outcome {pending, accepted, rejected, needs_attention, LOCAL_RECOVERY}: expected `DeviceSettlement` states and both unresolved-physical flags |
| CLS-T2 | Same combinations: Worker detail lines equal the hand-written CLS-T1 expectations one-to-one (domain, product, wording) |
| CLS-T3 | Same combinations, hand-written expectations: the headline "Confirmed by shop records" appears iff `ACCEPTED` and all present domains `settled_by_movement`; never for `REJECTED`, `NEEDS_ATTENTION` or `LOCAL_RECOVERY`, and never after a regression fault |
| CLS-T4 | Card-only and credit sales with every device domain cleared still show "Needs Owner review" |
| CLS-T5 | Existing `packages/sync/src/projection.test.ts` passes unchanged after the refactor |
| CLS-T6 | **Differential against an independent oracle.** `packages/sync/src/__fixtures__/projection-oracle-v1.ts` is a frozen, test-only copy of the pre-refactor `selectProjectionRelevantOperations`, `projectionProductReferenceIds`, `buildInventoryProjection` and `buildCashProjection` (captured from the accepted 13.3 source at the G3 handover, before Phase 3 begins, with its SHA-256 recorded as `projectionOracle.sha256` in `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json` (§17.1) and checked by CLS-T9). For generated operation sets (seeded property generator plus the CLS-T1 grid; mixed current and historical sessions; LOCAL_RECOVERY rows; zero-cash, card-only and digital-service lines; missing product kinds; single-subject observations without faults — the preserved-behaviour set of §16.2.1; faults, multiple subjects and legacy migration are covered by CLS-D1…D5 and CLS-T7) the refactored functions must produce outputs identical to the oracle: pull scope, reference ids, quantities, `unresolvedOperationIds`, current overlay, `currentUnresolvedCashCents`, historical totals by session, and the same thrown `MissingProjectionReferenceError`. The oracle never calls `settlement.ts` |
| CLS-T7 | **Same-refresh application (F-14).** Seed a NEEDS_ATTENTION sale with physical goods and cash; run one coordinator refresh whose pull returns a first verifying observation for one product. After that single refresh: the stored row holds the observation; the projection snapshot no longer counts that product; the Worker detail shows that product as `cleared_by_verified_resolution` and the cash line still `outstanding`; the headline stays "Needs Owner review". A second refresh with the same observation changes nothing (idempotent, no duplicate clearing) |
| CLS-T8 | UI/projection agreement for every combination of supported domains: Worker detail lines and headline are computed from the same `DeviceSettlement` instance the builders consumed in that refresh, and are compared with the hand-written CLS-T1 expectations — never with a second classifier call |

#### 16.2.1 Intentional behavioural differences from the CLS-T6 oracle (R3-03)

The frozen oracle (`packages/sync/src/__fixtures__/projection-oracle-v1.ts`) is the expected authority **only** for
preserved behaviour. It is captured from the accepted Sprint 13.3 source at the G3 handover, **before any Phase 3
edit**. Its SHA-256 is recorded explicitly as `projectionOracle.sha256` in the G3 manifest at
`docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json` (schema in §17.1). Phase 3 may not start until
that field is present. CLS-T9 verifies the hash, and CLS-T6 runs only after CLS-T9 passes. The value cannot appear in
this design because the oracle file is created at G3. It is never the authority for the F-10 or F-14 defects, or for
behaviour this design intentionally corrects. CLS-T6 partitions its cases into three sets:

| Set | Expected authority | Cases |
|---|---|---|
| **Preserved valid behaviour** | Oracle output | Single-subject (or no) observation, no fault; every movement, cash, session, reference and unresolved-physical combination of CLS-T1; counted amounts in every case, including those whose display labels changed |
| **Intentionally corrected behaviour** | Independently authored expectations in the test (below) | Multi-subject rows, persisted faults, same-refresh application |
| **Legacy migration handling** | Independently authored expectations | Legacy string faults, legacy single observations |

| # | Difference | Oracle / pre-refactor behaviour | Independently authored expected outcome | Test |
|---|---|---|---|---|
| 1 | Regression fault on any canonical subject | Not expressible (single observation; the regression fault string drops the observation in `toSanitizedProjectionInput`) | For a row with operation subject verified `{inventory: A}` and claim subject regression-faulted: no clearing from any subject; product A and cash counted; `inventoryUnresolvedPhysical` per policy | CLS-D1 |
| 2 | Conflict fault keeps its subject's stored observation | Conflicts were never persisted; the stored observation stayed effective by accident | Operation subject conflict-faulted with stored `{inventory: A}`, claim subject healthy `{cash}`: A cleared (frozen stored), cash cleared; a later operation-subject observation adding B is rejected (B still counted) | CLS-D2 |
| 3 | Legacy string fault | `'resolution_regression_observed'` string drops the observation | Read as a regression fault: no clearing for the row; the integrity alarm is shown | CLS-D3 |
| 4 | Legacy single observation | Used as the only observation | Re-keyed to the operation subject only when its `recordId` equals the incoming operation-subject `recordId` (provable canonical identity); otherwise discarded with **no fault**, and clearing recomputed from keyed observations in the same refresh | CLS-D4a (re-key), CLS-D4b (discard, no fault) |
| 5 | Cash label precedence | Cash builder skips verified cash before checking movement; no label exists | Display label `settled_by_movement` when both movement and verification exist; counted cash amount identical to the oracle (zero) | CLS-D5 (label), CLS-T6 (amount) |
| 6 | Same-refresh application | Pure builders have no refresh concept; the pre-refactor coordinator applied a new observation one refresh late (F-14) | Covered by CLS-T7, not by the oracle | CLS-T7 |

| ID | Test |
|---|---|
| CLS-D1…D5 | The differences above, with expected values written in the test |
| CLS-T9 | Oracle independence and integrity: a static import-graph test fails if `projection-oracle-v1.ts` imports, directly or transitively, `settlement.ts`, `projection.ts` or any module other than type-only imports from `@avyl/sync-contracts`. It reads `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json` and fails if the manifest is missing or unparseable, if `projectionOracle.path` is not `packages/sync/src/__fixtures__/projection-oracle-v1.ts`, if `projectionOracle.sha256` is absent or not 64 lower-case hex characters, if the SHA-256 of the oracle file's bytes differs from `projectionOracle.sha256`, or if any `projectionOracle.capturedFrom[].sha256` differs from the `files[]` entry pinned for the same path at G3 (this proves the oracle was captured from the frozen source) |

### 16.3 Worker UI

W-T1…W-T14 per the §8.3.3 table; W-T15 no dismiss/hide control (query by role); W-T16 generic type labels for every
`operationType` in §8.9 and the fallback; W-T17 `LOCAL_RECOVERY` rows older than the newest 20 remain listed; W-T18
`claim_envelope_unreadable` shows no send control and issues no RPC; W-T19 a journal integrity fault on the row's claim
attempt shows `integrity_alarm` with the journal notice variant (§6.2), shows the first recorded result, offers no clear
or dismiss control, and leaves `claimRegisteredId` and this tablet's totals unchanged.

### 16.4 Durable journal (RV-01)

| ID | Test |
|---|---|
| J-T1 | Prepare writes PREPARED with immutable operation id, sequence, session and payload; the device sequence is consumed once |
| J-T2 | Same `attemptId` + same intent → `existing`; different intent → `attempt_conflict` |
| J-T3 | A second open attempt for the same `subjectKey` → `subject_attempt_open` (returns the open attempt) |
| J-T4 | Two tabs prepare concurrently for one subject → exactly one attempt |
| J-T5 | `beginResolutionSend` failure → no transport call |
| J-T6 | Crash after prepare (reload) → PREPARED shown as never sent; discard → CANCELLED_NEVER_SENT, sequence not reused |
| J-T7 | Crash after `beginResolutionSend` → SUBMITTED; the lease blocks resend until expiry |
| J-T8 | Resend sends a byte-equal envelope (deep-equal and identical JSON text) |
| J-T9 | Timeout (`AbortSignal`) → SUBMITTED `request_timeout`; resend → replayed acceptance recorded as ACCEPTED, `replayed:true` |
| J-T10 | `40001` → SUBMITTED `concurrent_state_changed`; resend after fresh state → ACCEPTED |
| J-T11 | `57014` and `55P03` → SUBMITTED with the matching signal |
| J-T12 | Unreadable 2xx body → SUBMITTED `response_unreadable` |
| J-T13 | `resolution_seq_stale` → TERMINAL REJECTED; `beginResolutionSend` refuses (`attempt_closed`) |
| J-T14 | After J-T13, a new decision requires a new `attemptId`, a new operation id and the new `expectedResolutionSeq` |
| J-T15 | Seq changes while SUBMITTED → a new attempt is refused; the resend yields replay or stale, both conclusive |
| J-T16 | **Write-once send evidence (R4-02).** For every classified class (A, B1, B2, C, D, E, `NOT_SENT`): a repeated identical result for the same token is a no-op (no Dexie write, no fault, counters unchanged). A different result for the same token leaves the entry byte-identical, appends exactly one `send_evidence_rewrite_conflict` fault, and is not applied to the attempt (no terminal, signal or lease change). An `UNRECORDED` entry accepts exactly one own late A/B1/B2/C/D (`possiblyCommittedSends` decreases by one) and stays `UNRECORDED` for a late E. Results arriving after TERMINAL follow §11.2.5 and never change the state or any terminal evidence field (see J-T45, J-T47, J-T59…J-T66) |
| J-T17 | Fake timers 30 min, focus, reconnect, remount → zero automatic sends |
| J-T18 | Local write failure after a server response → stays SUBMITTED; resend replays |
| J-T19 | Sign-out inspection reports SUBMITTED as unresolved, PREPARED as discardable |
| J-T20 | Inventory journal tests unchanged after the sequence-allocator extraction; resolution attempts never appear in `InventoryRecoveryPanel` |
| J-T21 | Unknown-outcome preservation: for each class E cause in P-T5 (502, 504, `PGRST…`, missing SQLSTATE, `request_failed`, malformed 2xx body, expired session, abort after a possible commit) the attempt stays SUBMITTED, the stored envelope is byte-identical to the prepared one, that send's entry records evidence `E` with its provenance and `possiblyCommitted: true`, `lastSignal` is set, the UI offers only "Send the same request again", and no copy says nothing was changed; a 2xx rejected outcome becomes TERMINAL, and an allow-listed C site becomes TERMINAL only on an attempt with no earlier possibly committed send |
| J-T22 | An error object with no SQLSTATE (`code` absent, empty or non-five-character) leaves the attempt SUBMITTED |
| J-T23 | Dexie v15 → v16 upgrade on a populated v15 database (outbox rows in every delivery state, operation results, inventory attempts, stock-count drafts, projections, device states): every store's rows and the device counter are unchanged after the upgrade; the new store is empty |
| J-T24 | Shared tablet actor isolation: actor A's PREPARED and SUBMITTED attempts are invisible to actor B (list, inspect, resend, discard all refused or empty); after A signs in again A sees them unchanged |
| J-T25 | Every conclusive attempt outcome is unresendable: parameterised over every B1 code, B2 conflict, `needs_attention`, and every allow-listed C site on a first send with no earlier possibly committed send — `beginResolutionSend` refuses with `attempt_closed` |
| J-T26 | Transport receives the frozen request: a spy transport receives an object deep-equal and JSON-text-equal to the persisted envelope; mutating component state or the subject read after prepare does not change it; no code path builds an envelope outside `prepareResolutionAttempt` |
| J-T27 | Lease boundary: `now = inFlightUntil − 1 ms` → `send_in_flight`; `now = inFlightUntil` → allowed |
| J-T28 | Clock rollback: `now < leaseStartedAt` → lease treated as expired; resend allowed; duplicate concurrent sends (two tabs) yield one canonical record (replay) on the disposable stack |
| J-T29 | Atomic allocation: interleaved allocations from outbox enqueue, offline-session enqueue, inventory journal and resolution journal over two Dexie connections (simulated tabs) produce pairwise distinct device sequences, and the counter stays consistent: `nextLocalSequence` is greater than every allocated sequence and equals the starting value plus the number of allocations. Persisted rows need not form a gap-free list, because a legitimately deleted or discarded PREPARED attempt keeps its sequence consumed |
| J-T30 | No duplicate device sequence: the extended startup integrity check fails closed with `LocalStateIncompatibleError` on a seeded duplicate across outbox and journals (seeded only through the test-only writer, BLD-T1), and accepts the J-T29 result; the error message, its `cause` and any log entry contain no envelope, payload, product, customer or amount data |
| J-T31 | No new operation id on retry: across first send, timeout, `40001` and three resends the `operationId`, `localSequence`, `shopSessionId`, `clientCreatedAt` and payload are unchanged |
| J-T32 | Crash after server commit before client persistence: transport resolves accepted, the terminal write is forced to fail; after reload the attempt is SUBMITTED; resend returns `replayed: true`; the disposable stack holds exactly one resolution record for the operation id |
| J-T33 | Exact identity after reload: closing and reopening the database preserves every immutable field and `intentDigest` |
| J-T34 | Per-subject sequence disagreement (operation seq 3, claim seq 1) produces no fault (same as OBS-T2, run through the journal-backed refresh path) |
| J-T35 | Partial verified-domain union without lost clearing: operation subject verifies product A, claim subject verifies cash; a later operation-subject record that keeps A and adds B leaves cash cleared (same as OBS-T4, run end to end) |
| J-T36 | `42501` after an uncertain prior send: send 1 → E (timeout); send 2 → trusted `42501 not_authorized` → attempt stays SUBMITTED with `refused_after_uncertain_send`; presentation never says "not saved" |
| J-T37 | `22023` after an uncertain prior send (send 1 UNRECORDED after reload; send 2 `22023 operation_type_mismatch`) → stays SUBMITTED |
| J-T38 | `22P02` after an uncertain prior send → stays SUBMITTED (and is class E even on a first send) |
| J-T39 | `23514 resolution_record_pre_finish_invalid` after an uncertain prior send → stays SUBMITTED |
| J-T40 | Prior conclusive rollback is distinct from uncertainty: send 1 → D (`40001` RC-4), send 2 → trusted `42501 actor_mismatch` → TERMINAL `DB_REJECTED`; and send 1 → `NOT_SENT` via `releaseResolutionSendLease`, send 2 → C → TERMINAL |
| J-T41 | First send commits, response lost, later request fails before the replay lookup: on the disposable stack, send 1 commits (abort the response), the session is then invalidated so send 2 returns `42501` (or 401) → attempt SUBMITTED; after signing in again, send 3 returns `replayed: true` accepted → TERMINAL `ACCEPTED`; exactly one resolution record exists |
| J-T42 | No false "not saved": across J-T36…J-T41 and J-T44…J-T73 the rendered Owner and Worker presentations contain "not saved" only for TERMINAL `DB_REJECTED` without a journal integrity fault, and for the current send classified D under the four conditions of §8.5.4. It never appears for a send begun after a D, for an `UNRECORDED` send, or about an earlier send |
| J-T43 | HTTP 401 and 403 are not conflated: 401 `PGRST301` → E with sign-in guidance; 403 with a PostgREST `42501 not_authorized` body → C; 403 with an HTML/proxy body → E |
| J-T44 | Stale E after a newer D: `t1` lease expires, `t2` begins and returns D; then `t1` returns E → only `t1`'s entry changes; `lastSignal` stays `concurrent_state_changed` from `t2`; lease and owner unchanged |
| J-T45 | Stale C after a newer A: `t2` returns A (TERMINAL `ACCEPTED`); then `t1` returns C → state remains ACCEPTED; `t1` entry recorded; no integrity fault (C does not contradict A) |
| J-T46 | Older authoritative A after a newer E: `t2` returns E (SUBMITTED, ambiguous); then `t1` returns A → TERMINAL `ACCEPTED` with `terminalToken = t1` |
| J-T47 | Contradiction detection: TERMINAL `ACCEPTED`, then a B for the same operation id → state and terminal evidence unchanged, a `contradictory_canonical_result` entry appended to `journalIntegrityFaults` and shown as an integrity alarm (matrix M-9; full set in J-T59…J-T64) |
| J-T48 | Non-owner lease release: `releaseResolutionSendLease(t1)` while `t2` owns the lease → `not_owner`; lease and `inFlightUntil` unchanged |
| J-T49 | Frozen tab resumes after expiry: `t1` suspended (fake timers), lease expires, `t2` begins; `t1` resumes and calls its handlers → it cannot clear or replace `t2`'s lease, cannot set `lastSignal`, cannot begin a send while `t2` holds an unexpired lease |
| J-T50 | **Cross-tab event ordering (R4-N2).** Five events on one attempt over two Dexie connections: `b1` = `beginResolutionSend` → `t1`; `b2` = `beginResolutionSend` → `t2`, from the second connection, with the fake clock advanced past `t1`'s lease immediately before it; `r1` = `recordResolutionSendResult(t1, x)`; `r2` = `recordResolutionSendResult(t2, y)`; `k` = `reconcileUnrecordedSends` from either connection, with the clock advanced past every lease immediately before it. Constraints: `b1` is first, and `b2` precedes `r2`. If `b2` is refused (`attempt_closed`, because `r1` already closed the attempt), `r2` does not occur and the case asserts the refusal. That gives 4!/2 = **12 interleavings** of {`b2`, `r1`, `r2`, `k`} × 36 result pairs (x, y) ∈ {A, B1, B2, C, D, E}² = **432 cases**. Same-class pairs use equal canonical fingerprints with `replayed` differing. Each case asserts `state`, `terminalOutcome`, `terminalToken`, every entry's `evidence`, `possiblyCommittedSends`, `lastSignal` with `lastSignalToken`, `leaseOwnerToken`, `journalIntegrityFaults` codes and the presentation key against a hand-written expected fixture (`resolution-journal.ordering.expected.ts`). The fixture is authored from §11.2.3 and §11.2.5 and reviewed with the test; it is never generated by the implementation |
| J-T51 | Concurrent send ownership: two connections call `beginResolutionSend` simultaneously → exactly one obtains the lease; the other gets `send_in_flight` |
| J-T52 | **No duplicate canonical command and no false alarm (legitimate concurrency).** On the disposable stack, two overlapping identical sends (forced early expiry) yield one resolution record and one operation row. Both responses are recorded, one fresh (`replayed: false`) and one replay or wait-then-replay (`replayed: true`). Their `canonicalFingerprint` values are equal; the attempt is TERMINAL `ACCEPTED` with `terminalToken` = the first response recorded; `journalIntegrityFaults` is empty; and the rendered state has no alarm. Run with responses released in both orders. Network concurrency and journal corruption are told apart by the pair J-T52/J-T68 (equivalent outcomes, zero faults) against J-T60…J-T65 (seeded contradictory evidence, faults raised) |
| J-T53 | Crash with an unclassified send: kill the page after `beginResolutionSend` and before the response; on reload `reconcileUnrecordedSends` marks the entry UNRECORDED, `possiblyCommittedSends = 1`, state SUBMITTED, presentation ambiguous |
| J-T54 | No false terminal state: no sequence of stale-token results, lease expiries or reloads produces TERMINAL without an A, a B, or a current-send C with no possibly committed other send (property test over random event sequences); no such sequence changes an established terminal outcome or its evidence |
| J-T55 | No false financial confirmation: Worker claim and Owner command presentations show "Sent to the Owner" / "Review recorded" only when `terminalOutcome = 'ACCEPTED'`; Worker device totals never change because of a journal state (only through §8.3.1) |
| J-T56 | **No stale "not saved" after a crash (R4-01).** With and without an earlier uncertain `t1` (E): `t2` returns D, and the UI shows "This send was not saved" (plus the earlier-send sentence only when `t1` exists). Then `t3` begins: in that transaction `lastSignal = null` and `lastSignalToken = null`, `t2`'s entry is still D, and the UI shows "Sending…". The page is killed before `t3` resolves. On reload `reconcileUnrecordedSends` marks `t3` `UNRECORDED`, sets `lastSignal: 'result_not_recorded'` with `lastSignalToken = t3`, and `possiblyCommittedSends` counts `t3` (and `t1`). The UI shows the ambiguous copy; the rendered text contains no "not saved", "not changed" or "nothing". A second reconcile writes nothing |
| J-T57 | **Reverse ordering.** `t2`'s lease expires unclassified; `t3` begins (`t2` → `UNRECORDED`; no signal written for `t2`). (a) `t3` returns D → "This send was not saved" with the earlier-send sentence. Then `t2`'s late D arrives → `t2` is reclassified D, `possiblyCommittedSends` drops by one, `lastSignal`/`lastSignalToken` stay `t3`'s, and the earlier-send sentence disappears only when the count reaches 0. (b) `t3` returns E, then `t2`'s late D → `t2` reclassified, `lastSignal` stays `t3`'s E cause, the UI is ambiguous with no "not saved". (c) `t3` returns E, then `t2`'s late A → TERMINAL `ACCEPTED` with `terminalToken = t2` |
| J-T58 | **Stale callbacks.** `t2` returns D and is recorded; `t3` begins. Then `t2`'s identical D is delivered again → no-op. A stale `t2` E is then delivered → `t2` stays D and a `send_evidence_rewrite_conflict` is appended. Neither changes `lastSignal` (null), `lastSignalToken` (null), the lease (`t3`) or the "Sending…" status. `reconcileUnrecordedSends` from another connection while `t3`'s lease is unexpired changes nothing |
| J-T59 | **A then identical A:** `t1` A (`replayed: false`) → ACCEPTED; `t2` A with an equal canonical fingerprint and `replayed: true` → `t2` entry A; terminal evidence byte-identical; zero faults; no alarm |
| J-T60 | **A then different A:** `t2` A with a different `payloadHash` → `resultPayloadHash` and every terminal evidence field byte-identical; one `payload_hash_mismatch` fault with `establishedToken = t1`, `sendToken = t2`; the alarm is rendered and ACCEPTED is retained. Variant with the same hash but a different `code` or `metadataHash` → `contradictory_canonical_result` |
| J-T61 | **A then B:** each B1 code and B2, after ACCEPTED → `terminalOutcome`, `terminalToken` and terminal evidence unchanged; one `contradictory_canonical_result`; the UI shows "First recorded result" in place of the bare "Review recorded." / "Sent to the Owner."; `beginResolutionSend` refuses |
| J-T62 | **B then B:** B1 then identical B1 (`replayed: true`) → no fault. B1 then a B1 with a different `state`, `code` or `metadataHash` → `contradictory_canonical_result`. B1 then a B1 differing only in `payloadHash` → `payload_hash_mismatch`. B1 then B2, and B2 then B1 → `contradictory_canonical_result`. B2 then B2 → no fault. The first evidence is retained in every case |
| J-T63 | **B then A:** REJECTED, NEEDS_ATTENTION and CONFLICT terminals followed by A → terminal unchanged; `contradictory_canonical_result`; alarm rendered; never resendable |
| J-T64 | **`DB_REJECTED` then B / A (matrix M-24).** The attempt is closed by C (send 1 D or `NOT_SENT`, send 2 C). B1, B2 or A is then recorded for send 2's token and for send 1's token → every entry unchanged; `DB_REJECTED` retained; one `send_evidence_rewrite_conflict` per distinct contradiction; "It was not saved" withheld; `beginResolutionSend` still refuses. Re-delivering identical C evidence → no-op |
| J-T65 | **Re-record a classified send with different evidence:** every classified class × every different incoming class (and the same class with a different code), both while SUBMITTED and while TERMINAL → the entry is byte-identical, one `send_evidence_rewrite_conflict` is appended, and there is no state, terminal, signal, lease or counter change. An incoming A for a token already classified E while SUBMITTED does not close the attempt; the resend is still offered, and its replay closes the attempt |
| J-T66 | **Re-record with identical evidence:** for every class → `no_change`; a Dexie hook spy observes no write; zero faults |
| J-T67 | **Multiple faults; first never disappears.** Three different contradictions in sequence → faults 1, 2 and 3 in order, with fault 1 byte-identical after each append. The same contradiction re-delivered → no new fault. Forty distinct contradictions → 32 stored and overflow 8, with faults 1…32 unchanged. Reload and Dexie close/reopen preserve everything; no API removes or edits a fault |
| J-T68 | **Legitimate concurrency without a false alarm (unit, fake transport):** two overlapping identical sends with arrival orders (A fresh, A replay), (A replay, A fresh), (D, A), (A, D), (C, A), (A, C), (E, A), (A, E) → ACCEPTED and zero faults in every order. Contrast: the same harness with a seeded differing `payloadHash` raises `payload_hash_mismatch` |
| J-T69 | **A stale sender cannot change the current lease, visible signal or proven outcome.** A stale `t1` result of every class is delivered (i) while `t2` holds an unexpired lease, (ii) after `t2` recorded D, and (iii) after TERMINAL. Stale C/D/E in (i) and (ii), and every class in (iii), leave `leaseOwnerToken`, `leaseStartedAt`, `inFlightUntil`, `lastSignal`, `lastSignalToken`, `state`, `terminalOutcome` and every terminal evidence field byte-identical. Only `t1`'s own entry (when it was `UNRECORDED`) and any fault appended under §11.2.5 change. A stale A/B in (i) or (ii) may close the still-SUBMITTED attempt (M-1…M-3; a canonical outcome is never discarded for an older token), but it never sets `lastSignal` |
| J-T70 | **Counter monotonicity (property test):** over random sequences of begins, results (all classes, any token, duplicates), reconciles, reloads and lease expiries, `possiblyCommittedSends` decreases only on an `UNRECORDED` → A/B1/B2/C/D reclassification, by exactly one each time. An invalid lowering forced through the test-only writer (BLD-T1 path) is refused with `uncertainty_counter_regression` |
| J-T71 | **`NOT_SENT` proof (R4-N3):** the adapter throws synchronously before `client.rpc` → `NOT_SENT`, lease released. `client.rpc` is invoked and fetch rejects with a `TypeError` → E `network_unknown`, `possiblyCommitted: true`. A rejection inside supabase-js before its own fetch → E. `releaseResolutionSendLease` on an `UNRECORDED` entry → `not_unclassified`, and the entry stays `UNRECORDED`. On a non-owner token → `not_owner` |
| J-T72 | **Single-transaction atomicity:** inject a Dexie failure on the write of (a) a terminal transition, (b) a fault append, (c) a reconcile signal write, (d) the `sendCount` increment → nothing from that call persists (entries, counters, signal, lease, terminal fields and faults byte-identical to before); retrying the same input then applies once |
| J-T73 | **Presentation derivation (pure, hand-written rows):** a signal whose token ≠ the current send token → ambiguous, never that signal's copy. A D signal with the current entry not D → ambiguous. D bound to the current send → "This send was not saved", with the earlier-send sentence iff `possiblyCommittedSends > 0`. Any fault → the alarm with "First recorded result" and no certainty sentence. TERMINAL `DB_REJECTED` without a fault → "It was not saved" |
| E2E-T4 | **Real two-tab browser test** (implementation acceptance): Playwright, one browser context with two pages sharing IndexedDB, on the disposable stack, with request interception to delay, reorder and drop responses. Reproduces J-T44, J-T46, J-T49, J-T52 and J-T56 end to end; for J-T56, the page that began `t3` is reloaded before its response. Asserts that both tabs render the same persisted state, that no integrity alarm appears in the legitimate-concurrency runs, and that no "not saved" text appears after the reload |
| BLD-T1 | Production build check: the test-only device-sequence writer used to seed duplicates (J-T30) and the test-only journal writer used to force invalid transitions (J-T70) live under a test-support path excluded from the Vite build; a post-build scan of `apps/web/dist` asserts their exported symbols and file names are absent |

### 16.5 Persistent faults (RV-02)

| ID | Test |
|---|---|
| FLT-T1 | M4 conflict persists the structured fault; reload keeps it |
| FLT-T2 | M6 regression persists; a later superset observation does **not** clear it (F-11 regression test) |
| FLT-T3 | Conflict: projection keeps the stored observation's clearing (13.3 M4); regression: projection counts all effects (13.3 M6) |
| FLT-T4 | Faulted rows reject further merges and report `resolution_observation_faulted` |
| FLT-T5 | Legacy string faults and malformed fault values read as faults, never healthy |
| FLT-T6 | Pull/rebase preserves faults byte for byte |
| FLT-T7 | The UI shows `integrity_alarm` on list and detail; the Home attention count and sign-out inspection include it |
| FLT-T8 | No UI control clears a fault (query by role) |
| FLT-T9 | A fault on one device does not affect another device's Dexie (two databases) |
| FLT-T10 | A regression fault on the operation subject suppresses clearing that the claim subject verified (no bypass) |
| OBS-T1…T6 | F-10 client tests (§9.4) |

### 16.6 Owner UI

O-T1…O-T11 per §8.2; O-T12…O-T26 per §8.5; O-T27 acknowledged item remains listed; O-T28 `?item=` on page 1 selects
and survives refresh; O-T29 an accepted closing command announces closure from the subject read and moves focus; O-T30
claim title "Device recovery claim"; O-T31 refund item renders RefundStatusPanel with no actions; O-T32 Home refund tile
(including isolated parse failure); O-T33 shell badge with refund items; O-T34 Activity refund rows; O-T35 an
unrecognised attention item is kept and rendered; O-T36 the pending request panel and resend confirmation show the
frozen request; O-T37 a journal integrity fault renders "Answers for this request disagree" with the first recorded
result and no certainty sentence, offers no clear or dismiss control (query by role), renders the canonical subject
regions exactly as without the fault, and keeps "Send the same request again" only while the attempt is SUBMITTED.

### 16.7 Deep links (RV-06)

| ID | Test |
|---|---|
| DL-T1 | An item on page two is found, selected and focused |
| DL-T2 | Item absent with `hasMore=false` → "Not found in the loaded items." (no "closed" wording) |
| DL-T3 | Bound reached → "More items are available"; "Keep looking" fetches 5 more pages |
| DL-T4 | Read failure mid-search → retry copy; loaded items intact |
| DL-T5 | Totals change mid-search → existing refresh notice; search stops |
| DL-T6 | A still-open item missing from the refreshed first page after a command is not announced as closed |
| DL-T7 | Navigation away aborts the search (no late state updates) |

### 16.8 Tablet reference (DQ-1)

REF-T1 derivation vectors (sequence 1, 42, 999999, 1000000, 999999999999, 2^53−1) all match the server regex; REF-T2
Worker and Owner derivations agree for the same claim; REF-T3 input normalisation cases; REF-T4 collisions list all
matches without auto-selection; REF-T5 search never reads another shop; REF-T6 the code never appears in URLs, logs or
RPC calls other than `recovery_claim_submit`.

### 16.9 Disposable API and backend-dependency tests

| ID | Test |
|---|---|
| RES-T1…T5 | Classify a cash sale; close a goods-only sale by an approved count; acknowledge; withdraw; claim match with L-04 |
| RES-T6 | Acknowledge replacement: ACKNOWLEDGED → acknowledge with a new reason/note → seq+1, acknowledgement reason/note replaced, no row verified, item still listed |
| STALE-T1 | Two Owners: the second command with the old seq → `resolution_seq_stale`; the journal refuses resend; a new attempt with the new seq is accepted |
| RC-T1…T3 | `40001` injection, timeout, no automatic resend |
| CLM-API-T1 | The same claim twice → `claim_already_registered`, one claim row |
| CLM-API-T2 | Sequence conflict: a claim whose `(device, original_local_sequence)` is held by a different canonical operation classifies `device_sequence_held_by_different_operation`; a second claim with the same device key and a different hash → `claim_key_conflict` |
| CLM-API-T3 | A submit envelope whose device local sequence is already held → kernel `23505 local_sequence_conflict` (class E: not allow-listed); no claim row; the journal attempt stays SUBMITTED with `untrusted_sqlstate` and the integrity guidance; no false "not sent" or "sent" presentation |
| OBS-API-T1, OBS-API-T2 | F-10 disposable acceptance criteria (§9.4): reproduce the defect before the 13.3 correction; after it, rows carry `subjectKind`/`subjectId`, both subjects are stored without alarms, clearing equals the union of independently verified sets, and scope isolation holds |
| F2-T1 | F-2: Owner and source-Worker intents for an eligible `needs_attention` operation succeed after the correction (and fail before it, reproducing the defect) |
| F2-T2 | Ineligible operation (accepted; rejected `NO_EXTERNAL_EFFECT`) → refused, no row, no object |
| F2-T3 | Cross-actor Worker → `not_authorized`, no row |
| F2-T4 | Cross-shop caller → denied, no row, no object |
| F2-T5 | No fabricated proof: after the evidence is COMMITTED, `resolution_verify` re-derivation is unchanged (no verified row added) and the conservation differential shows zero F/C delta |
| EV-API-T1 | Evidence slice: cross-tenant privacy — another shop's Owner and another Worker cannot obtain a retrieval handle, list or GET the object |

### 16.10 Contract drift (RV-05)

DRIFT-T1…T3 (§12.1); E2E-T3 `owner-refund-visibility.spec.ts`.

### 16.11 Security, offline and duplicates

SEC-T1 Worker cannot reach Owner routes or readers; SEC-T2 Worker JWT `resolution_verify` → `not_authorized`; SEC-T3
cross-shop subject → `null`; SEC-T5 another actor's operation id on the Worker detail route; SEC-T6 Owner claim facts
show no payload; SEC-T7 no envelope/note/amount logged; SEC-T8 notes render as text; EV-N1 no evidence RPC issued by any
13.4 screen; OFF-T1 offline Worker send disabled; OFF-T2 reconnect updates presentation; OFF-T3 Owner offline guard;
DUP-T1 double-tap → one attempt, one RPC; DUP-T2 two tabs → one send (lease); DUP-T3 Owner double-click → one RPC.

### 16.12 Accessibility, responsive, cross-browser, regression

A11Y-T1 axe with zero serious/critical violations across panel states, Worker states, dialogs and search status;
A11Y-T2 keyboard-only acknowledge and resend; RESP-T1 Playwright projects at 360/768/900/1280; XB-T1 Chromium for
Worker; Owner WebKit smoke **[PROPOSED — AWAITING APPROVAL]**. Regression: existing Owner, Worker, projection and
contract suites and E2E specs stay green; GRD-T1 disposable target guard.

### 16.13 Acceptance criteria

| Interface | Accepted when |
|---|---|
| Phase 0 contract | DRIFT-T1/T2 green; O-T31…O-T35; E2E-T3 |
| Durable journal and send ownership | J-T1…J-T73 (including the J-T50 432-case ordering fixture), E2E-T4, BLD-T1 |
| Persistent faults and subjects | FLT-T1…T10, OBS-T1…T6, OBS-API-T1/T2 (after the F-10 correction) |
| Worker status and projection | CLS-T1…T9 (CLS-T9 against `projectionOracle.sha256` in the G3 manifest), CLS-D1…D5 (CLS-T6 against the frozen oracle for preserved behaviour only), W-T1…W-T19 |
| ResolutionPanel and commands | O-T1…O-T37, RES-T1…T6, STALE-T1, RC-T1…T3, P-T5, J-T21 |
| Deep links | DL-T1…T7 |
| Tablet reference | REF-T1…T6 |
| Claim submit | CLM-API-T1…T3, DUP-T1/T2, OFF-T1 |
| Security / a11y | SEC-T1…T8, EV-N1, A11Y-T1/T2, RESP-T1, GRD-T1 |

---

## 17. Implementation phases

### 17.1 Gates and sequence

**Repository policy.** Sprint 13 remains uncommitted until expressly authorised. Sprint 13.4 implementation never
requires or performs a commit, and never branches from, stashes or rebases onto a Sprint 13.3 commit. 13.4 work
happens in the same uncommitted working tree, serialised by the ownership windows of §17.2.

| Gate | Condition |
|---|---|
| **G1** | Sprint 13.4 implementation expressly authorised |
| **G2** | **Local Sprint 13.3 acceptance** (Senior Engineer acceptance and independent confirmation recorded), which includes the F-10 and F-2 corrections; 13.4 mandatory scope consumes F-10 (§9.4), while F-2 is consumed only by the evidence slice |
| **G3** | **Frozen contracts:** a handover manifest at exactly `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json` records the accepted shared reader, command, rejection-code, operation-outcome and observation contracts (§3.4, §9.4, §11.2.5), the SHA-256 of every shared file in §17.2, and the explicit projection-oracle SHA-256 (schema below). Like other evidence it is uncommitted and is never staged or committed by 13.4 |
| **G4** | **Controlled ownership:** the files a phase edits have been handed to Sprint 13.4 in the manifest, and their current SHA-256 matches it (no conflicting simultaneous edits) |

**G3 manifest schema (R4-N1) [PROPOSED].** Path: `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json`
(next to the existing `docs/evidence/sprint-13-3-corrections-2026-10-21/`).

```json
{
  "manifestVersion": 1,
  "issuedAt": "<ISO-8601>",
  "sprint13_3Acceptance": { "reference": "<acceptance record>", "acceptedAt": "<ISO-8601>" },
  "contracts": { "readers": [], "commands": [], "rejectionCodes": [], "operationOutcome": {}, "observations": {} },
  "files": [ { "path": "<repo-relative path>", "sha256": "<64 lower-case hex>", "owner": "<13.3 | 13.4 Phase n>" } ],
  "projectionOracle": {
    "path": "packages/sync/src/__fixtures__/projection-oracle-v1.ts",
    "sha256": "<64 lower-case hex: SHA-256 of the oracle file's bytes>",
    "capturedFrom": [ { "path": "packages/sync/src/projection.ts", "sha256": "<equal to its files[] entry>" } ],
    "capturedAt": "<ISO-8601>"
  }
}
```

**Oracle capture order.** At G3, before any Phase 3 edit, the oracle file is created from the accepted Sprint 13.3
source. `capturedFrom` lists every source file it copies from (at least `packages/sync/src/projection.ts`). Its
SHA-256 is computed and written to `projectionOracle.sha256`. Phase 3 is blocked until that field is present and CLS-T9
passes. Changing the oracle after Phase 3 starts requires a design review entry, a re-captured oracle and a re-issued
manifest.

| Phase | Work | Gates / depends on | Exit gate |
|---|---|---|---|
| **0** | F-1 enum alignment, fail-visible item/section parsing, refund copy and link suppression, F-4 copy; DRIFT-T1…T3; O-T31…O-T35 | G1–G3; G4 for `owner-dashboard.ts` (contracts) and `OwnerPages.tsx` | `pnpm test`, `pnpm typecheck`; DRIFT on the disposable stack |
| **1** | Presentation module, `classifyResolutionOutcome` (new `features/resolution/outcome.ts`), tablet reference, copy tables; P-T1…P-T5, REF-T1/T3, COPY-T1 | G1–G3 (new modules only) | Pure tests |
| **2** | Shared components; durable journal with send tokens and the uncertainty ledger, sequence allocator, Dexie v16, integrity union check; write-once send evidence, terminal outcome matrix and append-only journal faults; J-T1…J-T33, J-T36…J-T40, J-T42…J-T51, J-T53…J-T73, BLD-T1 | G1–G3; touches only non-13.3 files (`database.ts`, `inventory-attempts.ts`, `local-integrity.ts`) and new modules | Unit/component tests |
| **3** | `selectEffectiveObservation` and `classifyDeviceSettlement`; projection refactor; single same-refresh merge (F-14); sticky per-subject faults | G1–G3, including `projectionOracle.sha256` present in the G3 manifest before the first Phase 3 edit; G4 for the shared sync/projection modules, `resolution-observation.ts`, `projection-coordinator.ts`, `projection-input-repository.ts` | CLS-T9 first, then CLS-T1…T8, CLS-D1…D5, FLT-T1…T10, OBS-T1…T6, J-T34/T35, OBS-API-T2 |
| **4** | Worker list/detail (read-only states) | Phase 3 | W-T1…W-T17 |
| **5** | Worker claim submission (adapter, guard, journal) | Phase 4; G4 for `operation-resolution.ts` and `resolution-observation.ts` | W-T18, W-T19, CLM-API-T1…T3, DUP-T1/T2, OFF-T1 |
| **6** | Owner ResolutionPanel read view, deep-link search, claim facts, refund panel, Home tile, Activity | Phase 2; G4 for `OwnerPages.tsx` | O-T1…O-T11, O-T28…O-T36, DL-T1…T7 |
| **7** | Owner commands on the journal | Phase 6; G4 for `operation-resolution.ts` | O-T12…O-T27, O-T37, RES-T1…T6, STALE-T1, RC-T1…T3, J-T21, J-T41, J-T52 |
| **8** | Accessibility and responsive QA | Phases 4–7 | A11Y-T1/T2, RESP-T1 |
| **9** | Security and E2E on the disposable stack, including the real two-tab browser test; independent implementation review | All | SEC-T1…T8, EV-N1, E2E-T3, E2E-T4 |

Evidence (Rev 1 Phase 7) is removed from 13.4.

### 17.2 File ownership and editing windows

Exactly one sprint owns each shared file at any time. Before G2 every file below belongs to Sprint 13.3 and Sprint
13.4 makes no edit to it. At handover (G3) ownership of each file moves to the 13.4 phase named below, and the
manifest records the file's SHA-256. Before every edit session the 13.4 engineer re-verifies that hash; a mismatch stops
the phase until the manifest is re-issued. Any Sprint 13.3 correction needed after handover is made as a serialised
change by the current file owner and re-pinned in the manifest; the two sprints never edit a file concurrently.

| File | Sprint 13.3 window (until G2) | Sprint 13.4 window (after G3/G4) | 13.4 change |
|---|---|---|---|
| `packages/sync-contracts/src/owner-dashboard.ts` | 13.3 exclusive | Phase 0 (exclusive) | F-1 enums, fail-visible parsers |
| `apps/web/src/routes/owner/OwnerPages.tsx` | 13.3 exclusive | Phases 0, 6, 7 (serial, exclusive) | copy, link suppression, panel hosts, `?item=` search |
| `apps/web/src/data/remote/operation-resolution.ts` | 13.3 exclusive | Phases 5, 7 | frozen-envelope transports, provenance capture (F-12, F-15) |
| `apps/web/src/data/local/resolution-observation.ts` | 13.3 exclusive, **including the F-10 client keying** | Phases 3, 5 | sticky faults, single merge result, registration guard (F-11, F-13) |
| `apps/web/src/offline/projection-coordinator.ts` | 13.3 exclusive, **including the F-10 `SubjectKey` map** | Phase 3 | single merge applied in the same refresh (F-14) |
| Shared sync and projection modules: `packages/sync/src/model.ts`, `packages/sync/src/projection.ts`, `apps/web/src/offline/projection-input-repository.ts`, `apps/web/src/data/remote/sync-pull.ts` | 13.3 exclusive, including the F-10 reader adapter | Phase 3 | classifier refactor, effective observation, structured faults |
| `apps/web/src/data/remote/database.types.ts` | 13.3 exclusive | Regenerated only by the current owner via `pnpm supabase:types` against the disposable stack | none by hand |
| New 13.4 modules (§13.3) | — | 13.4 from Phase 1 | — |

| Risk | Mitigation |
|---|---|
| Simultaneous edits to a shared file | Single-owner windows; SHA-256 check before each edit session |
| 13.3 corrections change reader keys or codes after handover | Serialised change through the current owner; manifest re-pinned; strict zod schemas fail closed; contract tests re-run |
| F-10 lands with a different shape | G2 requires the accepted F-10 contract; OBS-T1…T6 and OBS-API-T2 written against it |
| Generated types drift | Regenerate only by the file owner against the disposable stack |
| Projection refactor alters accepted behaviour | CLS-T5 (existing tests unchanged) and CLS-T6 (frozen pre-refactor oracle) |

**Estimated complexity:** medium-high. About 20–27 engineer-days for Phases 0–9 (about 4–5 k lines including tests).
Highest risk: journal and resend UX, the projection refactor with the oracle differential, and the per-subject
observation migration.

---

## 18. Dependencies and risks

| # | Item | Impact | Mitigation |
|---|---|---|---|
| D-1 | Local Sprint 13.3 acceptance outstanding (G2) | All phases | Gates G1–G4 (§17.1); strict schemas |
| D-2 | F-10 correction — CONFIRMED EXISTING DEFECT, OWNER: SPRINT 13.3 | Part of G2; Phase 3 (faults, clearing) | Contract §9.4; OBS-T1…T6, OBS-API-T1/T2 |
| D-3 | F-2 correction — CONFIRMED BACKEND DEFECT, SPRINT 13.3 ACCEPTANCE DEPENDENCY | Evidence slice | F2-T1…T5 |
| D-4 | Shared files under concurrent Sprint 13.3 correction (the working tree stays uncommitted by policy) | Edit collisions in the files of §17.2 | G3 frozen-contract manifest, G4 single-owner windows and SHA-256 checks (§17.2); no commit or branch is ever required |
| R-1 | "Acknowledged" read as "resolved" | Hidden exposure | Mandatory suffix; COPY-T1; item stays listed |
| R-2 | Owner cannot act when the shop is closed (F-9) | Frustration | Explicit copy (DQ-2) |
| R-3 | Worker re-enters a LOCAL_RECOVERY entry | Duplicate fact | "Do not enter it again"; claim path; tablet reference |
| R-4 | An open uncertain attempt blocks new decisions on a subject while the network is down | Owner cannot decide anew | Correct by design: the same request must be confirmed first; copy explains |
| R-5 | Sticky faults have no clearing path (including legacy pre-F-10 faults, which may be false) | Effect stays counted on that tablet | Conservative by design; future recovery procedure; the F-10 correction prevents new false faults |
| R-9 | Terminal SQLSTATE allow-list too narrow or too broad | Too narrow: attempts stay open longer and need explicit resends; too broad: a resendable request is closed | Narrow by default (§8.5.3); additions need a design review entry; P-T5 pins it |
| R-10 | Frozen projection oracle diverges from the accepted source | CLS-T6 compares against the wrong baseline | Oracle captured at handover before Phase 3; `projectionOracle.sha256` and `capturedFrom` recorded in `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json` and verified by CLS-T9 |
| R-11 | Clock rollback frees a lease early | Two tabs may send the same request | Harmless: kernel replay returns one result (J-T28) |
| R-12 | The canonical fingerprint includes a field that legitimately differs between fresh and replayed results | False journal integrity alarms on normal concurrency | Fingerprint limited to stored-row fields (§11.2.5); `replayed`, status and timing excluded; re-verified against the G3 outcome contract; J-T52/J-T59/J-T68 require zero faults |
| R-13 | A real contradiction is hidden by the fault cap | Lost diagnostic detail | First 32 faults kept unchanged plus a monotonic overflow count; fault idempotence prevents re-delivery noise (J-T67) |
| R-6 | Fail-visible fallback hides new fields | Owner sees a generic item | Item kept with severity and totals; DRIFT tests catch drift early |
| R-7 | Product names unavailable | Unreadable rows | Catalogue read; fallback "Product (name unavailable)" |
| R-8 | Activation gates F-V, P-1, F-NET | Production only | Out of scope |

---

## 19. Design questions and decisions

| ID | Question | Decision |
|---|---|---|
| **DQ-1** | Recovery code generation | **DECIDED [APPROVED format]**: `HEX6-SEQ6+` from the original envelope (§11.6); human locator only |
| **DQ-2** | Accept that commands require an active latest session | **DECIDED**: accepted for 13.4 with explicit copy; no 13.3 amendment proposed |
| **DQ-3** | Refund/correction actions in 13.4? | **DECIDED**: a dedicated refund/correction slice after MC-6; 13.4 ships contract alignment and read-only status |
| DQ-4 | Workers never see acknowledgements | Confirmed (the reader excludes them) |
| DQ-5 | Worker claim photo in 13.4 | **Superseded by RV-07**: evidence slice |
| DQ-6 | F-V disposition | Not 13.4's; activation gate |
| DQ-7 | Confirmation for "Record canonical check" | No dialog; revisit after usability testing **[PROPOSED — AWAITING APPROVAL]** |
| DQ-8 | Device reports list placement | Optional Attention secondary section **[PROPOSED — AWAITING APPROVAL]** |
| DQ-9 | Owner-on-device claim submission | Deferred |
| DQ-10 | Owner WebKit smoke project | **[PROPOSED — AWAITING APPROVAL]** |
| DQ-11 | Fault clearing procedure | None in 13.4; future design |

No question is a material conflict with frozen policy.

---

## 20. Final readiness assessment

### 20.1 Self-review (Revisions 2–5 checklist)

| Check | Result | Where |
|---|---|---|
| Same-envelope retry is actually buildable | Yes: durable PREPARED/SUBMITTED journal, `beginResolutionSend` as the only send path, stored envelope reused, kernel replay semantics | §11.2–§11.3 |
| Rejected stale commands cannot be replayed as new intent | Yes: conclusive rejection → TERMINAL; resend refused; a new decision needs a new attempt id and seq | §11.3, J-T13/T14 |
| Worker status matches canonical clearing | Yes: one effective-observation selector and one classifier for every consumer C-1…C-10; non-circular tests against hand-written tables and a frozen pre-refactor oracle; same-refresh application | §8.3.1, CLS-T1…T8 |
| Integrity alarms persist | Yes: structured sticky faults; no clearing path; F-10 prerequisite | §9.3–§9.4 |
| Recovery codes grant no authority | Yes | §11.6, REF-T6 |
| Refund values do not crash whole pages | Yes: enum alignment + fail-visible items + isolated Home section + drift tests | §12.1 |
| Evidence uploads not falsely represented | Yes: no evidence UI or RPC in 13.4 | §2.2, §10.3, EV-N1 |
| UI cannot invent financial truth | Yes: no balances, no client proof; "confirmed" only from accepted + movement | §8.3, §9.6 |
| Missing readers accurately disclosed | Yes | §3.6, §13.6 |
| No later-slice scope quietly added | Yes: evidence, refund/correction, history, links and Owner-on-device are all deferred | §2.2 |
| D1–D8, 13.3 invariants, RC-4 preserved | Yes; M4/M6 projection effects kept exactly; `40001` same-envelope retry and `resolution_seq_stale` conclusive rejection unchanged | §8.5, §9.3 |
| Unknown outcomes never claimed as unchanged | Yes: class E keeps SUBMITTED and the frozen request; copy test | §8.5, P-T5, J-T21 |
| Database provenance never assumed | Yes: trusted error contract and justified allow-list | §8.5.2–§8.5.3 |
| Device sequences cannot collide | Yes: single-transaction protocol for all four allocators, J-T29/J-T30, startup union check | §11.2.1 |
| Operation and claim observations never collapsed | Yes: `SubjectKey` storage and map; per-subject sequences; union by independent canonical verification | §9.4 |
| No commit or branch dependency | Yes: gates G1–G4 and single-owner windows | §17 |
| No dead refund links or selectable placeholders | Yes | §7.1, §12.1 |
| An ambiguous earlier send is never presented as "not saved" because a later send was rejected | Yes: per-send ledger; class C closes only with `possiblyCommittedSends = 0`; enforced in `recordResolutionSendResult` | §8.5.1, §11.2.3; J-T36…J-T42 |
| A stale sender never overwrites newer journal state | Yes: token fencing in one `rw` transaction; stale tokens update only their own entry | §11.2.3 step 7; J-T44, J-T49, J-T50, E2E-T4 |
| No callback removes another sender's lease | Yes: `releaseResolutionSendLease` requires the owner token; takeover only after expiry and only by a new send | §11.2.2; J-T48, J-T49 |
| A confirmed canonical outcome is never discarded for an older token | Yes: A and B close from any token while SUBMITTED; contradictions after terminal raise an integrity alarm | §11.2.3 steps 3–5; J-T45…J-T47 |
| Oracle is authority only for preserved behaviour and is independent of the classifier | Yes | §16.2.1; CLS-T6, CLS-D1…D5, CLS-T9 |
| Allow-list matches real raise sites | Yes: `42501`/`22023`/`23514` per listed site; `22P02` removed | §8.5.3; P-T5 |
| A stale signal never becomes current presentation | Yes: every new send resets `lastSignal`/`lastSignalToken`; signals are written only for the current send token; `result_not_recorded` only for the current send and never over a newer signal; presentation ignores any signal not bound to the current send | §8.5.4, §11.2, §11.2.3 step 7; J-T56…J-T58, J-T73 |
| Send evidence and terminal evidence are immutable | Yes: write-once entries (only `UNRECORDED` → its own late authoritative result); write-once terminal fields including `resultCode`, `resultPayloadHash` and `resultProvenance` | §11.2 record, §11.2.3 steps 2, 4–6; J-T16, J-T65, J-T66 |
| Identical replay does not raise a false integrity alarm | Yes: canonical fingerprint over stored-row fields only; equivalent outcomes M-6/M-14/M-20; same-token identical evidence is a no-op | §11.2.5; J-T52, J-T59, J-T62, J-T66, J-T68 |
| Contradictory authoritative outcomes are preserved and flagged | Yes: first terminal evidence retained; append-only, first-fault-preserving, idempotent `journalIntegrityFaults`; visible alarm; no clearing path | §11.2.5, §11.2.6; J-T60…J-T65, J-T67, O-T37, W-T19 |
| Earlier potentially committed sends cannot be forgotten | Yes: `possiblyCommittedSends` lowers only on a valid `UNRECORDED` reclassification, guarded by `uncertainty_counter_regression`; `UNRECORDED` never becomes `NOT_SENT` | §11.2, §11.2.3 step 2; J-T70, J-T71 |
| No UI copy overstates certainty | Yes: "not saved" only under §8.5.4 conditions 1–4 or a fault-free `DB_REJECTED`; certainty sentences withheld while a fault exists; `NOT_SENT` only on proven synchronous pre-submission failure | §8.5.1, §8.5.4, §11.5; J-T42, J-T71, J-T73 |
| All transitions and fault writes are atomic | Yes: one Dexie `rw` transaction per call | §11.2.3; J-T72 |
| Oracle hash is pinned at a known location before Phase 3 | Yes: `projectionOracle.sha256` in `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json`; CLS-T9 verifies it | §16.2.1, §17.1; CLS-T9 |
| J-T50 permutation claim is accurate | Yes: five defined events, 12 constrained interleavings × 36 result pairs = 432 cases | §16.4 J-T50 |
| No accepted financial, stock or security contract weakened | Yes: journal faults are presentation-only and never change canonical facts, projections, device totals or claim registration; the C-terminal condition is unchanged in substance (no later send begun, all other sends rollback-certain); class C/D/E allow-list and RC-4 untouched | §9.3, §11.2.3 step 6, §11.2.6 |

### 20.2 Readiness

| Area | Assessment |
|---|---|
| Design-freeze blockers RV-01, RV-02, RV-03, RV-04, RV-06, RV-07, DQ-1 | Resolved in Revision 2 (Appendix B) |
| Revision 2 review corrections R2-01 … R2-04 | Resolved in Revision 3 (Appendix C) |
| Revision 3 review findings R3-01 … R3-03 | Resolved in Revision 4 (Appendix C) |
| Revision 4 review blockers R4-01, R4-02 and drafting corrections R4-N1 … R4-N3 | Resolved in Revision 5 (Appendix D) |
| Remaining Sprint 13.3 dependencies | F-10 (G2; mandatory 13.4 scope, Phase 3), F-2 (G2; evidence slice only), local Sprint 13.3 acceptance (G2) and the G3 frozen-contract manifest including `projectionOracle.sha256` — unchanged by Revision 5 |
| Ready for final targeted confirmation | **Yes** |
| Ready for targeted independent review | **Yes** |
| Ready for implementation | **No** — not authorised; every phase requires G1 authorisation, G2 local Sprint 13.3 acceptance (including F-10), G3 frozen contracts and G4 file ownership for the files it edits; no phase requires or performs a commit |

**Repository safety:** this document is the only file changed. No application source, migration, RPC, test or
configuration was modified; nothing was staged, committed, pushed or deployed; no database was connected to or
modified; no test was run; hosted RCSS and AVYL were not touched; Sprint 13.3 work was not altered.

---

## Appendix A. Design decision register

| ID | Decision | Label | Section |
|---|---|---|---|
| DD-1 | No new Owner route; `?item=` selection with bounded paged search | PROPOSED | §5.2, §7.1 |
| DD-2 | One new Worker route `/worker/saved/:operationId` | PROPOSED | §5.3 |
| DD-3 | Closure is shown only from `closesSubject`, never from list absence | PROPOSED | §7.1 |
| DD-4 | Dedicated `resolutionCommandAttempts` journal (Dexie v16) with a shared sequence allocator | PROPOSED | §11.2 |
| DD-5 | `beginResolutionSend` is the only send path; resend reuses the stored envelope; no abandon API for SUBMITTED | PROPOSED | §11.2–§11.3 |
| DD-6 | Conclusive rejections are terminal and never resendable | PROPOSED | §11.3 |
| DD-7 | "Check status" copy replaced by same-request confirmation | PROPOSED | §8.5 |
| DD-8 | Shared `classifyDeviceSettlement` drives projection and Worker status | PROPOSED | §8.3.1 |
| DD-9 | "Confirmed by shop records" only for accepted + movement-settled | PROPOSED | §8.3.3 |
| DD-10 | Structured sticky faults; conflict keeps stored clearing (M4), regression restores effects (M6); no clearing authority | PROPOSED | §9.3 |
| DD-11 | Per-subject observations after F-10 | 13.3 DEPENDENCY | §9.4 |
| DD-12 | Tablet reference `HEX6-SEQ6+`, locator only | APPROVED | §11.6 |
| DD-13 | Fail-visible item parsing; strict page envelopes; isolated Home refund section | PROPOSED | §12.1 |
| DD-14 | Server-derived drift tests (live lifecycle + catalog literal scan) | PROPOSED | §12.1 |
| DD-15 | Evidence, refund/correction actions, history and links deferred | APPROVED (RV-07, MC dispositions, DQ-3) | §2.2, §13.6 |
| DD-16 | Commands require an active latest session (accepted constraint) | DECIDED (DQ-2) | §7.5 |
| DD-17 | No commit or branch is ever required; shared files are edited only inside single-owner windows after local 13.3 acceptance and a frozen-contract handover (G1–G4) | PROPOSED | §17.1–§17.2 |
| DD-18 | Outcome classes A–E; trusted database error contract; justified terminal SQLSTATE allow-list; unknown outcomes keep SUBMITTED (refined by DD-24, DD-25) | PROPOSED | §8.5 |
| DD-19 | `selectEffectiveObservation` is the single source of verification truth; regression faults suppress all subjects of a row | PROPOSED | §8.3.1, §9.3 |
| DD-20 | One merge per refresh whose result is applied in the same refresh | PROPOSED | §8.3.1 step 3 |
| DD-21 | Atomic device sequence protocol for all four allocators plus a startup union integrity check | PROPOSED | §11.2.1 |
| DD-22 | Refund destination links suppressed; unparseable placeholders non-selectable with index keys | PROPOSED | §7.1, §12.1 |
| DD-23 | F-10 union justified by independent canonical per-subject verification, not mutual exclusivity | 13.3 DEPENDENCY | §9.4 |
| DD-24 | Attempt-level certainty: per-send uncertainty ledger; only acceptance, conclusive rejection or proven-not-saved are terminal | PROPOSED | §8.5.1, §11.2.3 |
| DD-25 | Class C allow-list keyed by SQLSTATE **and** raise site; `22P02` removed | PROPOSED | §8.5.3 |
| DD-26 | Monotonic send tokens; owner-only lease release; token-fenced result recording; UI from the persisted row only | PROPOSED | §11.2.2–§11.2.4 |
| DD-27 | Oracle partitions: preserved (oracle), corrected and legacy (independently authored) | PROPOSED | §16.2.1 |
| DD-28 | Status bound to the current send token; every new send resets the signal; `result_not_recorded` only for the current send; presentation ignores unbound signals | PROPOSED | §8.5.1, §8.5.4, §11.2, §11.2.3 |
| DD-29 | Write-once send evidence; the only reclassification is `UNRECORDED` → its own late authoritative result; counter lowering guarded | PROPOSED | §11.2.3 step 2 |
| DD-30 | Terminal outcome matrix with canonical fingerprints over stored-row fields; write-once terminal evidence (`resultCode`, `resultPayloadHash`, `resultProvenance`, …) | PROPOSED | §11.2.3 steps 4–6, §11.2.5 |
| DD-31 | Append-only, first-fault-preserving, idempotent `journalIntegrityFaults` with presentation-only effect | PROPOSED | §11.2.6, §8.5.4 |
| DD-32 | G3 manifest at `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json` with explicit `projectionOracle.sha256`, captured before Phase 3 | PROPOSED | §17.1, §16.2.1 |
| DD-33 | `NOT_SENT` only on a proven synchronous failure before transport submission | PROPOSED | §11.2, §11.5 |

## Appendix B. Revision 2 change map

| Finding | Disposition | Sections changed |
|---|---|---|
| **RV-01** Safe retry | Durable journal with immutable identity, PREPARED/SUBMITTED, resend of SUBMITTED, crash/reload, timeout, exact 40001 handling, conclusive rejection, seq changes, replay, explicit confirmation, duplicate prevention; "Check status" withdrawn; J-T1…J-T20 | §1, §7.2, §7.4, §7.5, §8.2, §8.5, §9.2, §11.2–§11.4, §16.4, §17, App. A |
| **RV-02** Persistent alarm | Structured sticky faults for conflict and regression; merge rejection; visibility; reload; cross-device; rebase; no clearing authority; F-10 prerequisite; FLT-T1…T9 | §3.6 (F-10, F-11), §8.3.3, §9.3, §9.4, §16.5 |
| **RV-03** Worker status truth | Shared classifier; removed "claim matched" and "verified by records"; "Confirmed by shop records" only where supported; CLS-T1…T5 | §6.1, §6.2, §8.3, §10.1, §16.2 |
| **RV-04** F-2 | Marked CONFIRMED BACKEND DEFECT — SPRINT 13.3 ACCEPTANCE DEPENDENCY; predicates documented; narrow correction; F2-T1…T5 | §1, §3.5, §3.6, §10.5, §16.9 |
| **RV-05** Refund drift | Phase 0 expanded (Home, actionRoute, kinds, saleId, codes, Activity); fail-visible parsing; DRIFT-T1…T3; UI tests | §7.6, §7.9, §12.1, §16.6, §16.10, §17 |
| **RV-06** Deep links | Bounded paged search; neutral "Not found in the loaded items."; no closure inference; DL-T1…T7 | §7.1, §16.7 |
| **RV-07** Evidence scope | Worker photo and all evidence UI moved to the evidence slice with entry criteria | §2.1, §2.2, §4.2, §5.4, §6, §10.3–§10.4, §17 |
| **RV-08** Claim adapter | AbortSignal/timeout, malformed envelope state, no false submission, registration guard, `claimConflictId` validation | §3.6 (F-12, F-13), §8.3.3, §11.5 |
| **RV-09** Added tests and labels | Generic type labels; CLM-API-T2/T3 sequence conflicts; RES-T6 replacement; EV-API-T1 cross-tenant evidence; DL-T1 page two; merge risks | §8.9, §16.3, §16.7, §16.9, §17.2 |
| **DQ-1** | Approved format adopted with full specification | §11.6, §16.8, §19 |
| **MC-1…MC-6** | Dispositions adopted; reduced 13.4 | §13.6 |

## Appendix C. Revision 3 and Revision 4 change map

| Correction | Disposition | Sections changed |
|---|---|---|
| **R2-01** Sprint dependencies | Every commit requirement and the instruction to branch from a 13.3 commit removed; gates G1 authorisation, G2 local Sprint 13.3 acceptance, G3 frozen reader/command/rejection/observation contracts with a SHA-256 manifest, G4 single-owner file windows; ownership and editing windows for `owner-dashboard.ts`, `OwnerPages.tsx`, `operation-resolution.ts`, `resolution-observation.ts`, `projection-coordinator.ts` and the shared sync/projection modules; explicit statement that Sprint 13 stays uncommitted until expressly authorised and 13.4 never requires or performs a commit | Header, §1, §17.1, §17.2, §18 D-1…D-4, §20.2, App. A DD-17 |
| **R2-02** Uncertain outcomes | Classes A–E; trusted database error contract (provenance, five-character SQLSTATE, non-gateway status, non-`PGRST`); justified terminal allow-list (`42501`, `22023`, `22P02`, `23514`; refined per raise site and `22P02` removed in Revision 4); rollback certainty distinguished from committed application rejection; every unknown outcome keeps SUBMITTED and the frozen request and is never described as unchanged; `40001` same-envelope retry and `resolution_seq_stale` conclusive rejection preserved; F-15 recorded; P-T5 and J-T21 | §1, §3.6, §8.5, §11.2 record, §11.3, §11.5, §13.5, §15.3, §16.1, §16.4 |
| **R2-03** Complete classifier | Consumer inventory C-1…C-10; `selectEffectiveObservation` (canonical subject identity, per-subject sequences, regression faults without bypass); `classifyDeviceSettlement` with separate cash and inventory unresolved-physical flags (F-16 preserved), current-session versus historical cash, reference candidates and underivable inputs; consumer contract; single same-refresh merge (F-14); CLS-T1–T3 made non-circular; CLS-T6 frozen-oracle differential; CLS-T7 same-refresh; CLS-T8 agreement | §3.6, §8.3.1, §9.3, §13.3, §16.2 |
| **R2-04** Journal test completeness | Actor isolation, Dexie v15→v16 upgrade, lease boundary and clock rollback, atomic sequence protocol across the outbox and both journals with a concurrency proof obligation and a startup union check; J-T22…J-T35 | §11.2, §11.2.1, §11.2.2, §16.4, §16.13 |
| **F-10** | Recorded as CONFIRMED EXISTING DEFECT — OWNER: SPRINT 13.3; reader and client contracts; `SubjectKey` map; union justified by independent canonical verification (the Revision 2 mutual-exclusivity claim is withdrawn); OBS-T1…T6; OBS-API-T1/T2 | §1, §3.5, §3.6, §9.4, §16.5, §16.9, §18 |
| **Review notes** | `/owner/refund` links suppressed (F-17); non-selectable index-key placeholders; server totals preserved; no closure inferred from pagination; DQ-1, the deferred Worker photo upload, the MC-1…MC-6 dispositions, the F-2 dependency and the deferral of refund/correction actions unchanged | §3.6, §7.1, §12.1 |
| **R3-01** Attempt-level certainty | Per-send evidence (A–E) separated from attempt outcome; `ResolutionSendEntry` ledger with `sendCount`, frozen `envelopeDigest`, sends begun, classified, possibly committed and unrecorded, `possiblyCommittedSends`, lease owner and terminal token; class C terminal only with no possibly committed earlier send; later C/D never clears earlier uncertainty; allow-list corrected against the actual raise sites (`42501` `not_authorized`/`actor_mismatch`, `22023` envelope/type/version, listed `23514` assertions; `22P02` removed; `23505` class E); class B redefined (B1 stored rejection, B2 id conflict with no operation row for the request); 401 vs 403; J-T36…J-T43 | §8.5.1–§8.5.4, §11.2 record and API, §11.3, §16.1 P-T5, §16.4, CLM-API-T3 |
| **R3-02** Send ownership | `beginResolutionSend` returns `sendToken` bound to the incremented `sendCount`; `leaseOwnerToken` persisted; `recordResolutionSendResult` (internal terminal and signal steps) and `releaseResolutionSendLease` with exact rules in single `rw` transactions; A/B from any token; C owner-only and uncertainty-free; D/E signal owner-only; stale tokens change only their own entry; owner-only release; UI from the persisted row; multi-tab scenarios; J-T44…J-T55; real two-tab browser test E2E-T4 | §11.2, §11.2.2–§11.2.4, §11.3, §16.4, §17.1 |
| **R3-03** Oracle differences | §16.2.1 with three case sets and six independently authored differences (CLS-D1…D5, CLS-T7); oracle SHA-256 recorded in the handover manifest; CLS-T9 fails on any oracle import of the classifier or projection modules | §16.2, §16.2.1, §16.13, §17.1 |
| **Test notes** | J-T29 requires distinct sequences and a consistent counter (no gap-free requirement); BLD-T1 production build excludes the test-only device-sequence writer; J-T30 duplicate detection fails closed with `LocalStateIncompatibleError` and no sensitive details | §16.4 |

## Appendix D. Revision 5 change map

Predecessor: Revision 4, SHA-256 `fc579e398e86c0bc1e7fffe9c5fafac60854ba73378ecc13cb5c17abeba6b4b4`.

| Correction | Disposition | Sections changed |
|---|---|---|
| **R4-01** Stale send status (blocker) | `beginResolutionSend` atomically marks a previous unclassified send `UNRECORDED`, increments `sendCount`, appends the new entry, sets `lastSignal = null` and `lastSignalToken = null`, and persists the new lease; earlier evidence preserved. Signals are written only for the current send token. `reconcileUnrecordedSends` writes `result_not_recorded` only for the current send, bound to its token, never over a newer signal. Pure `deriveAttemptPresentation`; "This send was not saved" only under four conditions; a new send never inherits earlier copy. J-T56…J-T58, J-T73 | §1, §8.5.1, §8.5.4, §11.2 record and API, §11.2.2, §11.2.3 steps 6–7, §11.2.4, §11.3 |
| **R4-02** Journal evidence immutability and terminal outcomes (blocker) | Write-once send entries (only `UNRECORDED` → its own late A/B1/B2/C/D); identical re-record idempotent; contradictory re-record leaves the entry unchanged and appends `send_evidence_rewrite_conflict`; `possiblyCommittedSends` lowered only by a valid reclassification (`uncertainty_counter_regression` guard); one `rw` transaction for every transition and fault. Terminal outcome matrix M-1…M-28 over A, B1, B2 and C, with canonical fingerprints bound to the frozen envelope and categories equivalent / stale transport / unknown / actual inconsistency. Write-once terminal evidence (`terminalSendClass`, `resultCode`, `resultMessage`, `resultState`, `resultPayloadHash`, `resultMetadataHash`, `resultCanonicalFingerprint`, `resultProvenance`). `journalIntegrityFault` replaced by append-only, first-fault-preserving, idempotent `journalIntegrityFaults` (cap 32 plus overflow count). Owner and Worker fault display without changing canonical facts. J-T16, J-T47, J-T52 updated; J-T59…J-T72, W-T19, O-T37 added | §6.2, §8.2, §8.3.3, §8.5.1, §8.5.4, §9.3, §11.2 record and API, §11.2.3, §11.2.4, §11.2.5 (new), §11.2.6 (new), §11.3, §16.3, §16.4, §16.6, §16.13, §17.1, §18 R-12/R-13 |
| **R4-N1** G3 / oracle | Manifest at `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json` with a JSON schema; explicit `projectionOracle.sha256` and `capturedFrom`; captured before any Phase 3 edit; Phase 3 blocked until present; CLS-T9 verifies path, format, file hash and source pinning | §16.2 CLS-T6, §16.2.1, CLS-T9, §17.1 G3 and Phase 3, §18 R-10 |
| **R4-N2** J-T50 | Five defined events (`b1`, `b2`, `r1`, `r2`, `k`) with stated constraints: 12 interleavings × 36 result pairs = 432 cases against a hand-written fixture; the "24 orderings" claim withdrawn | §16.4 J-T50 |
| **R4-N3** `NOT_SENT` | Allowed only when the adapter proves a synchronous failure before `client.rpc` / `fetch` / any submission, and only on an unclassified entry. A fetch `TypeError`, `request_failed` or any rejected promise is class E `network_unknown`. No `await` between `beginResolutionSend` and submission. J-T71 | §11.2 API, §11.3, §11.5 |
| **Preserved** | R3-03 oracle design; all previous accepted findings; F-10 and F-2 Sprint 13.3 dependencies; deferred evidence UI; MC-1…MC-6; DQ-1…DQ-3; gates G1…G4; class A–E taxonomy, allow-list and RC-4 handling; no-commit policy | unchanged |
