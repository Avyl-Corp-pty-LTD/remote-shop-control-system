# LUNA Sprint 4 Test Infrastructure Acceptance

**Project:** LUNA — Remote Shop Control System
**Independent verdict:** A — FINAL CONDITIONAL DEVELOPMENT ACCEPTANCE APPROVED
**Hardening commit:** `9168b0d947dd3692383198aba1d5fbed069f7460`
**Accepted parent:** `aba66b402debbe512ce0b707782fa61bb5794389`
**Feature branch:** `feature/luna-sprint4-db-identity-hardening`
**Date:** 2026-11-04
**Security status:** SEC-14 remains OPEN.

> This record accepts the Sprint 4 database test infrastructure for continued development only. It is not production certification, a main merge, a release, deployment, or authorization to implement Sprint 4 financial features.

## Accepted hardening scope

The approved hardening change contains exactly seven paths:

- `package.json`
- `scripts/integration-suites-guard.mjs`
- `scripts/integration-suites-guard.test.mjs`
- `scripts/off-session-expense-concurrency.test.mjs`
- `scripts/off-session-expense-runner-contract.test.mjs`
- `scripts/sprint4-test-target-identity.mjs`
- `scripts/sprint4-test-target-identity.test.mjs`

The runner requires the pinned disposable PostgreSQL target, Docker container and image identity, dedicated storage and isolated network, effective HBA/peer mapping, database identity and OID, ledger count and head, marker, least-privileged executor, and approved database-scoped category. It does not support URL-mode fallback. Database identity checks run in the same transaction and connection as the SQL, with count/head checks at transaction boundaries and bounded statement and lock timeouts.

The operation response parser accepts exactly one marker-prefixed response with the expected operation ID, exact keys, and field types. Ambiguous, malformed, incomplete, or nonzero psql outcomes remain `OUTCOME_UNCERTAIN`; any retry uses the same operation ID under the canonical idempotency contract. The runner exits zero only for an overall `PASS`; rejected, reconciled, uncertain, missing, or unexpected results exit nonzero. SQL guard validation occurs before process creation.

## Verification and live acceptance smoke

Focused identity, parser, runner-entry, and suite-registration tests passed **36/36**. Workspace typecheck, ESLint, changed-file Prettier, and `git diff --check` passed. No financial feature or migration source was changed.

The real read-only preflight passed for the isolated PostgreSQL 17.11 target:

- Container: `298647f492fd4e63a918e741a83434894b12ed42fe3072bcbfa00ff7e4cc387b`
- System identifier: `7704190557767204898`
- Database/OID: `luna_s4_independent_ledger185_20261104` / `16675`
- Ledger: 185 rows, head `20261106220000`
- Executor: `luna_s4_test_executor`

One bounded Sprint 3C off-session expense concurrency smoke passed against that disposable target. Operation `26bb7688-e8a1-467c-808a-c49157334cf9` produced one original acceptance and one idempotent replay with the same recorded timestamp and business date. Post-run evidence showed one operation and one expense, zero related cash or inventory movements, unchanged ledger and role graph, and no changed conflicts or dependencies. The protected ledger-185 source and shared-cluster clone were not accessed by the runner.

The smoke is scoped evidence for this operation path only. It does not certify HTTP/Auth integration or the full regression suite.

## Function closure and evidence

The accepted reviewed function closure contains **67 functions**, including **38 SECURITY DEFINER functions** and **20 trigger functions**. The former 96-function result was an over-approximation caused by trigger seeding on unrelated tables and unstripped-text name matching. View definitions and FK-cascade/internal triggers were not traversed; source scans are defense in depth rather than a complete security boundary.

Restricted logs, manifests, fixture SQL, live runner output, identity snapshots, isolation checks, resource measurements, and function-closure reconciliation are stored outside Git under:

`/Users/siyazingcaqithi/Library/Application Support/AvylDigitalLabs/maintenance/sprint4-pg1711-20261104/independent-cluster-20261104T055123Z/`

Credentials, database dumps, and raw restricted database data are not included in this repository record.

## Security limitations

- Docker daemon and host operators remain trusted; a privileged operator can alter local infrastructure outside runner controls.
- Test isolation relies on the verified internal network, sole endpoint, no published port, and pinned container/volume identity.
- Existing `PUBLIC` pg_net grants were not changed; the approved runner template does not invoke pg_net.
- `ACCESS SHARE` does not block ordinary row changes; the runner repeats ledger checks around its transaction.
- Legacy Sprint 3B and 3D runners retain incomplete identity fingerprints and remain restricted gates; they are not equivalent to this Sprint 4 contract.
- SECURITY DEFINER operation-path functions remain part of the reviewed financial path. The runner executor is restricted and the role graph was unchanged by the smoke.

## Remaining release gates

The following remain OPEN and are not waived:

- HTTP/Auth integration gate.
- Canonical full migration replay and migration-105 replay.
- Migration 181/182 provenance limitations.
- Suites 170 and 480.
- Full regression and regime-mode closing verification.
- L-2/L-3 custody blockers and L-4/L-5 limitations.
- SEC-14.

No main merge, PR, deployment, hosted database change, production migration, Docker cleanup, or Sprint 4 feature implementation is authorized by this acceptance.
