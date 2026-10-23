# Sprint 13.4 — Three-Contradiction Acceptance Amendment

**Status:** targeted acceptance amendment for RES-T2, RES-T5 and RC-T1. The frozen design at
`docs/decisions/SPRINT_13_4_WORKER_OWNER_UI_TECHNICAL_DESIGN.md` is unchanged. This amendment does not reopen
Sprint 13.3, alter its contracts, or authorize database maintenance.

## Scope and baseline

This amendment records a narrow reconciliation between the frozen 13.4 acceptance matrix and the implemented,
accepted 13.3 behavior. It changes acceptance interpretation and the targeted 13.4 regression assertions only.
No production writer, RPC, migration, authority rule, or financial contract changes.

At inspection, `HEAD` was `0cc474b` (`feat: complete owner dashboard and controls`). The worktree contained 231
changed or untracked paths and no staged paths; those pre-existing Sprint 13 changes are not part of this amendment.
The frozen 13.4 technical design remains unchanged at SHA-256
`c5f719aa06c34db634fcdbc99c9e23ec1012e79e3a4212dddecc61a7998098bb`.

## RES-T2 — D8 late sale after an approved count

**Original requirement.** Frozen design §16.9 RES-T2 asks the disposable API scenario to close a goods-only sale
through an approved count. D8's operation-resolution semantics can be read as requiring the whole late sale subject
to close after that count.

**Observed canonical behavior.** The targeted D8 fixture opens with five units, approves a count of four and its
one-unit count adjustment, then delivers the earlier sale. The late sale is `needs_attention`; it posts no sale
inventory movement and no cash movement. Owner verification records the goods disposition as
`represented_by_count_adjustment` with the approved `proofCountId`. The sale also carries an `unknown` money/effect
row (`no_canonical_proof_available`), which remains unresolved; `closesSubject` is false.

**Exact contradiction.** A goods count can support the goods disposition while it cannot supply canonical proof
for the sale's money/unknown effect. Requiring whole-subject closure would conflict with the accepted 13.3
classifier and would erase visible unresolved uncertainty.

**Corrected acceptance criterion.** RES-T2 passes when the approved count verifies the goods effect, the money or
unknown effect remains unresolved unless a separate valid canonical process settles it, and the whole sale item
remains open while any disposition is unresolved. The test also proves that this late `needs_attention` sale
created neither a duplicate stock posting nor a cash posting.

**Frozen invariants.** D8 count ordering, stock/cash conservation, no fabricated sale fact, no duplicate posting,
visibility of unresolved effects, classifier semantics, and the prohibition on closing a subject with unresolved
dispositions remain unchanged. No financial writer changes.

## RES-T5 — claim match and L-04

**Original requirement.** Frozen design §16.9 RES-T5 includes a claim match with L-04. The general
`claim_matches_accepted_operation` description could be read as requiring a Worker-created, residue-free verified
match fixture.

**Observed canonical behavior.** The in-scope 13.4 claimant is a Worker submitting its own `LOCAL_RECOVERY`
envelope; Owner-on-device claim submission is deferred by DQ-9. The targeted disposable case shows that a Worker
non-till expense is rejected as `not_authorized`. A Worker-accepted sale can be claimed, but its canonical cash
and stock records constitute residue under L-04, so its integrity disposition stays unresolved and the claim does
not close. SQL 452's clean-match-shaped helper fixture uses the Owner actor from its synthetic test envelope; that
is not a reachable authorized Worker fixture. No authorized, reachable clean verified-match fixture exists in the
current 13.4 Worker workflow.

**Exact contradiction.** Treating the synthetic Owner-actor helper case as a Worker acceptance requirement would
expand the authorized claimant workflow or fabricate a successful match. Treating L-04 residue as verified would
weaken the accepted integrity rule.

**Corrected acceptance criterion.** The supported Worker pathway passes when an eligible Worker can submit its own
`LOCAL_RECOVERY` claim and an accepted operation with canonical residue remains visibly unresolved under L-04.
The clean verified-match branch is **inapplicable to the currently authorized Worker workflow**, not passed and
not waived as a reachable case. A future clean-match test requires an explicitly authorized and reachable source
operation whose exact envelope matches the canonical accepted operation, whose supported effects have valid
canonical proof and no residue, and whose claim subject is eligible for Owner verification. The backend's
`claim_matches_accepted_operation` provenance capability remains available for such a future authorized workflow.

