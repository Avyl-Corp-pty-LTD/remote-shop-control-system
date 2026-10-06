# Sprint 5 — Trusted Operation Decisions

**Status:** Approved implementation decisions for Sprint 5
**Baseline:** `acaa157930b67b2b1a6aee5cab25f8b61fe8650d`
**Authority:** This record applies the approved Sprint 5 design review. It does not amend or supersede the Product Specification or Technical Architecture.

## Purpose and boundary

Sprint 5 builds a private PostgreSQL trusted-operation kernel and its pure TypeScript wire contract. It does not implement a sale or another business command. There is no public generic `execute_operation(type, payload)` endpoint. Future business operations expose typed RPCs (for example `create_sale(p_envelope jsonb)`) that call the private kernel and own operation-specific permissions, business rules, and effects.

## Envelope V1

The strict envelope fields are `envelopeVersion = 1`, UUID `operationId`, `operationType`, integer `payloadVersion`, UUID `shopId`, UUID `actorId`, UUID `deviceId`, safe integer `localSequence` in `[1, Number.MAX_SAFE_INTEGER]`, UUID `shopSessionId`, offset-bearing ISO-8601 `clientCreatedAt`, `timezone = Africa/Johannesburg`, at most 16 unique UUID `dependencyIds`, and `payload`. `clientAppVersion` is optional. Unknown envelope keys, malformed values, and payloads larger than 64 KiB under the server's documented UTF-8 byte measurement are rejected. There is no client payload hash or `local_schema_version`.

`actorId` is an attribution guard only, never authority. The server derives `actor_user_id` from `auth.uid()`, the live membership and role snapshot, `semantic_hash`, `received_at`, and `processed_at`. The client supplies shop, actor guard, device, sequence, session, client time, timezone, dependencies and payload; the server validates them. Client time is stored as a parsed `timestamptz` plus timezone, is diagnostic only, and is not a server ordering source. Malformed timestamps fail validation; plausible clock skew is retained. Timezone is fixed to `Africa/Johannesburg` and does not confer business-day authority.

## Canonical payload and semantic identity

The deliberately narrow AVYL canonical JSON subset is implemented in private SQL and pure TypeScript. Values are null, booleans, strings, safe integer numbers, arrays, and plain objects. Object keys must be ASCII and match `^[A-Za-z][A-Za-z0-9_]{0,63}$`, sorted deterministically by bytewise order. Strings use JSON escaping; absent differs from explicit null; undefined, floats, unsafe integers, BigInt, Date instances, non-ASCII keys, and non-JSON values fail. Arrays retain order. Dependencies are UUID-normalized and sorted before hashing. Golden vectors shared by tests establish SQL/TypeScript parity.

The server computes SHA-256 using PostgreSQL core support, with `hash_version = 1`; no client hash is accepted and no `pgcrypto` dependency is introduced for hashing. The canonical semantic representation includes hash version, operation type, payload version, shop ID, session ID, device ID, local sequence, normalized dependencies and payload. It excludes operation ID, actor ID, client timestamp, timezone, client app version and envelope version. First-write diagnostic metadata is retained even when excluded from semantic identity.

Operation identity is `(shop_id, operation_id)`. Same identity, same semantic request and same authenticated actor replays the authoritative outcome. Reuse with changed semantic content or another actor returns the same generic `operation_id_conflict`, without exposing the differing dimension or original state. Conflicting payloads are never retained.

## Registry and payload versions

`operation_types` uses a text code primary key with a check constraint and inclusive supported `min_payload_version` / `max_payload_version`; future business types are additive. Production Sprint 5 migrations register no business type. The TypeScript contract provides a registry abstraction. An unknown type raises `unsupported_operation_type`; a version above the maximum raises non-durable `payload_version_unsupported`; a version below the minimum is durably recorded as `needs_attention / unsupported_payload_version`. A newer unsupported request is not recorded because the server cannot yet understand it.

## Shop-scoped devices and local allocation

Server device identity is `(shop_id, id)` with a composite primary key. A device row stores only first-seen actor and time and is immutable. Device identity is attribution/order context, not authentication. No global device primary key, revocation, display name, MDM state or `last_seen` is added. The same UUID can exist for multiple shops.

The existing Dexie `syncMetadata` store owns keys `device_identity:<shopId>` and the shop/device sequence counter. Identity generation uses `crypto.randomUUID()` and identity/counter reads and writes happen in Dexie read-write transactions. Sequence allocation is monotonic, restart-safe, atomic under concurrent tabs, scoped to shop plus device, starts at one and allows gaps. Local database wipe naturally creates a new device ID and sequence stream; old server records remain valid. This is only an allocator foundation: no outbox processing, trigger, retry loop or background sync is added.

## Sessions and dependencies

