# Sprint 13.1 Evidence Foundation Implementation Plan

## Authority and scope

Implement frozen §27 of `docs/decisions/SPRINT_13_REFUNDS_CORRECTIONS_EVIDENCE_DECISIONS.md` as one additive migration after the current 87-migration chain, local Storage configuration, one finalize-only Edge Function, and focused tests. Do not change financial behavior, evidence semantics, or any existing Sprint 13 migration. Preserve the pre-existing working tree and do not stage, commit, or push.

## Ordered slices

1. **Schema and provenance** — add exact additive provenance keys; immutable kind registry; private evidence metadata, typed one-of subjects, completeness checks, and composite FKs. Verify fresh migration and null/cross-shop rejection.
2. **Lifecycle and authority** — append-only transition/review history; guarded lifecycle projection; authenticated intent, Owner review/revoke, retrieval and eligibility helpers; service-only finalization RPC; exact ACLs and lock order. Verify authority and state invariants.
3. **Storage boundary** — private exact bucket, per-object INSERT/SELECT helpers and policies, no update/delete policies, S3 disabled. Verify HTTP plus final object state and S3 endpoint behavior.
4. **Finalize-only Edge function** — accept `evidence_id` only; read the stored path; validate bytes, calculate hash, and invoke the narrow RPC. Verify request shape, MIME spoofing, structure, size, identity, and idempotency.
5. **Capability manifest and mutations** — assert exact schema, helpers, ACLs, fingerprints, policies, bucket, S3 gate, and service-only boundary; add E-M1–E-M37 behavioral fixtures.
6. **Concurrency and differential consumers** — deterministic barriers for intent/finalize/review/revoke/membership races; compare canonical outputs through supplementary evidence state changes; prove set semantics and exact 8 MiB retry behavior.
7. **Regression and review** — canonical clean reset; run requested database, Storage, Edge, race, capability, affected legacy, static, type, lint, format, generated-type and diff checks; complete adversarial, mutation-style, and independent review; fix and re-review findings.

## Stop conditions

Stop only if frozen design contradicts the canonical schema or a required invariant cannot be implemented without changing product scope, authority, evidence semantics, lifecycle, subject map, Storage boundary, review/revocation rules, or financial invariants. Treat platform/configuration/test friction as a bounded engineering issue and document it.
