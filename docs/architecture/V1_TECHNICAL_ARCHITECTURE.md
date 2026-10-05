# Remote Shop Control System
## V1 Technical Architecture Specification

**Status:** Ready for V1 architecture baseline
**Product source:** [`../specs/V1_PRODUCT_ENGINEERING_SPEC.md`](../specs/V1_PRODUCT_ENGINEERING_SPEC.md)
**Scope:** One Eastern Cape retail shop, one primary worker, one remote owner, initially about 35 products
**Architecture style:** TypeScript modular monolith, one React/Vite PWA, Supabase/PostgreSQL

---

## 1. Purpose and architecture authority

This document specifies the V1 technical architecture that implements the approved V1 Product & Engineering Specification (the Product Specification). It records technical boundaries, trust assumptions, data-flow rules, and rationale so implementation and review can proceed consistently.

The Product Specification is authoritative for user-visible behavior and business rules. If this document conflicts with it, the Product Specification wins unless that product document is formally amended. An implementation choice must not silently change approved behavior. Future implementation must follow both documents, record any necessary architecture deviation, and return product-rule conflicts for formal resolution.

This is a design, not a provisioning or implementation authorization. It chooses the approved technology baseline but does not create cloud resources, credentials, schemas, or code. In particular, the production Supabase region/data-location choice remains gated as described in Section 29.

## 2. Architecture principles

- **SME proportionality:** favor a small number of understandable components that a very small team can operate. Do not add services, queues, warehouses, or scaling layers without measured need.
- **Correctness over cleverness:** financial and stock effects are validated at one trusted boundary and committed atomically.
- **One trusted transaction boundary:** every accepted business operation is one authoritative PostgreSQL transaction containing its operation receipt, required business records, ledger effects, and audit linkage.
- **Append-oriented history:** completed business events are preserved. Corrections and refunds add linked records and effects; they do not erase history.
- **Offline-first Worker operation:** permitted work is saved locally before success is shown, then submitted for authoritative processing when connectivity allows.
- **Server authority:** local projections support work but do not authorize new credit or replace server balances and permissions.
- **Exact money:** use exact decimal or integer-minor-unit representations. Never use binary floating-point for currency calculations.
- **Explicit failure states:** distinguish unsaved local failure, pending synchronization, rejection, conflict, and Needs Attention. Do not imply acceptance before server commit.
- **Rebuildable derived state:** balances, summaries, and local projections can be reconstructed from authoritative source records plus pending operations.
- **Least privilege:** route hiding is a usability aid. Every sensitive read and every write is protected at a trusted server/database boundary.

## 3. System context

The Worker App runs on the shop's Android tablet and continues permitted operations through temporary internet loss. The Owner Dashboard is a responsive surface for the owner in Bloemfontein and is normally online. Both are route surfaces in one installable web application.

```text
                         versioned static assets
             ┌─────────────────────────────────────────┐
             │ Cloudflare Pages                        │
             │ React/Vite PWA shell and static files   │
             └───────────────────┬─────────────────────┘
                                 │
                 ┌───────────────┴────────────────┐
                 v                                v
┌────────────────────────────┐       ┌─────────────────────────────┐
│ Android tablet (Worker)    │       │ Owner phone / laptop        │
│ Worker routes              │       │ Owner routes                │
│ Dexie / IndexedDB          │       │ Responsive dashboard        │
│ local outbox + projections │       │                             │
└──────────────┬─────────────┘       └─────────────┬───────────────┘
               └──────── HTTPS / authenticated ────┘
                                operations
                                  v
                    ┌─────────────────────────────┐
                    │ Supabase                    │
                    │ Auth + trusted operations   │
                    │ PostgreSQL + RLS            │
                    │ private Storage             │
                    └─────────────────────────────┘
```

```text
Worker action -> durable IndexedDB operation -> local projection -> outbox sync
                                                        │              │
                                                        │              v
                                                        │     Auth + operation check
                                                        │              │
                                                        │     PostgreSQL transaction
                                                        │       ledgers + audit
                                                        │       operation result
                                                        │              │
                                                        └<-- acknowledgement
                                                           reconcile from server base
```

Supabase Auth authenticates individual accounts. PostgreSQL is the authoritative system of record and transaction boundary. Supabase Storage holds private evidence objects, while relational metadata and authorization references remain in PostgreSQL. Cloudflare Pages serves only the versioned static application shell and assets. The external card terminal and Flash device are manual external systems; V1 does not integrate with them.

## 4. Application architecture

V1 is one TypeScript React/Vite application with Owner and Worker route surfaces, one shared application shell, shared domain rules, and shared operation contracts. The application deploys as static assets to Cloudflare Pages. The two route surfaces separate task flows and role-appropriate navigation; they are not separate security principals or separate frontends.

Worker routes own the offline workflows: session lifecycle, sale capture, expense and purchase/receipt entry, repayment, count, close, deposit, local queue visibility, and sync recovery. Owner routes focus on online configuration, review, approvals, exceptions, reports, users, and sensitive customer functions. Shared components may render the same concepts, but authorization and data access remain role-aware.

Lazy-load Owner-only screens and heavier reporting/evidence workflows to keep the tablet's initial shell and common sales path small. Do not treat bundle splitting as a security boundary: client code and network requests can be inspected or forged. Worker and Owner UI route guards improve navigation and prevent accidental access only; backend authorization is mandatory.

The application shell initializes authentication state, device identity, local database version, and synchronization status. A Worker action that is allowed offline must commit to local storage before the UI reports it saved. A server-dependent action cannot be shown as final while disconnected.

## 5. Domain and module boundaries

Modules are logical boundaries in a modular monolith, not separate services. Each owns its concepts and validation responsibilities:

| Module | Owns |
|---|---|
| Authentication and membership | Auth identity mapping, shop membership, Owner/Worker roles, revocation state |
| Business day | Session creation, OPEN/ACTIVE/CLOSING/CLOSED transitions, session references, close requirements and exceptions |
| Catalogue and pricing | Product/service master data, units, price/cost history, discount-policy revisions and snapshots |
| Sales and payments | Sale snapshots, payment allocations, card approval attestation, corrections, refund limits and tender effects |
| Inventory | Movement history, counts, pending variances, approvals, conversions, loss classification, expected quantity |
| Purchasing and receiving | Supplier purchase, purchase lines, payment/receipt distinction, partial receipts, emergency purchases and transport |
| Cash and banking | Physical cash movements, reconciliations, carry-forward, expected bankable amount, actual deposits and variances |
| Credit | Obligations, opening balances and ageing, eligibility, due dates, ban period, repayment allocations and FIFO |
| Customers | Customer profile, identity verification metadata, protected ID number, controlled customer access |
| Evidence | Object lifecycle, metadata, attachment authorization and retrieval authorization |
| Audit | Actor/time/references, before/after or ledger effects, reasons and required authorization |
| Reporting | Reproducible read models, reporting definitions, freshness and drill-through |
| Notifications | Committed-event notification records, delivery attempts and deduplication |
| Synchronization | Operation envelope, idempotency, dependencies, outcomes, acknowledgements and reconciliation |

Pure business calculations and value types belong in `packages/domain`. Cross-client operation shapes and versioned envelopes belong in `packages/sync-contracts`. UI workflow/orchestration belongs in `apps/web`. Authoritative validation, database constraints, transaction composition, RLS, and storage policies belong in the Supabase layer. A pure domain rule may be reused in the browser for immediate feedback, but the server must independently enforce every consequential rule.

## 6. Repository structure

The approved structure is:

```text
remote-shop-control-system/
├── apps/
│   └── web/                     # React/Vite PWA: routes, UI, browser adapters
├── packages/
│   ├── domain/                  # Pure TypeScript values and business rules
│   └── sync-contracts/          # Versioned operation/result schemas
├── supabase/
│   ├── migrations/              # Ordered database and policy changes
│   ├── functions/               # Narrow trusted operations/orchestration
│   └── tests/                   # Database, transaction, RLS and operation tests
├── tests/
│   └── e2e/                     # Cross-surface shop workflows
└── docs/
    ├── specs/
    └── architecture/
```

`packages/domain` must not import React, browser APIs, Supabase clients, database code, or UI logic. `packages/sync-contracts` may depend on stable domain primitives but must not depend on app or database implementation. `apps/web` may depend on the packages and call approved backend operations; it must not write ledger tables directly. The Supabase layer may implement domain rules using validated inputs and database state, but it must not depend on front-end code. Shared concepts flow inward from stable contracts/domain types; application-specific dependencies do not flow back into them. This direction prevents circular imports and keeps core rules testable without a browser.

## 7. Database architecture

PostgreSQL is the authoritative relational store. Physical SQL is intentionally not specified here. The conceptual design separates:

- **Primary entities and master data:** shop, membership, device, business-day session, product/service, unit, supplier, customer, policy/configuration revisions.
- **Transaction records:** sale header and lines, payment allocations, purchase and lines, receipt events, expense, stock count and items, deposit, correction/refund, close/reconciliation, notification.
- **Append-oriented ledgers:** inventory movements, physical cash movements, credit obligations and entries, repayment allocations, audit events.
- **Operation results:** durable records for every submitted operation, including unique operation identity, canonical payload fingerprint, shop, actor, device, business session, operation type/version, server receipt time, current/final status, and deterministic result/error metadata.
- **Evidence metadata:** opaque object key, entity association, uploader, timestamps, content metadata, lifecycle/access state; no evidence bytes in ledger rows.

Accepted operations create all related rows in one transaction. Normal application flows do not update or delete completed financial/inventory history. Mutable master data such as current catalogue settings is versioned or has history sufficient to explain which revision was displayed and used. Sale lines retain the actual charged price, catalogue price, discount, cost snapshot, quantity/unit, and relevant policy/configuration revision. Corrections, refunds, approvals, and reversals link to the original records and preserve their effects.

Every operational record references its shop and business-day session as applicable. The client-created local time, IANA timezone (`Africa/Johannesburg`), server receipt/commit time, actor, and operation identity have distinct meanings and must not be conflated. A late operation keeps the original local session assignment; server receipt time never re-dates it. Foreign keys and uniqueness constraints enforce record references and prevent duplicated identities. Each device has a monotonically increasing local sequence within its stable identity; explicit dependencies identify required earlier operations and session transitions. The server uses session identity, device identity, sequence and dependencies to validate logical chronology. Local timestamps are supporting context, never sole ordering authority.

Money uses exact numeric representation in the database and domain layer. Quantities use exact decimal representation at product-appropriate precision; unit conversions are explicit. Do not select physical scales or SQL types until catalogue and unit configuration are settled. Conversion consumes input quantity/value, allocates value to output, and records declared loss separately. No value remains on consumed input while also being assigned to output.

Balances and dashboards are derived from ledgers or rebuildable projections. A cached current balance may be used for performance only if its source and rebuild procedure are clear and the transaction keeps it consistent. It must not become an independently editable source of truth. For Accepted operations, durable operation result insertion and authoritative business effects commit in the same database transaction. Rejected and Needs Attention results must also be durable, without applying unapproved business ledger effects.

## 8. Trusted operation architecture

The write boundary is a narrowly scoped authenticated PostgreSQL operation (normally exposed as an RPC/database function). Edge Functions may orchestrate a workflow that needs external APIs or multi-step upload preparation, but they must not become a second ledger authority. A separate long-running API server is not part of V1.

Every operation follows this logical path:

```text
client request
  -> authenticate Supabase user
  -> derive/verify shop membership and operation role
  -> validate envelope and payload version
  -> atomically claim/look up operation identity and compare payload fingerprint
  -> if a result exists, return its same current/final state (or conflict on changed hash)
  -> validate authoritative business rules and current references
  -> if dependencies are not yet present, durably record Awaiting Dependencies with no business effects
  -> otherwise begin one PostgreSQL transaction
       write terminal operation result
       for Accepted only: write primary records and all required ledger/audit effects
  -> commit (or retain Awaiting Dependencies until prerequisites arrive)
  -> return the durable outcome
```