Every envelope requires a session ID. Operations intentionally have no immediate FK to `shop_sessions`, since offline work can arrive before the session-establishing operation. A known same-shop session resolves. Unknown and foreign sessions are externally indistinguishable and settle as `awaiting_dependencies / session_unresolved`. Acceptance requires a valid same-shop session, enforced by a deferred invariant that re-queries the authoritative row. Generic code does not decide whether a closed session permits a particular command; future typed commands own that policy.

`operation_dependencies` has `(shop_id, operation_id, depends_on_operation_id)` primary key, a same-shop FK only for the dependent operation, no FK for the possibly absent prerequisite, no self-dependency and at most 16 edges per envelope. Same-shop prerequisite `accepted` is satisfied; missing or `awaiting_dependencies` is pending; `rejected` or `needs_attention` is failed. Aggregate priority is failed, then pending, then satisfied. Pending settles to awaiting; failed settles to needs_attention with `dependency_failed`; a cycle reachable back to the operation being evaluated settles to rejected with `dependency_cycle`. The recursive traversal deduplicates `(operation_id, depth)` rows, stays inside one shop, and stops expanding at depth 64. This cap supports V1 offline causal chains while bounding work on pathological graphs; a deeper chain remains unresolved rather than being declared cyclic. No background resolver is included; resubmission re-evaluates awaiting operations. Sprint 10 may add automation.

## Durable operation model

Operations use composite identity and explicit fields for type and versions, semantic hash/version, server-derived actor and role snapshot, shop-scoped device and local sequence, required session, parsed client instant/timezone, optional app version, server receive time, state, result code/validated metadata and processed time. Exact checks and indexes enforce invariants, including unique `(shop_id, device_id, local_sequence)`.

States are `claimed`, `awaiting_dependencies`, `accepted`, `rejected`, `needs_attention`. `claimed` is transaction-internal and cannot commit. The allowed transitions are claimed to awaiting, accepted, rejected or `needs_attention`, and awaiting to accepted, rejected or `needs_attention`. Awaiting has no effects and is reprocessable. Accepted, rejected and `needs_attention` are terminal and immutable. No `resolved_*` fields are added; later resolution is a linked append-only action.

`operation_payloads` is a restricted one-to-one store of the validated payload needed for recovery/resolution. The kernel enforces a maximum canonical UTF-8 payload size of 64 KiB. The table's rendered-JSON storage backstop is intentionally looser (128 KiB) and is not itself the canonical-size authority. There is no client read grant. Payload policy explicitly forbids putting South African ID numbers, sensitive demo data, or any information architecture rules prohibit from being queued/stored into this generic payload. Retention is deferred and is a launch decision.

`operation_conflicts` is bounded to at most one diagnostic row per original operation, with first conflicting hash, bounded attempt count, last attempt time and actor. It stores no conflicting payload and reveals no conflict dimension. Results use explicit operation columns and a constrained non-sensitive machine-readable JSON metadata object capped at 2 KiB. A small `entity_refs: [{type,id}]` structure is allowed; generic document storage is not.

## Claim, finish and result behavior

Private, schema-qualified SECURITY DEFINER helpers implement strict parsing, canonical JSON, semantic hashing, claim/replay/conflict, dependency evaluation, session resolution, finish and result rendering. Every definer pins `search_path`; internal execution is not granted to `authenticated`. No generic public business execution RPC is created. `begin_operation(p_envelope, p_expected_type)` parses the request, derives `auth.uid()`, locks the live active membership, checks the `actorId` guard, then checks the expected type before hash construction, operation lookup/claim, device registration or payload persistence. A mismatch raises `operation_type_mismatch`. After lookup establishes a new identity, the kernel checks registry support and payload-version bounds before device or operation persistence; below-minimum versions are durably recorded as needs_attention, while unknown or above-maximum versions raise without persistence. A typed caller returns replay/conflict/awaiting outcomes directly; only an execute disposition may perform its own authorized business work and call finish in the same transaction.

Claim uses a transaction-scoped advisory lock derived from `(shop_id, operation_id)` to serialize lookup/conflict handling, then `INSERT ... ON CONFLICT (shop_id, operation_id) DO NOTHING` before business effects and locks/resolves the authoritative row. The unique key remains the durable identity guard. Under PostgreSQL `READ COMMITTED`, concurrent same-ID requests serialize: one commits and others replay; if it rolls back, another may become executor. A transaction-local generic claim GUC is a guard backstop tied to the operation. A separate execute-authority GUC is set only when begin returns an execute disposition; finish requires both exact operation identity tokens. Neither GUC is the authorization boundary. A failure before durable completion rolls back the claim and any future business effects. A deferred guard re-queries the authoritative row and refuses a committed claimed state.