**Frozen invariants.** Worker claim ownership, `not_authorized` behavior, Owner claim deferral under DQ-9, L-04's
unresolved residue behavior, proof provenance, and all Sprint 13.3 capabilities remain unchanged. No new permission
or fabricated successful match is introduced.

## RC-T1 — PostgREST retry and client certainty

**Original requirement.** Frozen design §§8.5 and 16.9 RC-T1 classify the exact RC-4 `40001` signal as a
retryable conflict after rollback. Read without a transport distinction, this can imply that the client always
observes the conflict and can report that the send rolled back.

**Observed transport behavior.** The recorded PostgREST reproduction and targeted disposable test show that
PostgREST can transparently retry a persistent `40001` beyond the client's seven-second timeout. An aborted HTTP
request may therefore still be in flight and may commit later after the injected conflict is removed. The client
may observe a trusted final `40001`, or it may observe only its timeout/abort. The latter does not prove rollback.
See `docs/evidence/sprint-13-3-corrections-2026-10-21/rc4-final-safety-assessment.md` and the disposable
`resolution-client-stack` RC-T1 transport scenario.

**Exact contradiction.** SQLSTATE retry/rollback semantics at the database boundary do not guarantee that the
browser observes a final SQLSTATE before its transport timeout. Classifying a timeout as a confirmed rollback
could cause a false definitive-failure message while the same request can still commit.

**Corrected acceptance criterion.** A timeout, abort, unreadable response or other transport-unknown result stays
`SUBMITTED`, is presented as ambiguous/commit outcome unknown, and keeps the same frozen envelope, operation ID,
attempt identity and idempotency identity. No automatic resend occurs. On explicit resend, the same identity is
used; canonical replay is recognized if the earlier send committed, and exactly one business resolution effect
exists. The UI claims neither definite failure nor success before an authoritative result. If the client actually
receives a trusted allow-listed RC-4 `40001` response, the confirmed rollback remains a distinct retryable
conflict outcome; it is never conflated with timeout uncertainty. The accepted RC-4 SQL and its code are unchanged.

**Frozen invariants.** Same-envelope resend, server idempotency, canonical replay, write-once journal evidence,
no automatic retry, no invented success/failure, and separate handling for an actually observed confirmed
rollback remain in force. No new error code or SQL behavior is introduced.

## Targeted test disposition

Only `apps/web/src/features/resolution/resolution-client-stack.integration.test.ts` is amended for these three
acceptance clauses:

- RES-T2 asserts verified count-backed goods, unresolved unknown effect, open whole subject, and zero late-sale
  stock/cash postings.
- RES-T5 retains the reachable Worker claim plus L-04 unresolved-residue assertions and explicitly identifies the
  clean-match fixture as inapplicable under current authority.
- RC-T1 distinguishes a returned trusted rollback from an unknown timeout; timeout presentation stays ambiguous,
  the journal remains submitted, no automatic send is added, the envelope digest is unchanged on explicit resend,
  and one canonical record remains whether the earlier request committed before resend or replayed later.
- Existing unit coverage for outcome classification, settlement classification, idempotent journal replay, and
  the disposable-target guard remains required; see final closure report for exact commands and results.

No assertion is weakened to turn an unresolved outcome into a pass. The frozen design, 13.3 migrations, SQL tests,
manifest, incident records and database rows are not amended by this document.

## Incident separation and readiness

INC-13.4-1 remains **contained; records preserved; cleanup not authorized or executed**. Its existing evidence and
cleanup proposal remain authoritative. The corrected E2E target guard remains a separate regression requirement.
Incident cleanup is a database-maintenance decision, separate from Sprint 13.4 implementation acceptance.

After the targeted regressions pass, these three contradictions cease to be material acceptance blockers.
Independent Sprint 13.4 acceptance is still required. Production activation gates recorded in the frozen design,
including F-V, P-1 and F-NET, remain separate prerequisites and are not satisfied by this amendment.