The transaction sequence is conceptual. For Accepted, the operation result and all business effects either commit together or roll back together; no Accepted acknowledgement is sent before commit. For a sale this includes sale/lines, exact payment allocations, stock movements, cash movements for cash-funded portions, credit obligation for credit-funded portions (online only), and audit linkage. Rejected has a committed result but no business ledger effects. Needs Attention commits its stable result and any explicitly permitted investigation metadata, never unapproved business effects. If infrastructure fails before a terminal result commits, the client may retry the same operation ID and payload; do not claim exactly-once network delivery.

Corrections and refunds use linked reversal/corrected records and only the affected tender, cash, credit, and stock effects. For offline refunds, local creation is allowed only when the original sale and sufficient synchronized authoritative refund context are present and the product rules permit it offline. The tablet calculates locally available refundable value as original refundable amount minus acknowledged refunds minus pending local refunds; each pending refund reserves value immediately, and queued refunds may not exceed that available amount. A permitted cash refund immediately reduces the local cash projection because cash may have physically left. On sync, final validation against current server state and accepted refund effects are atomic. A changed or ambiguous authoritative state yields durable Needs Attention: retain the operation and history, do not imply acceptance or discard it, and route the real cash discrepancy through explicit resolution. The local projection must retain the known physical cash decrease as an unresolved cash event until resolution; it must not restore projected cash as if the cash had returned. Projection rebuilding counts an acknowledged refund in the authoritative base and removes its pending reservation/effect exactly once; pending reservations are never counted a second time after acknowledgement. This is the narrow exceptional refund path, not a general offline returns workflow. Purchase payment, physical receipt, transport cost, and supplier evidence remain distinct records/events; only received quantity becomes stock. Stock-adjustment approval creates a movement linked to the count and owner approval; the worker's variance proposal alone changes no expected quantity. Expenses create an expense and the appropriate cash movement if paid from till. Repayments create a repayment record and FIFO allocations based on server-current obligations in the same transaction. A deposit records actual physical cash outflow only; expected amount remains a calculated comparison. Business-day operations validate lifecycle transition and required close work; owner-authorized exceptions record authorizer, reason and incomplete items.

The transaction implementation must use database state, not client-provided balances, to enforce limits and eligibility. In particular, only the credit portion contributes to the R200 resulting balance, and offline credit issuance is rejected as a prohibited action. The exact choice between invoker/definer function modes and any minimal Edge orchestration must be settled in architecture implementation design with grants, RLS, fixed search path/schema qualification where elevated privileges are needed, and direct API tests.

## 9. Operation contract architecture

The conceptual versioned envelope is:

| Field | Meaning |
|---|---|
| `operation_id` | Stable client-generated UUID for one logical command; never regenerated on retry |
| `device_id` | Stable installation identity used for diagnostics and ordering, not authentication |
| `local_sequence` | Monotonically increasing sequence for this device identity, used to prove local operation order |
| `operation_type` | Explicit command name, such as sale, receipt, repayment, or close |
| `payload_version` | Contract version used to interpret the payload |
| `actor_id` | Locally recorded actor claim; server verifies it matches authenticated identity |
| `shop_id` | Intended shop; server checks membership |
| `business_session_id` | Stable locally-created session identity for the operation |
| `created_at_local` | Local creation timestamp preserved as transaction context |
| `timezone` | IANA zone; V1 uses `Africa/Johannesburg` |
| `dependency_ids` | Explicit prior operations or records that must exist/be accepted first, including required session transitions |
| `payload` | Complete command data, including immutable price/payment/quantity snapshots where applicable |
| `payload_hash` | Fingerprint for conflict detection; server recomputes from canonicalized payload |
| `client_app_version` | Client release for compatibility/support diagnosis |
| `local_schema_version` | Local persistence/contract compatibility context |

Device identity is not a credential. Actor, shop, role, business session and client time in the envelope are claims to validate, not authority. The server derives authenticated user identity, checks membership and allowed operation, validates session ownership/state and preserves local context only when legitimate.

## 10. Idempotency design

Every submitted operation receives a durable server-side operation-result record, uniquely keyed by authenticated shop context and `operation_id`. It stores at least operation ID, server-computed canonical payload hash, shop, authenticated actor, device, business session, operation type and version, server receipt time, status, and result/error metadata sufficient to reproduce the retry response. A command whose declared dependencies have not arrived may be durably recorded as Awaiting Dependencies, a nonterminal processing state; it has no business effects yet. This allows network delivery order to differ without prematurely rejecting a valid later-sequence command. Once dependencies resolve, its final result is Accepted, Rejected, or Needs Attention. Accepted result and all authoritative effects commit atomically. Rejected records commit with no business ledger effects. Needs Attention is durable with no unapproved business effects. Terminal statuses are Accepted, Rejected, and Needs Attention.

- Same operation ID and same payload hash: return the previously stored state/result and metadata without creating another operation; while Awaiting Dependencies, the original record may progress to a terminal result only when its declared prerequisites resolve.
- Same operation ID and different payload hash: reject as an operation-ID conflict; never reinterpret the ID as a new command or overwrite its original result. Persist the conflicting attempt/result metadata linked to the canonical operation result so this submitted attempt also has a durable, repeatable rejection response.
- Timeout after commit: client outcome is unknown. Retry the exact same envelope and ID. The server returns the committed prior result if it succeeded.
- Transient failure before any terminal result is durably recorded: retrying the same ID/payload may safely attempt processing again. A committed Rejected or Needs Attention result is not transient and remains stable on retry.
- Acknowledgement: retain the server result locally until local reconciliation is complete; then retain enough receipt metadata to avoid accidentally re-enqueueing the operation. Awaiting Dependencies is a durable receipt/state, not final business acceptance; the client keeps it pending and queries/retries the same ID until terminal.

Delivery attempts are at least once; the system does not claim exactly-once network delivery. The goal is exactly-once authoritative effect under at-least-once delivery attempts. Any operation needing a changed payload must use an explicit correction/new operation linked to the original, not mutate a previously submitted operation.

## 11. Local IndexedDB architecture

The Worker PWA uses IndexedDB through Dexie. Conceptual stores include:

- versioned reference/catalogue and price/configuration snapshots;
- local business-session identity and lifecycle state;
- outbox operation envelopes and per-operation status;
- server acknowledgements and conflict/Needs Attention details;
- last synchronized authoritative projection base and revision/watermark;
- derived local stock and cash projection metadata (rebuildable from base plus pending operations), including locally available refundable value and pending refund reservations;
- minimum customer reference/display data needed for permitted offline actions (no South African ID number);
- synchronization cursor, last-success time, device identity and local schema version;
- optionally, a short-lived evidence queue only if later workflow design justifies offline file capture.

The local enqueue and corresponding local projection update must be one IndexedDB transaction wherever supported. The app reports “saved on this tablet / waiting to sync” only after that transaction commits. Network calls must not be held open inside a browser database transaction. A storage/quota error means the operation was not safely saved; show a blocking, understandable error and do not present a successful sale/expense as recorded.

Do not store customer ID numbers, ID-document images, service-role credentials, or evidence in the generic service-worker cache. Do not persist unnecessary customer balances or sensitive profile data. Some pending operation payloads necessarily contain transaction/customer references and amounts; protect access with device controls and app locking appropriate to the eventual implementation. South African ID numbers are sent to and stored server-side only through authorized flows, held in memory only as needed, and excluded from browser caches, telemetry and routine logs.

Version IndexedDB records and migrations explicitly. A local schema upgrade must preserve all pending operations; if migration cannot safely preserve them, stop upgrade and surface recovery guidance. Request persistent browser storage where available, but treat it as best effort: the browser/device can still evict or lose local data. On restart, load the committed local session and outbox, rebuild projections, show unsynced count and age, and resume sync when possible.

Sign-out/reset with pending operations warns and blocks routine destructive paths. Recovery/override must be explicit. Sign-out or revocation makes sensitive cached views inaccessible; pending operations must remain attributable and protected for reauthentication/review rather than being reassigned or silently discarded. A local actor context after a prior successful online authentication is not fresh authentication: do not permit a new offline login. Server acceptance still requires a valid authenticated account and active membership.

## 12. Sync engine architecture

Synchronization is operation/command-based. A record snapshot upload alone cannot express validation, dependencies, idempotency, rejection, or atomic cross-ledger effects. The outbox contains user-intended commands and immutable transaction snapshots, not arbitrary database row changes.

1. **Enqueue:** generate operation ID and sequence; commit envelope plus local effects/state atomically.
2. **Local effect:** apply only permitted immediate operational effects to local projections. Mark them pending, never server-accepted.
3. **Trigger:** attempt on app startup/foreground, restored connectivity, and explicit worker/owner sync action. Background Sync may be an optimization only.
4. **Order:** submit dependencies first. Preserve device-local sequence within each business session and device; explicit dependencies identify transitions and prerequisite operations. Independent commands may be delivered together or out of order only when the server can prove they commute and do not depend on one another. Session transition operations (for example OPEN, ACTIVE, CLOSING, CLOSED) and dependent business operations are applied in valid local sequence/dependency order, never network arrival order. Do not send children before required parents have an acknowledged or resolvable identity.
5. **Submit:** use authenticated operation boundary; server validates actor, membership, session, payload version, policy, references, and idempotency.
6. **Result:** persist Awaiting Dependencies or the Accepted, Rejected, or Needs Attention response and server identifiers/revisions locally. The latter three are durable terminal results. Awaiting Dependencies remains pending and has no business effects. A network timeout is unknown, not rejection; query/retry the same ID and hash.
7. **Reconcile:** obtain or advance authoritative base, mark acknowledged operations as incorporated, and rebuild projections from authoritative base plus only remaining pending local operations.

Cash/stock/refund projection reconciliation must avoid double application: once the server's base/watermark includes an acknowledged effect, that operation is excluded from pending deltas and its refund reservation is released from the pending set while the acknowledged refund remains deducted from authoritative refundable availability. If the base has not yet incorporated an acknowledged effect, retain the operation as a pending delta/reservation until it does. Rebuild using explicit operation identities and server revisions/watermarks, not “subtract the pending amount” heuristics. A queued repayment can show a pending local cash outflow and a pending credit reduction estimate, but FIFO allocation and final credit balance are server-authoritative on synchronization.

Stale configuration does not rewrite snapshots. A legitimate offline sale at the last synchronized price preserves the price shown/charged. Server result may be Accepted, Rejected where the operation violates a rule, or Needs Attention where resolution is required. Negative local expected stock is allowed after a physically valid sale and flagged for reconciliation; synchronization must not fabricate a receipt or reject solely due to insufficient expected stock. Offline customer credit sales are prohibited. Operations that fundamentally require unavailable server-current information must be blocked or clearly held as not final.

An offline-created business session has a stable ID; all local operations retain it through delayed synchronization, including operations delivered after that session is logically closed. Example local order 001 OPEN, 002 SALE, 003 SALE, 004 EXPENSE, 005 CLOSE remains authoritative even if delivery arrives in another order: the server buffers/defer-checks dependencies and applies the valid logical order. A pre-close operation arriving after CLOSE may still be accepted into its original session when device sequence and dependencies prove it precedes the close transition. It is never moved to a later business day. Server receipt time is recorded separately and is never used as business ordering or reassignment authority. If acceptance changes a previously calculated close/reconciliation, preserve the original close result/history, record the late synchronization and resulting authoritative change explicitly, and mark the closed session/reconciliation as updated by late synchronization (or equivalent auditable state); never rewrite the old close as if the late record had always existed. If device sequence, dependencies, session transitions, or other evidence is contradictory or insufficient to prove chronology safely, do not guess: durably return Needs Attention and retain the operation/history for resolution. Rejection and Needs Attention leave the original local operation visible and recoverable; resolution is a linked new action or explicit supported remediation, never payload rewriting.

## 13. PWA and service-worker architecture

The PWA manifest supplies install name, icons, start URL and display settings. The service worker caches a versioned application shell and immutable static assets only. Business data lives in IndexedDB. Do not use generic Cache API/HTTP cache for authenticated responses, customer ID numbers, or evidence. API caching is not the offline data model.