Results are `accepted`, `rejected`, `needs_attention`, or `awaiting_dependencies`, with stable machine codes. Raised non-durable codes include `not_authorized`, `actor_mismatch`, `invalid_envelope`, `unsupported_operation_type`, `payload_version_unsupported`, `operation_type_mismatch`, `local_sequence_conflict`, and `payload_too_large`, using project-consistent SQLSTATEs and not P0002 for ordinary validation. A terminal retry returns the original outcome without re-evaluation. Awaiting retries re-settle session and dependencies and execute only if eligible. A corrected permanently invalid request requires a new operation ID.

The sync contract result union has a result shape with `kind`, `operationId`, `state`, `code`, `metadata`, `payloadHash`, `receivedAt`, `processedAt`, and `replayed`; conflict is only `{kind:'conflict', operationId, code:'operation_id_conflict'}`. Human-facing wording is not database authority. Cents and quantity thousandths travel as validated decimal strings, never floating-point business values.

## Authorization, RLS and privileges

Before replay visibility, the private operation kernel (`begin_operation`) derives `auth.uid()`, validates live active membership for the supplied shop while locking the membership as implemented, derives the authoritative role snapshot and applies the `actorId` guard. A mismatch raises `actor_mismatch` without persistence. Revoked callers get `not_authorized`, including on an old operation. Cross-shop guesses reveal no existence. Membership proves shop access only; future typed public RPCs remain responsible for business-specific role and permission rules, entity ownership, operation-specific domain authorization, and operation-specific session-state rules.

RLS is enabled for operation infrastructure. Active Workers read only their own shop operation result rows; active Owners read their shop result rows. Revoked members lose reads. Authenticated users get no direct writes and no broad access to payloads, conflicts, device records or registry internals. Grants are minimal. For authoritative records, `service_role` receives SELECT only where feasible; trusted functions own mutations. Guard triggers reject untrusted/manual mutations. Operation rows reject DELETE and TRUNCATE, with restrictive relationships where relevant.

## Dexie and environment boundary

Only the device identity and sequence allocator are app-side Sprint 5 work. Existing `syncMetadata` is reused without a schema bump. No user-facing interface is added. Sync contracts remain environment-neutral: no React, Dexie, Supabase, Node-only crypto or browser-only crypto dependency; hashing tests inject the implementation.

The test probe is not a production API. `scripts/setup-operation-probe.mjs` applies `supabase/local/operation-probe.setup.sql` only to the isolated local database; that setup may create a callable `public.submit_system_probe(p_envelope jsonb)` and register `system.probe`. It has no business effect and calls the actual private kernel. Production migration text and resulting production schema must not create that RPC or register that type. Tests assert the migration boundary and local runtime behavior. The probe is the only Sprint 5 callable used to prove real PostgREST concurrency.

## Migration and verification decisions

Add forward-only migrations `20261008010000_operation_foundation.sql`, `20261008011000_operation_functions.sql`, and `20261008012000_operation_rls_policies.sql`. Do not rewrite Sprint 1–4 migrations. Add `supabase/tests/30_operations.test.sql`, a real local API test at `scripts/operation-api.test.mjs`, and fake-indexeddb and pure sync-contract tests. The current test setup applies local probe SQL with `psql`, so `psql` is a local development/test prerequisite. Generated types must run against a reset, production-migration-only schema with the probe absent: run `pnpm supabase:types` only in that state, then `pnpm supabase:types:check`; do not regenerate after installing the local-only probe. Never hand-edit generated database types. Keep local Supabase on this project's isolated 54330–54339 ports. Production resources and credentials are out of scope.

## Known special-review risks

| Risk                               | Status for this sprint                                                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| R1 — persisted hash stability      | Hash v1 representation is locked; changing it requires a new hash version and compatibility decision.                        |
| R2 — deferred trigger re-query     | Implemented; pgTAP forces the deferred guard and asserts claimed and invalid accepted-session SQLSTATEs/messages.            |
| R3 — READ COMMITTED                | Same-ID concurrency proof assumes PostgreSQL READ COMMITTED; do not imply stronger isolation.                                |
| R4 — future typed RPC atomicity    | A future typed RPC must never commit business effects without finishing its matching claim in the same transaction.          |
| R5 — revoked actor's unsynced work | Remains unresolved until the Sprint 10 decision; Sprint 5 returns current authorization failure and does not reassign actor. |
| R6 — session opening operation     | Opening a shop session is not yet an operation in this sprint.                                                               |
| R7 — indefinite awaiting           | Awaiting Dependencies may wait indefinitely until a later escalation design.                                                 |
| R8 — sync cursor                   | No commit-ordered server sync cursor exists yet.                                                                             |
| R9 — test probe                    | Must remain local test-only and absent from production migrations/schema.                                                    |
| R10 — retention/privacy            | Payload retention and operational privacy require a launch policy; no cleanup mechanism is added now.                        |
