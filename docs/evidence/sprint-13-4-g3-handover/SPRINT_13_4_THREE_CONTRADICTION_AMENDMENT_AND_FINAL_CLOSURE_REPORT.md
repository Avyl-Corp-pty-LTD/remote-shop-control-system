# SPRINT 13.4 — THREE-CONTRADICTION AMENDMENT AND FINAL CLOSURE REPORT

**Date:** 2026-10-23  
**Disposition:** ready for final independent Sprint 13.4 acceptance.  
**Scope:** RES-T2, RES-T5 and RC-T1 acceptance only. No Sprint 13.3 contract, frozen 13.4 design, financial writer,
or authorization rule was changed.

## 1. Baseline

- `HEAD`: `0cc474b feat: complete owner dashboard and controls`.
- Initial worktree: 231 changed or untracked paths; `git diff --cached --name-only` was empty. The pre-existing
  uncommitted Sprint 13 work was preserved.
- The frozen technical design hash remains
  `c5f719aa06c34db634fcdbc99c9e23ec1012e79e3a4212dddecc61a7998098bb`; the frozen-contract manifest hash remains
  `38e414903c1cec1293e904fe9185ee2f818586fd07a31f3d20365f59075b733c`.
- No separate file titled “Sprint 13.4 — Final Implementation and Incident Containment Report” was present at
  inspection. Evidence reviewed included the handover, G3 manifest, full implementation edit log, incident proposal,
  frozen design, SQL 452, migrations 13.3c/13.3j, recorded RC-4 evidence, and the targeted client-stack tests.

## 2. Amendment location

The separate, narrowly scoped acceptance amendment is
[`SPRINT_13_4_THREE_CONTRADICTION_ACCEPTANCE_AMENDMENT.md`](../../decisions/SPRINT_13_4_THREE_CONTRADICTION_ACCEPTANCE_AMENDMENT.md).
It records each original requirement, canonical behavior, contradiction, corrected criterion, preserved invariants,
and test disposition. The frozen design file was not edited.

## 3. RES-T2 corrected criterion

In D8, the approved count verifies the goods effect as `represented_by_count_adjustment`; the late sale remains
`needs_attention` and posts no sale stock or cash movement. Its unknown money/effect disposition remains unresolved
without separate canonical proof, so the whole item stays open. This is a pass under the amended criterion.

## 4. RES-T5 corrected criterion

The supported Worker `LOCAL_RECOVERY` claim path remains tested. A Worker non-till expense is `not_authorized`; an
accepted Worker sale with canonical cash and goods residue remains unresolved under L-04 and does not close.
SQL 452's clean-match-shaped fixture is synthetic and uses the Owner actor, so it is not reachable under current
Worker authority. A clean verified-match branch is therefore **inapplicable to the currently authorized Worker
workflow**, rather than passed or fabricated. Its future entry conditions are recorded in the amendment. No
permission or backend capability changed.

## 5. RC-T1 corrected criterion

A trusted, received allow-listed `40001` remains a confirmed rollback and retryable conflict. A client timeout,
abort, unreadable response or transport failure remains commit-outcome unknown: the attempt stays `SUBMITTED`, its
same frozen envelope and idempotency identity are retained, and no automatic resend or definitive success/failure
is reported. Explicit same-envelope resend recognizes canonical replay if the first request committed. Exactly one
business resolution effect is preserved.

## 6. Preserved invariants

- **Financial and stock:** no writer or migration changed; D8 preserves the approved count adjustment, no duplicate
  late-sale stock/cash posting, conservation, and visible unresolved money/unknown exposure.
- **Authority:** Workers submit only their own supported `LOCAL_RECOVERY` claim; non-till expense rejection remains;
  Owner claims remain deferred under DQ-9; no fabricated match or new permission.
- **Transport:** exact RC-4 SQL/code remains; same envelope and operation identity on resend; canonical replay and
  write-once evidence remain; a returned rollback remains distinct from a transport timeout.
- **Incident:** INC-13.4-1 remains contained with records preserved. No working database access or cleanup was
  performed. Membership, user, shop and audit records were not revoked, disabled or deleted.

## 7. Test changes and rationale

Only `apps/web/src/features/resolution/resolution-client-stack.integration.test.ts` was changed among tests:

- RES-T2 names and asserts the corrected distinction: count-backed goods verified, unknown effect unresolved, whole
  subject open, and zero late-sale stock/cash postings.
- RES-T5 names the clean branch as inapplicable under current authority and clarifies that the exercised Worker sale
  is the L-04 residue branch.
- RC-T1 asserts trusted rollback presentation separately from ambiguous timeout presentation; an unknown send stays
  submitted with one possibly committed send; no automatic send occurs; explicit resend preserves the envelope
  digest and yields one canonical record. Existing journal and replay assertions remain intact.

The amendment and this report are separate documentation artifacts. The handover now points to this closure and
marks its prior blocker list as historical. The existing full implementation edit log was refreshed to include the
amendment, handover update, report and final targeted closure hashes.

## 8. Targeted verification results

All requested focused checks passed:

- Focused Vitest: 6 files, 203 tests passed. Included outcome classification (57), journal transitions/replay (73),
  settlement/projection classification, and the disposable-target guard (8).
- Disposable `resolution-client-stack`: 1 file, 8 tests passed. Covered RC-T1, RES-T2, RES-T5, idempotent resend,
  claim authority and observation behavior.
- RC-T1 live evidence on the approved disposable stack: first send presented as `E` / `request_timeout`; before
  resend, the server had committed one resolution record; explicit resend returned `ACCEPTED` with
  `resultReplayed: true`; final record count was 1.
- `pnpm typecheck`: passed across all four workspace packages.
- Targeted ESLint on the changed integration test: passed.
- `git diff --check`: passed.
- An optional Prettier check reported missing blank lines before three pre-existing lists elsewhere in the handover;
  it did not identify formatting changes in the newly added closure note. No unrelated reformatting was applied.
- Frozen design and G3 manifest SHA-256 values: unchanged.
- The initial disposable-suite attempt was stopped before tests because Supabase CLI telemetry could not write
  outside the sandbox. The approved elevated retry passed the disposable identity guard and used only the approved
  disposable stack (system identifier `7699717563723075621`; API 54441; DB 54442).

No 48-suite aggregate, full 2,567-test Vitest run, working database test, reset, deployment or activation was run.

## 9. Incident status

INC-13.4-1 remains **contained; records preserved; cleanup not authorized or executed**. Its original evidence and
cleanup proposal remain unchanged. The corrected disposable-target isolation guard is in place and its 8 regression
tests passed. Cleanup is a separate database-maintenance decision, not a Sprint 13.4 implementation acceptance
blocker.

## 10. Remaining real acceptance blockers

None of RES-T2, RES-T5 or RC-T1 remains a material implementation acceptance blocker under this amendment. The clean
verified-match case remains inapplicable to current Worker authority and is explicitly not claimed as tested. Final
independent Sprint 13.4 acceptance remains outstanding. INC-13.4-1 cleanup remains separately unauthorized.

## 11. Activation prerequisites

This report does not authorize activation. The frozen design's production gates, including F-V, P-1 and F-NET, remain
separate activation prerequisites, alongside final independent acceptance and normal release authorization.

## 12. Final Git and staging status

No files were staged or committed, and nothing was pushed, deployed or activated. The pre-existing uncommitted tree
remains intact. This closure adds the amendment and report, updates the handover readiness note, and refreshes the
untracked implementation edit log; the test file was already part of the pre-existing untracked Sprint 13 tree.

READY FOR FINAL INDEPENDENT SPRINT 13.4 ACCEPTANCE