On application update, keep local data and pending commands intact. Use content-hashed static assets and a controlled update flow: explain that an update is available, avoid replacing an active sales screen mid-operation, and reload at a safe point. Local schema migration is backward-safe for outbox records or stops with recovery messaging. The server should retain supported payload versions long enough for queued operations to sync or return a clear Needs Attention result; the client must never discard old pending data just because a newer bundle shipped.

Do not rely on Background Sync for correctness: Android browser support, scheduling, and execution are not guaranteed. Foreground/startup/connectivity/manual triggers are authoritative. On app/browser restart, recover IndexedDB state and show sync age/count before the worker proceeds. Target Android validation must include installation, offline start, force-close/restart, update with pending operations, storage pressure, and reconnect.

## 14. Authentication and session architecture

Use Supabase Auth for individual Owner and Worker accounts, mapped to explicit shop membership and role records. Shared credentials are prohibited. A device identity is diagnostic and ordering context only; it is not proof of actor identity.

Initial login and any new account/device sign-in require online Supabase authentication. For offline continuity, an already authenticated Worker app may retain a locally gated actor/session context sufficient to record the allowed offline operation set. This is not offline login or server authorization; queued work is pending until an authenticated server request revalidates identity and active membership. Do not let a local role flag confer Owner capability.

Store and refresh auth tokens only through the chosen Supabase client/session mechanism and browser security controls, never in operation payloads or logs. Minimize session lifetime/refresh exposure consistent with offline operation; final exact token persistence and device-lock settings are implementation security decisions. If a worker's account is revoked while disconnected, local operations remain attributed to that account, not reassigned. On sync, revoked membership blocks privileged acceptance and yields a clear authorization outcome/Needs Attention path for the owner to resolve. Revocation should invalidate remote sessions promptly when online and make local sensitive data inaccessible at next verification/lock boundary.

## 15. Authorization and RLS architecture

Apply defense in depth:

- UI route guards and action affordances shape the experience only.
- Trusted operation functions authenticate `auth.uid()`, derive membership from server records, check role and shop scope, and validate operation-specific authority.
- PostgreSQL RLS protects any table/view directly exposed for reads and denies client writes to ledger and transaction tables.
- Clients never receive `service_role` credentials. If an elevated function is required, limit execute grants, validate the caller inside it, pin its search path, schema-qualify references, and avoid a generic arbitrary-SQL/write endpoint.
- Storage bucket is private; object policies and short-lived signed retrieval enforce shop membership and evidence association.

The client may read only the operational catalogue/configuration, own shop activity, role-appropriate reports, and minimum customer data needed for its current task. Routine Worker customer selectors/searches expose only customer reference, name, surname and other minimum display data; they never include an ID number. A Worker may submit and use the ID number only inside narrowly scoped, server-authorized credit registration/identity-verification workflows where the job requires it, and may record ID number, verification status, verification actor and verification time. Worker ID-number reads are limited to those same workflows and are auditable where appropriate. The ID number is excluded from ordinary customer lists, generic search results, dashboards, unrelated customer workflows and offline data. The Owner may access the stored ID number where appropriate for business oversight. Exact row/column/read policies are physical-schema design work, but no direct table access may bypass them. Every trusted function independently checks shop and task-specific permission. Direct unauthorized API calls and object URL guesses must be tested.

## 16. Sensitive customer identity architecture

The South African ID number is required by the Product Specification and stored server-side as sensitive customer data. Separate it from routinely queried display fields or expose it only through a narrowly scoped operation/view. A Worker may submit and use it only within authorized credit registration/identity-verification workflows that require it; this does not grant ID-number access to ordinary customer lists, generic search results, dashboards, unrelated workflows, or offline records. The Owner may access the stored number where appropriate for business oversight. Routine customer selectors use customer reference, name, surname and minimum display data without ID number. All access and changes are server-authorized; sensitive reads/changes are auditable where appropriate.

Never put the ID number in Worker IndexedDB, generic browser/service-worker cache, URLs, analytics, exception reports, or routine logs. Online authorized registration/verification may submit it; keep it in memory only as long as needed and out of durable browser state after the task. Because the Worker outbox is durable, a registration requiring the ID number must complete its authorized server interaction online and must not queue the number for later synchronization. Store the ID number server-side and record verification status, actor and time without copying ID-document content. Do not store document photos or scans in V1. Audit sensitive reads/changes at useful granularity without recording the value itself. Retention duration and exact privacy/legal controls require business confirmation before launch; this architecture makes access restriction possible but does not make a legal conclusion.

## 17. Evidence architecture

Use a private Supabase Storage bucket for supplier slips, deposit slips, and future approved operational evidence. PostgreSQL stores metadata and linkage to a purchase, deposit, or other authorized entity. Object keys are opaque and contain no customer names, ID numbers, or other PII. Do not expose public bucket URLs.

An authorized upload flow validates user, shop, target record, file type/size and purpose, then issues only the upload capability needed. After successful upload, an authorized operation links metadata to the business record. Retrieval checks current membership and record access, then returns a short-lived signed URL or streams through an equivalently authorized path. Evidence read/upload policy is separate from UI visibility.

If upload fails, the underlying business operation remains recorded with evidence absent/pending; do not roll back a valid cash deposit or purchase solely because its slip upload failed. If upload succeeds but metadata linkage fails, retain a retryable unlinked object reference and retry linkage idempotently; periodically identify and clean orphan objects under controlled retention rules. The V1 default is that evidence capture/upload may require connectivity; offline business activity remains recordable and the UI can show evidence as not attached/pending. Add local file queuing only if actual workflow testing proves it necessary, due to local storage and sensitive-file exposure risks.

Database backups do not automatically back up Storage objects. Define evidence recovery/export and retention separately, and test that restored metadata and files remain linked. Deletion follows approved retention and authorization rules; ordinary users cannot erase attached evidence to hide history.

## 18. Reporting and derived state

For one shop and about 35 products, use PostgreSQL views and indexed queries over source records. Do not begin with Redis, a data warehouse, or materialized views. Add a materialized view only after measured query latency demonstrates a need and a rebuild/refresh strategy is defined.

Server-authoritative owner values include sales/revenue, cash position and reconciliations, deposits/variance, stock quantity/value, customer balances/ageing/eligibility, expenses, and estimated operating result. Every summary drills into supporting records and identifies stale synchronization. Revenue, estimated gross profit, recorded expenses, inventory losses, and estimated operating result follow Product Specification definitions and disclose incomplete cost assumptions; never label the estimate “net profit”.

The tablet's stock/cash projections are operational estimates based on last synchronized authoritative base plus pending local effects. They are not the remote truth. Credit repayment allocation and final balances remain server-authoritative. Maintain a clear last-successful-shop-sync time for the Owner Dashboard. All balances must remain reproducible from ledger sources; derived projections can be rebuilt and must not be treated as an independent authority.

## 19. Notification architecture

Notifications originate from authoritative committed events such as close, cash discrepancy, low stock, deposit, credit activity, and configured critical exceptions. Persist a notification record or deduplication identity within the business transaction where appropriate, or create it from a committed operation receipt using a retryable post-commit process. Never send external notifications before commit and never roll back the business operation because email/push delivery failed.

V1 needs only modest notification delivery and visible dashboard exceptions. Deduplicate/group repeated unresolved alerts. Delivery status is operational metadata, not the business record. Do not introduce a separate message broker unless measured reliability needs justify it.

## 20. Error model

Expose stable, actionable error classes to the app:

| Class | Meaning and response |
|---|---|
| Validation failure | Malformed/incomplete command; point to fields and retain editable local draft where safe |
| Authorization failure | User/membership lacks permission; do not retry blindly; keep local record protected and surface owner resolution where relevant |
| Business-rule rejection | Validly understood command violates a rule (for example, offline new credit); explain what can be changed and retain the attempt/history as appropriate |
| Conflict | Same operation ID changed payload, conflicting master revision, or invalid state transition; preserve both references and require explicit resolution |
| Needs Attention | Operation is retained but requires owner/current-data investigation; never call it accepted or silently mutate it |
| Transient infrastructure failure | Timeout, network/database service issue; outcome may be unknown; retry same operation ID with bounded backoff and visible status |
| Local storage failure | IndexedDB/quota transaction did not commit; do not claim the business action was saved |
| Evidence upload failure | Business record may stand; mark evidence pending/failed and permit safe retry |

User messages should describe the action and next step, not expose raw database errors, SQL, tokens, ID numbers, or implementation jargon. Diagnostic identifiers can be shown or copied without sensitive payload. A timeout after submit is “status unknown; safely checking again,” not “failed” until the idempotent result is known.

## 21. Testing architecture

Testing uses multiple layers and realistic persistence:

1. **Domain/unit tests:** exact money, discount snapshots, mixed allocation, credit limit/due-date/FIFO/ban, unit conversion value conservation, cash arithmetic and report definitions. Keep these fast and deterministic.
2. **Contract tests:** payload versions, canonical hashing, validation, result envelopes, backward compatibility for queued operations.
3. **Real Postgres/Supabase transaction tests:** sale atomicity under injected failure, refund/correction links, purchase vs receipt, stock approval, cash close/deposit, credit allocation, session transitions, uniqueness and rollback. Mocks cannot prove transaction boundaries, constraints, or SQL behavior.
4. **RLS/authorization tests:** Owner/Worker/member/no-member reads, sensitive ID access, direct table mutation denial, operation function role checks, storage upload/read denial and URL scope. Prove a Worker can submit/use an ID number only through authorized registration/verification flows; generic customer search/list/dashboard/unrelated workflows never expose it; it is never persisted in Worker IndexedDB. Run against real local Supabase/Postgres policies.
5. **Idempotency and sync tests:** same ID/same payload, same ID/changed payload, timeout after commit, duplicate retries, dependency order, stale snapshots, rejection/Needs Attention, restart recovery and reconciliation without double application. Verify Rejected retries return the same durable result; Needs Attention retries remain stable; changed payload hash conflicts; transient failure before any durable terminal result can retry the same ID. Verify out-of-order network delivery preserves valid local session sequence; a legitimate pre-close operation arriving after close remains in its original business day; ambiguous chronology becomes Needs Attention; a late accepted operation updates reconciliation and marks late synchronization without silently erasing prior close history. Use a real backend for authoritative application; deterministic network fault injection is appropriate around it.
6. **PWA/browser tests:** IndexedDB commit-before-success, reload/restart, offline shell, queue preservation across app update, quota/storage error, connection loss and manual/foreground sync.
7. **Android target validation:** installed PWA on the actual target tablet/browser, long disconnect, force close, restart, session crossing midnight, terminal approval workflow, device storage pressure, update with pending operations, and reconnection.
8. **End-to-end business scenarios:** open, sell cash/card/mixed/credit online, receive partial purchase, emergency buy, repay, count, discrepancy approval, close/carry-forward, deposit variance, owner review and exception resolution. Verify multiple pending offline refunds cannot exceed locally known refundable value; an accepted refund reconciles the local cash projection exactly once; a Rejected/Needs Attention refund retains the operation and exposes the real-world cash discrepancy for explicit resolution.

Mocks may support unit/UI tests but may not stand in for the database in tests claiming atomicity, RLS, idempotency, FIFO server allocation, or direct API security. Production gates require passing domain, real-database transaction, authorization, sync/idempotency, PWA, and end-to-end suites, plus target-tablet acceptance.

## 22. Deployment environments

- **Local development:** local Supabase stack/PostgreSQL and local Vite server; seeded non-production data. This proves migrations, policies, functions and storage behavior without a cloud dependency.
- **Hosted development/staging:** isolated Supabase project and static preview/development deployment when integration testing or owner acceptance requires shared access. Use synthetic data and separate credentials/buckets. Keep cost proportionate; a hosted staging environment may be temporary if local plus controlled preview suffices.
- **Production:** separate Supabase project and Cloudflare Pages production deployment, unique secrets, production data, access restricted to named accounts. Production provisioning is blocked on the data-location gate in Section 29 and launch privacy/retention confirmation.

Schema and policy changes are migration-controlled, reviewed, ordered, and tested against local Supabase before deployment. Do not make undocumented manual production schema changes. Deploy compatible database changes before a client that depends on them; keep queued-operation contract compatibility across app versions. Never copy production ID numbers or evidence into development.

## 23. Backups and recovery

Production requires automated database backups with a documented retention and recovery objective appropriate to this shop, plus a tested restore procedure. The architecture does not assume a specific provider plan or backup interval; select it before launch based on acceptable loss/recovery time and cost. Perform restore drills into an isolated environment and verify business ledgers, operation receipts, and report reconstruction.

Evidence objects require a separate backup/export/recovery plan because database backup alone may restore references without files. Test database and object recovery together. Document who can initiate recovery, how configuration/secrets are restored, and how to verify the restored application before use.

Unsynced tablet outbox entries are not remotely backed up until server acknowledgement. If a tablet is lost/destroyed first, remote recovery is not guaranteed. Minimize this risk with visible queue count/age, warnings before sign-out/reset, a practical sync routine, device protection, and support instructions; do not promise recovery the design cannot provide.

## 24. Observability and operations

Use a minimum useful operations view, not an enterprise monitoring stack:

- client crash/error reporting with app version, route/action class and correlation ID, excluding ID numbers and unnecessary customer data;
- Worker-visible outbox count, oldest pending age, last successful sync, rejected/Needs Attention count and per-operation state;
- Owner-visible shop sync freshness and unresolved operational exceptions;
- server/function/database error rate and slow/failing operation diagnostics keyed by operation ID;
- authentication failures/revocation and evidence upload/linkage failures;
- scheduled/recorded backup success and restore-test date;
- provider usage, storage growth and monthly cost alerts.

Logs must not include auth tokens, full customer ID numbers, evidence contents, or unrestricted payload dumps. Provide a simple support runbook for “pending too long,” “Needs Attention,” tablet replacement, evidence retry, failed migration, and database restore. Monitoring outages must not change business transaction state.

## 25. Security invariants

These are non-negotiable architecture invariants:

1. Clients never directly insert, update, or delete financial, stock, cash, credit, or audit ledgers.
2. No `service_role` or equivalent privileged secret enters the client bundle, IndexedDB, or public repository.
3. A worker cannot gain Owner authority by changing local state, route, payload role, shop ID, or API request.
4. Completed business history is never silently updated or deleted; corrections/reversals are linked and attributable.
5. Customer South African ID numbers are not stored in IndexedDB or generic browser/service-worker cache, and ID-document images are not stored in V1.
6. Every accepted operation has a server-verified actor, shop, and operation identity; operational records carry the required business-session reference.
7. Every accepted multi-ledger operation commits all required effects or none.
8. No operation is described as synchronized/accepted before server acknowledgement after commit.
9. Evidence remains private and retrieval/upload requires server-authorized shop and record access.
10. Local projections never authorize offline customer credit or replace server-current validation.

## 26. Performance and scale assumptions

V1 serves one shop, initially about 35 products, one primary worker and one remote owner, with very low concurrent writes. The application should feel responsive on the target Android tablet over ordinary mobile connectivity and support offline sale capture without network round trips. PostgreSQL queries and standard indexes/views are sufficient at this scale. Design clean module boundaries and sound transactions, but do not add sharding, multi-region writes, event streaming, a warehouse, Redis, or service decomposition without measured evidence.

## 27. Cost architecture

The low recurring-cost shape is one static PWA host plus one managed Supabase project for relational data, Auth, Storage and operation APIs. There is no always-on application server, broker, cache cluster, or analytics warehouse. Supabase and Cloudflare usage-based/plan costs, storage, backups, egress, auth/email delivery and any monitoring provider can change over time and depend on plan, region, traffic and retention; no provider price in this document is a guarantee.

Before launch, estimate the selected plans using current provider pricing, include backup and evidence storage, and set usage alerts. Keep architecture modular enough to revisit hosting if residency, latency, reliability, or cost measurements require it, but do not operate multiple backends preemptively.

## 28. Known architecture risks and mitigations

| Risk | Severity | Why it matters | Mitigation |
|---|---|---|---|
| Unsynced outbox is lost with tablet | High | Server cannot recover work it never received | Durable IndexedDB, visible queue age/count, sync routine, risky-action warning, device protection; state limitation honestly |
| Duplicate retry creates duplicate money/stock | Blocker | Network timeout may hide a committed result | Unique operation ID and atomic receipt/result with effects; retry same ID; real database fault tests |
| Partial ledger writes | Blocker | Sale, cash, stock and credit could disagree | One PostgreSQL transaction per accepted operation; rollback tests with injected failures |
| Stale price/policy/configuration | High | Local transaction must preserve truth while server enforces current rules | Immutable snapshot; version metadata; explicit Accepted/Rejected/Needs Attention; never rewrite snapshot |
| Local/server projection divergence | High | Cash or stock can be double-counted or misrepresented | Server base revision plus pending-operation identities; rebuild after ack; distinguish pending from authoritative; reconciliation tests |
| Sensitive data remains in browser storage/cache | High | ID number/evidence leakage on shared tablet | No ID in IndexedDB or generic cache; minimize worker data, clear/invalidate on sign-out/revocation, authorized APIs, device controls |
| PWA update strands or drops pending operations | High | Static app lifecycle differs from native app lifecycle | Versioned shell, compatible payload support, non-destructive IndexedDB upgrades, safe update prompt, restart/update tests |
| Offline actor revoked before sync | High | Queue must remain attributable without bypassing current authorization | Do not reassign actor; server revalidates membership; retain protected operation and provide owner resolution |
| Cash/stock physically differ from software | High | Shop may sell physical stock despite negative projection or count variance | Permit physical sale with warning; record variance separately; no fabricated receipt; owner approves adjustments; explicit reconciliation |
| External card confirmation is mistaken for automatic verification | Medium | Worker attestation is not terminal settlement data | Label manual confirmation; record actor/time; never claim terminal integration |
| Supabase region conflicts with privacy/residency or latency needs | High | Customer ID data and daily operation latency are material | Do not provision production before Section 29 gate; assess applicable obligations and measure tablet latency |

## 29. Data-location gate

Selecting Supabase as the architecture does not authorize or require immediate production provisioning in a particular region. Before provisioning production:

1. Review provider and region options in light of server-side customer ID-number handling and the business's privacy/legal-operational obligations.
2. Complete appropriate privacy, retention, access and recovery assessment with the business owner.
3. Measure real Worker tablet latency against candidate Supabase regions, including shop connectivity conditions.
4. If in-country data residency is required, revisit the approved provider/deployment architecture before production; do not silently select a foreign region or assume the current baseline satisfies that requirement.

Local development and architecture work may proceed without deciding production location. This is a production provisioning gate, not a reason to add a second backend now.

## 30. Implementation sequence after architecture approval

1. Establish the approved repository/workspace foundation and React/Vite TypeScript PWA shell, with lint/type/test conventions and no business writes.
2. Configure local Supabase development and repeatable local database/storage setup.
3. Design schema, migrations, RLS, membership, role, session and audit foundations; test direct-access denial early, including scoped ID-number flows and durable terminal operation results.
4. Define versioned operation envelopes, outcomes, canonical payload hashing, durable idempotency results and session/device ordering/dependency rules.
5. Implement pure domain rules and contract tests for money, quantities, credit, discount, cash and conversion.
6. Implement and prove atomic sale, payment, inventory, cash, credit and audit transaction behavior with failure injection.
7. Implement IndexedDB/Dexie stores and durable outbox; prove transaction-before-success, restart recovery and schema upgrade preservation.
8. Implement sync ordering, retry, acknowledgement and projection rebuild/reconciliation; prove duplicate, terminal non-success, unknown-timeout, late-after-close and offline refund behavior.
9. Deliver core Worker flows: open session, cash/card sales, receipts, expenses/emergency stock, repayments, count/Closing Mode, permitted close, deposit and same-day corrections.
10. Add inventory/cash/credit owner review and authorization-controlled adjustment/refund workflows, including bounded offline refund reservations and explicit discrepancy resolution.
11. Deliver Owner views, master data, approvals, stale-data/sync visibility and notifications.
12. Add private evidence upload, metadata linkage, retrieval and recovery behavior.
13. Add reporting definitions, query/index review, drill-down and missing-cost disclosure.
14. Harden security, local data protection, errors, backup/restore, monitoring, operational runbooks and environment migration discipline.
15. Validate the installed PWA on the target Android tablet under offline, restart, storage pressure, update and recovery conditions; complete end-to-end shop acceptance.
16. Complete the data-location gate, privacy/retention confirmation, provider cost review and production readiness review before production provisioning and launch.

The sequence may overlap independent UI and domain work, but do not defer the transaction, authorization, idempotency, local durability, or recovery proofs until after feature completion.

## 31. Architecture acceptance criteria

Implementation may begin when independent review confirms:

1. The Product Specification remains the product authority, and this architecture has no unresolved conflict with its approved cash, stock, credit, session, card, offline, correction/refund, identity, or evidence rules.
2. The modular monolith boundaries, one React/Vite PWA, Supabase/PostgreSQL, Dexie/IndexedDB, Cloudflare Pages, and no separate long-running API server are accepted as the V1 baseline.
3. The trusted write boundary is documented as one PostgreSQL transaction per accepted business operation, with all associated ledgers/audit/idempotency result committed together and acknowledgement only after commit; every submitted command receives a durable result record, may remain Awaiting Dependencies without effects, and ultimately receives durable Accepted, Rejected or Needs Attention status, with no business effects for the latter two.
4. Operation identity, canonical payload conflict behavior, durable retries for every terminal outcome, transient retry before terminal result, session/device sequence and dependency ordering, late synchronization after close, and projection reconciliation are sufficiently defined to implement without duplicate effects or silent mutation.
5. Offline storage distinguishes local durable/pending from server accepted, excludes ID numbers and generic-cached business data, preserves pending operations across restart/update, and clearly states tablet-loss limits.
6. RLS, operation-level authorization, storage authorization, service-role isolation, actor attribution, and direct API bypass testing are required and assigned to the trusted backend boundary.
7. Real database transaction/RLS tests, sync/idempotency tests, browser/PWA tests, target Android validation, and end-to-end acceptance gates are agreed before production.
8. Migration, backup/restore, evidence recovery, monitoring and operational support responsibilities are included in implementation planning.
9. Production Supabase region is explicitly held behind the data-location gate; no production data is provisioned until privacy/location, latency and retention review is complete.
10. The remaining architecture questions below are either decided before the affected implementation work or assigned to the Senior Engineer with a documented decision record. None changes an approved product rule.

## Remaining architecture questions

These are implementation-design choices, not open product rules:

- Exact trusted operation exposure: Supabase RPC/database functions versus a very small set of Edge Function orchestration endpoints, and where elevated privileges are unavoidable.
- Exact invoker/definer security mode and hardened grants/search-path pattern for each operation.
- Exact local device identity/reset policy and how to recognize a replacement tablet without treating device ID as authentication.
- Whether any evidence capture truly needs an offline local file queue; baseline permits business actions offline and attaches evidence later when online.
- Chosen local/staging/production backup retention and recovery objectives, provider plans, monitoring tool, and cost alert thresholds.
- Physical field/table split for customer ID numbers and sensitive-read audit granularity; the access rules, online-only Worker submission, Owner access, and minimum-data selectors are fixed in Sections 15–16.
- Payload-version support window and the concrete policy for a very old pending client after prolonged disconnection.
- Production provider region after the Section 29 gate; measure latency and complete the required business assessment first.

## Executive decision required

No new executive product decision is required to begin architecture implementation planning. Before production provisioning and launch, the business owner must confirm the privacy/retention operational details and participate in the provider/region assessment required by Section 29. Real product catalogue, units, prices, costs, suppliers, opening quantities/credit and cutover values remain deployment inputs under the Product Specification, not architecture blockers.
