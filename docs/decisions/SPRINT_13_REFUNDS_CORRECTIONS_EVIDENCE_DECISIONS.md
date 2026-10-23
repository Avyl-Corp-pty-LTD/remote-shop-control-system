# Sprint 13 — Refunds, Corrections, Evidence & Reporting Decisions

**Status:** Sprint 13 core decisions remain frozen. Sprint 13.1 is accepted. Section 28 records the frozen 13.2A design for independent adversarial design review; no 13.2A implementation or migration is authorized by this record. Section 29 records the 2026-10-20 executive policy amendment approving Sprint 13.2B policies 13.2B-D1 to 13.2B-D4; it authorizes no 13.2B implementation or migration. Sprint 13.2A is CLOSED — VERIFIED — UNCOMMITTED (2026-10-20). Section 30 records the approved 13.2B engineering interpretation of refund authority and execution and the shared stock-overlap correction; 13.2B implementation remains unauthorized.

This record summarizes the approved Sprint 13 architecture for implementation. It records governing invariants; later implementation slices select database details without changing these decisions.

## 1. Scope

Sprint 13 introduces append-only sale corrections and refunds, evidence support, operation-resolution hardening, and reporting updates. Work is delivered in ordered slices. Workstream 13.0A is limited to inventory ledger sequencing, explicit legacy provenance, immutable stock-count watermarks, activation manifest coverage, and proof of count-snapshot consistency. It does not implement sale amendments or change cash, credit, evidence, reporting, or user-interface behavior.

## 2. Immutable-history principle

Accepted business facts remain immutable. Corrections and refunds append canonical events that describe their effect; they do not rewrite original sales, tenders, inventory movements, or credit facts. Historical rows are never assigned invented chronology or provenance.

## 3. Frozen executive decisions

- Original sale facts remain immutable; amendments are append-only.
- User-facing Correction and Refund remain distinct actions over a shared internal amendment event model.
- Sprint 13 mutations are online-only.
- Refunds are Owner-only. Worker corrections are narrow and cannot reduce effective sale value or effective cash tender.
- Partial refunds are supported and constrained by effective tender.
- Credit reductions are immutable, cannot create a negative balance, and do not retroactively erase delinquency episodes.
- Inventory correction restoration is suppressed only when canonical overlap evidence proves that a later stock count already incorporated the effect.
- Operation resolution requires canonical proof. Evidence files are private supplementary material and never constitute business truth.
- Reporting attributes amendment events to their event session.
- Sprint 11.5 activation invariants remain fail-closed.

## 4. Correction and refund vocabulary

A **Correction** appends a permitted change to the effective sale facts under Worker or Owner authority. A **Refund** appends an Owner-authorized return of value, limited by the remaining effective tender capacity. These are distinct user actions and audit meanings even though they share canonical amendment infrastructure.

## 5. `sale_amendments` architecture

The shared internal event model is `sale_amendments`. Amendment rows reference their original sale and preserve immutable event identity, authority, event-session attribution, and the effect needed by downstream accounting and inventory consumers. The original sale and its source rows are not updated. Later slices define concrete columns and commands while preserving append-only history and same-shop identity.

## 6. Worker and Owner authority

Refunds require Owner authority. Worker corrections are limited to the approved narrow correction surface and must not reduce effective sale value or effective cash tender. Owner authority may perform the broader approved correction and refund actions. Existing role, shop, session, and operation identity controls remain authoritative.

## 7. Online-only rule

All Sprint 13 mutations require an online server decision. They are not eligible for offline creation, replay, or local provisional acceptance. Existing offline operation behavior is unchanged.

## 8. Cash custody classes

Refund and correction accounting preserves the existing distinction between cash held in the till, cash held outside the till, and non-cash tender. Only an actual till-custody effect changes canonical cash movements. A refund’s custody class is derived and validated by trusted server logic; client claims do not establish cash truth.

## 9. Effective tender

Refund capacity is calculated from effective tender after accepted amendments, not merely from the original tender. The total refunded amount cannot exceed the available refundable amount for the relevant tender/custody class. Effective tender is a canonical server-derived result; original tender facts remain unchanged.

## 10. Partial-refund rounding

Partial refunds are supported. The canonical refund calculation uses deterministic integer-money arithmetic and cannot exceed the remaining effective tender capacity. The eventual command implementation must apply the frozen rounding rule consistently to the requested partial amount and persist the resulting canonical amount; it must not use floating-point arithmetic or permit cumulative over-refund. This slice does not implement that calculation.

## 11. Credit reduction semantics

Credit reductions append immutable canonical facts against the applicable credit obligation. They cannot reduce an obligation below zero, create store credit, or modify original sale history. Reduction order and remaining obligation are derived from canonical credit facts.

## 12. Delinquency semantics

Accepted credit reductions do not retroactively erase overdue episodes. Delinquency is evaluated under existing episode semantics; a reduction may affect the current outstanding amount but does not rewrite prior delinquency history.

## 13. Inventory sequencing

Physical inventory movements receive database-generated monotonic `ledger_seq` values on new canonical writes. Sequence provenance distinguishes `recorded` movements from `legacy_unsequenced` movements. Legacy rows remain unsequenced with a null sequence; no chronology is inferred from timestamps, IDs, or insertion order. Sequence values are unique and immutable. They establish a comparable database allocation order, not transaction commit order by themselves.

## 14. Count watermark

New canonical stock counts record an immutable watermark and `recorded` provenance. The watermark is the maximum sequenced movement included in the exact expected-stock snapshot used by submission. Historical counts remain `legacy_unrecorded` with a null watermark. Pairing constraints reject inconsistent provenance/value combinations.

## 15. Stock overlap proof

Correction restoration may be suppressed only when trusted server logic proves overlap from canonical count and inventory provenance. A recorded count watermark and sequenced movements supply the ordering basis. Legacy unsequenced movements or unrecorded counts cannot prove chronology and must fail closed where overlap cannot otherwise be established. Timestamp proximity is not proof.

## 16. Operation-resolution taxonomy

Operation resolution relies on canonical durable evidence of the operation’s business effects and identity. A resolution outcome cannot be inferred solely from a client response, local state, or supplementary evidence. Ambiguous or unsupported cases remain unresolved or fail closed according to the existing operation contract. Resolution implementation is outside 13.0A.

## 17. Evidence architecture

Evidence is private, access-controlled, and supplementary. It may explain or support an amendment, but it is not a source of sale, tender, inventory, credit, or operation truth. Evidence association must preserve shop ownership and the relevant canonical event identity.

## 18. Reporting and event-session semantics

Amendments are attributed to the session in which the amendment event occurred, while references retain the original sale identity. Reporting must distinguish original event facts from later amendments and derive effective values from canonical events. Existing reports remain unchanged until their designated Sprint 13 slice.

## 19. Lock-order principles

Implementations retain established shop, session, operation, and sorted-product lock ordering. Inventory count submission and all physical inventory writers must serialize through the compatible session boundary before product locks and movement insertion. Database sequence allocation alone is not a substitute for this boundary. New multi-entity operations follow the repository’s canonical lock order and avoid introducing lock cycles.

## 20. Read-model consumer obligation

Before changing effective sale, tender, credit, or inventory semantics, each consumer of the affected canonical facts must be registered and either updated or explicitly shown not to consume those facts. This includes balance readers, reconciliation, operation status, closing, owner dashboards, and exports as applicable. 13.0A keeps public reader payloads unchanged unless trusted server-side verification requires otherwise.

## 21. Activation and manifest obligation

Sprint 11.5 capability and activation checks remain fail-closed. New critical constraints and required nullability are added through existing manifest conventions without weakening or renumbering CK1–CK23. Existing activated shops are not reactivated merely to update a version label. Capability assertions must detect missing or weakened new protections.

## 22. Mutation-test philosophy

Tests must distinguish the required invariant from a known broken mutation. Coverage includes fabricated legacy chronology, caller-supplied or mutable sequence values, inconsistent count watermarks, races between count submission and physical writers, weakened activation manifests, and watermark/expected-snapshot divergence. Concurrency tests use transaction barriers or equivalent coordination, not timing sleeps.

## 23. Workstream sequence

13.0A establishes the inventory sequencing and count watermark foundation. Later Sprint 13 slices build on that foundation for sale amendments, corrections and refunds, credit reductions, evidence and operation resolution, and reporting. This ordering does not authorize pulling those later behaviors into 13.0A.

## 24. Implementation preconditions

Before implementation, inspect the actual schema, lock architecture, all physical inventory writers, count expected-quantity calculation, immutability guards, activation manifests, and existing tests. Additive migrations must preserve historical provenance and existing behavior. Each subsystem is reported only after focused tests, invariant verification, and adversarial review.

## 25. Accepted bounded residuals

Legacy inventory movements and counts lack proven sequence/watermark history and remain explicitly unproven. Where future correction-overlap logic needs that missing proof, it fails closed. The database sequence does not by itself prove commit order. Supplementary evidence does not establish business truth. These limitations are bounded and do not authorize fabricated history.

The activated cash-session basis has a confirmed pre-existing float-anchor defect: when opening float is the anchor, that anchor session's own cash movements are omitted from a later carried basis. It remains unfixed in 13.0A and is a required remediation before 13.0C uses that basis for correction/refund decisions.

## 26. Out of scope for 13.0A

Sale amendments, correction commands, refunds, cash correction/refund movement types, effective tender implementation, credit reductions, delinquency changes, evidence storage, operation-resolution changes, reporting changes, user-interface work, and any reactivation of existing shops are outside this workstream.

## 27. Sprint 13.1 — Evidence Foundation (Corrected Frozen Candidate)

**Design state:** Final corrected candidate for focused independent design re-review. This section records the Sprint 13.1 evidence architecture; it does not authorize feature implementation, a migration, UI work, or refunds. It supersedes the general evidence statements in §16–17 only where this section is more specific. The rest of the Sprint 13 decisions remain in force.

### 27.1 Repository and canonical truth

Supabase Postgres/Auth remains the authority for shops, memberships, operations, sale amendments, deposits, purchases, receipts, and evidence metadata. Private Supabase Storage is the byte store. Existing financial, cash, credit, inventory, and operation ledgers remain the sole canonical source for business facts. An evidence file, its metadata, review state, or hash cannot create or alter a financial fact.

The repository currently has 87 migration files on disk: 83 at the baseline commit plus four existing, uncommitted Sprint 13 migrations. Sprint 13.1 adds none. The evidence migration must be additive, preserve the existing uncommitted Sprint 13 work, and must not rewrite or backfill activated financial history.

### 27.2 V1 architecture and excluded ingress

The V1 bucket is `shop-evidence`, private, with an 8 MiB limit and exactly `image/jpeg`, `image/png`, and `application/pdf` allowed. The evidence client uses the normal authenticated Supabase Storage object endpoint and an INSERT policy. Upload overwrite is disabled.

V1 excludes S3-compatible access, signed upload URLs, TUS/resumable upload, generic service uploads, and an Edge upload proxy. The local implementation config must set `[storage.s3_protocol] enabled = false` (or the exact supported equivalent). Hosted activation must inventory Storage credentials and ingress and prove that no unintended S3 credentials, service upload path, or alternate evidence ingress exists. The decision-phase spike used an isolated copied config with S3 disabled; the repository config was not changed.

The implementation/activation gate is behavioral as well as configurational: under the production configuration, verify that the S3-compatible endpoint cannot be used for evidence ingress, read, or list. A disabled config value alone is insufficient proof.

There is exactly one Edge action in the foundation: finalize evidence. It accepts a request body containing `evidence_id` only, validates the authenticated caller, reads only the immutable path from the intent, inspects those bytes, and submits observations through a narrow database finalization RPC. It exposes no download, list, delete, upload, generic Storage proxy, or metadata mutation operation.

Retrieval uses an authenticated Storage read under an exact per-object SELECT policy. There is no download Edge proxy and no signed download URL in V1. `evidence_retrieval_handle(evidence_id)` authenticates the caller, checks current read authority, and returns only the exact path/handle. The actual Storage request independently evaluates its SELECT policy.

### 27.3 Versioned kind registry and canonical subject map

The immutable registry key is `(kind_code, kind_version)`. A registry row contains its one canonical subject type, allowed operation types, review requirement, evidence-set semantics, and V1 content-policy reference. Registry rows cannot be updated or deleted. A change to subject type, operation compatibility, review requirement, or set semantics requires a new version; historical evidence keeps its original version and semantics.

V1 has one canonical subject type per kind:

| Kind, version 1                | Exactly one subject type | Operation compatibility                                                                                     |
| ------------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `correction_support`           | `sale_amendment`         | Accepted `sale.correct` amendment only                                                                      |
| `deposit_slip`                 | `bank_deposit`           | `bank_deposit.record`                                                                                       |
| `supplier_invoice`             | `purchase`               | Supplier-backed `purchase.record` only; `supplier_id` must be present                                       |
| `supplier_receipt`             | `receipt`                | Supplier-backed `purchase.receive`                                                                          |
| `operation_resolution_support` | `operation`              | Only operation types explicitly listed in this registry version and supported by the later resolution slice |

The registry may not express alternative subjects for one kind. A future pre-command workflow that needs an operation subject gets a distinct operation-bound kind/version. Future card-refund evidence is compatible with this model; its owning slice must define a new kind/version and its canonical subject before use.

### 27.4 Typed subject binding and provenance constraints

Evidence rows use one-of typed UUID columns: `operation_subject_id`, `sale_amendment_subject_id`, `bank_deposit_subject_id`, `purchase_subject_id`, and `receipt_subject_id`. Enforce `num_nonnulls(...) = 1` and a deterministic CHECK (or generated subject category) tying the populated column to the canonical subject type from the kind registry. Do not accept arbitrary independent `subject_type` and `subject_id` strings. For the selected subject category, a separate category-specific CHECK requires every column in that category's complete provenance tuple to be non-null. This explicit completeness check is mandatory; a composite FK under `MATCH SIMPLE` is not sufficient because nullable child columns can bypass the FK comparison. The preferred pattern is one-of subject CHECK + per-category provenance completeness CHECK + composite FK. `MATCH FULL` may supplement this only if it enforces the same invariant cleanly.

Every subject FK includes `shop_id`. Evidence also binds to the source operation and event session where the selected kind requires them. Those values and the subject actor are derived from the canonical source row, not accepted as independent client facts. Uploader identity is stored separately from the actor who created the financial source event.

The current cumulative schema has `operations_amendment_provenance_unique` on `(shop_id, operation_id, shop_session_id, actor_user_id, actor_role)`. The following narrow additive unique keys are needed to make each typed evidence FK prove that the subject ID, operation, event session, and source actor belong to the same canonical row:

- `sale_amendments`: `(shop_id, id, operation_id, event_session_id, actor_user_id, actor_role)`. Existing keys do not tie an amendment ID to all event provenance columns for a composite evidence FK.
- `bank_deposits`: `(shop_id, id, operation_id, shop_session_id, actor_user_id)`. The current composite key also includes `amount_cents`; evidence must not duplicate that accounting fact merely to satisfy a foreign key.
- `purchases`: `(shop_id, id, operation_id, shop_session_id, actor_user_id)`. The current primary/operation keys do not provide this exact target key.
- `receipts`: `(shop_id, id, operation_id, shop_session_id, actor_user_id)`. The current `(shop_id, id, purchase_id)` key does not prove receipt operation provenance.

For `operation_subject_id`, the canonical provenance tuple is `(shop_id, operation_subject_id, shop_session_id, source_actor_user_id, source_actor_role)`, mapped to the repository operation key `(shop_id, operation_id, shop_session_id, actor_user_id, actor_role)`; require `operation_subject_id = operation_id`. Its complete tuple must be non-null. The existing operation provenance unique key is the target.

The evidence-row completeness CHECKs therefore require these exact non-null child tuples when their category is selected: sale amendment `(sale_amendment_subject_id, operation_id, event_session_id, source_actor_user_id, source_actor_role)`; bank deposit `(bank_deposit_subject_id, operation_id, shop_session_id, source_actor_user_id)`; purchase `(purchase_subject_id, operation_id, shop_session_id, source_actor_user_id)`; receipt `(receipt_subject_id, operation_id, shop_session_id, source_actor_user_id)`; operation `(operation_subject_id, operation_id, shop_session_id, source_actor_user_id, source_actor_role)`, with `operation_subject_id = operation_id`. `shop_id` is part of each corresponding FK tuple. No conditional child column needed by its selected FK may be NULL.

These constraints are additive and must enter the normal activation/capability manifest checks. Supplier identity is reached through the canonical purchase/receipt relationship; evidence metadata must not duplicate supplier names or change supplier/purchase truth. Every category-specific CHECK must explicitly require its listed tuple, not merely rely on the associated FK.

### 27.5 Evidence metadata and object path

The evidence metadata row stores at least: `evidence_id`, `shop_id`, typed subject columns, `operation_id`/`event_session_id` when required, `kind_code`, `kind_version`, fixed bucket, exact immutable object path, declared and detected content types, verified byte size, SHA-256, Storage object ID, Storage version/ETag identity when stable, uploader actor type, uploader auth/profile user ID, uploader membership provenance, creation/finalization timestamps, current lifecycle state and `transition_seq`, and finalizer provenance. Binary bytes are never stored in Postgres.

V1 does not store the original filename. If a later UX need justifies it, it is optional display metadata only, size-limited and sanitized; it is never authorization input. No customer identity, supplier/customer name, phone, identity number, amount, or readable description appears in the object path.

The server generates `v1/<shop_uuid>/<evidence_uuid>/<object_uuid>`. No extension is required. The exact path is persisted at intent creation, is unique, and is immutable. A path is opaque but is not authorization.

### 27.6 Lifecycle and Owner review

Lifecycle states are exactly `PENDING_UPLOAD`, `COMMITTED`, `EXPIRED`, `INVALID`, and `REVOKED`. The only transitions are:

- `PENDING_UPLOAD → COMMITTED`
- `PENDING_UPLOAD → EXPIRED`
- `PENDING_UPLOAD → INVALID`
- `COMMITTED → REVOKED`

There is no durable `UPLOADED` state and no active V1 `SUPERSEDED` state. Object presence while pending is an external observation, not a usable lifecycle state. A replacement-capable future kind must add an explicit replacement relation in its own reviewed migration.

Lifecycle ordering uses a per-evidence `transition_seq`, never timestamps. State changes are RPC-controlled and append an immutable transition audit fact. The evidence row’s current state/sequence is a transactionally maintained projection of that sequence; no alternate client write path exists.

Owner review is separate and append-only: no review row means `UNREVIEWED`; otherwise the evidence’s latest `review_seq` is `ACCEPTED` or `REJECTED`. Review is OWNER-ONLY. To append a review, the caller must be authenticated, hold CURRENT ACTIVE Owner membership in `evidence.shop_id`, and the evidence must be `COMMITTED` and not `REVOKED`. The decision must be exactly `ACCEPTED` or `REJECTED`, and a review reason/code is required. A Worker cannot review; a revoked Owner cannot review. The original uploader or source-event actor need not remain active: an active Owner may review committed shop history after either has been revoked, without changing their provenance. `review_seq` is allocated deterministically while holding the evidence row lock. Newer review decisions supersede only an earlier decision for the same evidence record. Current V1 does not require `ACCEPTED` for eligibility. An explicit current `REJECTED` review makes that item ineligible; it does not rewrite lifecycle or erase history. A future kind may require acceptance by setting that rule in a new registry version.

Revocation is OWNER-ONLY. The caller must be authenticated and hold CURRENT ACTIVE Owner membership in `evidence.shop_id`; the evidence must currently be `COMMITTED` and not already `REVOKED`. A required reason code/text is recorded with the append-only `COMMITTED → REVOKED` transition. Workers, uploaders solely by virtue of being uploaders, and revoked Owners cannot revoke. Revocation preserves the evidence row, bytes, and review history; it never deletes the object. `REVOKED` remains auditable but cannot satisfy a new evidence requirement or be newly retrieved by ordinary users. Revocation does not unwind or reverse a business event that relied on the evidence at command time; later operation resolution may inspect its history, but revocation itself is not a financial reversal.

Narrow RPCs equivalent to `review_evidence(...)` and `revoke_evidence(...)` derive the actor from `auth.uid()`, shop from canonical evidence metadata, and current membership server-side. They lock the evidence row before checking state or allocating a review sequence. They accept no caller-declared role, shop, uploader, or source-actor provenance. Both are authenticated-user paths only; service-role direct writes or invocation cannot bypass these invariants. A separately reviewed internal administrative path is out of V1.

Absence, pending, invalid, expired, revoked, and rejected-review states remain distinct. Missing evidence is no row; rejected review is a recorded decision; `INVALID` is failed verification; `EXPIRED` is an unusable pending intent; `REVOKED` is committed history no longer eligible.

### 27.7 Upload intent and Storage INSERT policy

The authenticated caller requests an intent. A narrow database RPC verifies current authority, canonical subject, operation type, shop, session provenance where applicable, kind version, and uploader. Workers may request only evidence for an operation/task they were authorized to perform and, for worker-originated source events, must be the source actor. An active Owner may attach shop-owned evidence to a valid source event. V1 has no generic internal/service upload authority.

The idempotency key is `(shop_id, uploader_user_id, request_id)`. Repeating the same key and immutable binding returns the same intent. Reusing that key with a changed subject, operation, event session, kind/version, or binding conflicts. Hash is not part of intent binding.

The INSERT policy calls a pinned `SECURITY DEFINER` helper equivalent to `private.evidence_upload_allowed(bucket_id, object_name)`. It requires bucket `shop-evidence`, the exact path from a matching `PENDING_UPLOAD` intent, unexpired intent, `uploader_user_id = auth.uid()`, active current membership, and valid subject/shop/operation binding. There is no broad authenticated INSERT policy. The intent path is the only client upload target; upsert is false.

Expired intents never resurrect. A lost upload response is resolved by checking the exact existing path and retrying finalization; it does not create a second object or intent. A retry with a different request key is a new intent and path. Any `PENDING_UPLOAD` row with `expires_at <= current time` is ineligible even if its `EXPIRED` transition has not yet been materialized. The finalization attempt or trusted cleanup/candidate-marking RPC may materialize `PENDING_UPLOAD → EXPIRED`; both lock the evidence row and append exactly one transition. Correctness never depends on cleanup timing.

### 27.8 Finalizer identity and trusted boundary

The Edge function receives the user JWT in `Authorization`; the platform validates it (`verify_jwt` remains enabled). The handler obtains the initiating user from verified Auth claims, not from the request body. The client body is exactly `{ "evidence_id": "…" }`.

The handler obtains the immutable intent/path through a narrow authorized database read, downloads only that path from private Storage using the server-only privileged client, counts and hashes the actual bytes, detects the actual format, checks basic structure, and compares the detected format with Storage’s declared MIME. It sends the verified user ID plus observations (object ID, version/ETag, actual byte size, SHA-256, detected format) to a narrow finalization RPC. It does not send client-supplied shop, subject, kind, operation, bucket, path, hash, size, or MIME values.

The database independently derives bucket, path, shop, kind/version, typed subject, operation, event session, uploader, and canonical source actor from immutable metadata and composite FKs. It verifies the asserted Edge user equals the stored uploader and has current authority; verifies a Storage row exists at the stored exact path; and compares object ID, owner, version/ETag, size, and declared MIME against the Edge observations. It commits `COMMITTED` only after all checks pass. The database trusts the byte hash and detected-format observations only from the privileged finalizer boundary; it does not pretend Postgres independently inspected the Storage bytes.

The finalization RPC is executable only by the server-privileged Supabase role/key, with `SECURITY DEFINER`, fixed `search_path`, explicit ACLs, and direct metadata-table DML revoked from client roles and from the server role where feasible. Authenticated/anonymous clients cannot call it or mutate evidence metadata. The local spike proved the current secret-key/service-role path could read exact Storage bytes and call a service-only RPC, while a direct authenticated RPC call returned 403; the RPC independently rejected uploader and content-type mismatches.

The database recognizes the privileged server role, not a cryptographic Edge function name. The trusted-service contract is therefore: the sole application service path for this evidence flow is the finalize-only Edge function; its privileged client remains server-only; activation inventories all functions and credentials; and no generic service upload or alternate finalize path is provisioned. This is an explicit trust boundary, not a custom token subsystem. A local Edge function was not built or invoked in this phase; its verified-header extraction and request-shape check are implementation acceptance tests, not a new architecture decision.

### 27.9 Byte validation and hash meaning

The bucket accepts exactly JPEG, PNG, and PDF with a maximum of 8,388,608 bytes. The finalizer validates exact downloaded byte size, SHA-256, detected format, basic structural validity, and declared-MIME/detected-format equality. It does not trust extensions or browser MIME declarations. HEIC and executable/arbitrary content are excluded.

PDFs remain untrusted documents. V1 makes no claim that a PDF contains no active content. Best-effort denylist checks for JavaScript, `OpenAction`, `Launch`, and `EmbeddedFile` may be hardening, not a safety guarantee. PDF content is handled/downloaded safely and is not treated as active trusted content.

SHA-256 proves byte identity and assists duplicate detection only. It does not prove truthfulness, origin, authorship, or authenticity of the represented business fact.

### 27.10 Retrieval and read authority

Storage SELECT is per object and per reader. Its helper maps `(bucket_id, name)` to exactly one committed evidence row, checks `COMMITTED`, not `REVOKED`, active membership, and current reader authority. It never grants access merely because a caller is a member of the shop.

- Owner: may read all committed evidence in the Owner’s currently active shop.
- Worker: “own evidence” means `evidence_records.uploader_user_id = auth.uid()` AND current active Worker membership in the evidence shop. It does not mean the source sale/purchase/operation actor or current assignee. A Worker who performed a purchase does not gain access to evidence later uploaded by an Owner. A Worker may read their own committed evidence while active; another Worker may not.
- Other Worker, cross-shop member, revoked member, and anonymous caller: denied.
- A revoked Worker loses access immediately. A later active membership is evaluated as current authority; no historical membership alone grants access.

If a Worker uploaded evidence and their membership is later revoked, that Worker’s read is denied. Evidence remains shop history and remains readable by current active Owners; uploader provenance is unchanged.

The evidence metadata table is not directly readable by anon/authenticated roles. Retrieval handles expose only the exact path needed for a Storage fetch and can append an access-handle audit fact. Direct Storage SELECT RLS independently authorizes the actual read and filters list results per object; the UI is not a security boundary. Evidence audit/state/review history is no more broadly readable than the corresponding evidence metadata: no anonymous or cross-shop read, and no Worker read of another user’s evidence audit. Routine client-facing audit responses do not expose object paths, SHA-256 values, signed URLs, or server credential details. V1 has no broad authenticated SELECT, UPDATE, or DELETE policy.

### 27.11 Financial integration, optional evidence, and set semantics

Current `sale.correct`, bank deposit, purchase, and receipt flows remain optional-evidence flows. Evidence attachment does not change their authority, idempotency, accepted state, amounts, tender, cash position/basis, inventory, credit, reconciliation, or historical event semantics. An attachment after an accepted event is a separate supplementary record; it cannot semantically mutate or re-accept the financial event.

All V1 kinds are supplemental or independent observations. There is no newest-file-wins selector. Eligibility evaluates the complete relevant set under the immutable kind/version rules:

- An older committed item remains eligible when a newer item is pending.
- A rejected review applies to that evidence item only; insertion time does not reject older valid evidence.
- Multiple committed pages/items remain in the set.
- A revoked item remains audit history but is not currently eligible.
- Future supersession requires a new explicit replacement relation and new design/version.

A single evidence row binds to one canonical subject and at most one operation. It contributes once to one exact `(shop, operation, kind_code, kind_version)` evidence set. It cannot be reused across unrelated financial operations or facts. V1 does not define multi-slot reuse.

Future required-evidence commands keep the same operation ID and semantic request hash while `operations.state = 'awaiting_dependencies'`. Evidence IDs are not added to the original command’s semantic hash. The command queries by shop, operation, immutable kind/version, and eligible state; it creates no financial effects until the required evidence set is eligible. A late attachment cannot retroactively satisfy an already accepted financial event.

Because Storage cannot join the Postgres transaction, required evidence is finalized and committed first. The financial command then reads and locks the eligible committed set in its own transaction. If the set is missing, pending, expired, invalid, rejected under the applicable rule, revoked, wrong-shop, wrong-operation, wrong-kind, or backed by a missing/replaced object, the operation remains `awaiting_dependencies` with the same operation ID/hash and no financial effect.

### 27.12 Financial consumer registry

Optional evidence is supplementary and must have zero effect on these 13.0 financial/business consumers: effective sale reads, effective tender reads, cash position, cash basis, inventory balance, stock count, reconciliation, credit reads, deposit accounting, and purchase accounting. Evidence UI/read surfaces are separate consumers.

The implementation test suite must compare each canonical output before/after evidence insertion, upload, commit, review rejection, and revocation. These differences must be exactly zero for financial/business outputs; only evidence-specific surfaces may change.

### 27.13 Subject-specific use and future compatibility

- **Correction:** `correction_support` is optional and binds to an existing `sale_amendment`. It does not change `sale.correct` authority or make evidence required retroactively.
- **Deposit:** `deposit_slip` binds to the canonical `bank_deposit`, its operation/session/source actor, and shop. It is proof only; deposit accounting remains in the deposit/cash ledgers.
- **Purchase/supplier:** `supplier_invoice` binds to the supplier-backed purchase; `supplier_receipt` binds to the canonical receipt and its purchase/supplier relationship. These kinds do not apply to Worker emergency purchases without canonical supplier identity. If evidence is later needed for emergency local purchases, the owning slice must define a distinct kind/version such as `emergency_purchase_receipt`. Evidence does not change purchases, receipts, inventory, or cash.
- **Card refund:** future terminal reference or evidence rules are owned by the refund slice. A post-refund terminal image/PDF may have a new kind/version bound to the refund amendment; pre-command proof, if needed, must use a distinct operation-bound kind/version. This slice implements no card-refund behavior.
- **Operation resolution:** `operation_resolution_support` can bind to the operation for later proof-backed 13.3 work, but never determines operation business effects by itself. Canonical durable database effects remain the resolution truth.

### 27.14 Lock order and concurrency

Evidence lock order is `shop/membership → operation claim/row when required → session when required by that operation flow → canonical subject → evidence rows sorted by evidence_id → review row/state sequence`. Finalization, review, revocation, expiry materialization, and cleanup candidate marking lock the evidence row `FOR UPDATE`; review sequence allocation and transition sequence allocation occur under that lock. A future required-evidence consumer locks eligible evidence rows `FOR SHARE` in sorted ID order. Sprint 13.1 introduces no product, cash, or inventory locks.

Repository inspection found that current `private.begin_operation` takes active membership share and the operation advisory/row lock before `sale.correct` takes its session lock. That existing order is authoritative: operation-backed flows use membership → operation → session → subject → evidence. An independent evidence path that has no operation claim may omit the operation lock; it must not lock a session and then wait for an operation. The finalizer and revocation paths must not acquire operation/session locks after their evidence-row lock. Post-event evidence attachment normally needs no session lock; its event session is source provenance, not a new active session claim. The implementation must map every path onto this graph and use deterministic barrier tests to prove there is no reverse wait edge.

Deterministic race cases: same intent key/same binding; same key/changed binding; same evidence finalized twice; same ID with changed observations/hash; one path contended by incompatible intents; financial command racing finalization; uploader membership revoked while upload/finalization is in flight; Owner review racing eligibility; and revocation racing retrieval. Use transaction barriers or explicit locks, never correctness sleeps.

### 27.15 Idempotency, split-brain, and orphan cleanup

Intent identity is `(shop_id, uploader_user_id, request_id)` plus immutable binding. Same key/binding returns the same intent; changed binding conflicts. Hash is not part of intent identity. One path is immutable, and overwrite is disabled. Expired intents never resurrect; retry uses a new request key.

Repeated finalization of the same committed evidence and same observations returns the same deterministic result. Same evidence ID with changed binding or hash conflicts. A repeated upload response loss is recovered by reading the exact existing object and retrying finalization.

Eligibility is fail-closed:

- Pending metadata with no object: ineligible.
- Pending metadata plus object: still ineligible until finalization.
- Committed metadata plus exact matching object identity: eligible subject to kind/review rules.
- Committed metadata with missing object row, changed ID/path/version/ETag/owner/size/type, or mismatched hash observation: unavailable/integrity failure and ineligible.
- Object without matching evidence metadata: orphan, never attachable.

The Storage schema is not transactionally coupled to Postgres. The finalizer compares its byte observations to the exact `storage.objects` row in the database transaction. Future required-evidence consumers re-check committed object identity against current Storage metadata and fail closed if it is absent or changed. Optional evidence never changes current financial commands, even when its object is unavailable.

If the platform identity field selected for an object (version, ETag, or another verified stable identity) is NULL, missing, unstable, or unavailable where current identity is required, finalization/eligibility fails closed. Implementations may select the most stable identity tuple verified for the platform, but must never skip a missing identity comparison and treat it as success.

A transient Storage/network/database failure leaves the intent pending for deterministic retry until expiry. A permanent byte/format/binding failure records `INVALID` with a reason and transition sequence. A missing object remains pending until retry or expiry; it never becomes eligible. Expiry is terminal. Cleanup is considered only after the row is terminally unusable or an object is proven orphaned.

Application users cannot delete committed evidence. Pending/invalid/expired or metadata-less orphans may be handled only by a separate trusted operator tool. A database cleanup RPC returns exact `(bucket,path,reason)` candidates that are not committed, terminally unusable/expired, and older than a configured cleanup threshold; metadata-less objects qualify only through a bounded orphan anti-join and server-generated path validation. The operator tool accepts no arbitrary bucket/path and deletes only returned candidates. Failures are retryable. Cleanup is not accounting correctness; committed deletion and retention policy remain deferred to Sprint 14.

### 27.16 Privacy and audit

The bucket is private; no public URL, public indexing, anonymous access, or broad authenticated list/read is allowed. Paths use opaque UUIDs and omit filenames, PII, names, and amounts. Database metadata exposure is minimal. Retrieval uses an exact authorized path with short-lived request context and Storage reauthorization.

Audit facts include intent initiator/user/membership, shop, kind/version, canonical subject, operation/session, path/object identity, verified size/type/hash, lifecycle transition sequence, review sequence/actor, finalization time, and finalizer service/function version. General logs redact object paths and never log bytes or sensitive filenames. A retrieval-handle audit records handle issuance, not proof that a subsequent GET completed; Storage access logs, where available, remain separate observations.

### 27.17 Capability manifest

Activation must assert all of the following and fail on missing or weakened semantics:

- `shop-evidence` exists, `public=false`, `file_size_limit=8388608`, and exact MIME set; local S3 protocol is disabled and hosted ingress/credential inventory has no alternate path.
- Production activation behaviorally verifies the S3-compatible endpoint cannot be used for evidence ingress, read, or list; config text alone is not sufficient.
- Evidence/registry/review/transition ACLs deny direct anon/authenticated DML; direct service-role table DML is denied where feasible.
- Typed one-of CHECK, subject-category tie, all shop-inclusive composite FKs, exact source provenance unique constraints, unique immutable object path, and unique `(shop,uploader,request_id)` exist.
- Kind registry has immutable version rows, no UPDATE/DELETE, and evidence retains `(kind_code,kind_version)`.
- Lifecycle domain contains exactly the five V1 states; transition trigger enforces only the four allowed edges and monotonic per-evidence `transition_seq`; no `UPLOADED` or active `SUPERSEDED` state exists.
- Review rows are append-only, per-evidence sequences are monotonic, and no global latest-evidence selector is used.
- `review_evidence` and `revoke_evidence` have exact authenticated invocation posture; anonymous invocation is denied; Worker review/revocation and revoked-Owner review/revocation are denied. Their owner, `SECURITY DEFINER`/`INVOKER` posture, pinned `search_path`, ACL, normalized function fingerprint, and lifecycle transition guard are asserted. No service-role direct table write or unreviewed service bypass is allowed.
- Evidence audit/state/review history ACL is no broader than evidence metadata; no routine client response exposes path, hash, signed URL, or credential details.
- Storage INSERT policy has the normalized expected helper expression; SELECT policy is the exact per-object/per-reader helper; no broad authenticated SELECT; no UPDATE/DELETE policy.
- Upload/read helpers and finalizer/retrieval/cleanup RPCs have expected owner, `SECURITY DEFINER` status where required, fixed `search_path`, grants/revokes, normalized body fingerprints, and only the intended execution roles.
- Finalizer RPC is service-only; client roles cannot execute it or mutate evidence metadata. The helper/finalizer body independently checks current caller/uploader, shop, subject, operation, expiry, object path and identity.
- Required-evidence eligibility checks current Storage object presence and identity. A weakened helper that merely checks committed metadata fails.

### 27.18 Mutation matrix

| Mutation                                                               | Required discriminating failure                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| E-M1 cross-shop metadata binding accepted                              | Composite shop FK / intent authorization test fails mutation             |
| E-M2 pending evidence treated as committed                             | Pending-with-object requirement fixture remains ineligible               |
| E-M3 committed subject changed                                         | Immutability trigger/ACL test rejects update                             |
| E-M4 committed Storage path changed                                    | Immutable unique path test rejects update                                |
| E-M5 anonymous/authenticated broad Storage read                        | Manifest and direct cross-worker/list tests fail                         |
| E-M6 evidence reused across incompatible operations                    | Binding/compatibility test rejects second operation                      |
| E-M7 missing object finalized                                          | Finalizer object lookup returns failure                                  |
| E-M8 wrong object path finalized                                       | Stored-path-only lookup rejects it                                       |
| E-M9 forbidden MIME accepted                                           | Bucket and finalizer content-type tests fail                             |
| E-M10 object above 8 MiB accepted                                      | Exact boundary fixture rejects it                                        |
| E-M11 latest-only selector masks older valid evidence                  | Older committed + newer pending/rejected fixture fails selector mutation |
| E-M12 registry row UPDATE allowed                                      | Immutable registry trigger/manifest fails                                |
| E-M13 evidence kind version removed/replaced                           | Historical semantics/FK fixture fails                                    |
| E-M14 SELECT checks only shop membership                               | Cross-worker and pending/revoked object tests fail                       |
| E-M15 INSERT ignores expiry                                            | Expired intent upload test fails                                         |
| E-M16 INSERT ignores uploader                                          | Same-shop wrong Worker upload test fails                                 |
| E-M17 committed metadata with missing object eligible                  | Required-evidence fixture fails closed                                   |
| E-M18 changed Storage identity remains eligible                        | Version/ETag/object-ID mismatch fixture fails closed                     |
| E-M19 optional evidence changes financial/read-model output            | Differential consumer suite detects any delta                            |
| E-M20 Worker allowed to review their own evidence                      | Owner-only authority test rejects Worker review                          |
| E-M21 Worker allowed to revoke their own evidence                      | Owner-only authority test rejects Worker revocation                      |
| E-M22 revoked Owner allowed to review                                  | Current-membership review test rejects it                                |
| E-M23 revoked Owner allowed to revoke                                  | Current-membership revocation test rejects it                            |
| E-M24 Worker read uses source-operation actor instead of uploader      | Owner-uploaded-on-Worker-event fixture denies that Worker                |
| E-M25 revoked Worker reads previously uploaded evidence                | Current-membership Storage read test denies it                           |
| E-M26 purchase subject populated with NULL `operation_id`              | Category provenance CHECK rejects the row                                |
| E-M27 receipt subject populated with NULL `shop_session_id` provenance | Category provenance CHECK rejects the row                                |
| E-M28 deposit subject populated with NULL source actor                 | Category provenance CHECK rejects the row                                |
| E-M29 sale amendment subject populated with NULL operation provenance  | Category provenance CHECK rejects the row                                |
| E-M30 complete provenance tuple points to another shop/subject         | Shop-inclusive composite FK rejects the row                              |
| E-M31 Storage INSERT ignores active membership                         | Denied upload leaves no object                                           |
| E-M32 Storage INSERT accepts an arbitrary same-shop path               | Denied upload leaves no object                                           |
| E-M33 finalizer RPC is granted to `authenticated`                      | ACL manifest and direct invocation test fail                             |
| E-M34 S3-compatible evidence ingress/read/list remains usable          | Behavioral activation gate fails                                         |
| E-M35 signed-upload path is introduced                                 | Architecture/capability assertion fails                                  |
| E-M36 TUS/resumable path is introduced                                 | Architecture/capability assertion fails                                  |
| E-M37 operation subject is populated with NULL required provenance     | Category provenance CHECK rejects the row                                |

### 27.19 Failure-learning matrix

| Failure pattern                                      | Prevention                                                                                             | Discriminating test                                                                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate canonical fact                             | Evidence contains no amounts or accounting effects; ledgers remain canonical                           | Compare financial outputs before/after all optional evidence state changes                                                                  |
| Late child/late attachment changes a committed event | Attachments are separate supplementary records; required proof is checked before command acceptance    | Attach after accepted event; assert operation/ledger result unchanged; future required command remains awaiting dependencies until eligible |
| Absence collapsed into rejection/expiry/revocation   | Distinct record, lifecycle, and review domains                                                         | Fixtures for missing, pending, invalid, expired, rejected review, and revoked                                                               |
| Latest-only selector masks valid earlier proof       | V1 set semantics are supplemental/independent; evaluate all evidence                                   | Older committed plus newer pending/rejected/revoked items                                                                                   |
| Trusted-writer bypass                                | Finalizer-only Edge boundary, service-only RPC, immutable binding and current authority checks         | Direct user RPC denied; service assertion mismatch and wrong object fail                                                                    |
| RLS differs from service path                        | Revoke direct DML; narrow service RPC; manifest and adversarial service tests                          | Same path through user/Owner/other Worker/anonymous/service credential                                                                      |
| Storage/Postgres split-brain                         | Store object ID/path/version/ETag/size/type/hash and re-check current object                           | Missing row and changed identity both fail eligibility                                                                                      |
| Function ACL reset                                   | Explicit REVOKE/GRANT in migration and ACL manifest checks                                             | Replace function body, inspect ACL, and invoke as each role                                                                                 |
| Manifest present but semantically weakened           | Fingerprint normalized expressions and critical function body; mutation fixtures prove behavior        | Replace helper with shop-only predicate and require activation/test failure                                                                 |
| Error without safe cleanup                           | Finalize transaction rolls back to pending/invalid; exact candidate cleanup only after terminal expiry | Fail after upload, retry, verify no committed row/orphan binding; cleanup only exact eligible candidate                                     |
| Presence mistaken for semantic validity              | Finalizer inspects bytes and compares detected type to declaration                                     | Valid MIME header with nonmatching bytes is rejected at finalization                                                                        |

### 27.20 Migration and test plan

No Sprint 13.1 migration is created in this phase. After re-review, implementation is one additive evidence migration (or explicitly split additive migrations) that adds the immutable kind registry, typed evidence metadata/provenance keys, transition/review records, exact bucket row/config, helpers/RPCs, Storage policies, immutability guards, and manifest checks. It does not change 13.0 command requirements, add refund behavior, edit activated financial rows, or rewrite historical facts.

The focused suite must cover fresh reset at the then-current migration count; bucket capability assertions; exact Storage insert/read/list/update/delete behavior; kind immutability and subject FK/cross-shop failures; all lifecycle/review states; intent/finalize idempotency; byte size/type/hash/structure; Owner/Worker/revoked/anonymous authority; service-role ACL and bypass; missing/replaced objects; orphan cleanup; supplementary consumer differential outputs; E-M1–E-M37; and deterministic concurrency barriers without sleeps. For EVERY Storage mutation or denial test, HTTP status alone is not proof: inspect final Storage state. Denied upload, oversize, forbidden MIME, expired-intent, and wrong-Worker cases leave no object; denied overwrite preserves original object ID/hash/version/bytes; denied delete leaves the object present. The local feasibility spike below is evidence for platform assumptions, not a substitute for implementation tests or independent adversarial review.

### 27.21 Local Storage feasibility evidence

The spike ran against a separate temporary Supabase project copied from the current 87 migration files, with S3 disabled in the copied config. Fresh startup logged built-in schema initialization before applying user migrations; `storage.buckets` and `storage.objects` were present afterward. The repository config and unrelated running Supabase project were not changed.

Observed local results:

- A SQL insert into `storage.buckets` created `shop-evidence` with `public=false`, `file_size_limit=8388608`, and exactly `image/jpeg`, `image/png`, `application/pdf`.
- The standard authenticated Storage object endpoint honored a `storage.objects` INSERT policy calling a private `SECURITY DEFINER` helper with `auth.uid()` and scratch intent metadata. Exact authorized upload returned 200; arbitrary path, same-shop wrong Worker, and expired intent returned 400.
- Unsupported declared `text/plain` was rejected. Exactly 8 MiB uploaded; 8 MiB + 1 byte was rejected. Repeating without upsert and `x-upsert=true` without UPDATE policy were rejected. A text file declared as `image/png` uploaded, proving bucket MIME is not semantic byte validation and the finalizer must inspect actual bytes.
- Per-object SELECT allowed the exact committed object and filtered list results: Owner saw committed objects in that shop; each Worker saw only their own; other Worker, pending, revoked evidence, cross-shop, anonymous list, and anonymous direct GET were denied. Revoked membership also denied historic Worker read.
- With no DELETE policy, Storage returned HTTP 200 with `[]`, but the object row stayed present and the bytes remained readable. Direct SQL deletion hit Supabase Storage’s `protect_delete()` guard. Therefore tests must assert object effect, not HTTP status alone; application code must not expose delete.
- `storage.objects` exposed `id uuid`, `bucket_id text`, `name text`, `owner uuid`, `owner_id text`, `path_tokens text[]`, `version text`, and `metadata jsonb`. The observed metadata had `size`, `contentLength`, `mimetype`, `eTag`, `cacheControl`, `lastModified`, and `httpStatusCode`. There is no separate size or ETag column. `version` and ETag were visible to trusted SQL. A scratch eligibility predicate rejected a changed version and an evidence row pointing to a missing object identity.
- The current local secret API key could read exact object bytes and call a service-only finalizer RPC; the database observed `service_role`. A direct authenticated call returned 403. The RPC rejected a changed uploader, missing object, and detected/declaration MIME mismatch.
- Standard uploads used the normal Storage endpoint, not S3. No signed-upload or TUS path was used. Supabase’s current standard-upload guide recommends standard uploads for files around 6 MiB or smaller and TUS for larger uploads for reliability; the frozen 8 MiB limit was accepted locally, so implementation must test retry behavior at 8 MiB and use fresh intents after expiry without introducing TUS.

Cleanup reset the isolated database to 87 migrations and verified: `shop-evidence` bucket count 0, Storage object count 0, scratch table missing, scratch policy count 0. The isolated stack was stopped with its temporary data volumes removed, and its `/private/tmp` project directory was removed.

### 27.22 Open decisions and stop conditions

There are no remaining executive/product decisions. The resolved choices are: Worker reads only evidence they uploaded while currently active in the shop; only a current active Owner may review or revoke; source actor/uploader revocation does not block a current Owner’s review; maximum 8 MiB; JPEG/PNG/PDF only; no HEIC; Owner acceptance is not required for current V1 eligibility; no S3, signed upload, TUS, or Edge download path; emergency local purchases do not use supplier evidence kinds.

Implementation must stop before deployment if any subject can cross shops, any required provenance tuple can be partially NULL, any client can mutate committed metadata or call a privileged RPC, a pending/unverified/missing/replaced object can satisfy a requirement, any kind version can change in place, an optional attachment changes financial output, a Worker/revoked Owner can review or revoke, the bucket/policies are broader than this design, the S3 behavioral gate fails, or the capability manifest accepts weakened semantics. Standard-upload reliability at 8 MiB, Edge header extraction, function ACLs, and hosted credential inventory remain implementation acceptance gates. No further design cycle or Storage spike is required unless a correction creates a BLOCKER, HIGH, MEDIUM, or LOW-A architecture contradiction.

### 27.23 Platform references

- [Supabase Storage Access Control](https://supabase.com/docs/guides/storage/security/access-control)
- [Supabase Standard Uploads](https://supabase.com/docs/guides/storage/uploads/standard-uploads)
- [Supabase Securing Edge Functions](https://supabase.com/docs/guides/functions/auth)
- [Supabase Authorization Headers](https://supabase.com/docs/guides/functions/auth-headers)
- [Supabase Edge Function Environment Variables](https://supabase.com/docs/guides/functions/secrets)

## 28. Sprint 13.2A — Credit Helper Refactor (Frozen Design)

**Status:** Senior Engineer decisions incorporated. This section is the design authority for 13.2A and is ready for focused independent adversarial design review. It authorizes design only: no migration or implementation is created here. The repository has 88 migrations.

**Closure (2026-10-20):** Sprint 13.2A is CLOSED — VERIFIED — UNCOMMITTED. The migration count above is historical (the 13.2A migration is the 89th). This closure note does not reopen or restate the 13.2A acceptance.

### 28.1 Slice boundary

| 13.2A — helper foundation and behavior-preserving cutover                  | 13.2B — business mutation                                       |
| -------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Canonical per-obligation ledger and decrement-event stream                 | Trusted credit-reduction writer                                 |
| Migration of existing balance readers and repayment allocation             | Refund command and operation semantics                          |
| Deterministic delinquency reconstruction                                   | Unpaid-debt reduction and already-repaid refund split           |
| Inert, immutable reduction-table foundation and conservation guard         | Cash/card refund execution and customer-visible refund behavior |
| Effective-credit-tender consumer migration and tender-contract restoration | Owner authority, idempotency, and refund concurrency            |
| Capability, mutation, zero-reduction identity, and concurrency proof       | No-negative-debt/no-store-credit outcome                        |

13.2A adds no reduction command, refund payment, credit correction, or new customer-visible credit behavior. Production reductions remain empty: Σ reductions = 0. Existing credit-correction behavior remains forbidden. The reduction table is an inert, append-only foundation.

### 28.2 Canonical obligation ledger, aggregation, and invalid rows

Define private.credit_obligation_ledger(shop_id, customer_id) as the sole per-obligation position projection. It is derived from canonical facts; it is not a separately mutable balance table. It returns obligation identity and provenance, shop/customer/sale, original_cents, repaid_cents, reduced_cents, remaining_cents, issued_on, due_on, ledger_seq, and source/ageing fields needed by existing consumers.

Repayment and reduction streams MUST be aggregated independently to at most one row per obligation before they are joined to obligations. The canonical shape is:

    obligations
    LEFT JOIN (repayment allocations grouped by obligation)
    LEFT JOIN (reductions grouped by obligation)

Independent lateral aggregates are equivalent. Never join allocations and reductions as two raw child relations and then GROUP BY obligation: N allocations multiplied by M reductions would multiply both economic streams.

Use bigint cents at stored/API boundaries and numeric intermediates for sums and subtraction. The helper returns ledger_valid and raw canonical numeric components. remaining_cents is always unmodified arithmetic: original_cents − repaid_cents − reduced_cents, even if negative. ledger_valid is false if per-row conservation or representability fails, including when 0 <= repaid_cents + reduced_cents <= original_cents is false. No float participates.

Every canonical consumer explicitly checks ledger_valid and fails closed before converting, returning, or acting on the row. No clamping or normalization is permitted. A false validity result raises the distinct internal error credit_obligation_ledger_invalid; this is separate from the aggregate credit_balance_out_of_range classification. Representability checks use numeric intermediates and fail closed before bigint conversion.

M1 proves the ledger includes repayment and reduction sources. M15 proves that the query shape cannot multiply child facts.

**M15 fixed fixture and independent arithmetic**

Use two obligations and calculate the expected values from source rows, separately from the helper:

| Obligation | Original | Repayment allocations | Repaid | Reductions  | Reduced | Expected remaining |
| ---------- | -------: | --------------------- | -----: | ----------- | ------: | -----------------: |
| A          |   10,000 | 2,000 + 1,000         |  3,000 | 1,500 + 500 |   2,000 |              5,000 |
| B          |    6,000 | 700                   |    700 | 300         |     300 |              5,000 |

Obligation A has at least two rows in each child stream. Obligation B has its own independent repayment and reduction rows. M15 replaces independent pre-aggregates with a joined child aggregation; A would be multiplied to repaid=6,000 and reduced=4,000, yielding the wrong remaining=0. The exact fixture must fail on the mutant and pass with independent aggregation.

### 28.3 Canonical decrement events and delinquency order

Define private.credit_decrement_events(shop_id, customer_id) as a derived stream, not a second balance store. It emits each repayment allocation and each reduction with obligation identity, event kind, event_at, event_session_id where available, event_order, tiebreak_id, and signed numeric delta. Repayment time/session come from its repayment fact. Reduction time comes from its reduction row; its session comes from its linked amendment.

event_order expresses business-semantic ordering between event classes. At an equal event_at, overdue onset sorts before a decrement. tiebreak_id supplies deterministic total trace ordering among events that are otherwise semantically equal; it is not claimed to necessarily change the final delinquency result. Stable tie identity derives from canonical source kind and ID, allocation sequence, and obligation as needed.

Delinquency reconstruction combines the event stream with each obligation's overdue-onset event at Johannesburg midnight on due_on + 1. Preserve the current delinquency episode, restriction, date, and reason semantics when reductions are zero. Reductions are never backdated; an eligible reduction cannot erase an episode that has already started or shorten an already-running 90-day restriction.

M5 removes tiebreak_id and must fail the deterministic event-trace/fingerprint assertion. M5b flips semantic event_order between overdue onset and decrement at the same event_at and must change the delinquency episode result. These mutations test distinct properties.

### 28.4 Reduction foundation, provenance, and immutability

The inert private.credit_obligation_reductions table may be added in 13.2A. Each row has immutable identity, shop_id, customer_id, obligation_id, sale_id, sale_amendment_id, positive bigint amount_cents, and guard-assigned recorded_at. One row represents one obligation reduction in one amendment event; prevent duplicate (shop_id, sale_amendment_id, obligation_id) rows.

Require structural bindings:

1. (shop_id, customer_id, obligation_id, sale_id) references the exact credit obligation tuple.
2. (shop_id, sale_amendment_id, sale_id) references the exact sale amendment tuple.
3. The existing canonical obligation-to-sale/customer bindings complete the provenance chain.

Every required child provenance field is NOT NULL, so MATCH SIMPLE cannot skip a composite FK. Add only necessary parent unique keys; do not copy economic amounts merely to build an FK. The 13.2A insert-guard predicate is explicit: amendment_kind IN ('correction','refund') (or the exact canonical enum/text equivalent), plus same shop, same sale, obligation.sale_id equal to the amendment sale, same customer through the obligation binding, valid amendment identity, valid event_session_id, and complete non-NULL provenance. The correction-kind allowance is TRANSITIONAL-PERMISSIVE for rollback-only fixtures only. It exists because 13.2A has no production reduction writer or reduction-token setter, while its fixtures need a real parent from correct_sale. It does not declare that a production correction may reduce credit. Do not depend on UUID uniqueness across shops.

The table uses FORCE RLS. Revoke ordinary/API and service_role direct SELECT and DML, including INSERT, UPDATE, DELETE, and TRUNCATE. UPDATE and DELETE row mutations are rejected; TRUNCATE is rejected by trigger and privilege. Constraints and triggers remain active on trusted writes; service_role gets no table-DML shortcut.

The insert guard accepts only a transaction-local token narrowly bound to canonical context such as shop_id, sale_amendment_id, and operation_id. It is not a global constant. No 13.2A production function sets the token. A catalog/source scan proves the token name is referenced only by the guard and explicitly intended trusted test infrastructure.

While holding the customer advisory lock, the reduction guard also applies an immediate local boundary: the new reduction cannot exceed the obligation's currently available canonical remaining amount. This check uses exact numeric arithmetic and runs after provenance validation and lock acquisition. It evaluates settlement facts visible at the reduction INSERT. A later allocation or repayment fact in the same transaction is not predicted by that local check; the deferred named conservation trigger independently validates the complete transaction at commit. Thus reduction-first/allocation-last remains a valid discriminating deferred-guard scenario, while a reduction already over current headroom is rejected immediately.

### 28.5 Test-fixture trust boundary and valid amendment parent

A nonzero reduction fixture is created only inside an explicit privileged DB test transaction using the existing local DB harness, direct parameterized fixture SQL, a transaction-local context-bound token, and rollback/reset. There is no production-callable test helper, no API grant, no migration setter, and no service-role application writer. Fixture setup is not part of the application schema's callable surface.

Create a valid sale-amendment parent with all canonical bindings intact:

- Start from a canonical credit sale and create a valid non-credit correction through the existing public.correct_sale command. This produces the currently supported accepted sale.correct operation and correction amendment without changing credit tender.
- The resulting header must copy the canonical sale's original operation ID, original session ID, and original actor provenance. Its event_session_id must equal the accepted correction operation's canonical shop session; its seq is the next canonical revision; creation_xid is pg_catalog.pg_current_xact_id() in that same transaction.
- The existing command sets the transaction-local avyl.sale_amendment_write token to shop_id:sale_id:operation_id before inserting the header. The existing guard validates it and acquires the sale-subject lock. Assert the header, amendment-child, deferred amendment, and correction-integrity guards remain enabled.
- The test-only reduction row references that valid correction parent and is inserted with the separately scoped reduction token. A correction amendment is accepted in 13.2A fixtures only as structural provenance. The fixture proves no production correction-to-credit-reduction behavior: no production 13.2A command can set the token or insert the row. The fixture is rollback-only and does not add a sale.refund operation type or refund command.

Keep sale-amendment header/child guards and deferred integrity triggers enabled. Assert the relevant amendment and settlement triggers are enabled. Do not use session_replication_role=replica, disable triggers, forge a creation_xid, or globally set a token. The fixture is rolled back. Forcing the settlement assertion immediate must not force unrelated amendment/correction checks.

### 28.6 Settlement lock, deferred conservation, and constraint timing

The BEFORE INSERT reduction guard and the repayment-allocation BEFORE INSERT guard both acquire the same canonical shop/customer transaction advisory lock before settlement validation. Route both through the same private lock-key helper/domain used by record_credit_repayment. Production writers acquire the lock earlier; each row guard is a structural backstop when a trusted writer forgets it. Neither the reduction fixture nor the direct allocation fixture acquires the lock on a guard's behalf.

After acquiring the customer lock, the reduction guard assigns recorded_at with clock_timestamp(); it must not precompute the value or use transaction-stable now()/transaction_timestamp(), which can predate a lock wait. Do not copy sale_amendments.recorded_at. The amendment supplies identity, sale, event_session_id, and source provenance; the reduction row supplies its own post-lock economic time. credit_decrement_events.event_at comes from credit_obligation_reductions.recorded_at. This prevents a lock-delayed reduction from appearing before the settlement it waited behind.

The deferred settlement/conservation function is explicitly VOLATILE and its volatility plus body are capability-fingerprinted. It independently re-queries canonical facts for repayment allocation totals, repayment-record totals, reduction totals, and obligation originals. At transaction end it enforces R(o)+X(o)<=original(o), nonnegative/representable totals, each repayment's allocation sum equal to its repayment amount, and complete source/obligation provenance. It does not trust only the ledger helper. It takes no later operation, session, subject, or product lock; per-customer BEFORE INSERT locking serializes settlement writers.

Use the named deferrable, initially deferred settlement constraint trigger credit_settlement_conservation_guard for repayment, allocation, and reduction settlement assertions. Choose the explicit supersession path: drop the old allocation-only trigger credit_allocation_deferred_guard and its check_credit_allocation_commit function after checking dependencies; install named credit_settlement_conservation_guard triggers on credit_repayments, credit_repayment_allocations, and credit_obligation_reductions, calling one canonical VOLATILE conservation implementation. Do not leave a stale weaker allocation-only checker. The separate repayment operation/provenance deferred guard remains because it enforces a different invariant. Capability checks assert the old allocation-only trigger/function are absent and the new canonical triggers/function are present. After all fixture inserts, the test may issue only SET CONSTRAINTS credit_settlement_conservation_guard IMMEDIATE. Do not issue SET CONSTRAINTS ALL IMMEDIATE: unrelated sale-amendment, correction, and other deferred integrity checks must not be fired prematurely. The test then reads the real helpers and rolls back.

For every obligation, 0 <= R+X <= original and remaining=original−R−X. Exact remaining is accepted; one cent over is rejected. For the deferred allocation-last over-conservation fixture, insert a valid reduction first and the repayment allocation second; this lets the reduction INSERT guard accept its then-current remaining amount and exercises the deferred allocation-side conservation check. Repaid-only, reduced-only fixture, repayment-then-reduction, reduction-then-repayment, fully settled, zero remaining, and concurrent settlement cases are required. No path creates negative debt, over-settlement, or store credit.

### 28.7 Repayment, customer state, sale eligibility, and isolation

record_credit_repayment retains existing authority, operation/idempotency behavior, terminal approval, payment behavior, and customer-wide FIFO. After existing operation/shop/session/membership checks it obtains the canonical customer lock, then reads the canonical ledger and validates the requested amount against remaining. It allocates across obligations in (ledger_seq, obligation_id) order using each row's canonical remaining, and locks affected obligations in that same order. It must not reconstruct original minus allocations independently after cutover.

customer_credit_state and customer_credit_state_now derive total outstanding, open count, and oldest open due from the canonical ledger. overdue_outstanding_cents comes from canonical delinquency/time-filtered logic, not all-time ledger remaining. Preserve historical p_today behavior. Delinquency uses the decrement stream. Configured/unconfigured behavior, restrictions, dates, limits, reason codes, and public result shape remain unchanged. The aggregate credit_balance_out_of_range result remains distinct from per-row invalid conservation.

create_sale obtains one post-customer-lock state result and preserves its existing separate denial ladder, one-clock rule, customer advisory lock, membership/session/shop/product lock behavior, denial order, operation semantics, and reason ordering. Do not merge or rearchitect its denial ladder. Capture the sale operation instant once after customer-lock acquisition; derive Johannesburg issue date and due date from that instant and use the same instant/date for the state read and obligation. No pre-lock balance may authorize a write.

Supported credit write RPCs require READ COMMITTED. A write invoked under another isolation level where the designed post-lock snapshot is not guaranteed fails closed with a dedicated internal error before its credit decision. Under READ COMMITTED, after acquiring the customer lock, the next statement observes commits completed while waiting. Read-only credit helpers use one statement snapshot and do not acquire the customer lock.

### 28.8 Eligibility cross-check and edge cases

Keep create_sale and customer_credit_state as separate contracts and decision ladders. D4 is a cross-check of shared decisions across equivalent canonical states; outputs need not be byte-identical where contracts differ. Cover:

- credit unconfigured;
- configured zero limit (R0);
- active ban and ban-plus-overdue reason ordering;
- currently overdue;
- valid available headroom;
- exact remaining-limit boundary;
- one cent beyond the limit;
- outstanding plus proposed amount exceeding bigint-safe range.

Use numeric intermediates so overflow cannot wrap or authorize. Preserve existing reason order and return the appropriate existing range/eligibility classification.

### 28.9 Credit consumer registry

The migration must search all actual readers and classify every site. This registry is the cutover contract:

| Consumer/site                                                                                              | Required source and classification                                                                                                  |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| private.credit_obligation_ledger                                                                           | Sole per-obligation position projection; independent pre-aggregates                                                                 |
| private.credit_position_current; locked_customer_credit_position                                           | Thin ledger-backed internal wrappers                                                                                                |
| private.credit_decrement_events                                                                            | Canonical settlement-event projection, including event time/session                                                                 |
| private.credit_delinquency_state / \_now                                                                   | Decrement stream plus due-date onset; time-filtered overdue amount                                                                  |
| private.customer_credit_state / \_now                                                                      | Ledger for total/open positions; delinquency helper for overdue                                                                     |
| private.read_customer_credit_position; get_customer_credit_position; customer_credit_position_view         | Ledger-backed; public JSON/view shape and reason semantics unchanged                                                                |
| private.read_credit_obligations; credit_obligation_view; list_customer_credit_obligations                  | Ledger-backed; order, cursor, and payload unchanged                                                                                 |
| public.owner_credit_summary                                                                                | Ledger-backed outstanding/oldest-due/headroom; canonical delinquency                                                                |
| owner credit attention items                                                                               | Ledger-backed positions and delinquency-filtered overdue amount; existing item contract                                             |
| public.create_sale                                                                                         | One post-lock state row; existing denial ladder unchanged                                                                           |
| public.record_credit_repayment                                                                             | Ledger remaining for customer-wide FIFO                                                                                             |
| public.get_credit_repayment_detail; public.list_customer_credit_repayments; private.read_credit_repayments | Repayment-history projections only; never position calculators                                                                      |
| public.credit_obligation_view                                                                              | Ledger-backed public view; validates only shops in the caller's active membership scope                                             |
| private.guard_credit_fact_insert; private.assert_cash_operation                                            | Trusted fact-integrity guards; not balance sources                                                                                  |
| owner_sales_summary session/period credit aggregate                                                        | Original credit tender for sales in their original session plus amendment tender deltas assigned to each amendment event_session_id |
| owner_sales_summary recentSales[].creditCents                                                              | Per-sale effective credit tender                                                                                                    |
| private.owner_recent_credit_sales                                                                          | Original-credit fact determines historical list membership; effective tender supplies displayed current amount                      |
| sale_tender_view.credit_amount_cents                                                                       | Per-sale effective credit tender                                                                                                    |
| repayment list/detail/history readers                                                                      | Event-history projections, not outstanding-position calculators; payloads unchanged                                                 |
| private.assert_sale_commit                                                                                 | UNCHANGED; original-fact/operation integrity                                                                                        |
| assert_repayment_operation                                                                                 | UNCHANGED; repayment-history/operation integrity                                                                                    |
| guard_legacy_after_repayment                                                                               | UNCHANGED; legacy/history integrity                                                                                                 |
| record_legacy_credit_balance                                                                               | UNCHANGED; legacy writer and provenance                                                                                             |
| reserve_credit_sale_operation / resolve_credit_sale                                                        | UNCHANGED; operation reservation/resolution, not balance readers                                                                    |
| deferred settlement/conservation guard                                                                     | Independent source-fact recomputation by design; not a consumer balance formula                                                     |

Any additional balance reader discovered during implementation must be added before cutover. No outstanding formula remains outside the ledger except the explicitly classified independent conservation checker. M6 mechanically enforces this boundary.

### 28.10 Two reporting projections, D1, and D2

Credit reporting has two distinct projections:

**Session-level credit activity** answers what credit economic activity belongs to a reporting session. It is original credit tender for sales created in that session plus signed credit amendment tender deltas whose sale_amendments.event_session_id is that session. It follows the cash/card event-session decomposition. A later amendment is not attributed back to the original sale's session.

**Sale-level effective credit** answers the current effective credit tender for a specific sale. It is sourced from effective sale tenders and is used for sale_tender_view.credit_amount_cents, recentSales[].creditCents, owner_recent_credit_sales, and every other sale-level amount surface.

Inside owner_sales_summary inventory every credit read. Session/period aggregate credit uses event-session decomposition. Every per-sale recent amount uses effective sale tender. Add each read site to the consumer registry. Do not use one projection for the other.

owner_recent_credit_sales uses the original credit-sale fact only to decide whether the historical sale belongs in the list. Its displayed amount is current effective credit. Thus a sale with original credit > 0 and effective credit = 0 remains discoverable in the historical credit-sale list with amount zero.

D1 restores the pre-13.0C sale_tender_view.credit_amount_cents contract, sourced from effective sale tenders. D2 migrates owner_sales_summary and owner_recent_credit_sales, plus any equivalent credit-sale summary, before 13.2B. Under today's forbidden credit-correction behavior, effective credit equals original credit for every valid current case; migration must be forward-compatible.

M7 inserts real sale-amendment tender source rows in a rollback-only privileged DB fixture and proves a session summary assigns their signed delta to the amendment event session, not the original sale session. A raw sale_payments session summary fails. M9 inserts valid source amendment tender rows that change a test sale's effective credit and proves sale-level amount surfaces change; a reader using original tender fails. The fixture creates a canonical accepted sale.correct parent, uses the existing narrowly scoped child-write token, and balances source event effects as required by the live amendment guards. The current correct_sale RPC still rejects credit-tender corrections; no application command or grant is added. Do not mutate only effective_sale_tenders when the tested session summary does not consume that helper. Test-only setup preserves real source rows and all guards; it is rolled back.

### 28.11 Zero-reduction identity and writer harness

Zero-reduction identity uses actual pre- and post-cutover business outputs, not duplicated formulas. Reuse the same canonical fixture state; do not reseed between pre/post snapshots. Run rolled-back equivalent writer scenarios for create_sale and record_credit_repayment and compare:

- returned result and operation outcome;
- created obligation rows;
- repayment and allocation rows;
- relevant tender and cash effects where the unchanged contract requires them;
- migrated reader outputs and ordering.

Each writer scenario rolls back to the same fixture baseline before its counterpart runs. Compare actual existing versus migrated function/view outputs over equivalent state. Include open, partially repaid, fully repaid, overdue, multiple obligations, FIFO repayment, active ban, covered legacy dates, and credit-limit boundary fixtures.

Pin p_today, explicit fixture recorded_at values, and business dates. Legacy/backdated rows may use existing trusted token-based test insertion only. Expected dates do not derive from wall clock or Johannesburg midnight during the test. Keep writer behavior's existing one-clock contract; compare clock-derived fields under a controlled fixture or compare their canonical business effects without inventing wall-clock expected values.

### 28.12 Capability and pinned-test plan

The capability manifest pins exact semantics, not just object names or existence: ledger and decrement helper definitions; independent aggregate structure; invalid-row behavior; reduction table RLS/FORCE RLS and ACLs; immutability triggers; transaction-local guard token scope and its sole setter/guard references; shared repayment/reduction customer-lock key; post-lock clock_timestamp assignment; all required FK columns/targets/actions and NOT NULL provenance; amendment-kind predicate; debt-conservation check; named deferred triggers; deferred function VOLATILE property and body; tender return column and effective source; migrated reader bodies; helper ACLs; inherited activation hashes; and source-scan allowlist.

Critical checks/FKs are exact-definition or exact structural assertions. Function bodies are pinned using the repository's exact function-definition fingerprints. The intentional update set includes:

- supabase/tests/130_credit_hardening.test.sql: SECURITY DEFINER signature/ACL inventories and pinned bodies for create_sale, record_credit_repayment, customer_credit_state, credit_delinquency_state, owner_recent_credit_sales, and related credit readers.
- supabase/tests/120_credit_reads.test.sql and supabase/tests/100_sale_credit.test.sql: read classification, p_today/date behavior, single-clock use, eligibility ordering, and unchanged public semantics.
- supabase/tests/421_sprint_13_0c_capability_manifest.test.sql: exact read_sale_tender_view and effective_sale_tenders fingerprints where the restored field and effective credit source alter their definitions.
- supabase/tests/420_sprint_13_0c_sale_correction.test.sql: tender contract and owner-summary integration assertions affected by the restored/effective credit projections.
- New 13.2A focused tests: ledger aggregation/validity; M15; M16's impossible-state reader sweep and clamp/ledger_valid mutants; M17's post-lock timestamp/source mutants; M13a/M13b/M13c lock coverage; source-scan M6; both reporting projections; exact zero-reduction identity; reduction immutability; superseded-trigger absence and named-trigger behavior; token scope; and lock-inspection barriers.

The existing assert_sprint13c_capabilities body embeds inherited fingerprints for credit/tender helpers. If 13.2A changes any pinned function definition, its migration must deliberately patch the inherited expected hash using the repository's established wrapper/replace pattern; updating pgTAP expectations alone is insufficient. If read_sale_tender_view remains byte/body-identical after contract restoration, retain its inherited fingerprint. Update fingerprints intentionally; do not weaken or delete existing assertions to hide body drift.

### 28.13 Lock-order matrix and snapshot protocol

| Path                                                     | Existing/acquired order                                                                                                                            | 13.2A/future rule                                                                                  |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| create_sale                                              | Operation/membership claim; shop SHARE for credit; session SHARE/UPDATE; customer advisory; sorted product SHARE; obligation insert                | One-clock eligibility reads after customer lock; keep customer before products                     |
| record_credit_repayment                                  | Operation claim; shop SHARE; session UPDATE; membership SHARE; customer advisory; obligation rows FOR UPDATE in FIFO order; allocation/cash writes | Read ledger after customer lock; keep customer before obligations                                  |
| correct_sale                                             | Operation/membership claim; preflight; active session SHARE/UPDATE; sale-amendment subject advisory; sorted products and count-line locks          | No customer lock today; preserve session→subject→products                                          |
| reserve_credit_sale_operation (Sprint 11)                | Active membership SHARE; request advisory; operation advisory/row lock; quota advisory as implemented; no customer advisory                        | Keep documented as no customer lock; do not infer a reverse customer edge                          |
| resolve_credit_sale (Sprint 11)                          | Active membership SHARE; operation advisory; operation row FOR UPDATE; no customer advisory                                                        | Keep documented as no customer lock                                                                |
| set_credit_policy                                        | Owner membership SHARE; shop row UPDATE; append policy version                                                                                     | No session/customer lock follows shop row                                                          |
| set_customer_credit_limit / record_legacy_credit_balance | Owner membership SHARE; customer advisory; append limit/legacy fact                                                                                | No session, subject, or product lock follows customer                                              |
| credit read helpers                                      | One statement snapshot; no customer advisory or row lock                                                                                           | Read-only; cannot authorize a write                                                                |
| deferred settlement/conservation checks                  | Deferred at transaction end; re-read canonical facts; no later business lock                                                                       | Independently validate source totals; do not acquire later operation/session/subject/product locks |
| future reduction/refund                                  | Operation → session → sale-subject → customer → obligations → products                                                                             | Mandatory order; append amendment/reduction and authorized output only after needed locks          |

The future reduction order keeps the sale-subject lock before customer locking because sale amendments serialize by sale. It acquires customer before obligation and product locks, matching repayment/customer-sale serialization. Existing sale creation does customer before products; correct_sale does session before sale-subject before products. Neither waits for a customer lock while holding products. Sprint 11 reserve/resolve lock operation state but do not take customer locks. The inspected paths have no lock cycle under the stated order. Recheck the complete matrix if any path changes; do not assume absence of a reverse edge without re-inspection.

A financial write acquires the canonical customer advisory lock before a balance read. Its ledger/delinquency decision is a single post-lock statement snapshot. Under READ COMMITTED, the next statement after a wait sees commits completed while waiting. No pre-lock state can authorize the write. A read-only helper uses its single statement snapshot. Deferred checks see transaction-local source writes and enforce conservation before commit.

### 28.14 Reduction indexes and plan evidence

Add only query-path-supported indexes. Candidate minimal keys are (shop_id, customer_id, obligation_id) for per-customer/per-obligation settlement reads and (shop_id, sale_amendment_id) for amendment provenance and lookups, subject to the actual FK/query access paths. Avoid duplicating a unique index or adding speculative indexes. If the Sprint 12 lateral per-customer read pattern makes the ledger query plan material, record focused EXPLAIN/plan-shape evidence for representative customer reads and justify each index by that plan.

The current private.credit_obligation_reductions_customer_idx key is (shop_id, customer_id, obligation_id). EXPLAIN of the representative per-customer/per-obligation predicate selected this index with all three values in Index Cond when sequential scans were disabled for access-path inspection. The current local relation is too small to establish production latency or planner preference; this is index-support evidence only, not a performance measurement. The unique (shop_id, sale_amendment_id, obligation_id) key also starts with the amendment lookup prefix. Do not add an index until representative production-like data demonstrates an uncovered access path.

The set-based stock reconciliation rewrite is retained in the Sprint 13.2A migration `20261102060000_sprint_13_2a_credit_helper_refactor.sql` (`private.owner_current_stock_reconciliation`). It is performance-only remediation: it pre-aggregates the same latest applicable count ordinal once per shop, so `owner_home_summary` stays within its existing statement timeout. Equivalence rests on `private.stock_supersession_evidence`, which projects `shop_count_ordinal` from the same `public.stock_counts` row it names as `count_id`. The multiple-count and product-specific supersession regressions in `scripts/inventory-api.test.mjs` and `supabase/tests/370_sprint_12_owner_reads.test.sql` exercise the canonical stock model. The rewrite does not add or change a credit business rule. Migration `20261102040000` does not define this function.

### 28.15 Mutation and concurrency matrix

Each mutation has a dedicated assertion that fails against the mutant and passes after restoration:

| Mutation                                                             | Required discriminating proof                                                                                                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1 ledger ignores repayment                                          | Source-derived ledger remaining is wrong                                                                                                                      |
| M2 ledger ignores reduction                                          | Reduction fixture changes actual ledger remaining                                                                                                             |
| M3 conservation allows R+X>original                                  | A currently valid reduction is inserted first, then an allocation causes overrun; only the named deferred guard rejects the transaction                       |
| M4 one-cent-over decrement is accepted                               | Immediate reduction boundary rejects one cent above current headroom; exact remaining is accepted; neither probe persists a fact                              |
| M5 tiebreak_id removed                                               | Deterministic trace/fingerprint fails                                                                                                                         |
| M5b semantic event_order flipped                                     | Equal-time delinquency episode result changes                                                                                                                 |
| M6 unclassified raw balance consumer added                           | Catalog/source-scan allowlist test fails                                                                                                                      |
| M7 session summary uses raw original credit                          | Distinct amendment event-session fixture fails                                                                                                                |
| M8 credit_amount_cents omitted                                       | Return-contract/type assertion fails                                                                                                                          |
| M9 sale-level amount uses original, not effective tender             | Real amendment tender source fixture fails                                                                                                                    |
| M10 reduction UPDATE/DELETE/TRUNCATE allowed                         | Immutability and resulting-row checks fail                                                                                                                    |
| M11 trusted insert guard exposed                                     | Exact ACL/capability assertion fails                                                                                                                          |
| M12 obligation/amendment/shop provenance weakened                    | Structural FK and NULL/cross-shop fixtures fail                                                                                                               |
| M13a writer-level customer lock removed from record_credit_repayment | Writer-body/capability assertion fails; separate barrier proof confirms the allocation guard still serializes and conservation remains protected              |
| M13b reduction BEFORE INSERT guard customer lock removed             | Guard-owned lock barrier detects missing WAITING trace; competing settlement exposes unsafe path                                                              |
| M13c repayment-allocation BEFORE INSERT guard customer lock removed  | Direct trusted allocation fixture and reduction transaction lose expected advisory-lock blocking                                                              |
| M14 create_sale eligibility ladder drifts                            | Equivalent-state cross-check fails                                                                                                                            |
| M15 child streams joined before aggregation                          | Exact two-obligation fixture reports incorrect totals                                                                                                         |
| M16 invalid ledger fails closed                                      | Invalid reduction/repayment state is seeded under a rollback-only guard-predicate mutant; all consumers reject it before the named deferred trigger is forced |
| M16A ledger clamps remaining with greatest(...,0)                    | Direct ledger contract detects clamping/raw-component mismatch; validity stays false                                                                          |
| M16B consumer ignores ledger_valid                                   | Reader-registry fixture detects a healthy result instead of credit_obligation_ledger_invalid/fail-closed output                                               |
| M17 reduction timestamp/event source is pre-lock or amendment-based  | Lock-order marker plus timestamp/source assertions reject both mutants                                                                                        |

**M16 — invalid-ledger fail-closed fixture**

Freeze one ledger contract: credit_obligation_ledger returns ledger_valid and the raw canonical numeric components, including raw remaining = original−repaid−reduced. It never clamps. Every canonical business reader explicitly checks ledger_valid; false raises the distinct internal error credit_obligation_ledger_invalid. This is separate from credit_balance_out_of_range. Public dashboard wrappers may use their already-defined unavailable envelope, but never a healthy balance or valid negative/zero-normalized value.

Create a rollback-only impossible state without disabling triggers or using replica mode. In that test transaction only, temporarily weaken the reduction guard's immediate overrun predicate while preserving the enabled BEFORE trigger, shared customer lock, token/context checks, provenance checks, and amount checks. Insert a structurally valid reduction that makes repaid+reduced exceed original. Before forcing the named deferred conservation trigger, invoke every canonical balance consumer in separate exception-catching subtransactions. Cover customer_credit_state; credit_position_current and locked_customer_credit_position; read_credit_obligations, credit_obligation_view, and list_customer_credit_obligations; customer position read/API/view; owner_credit_summary; owner credit-attention readers; repayment eligibility/remaining allocation; create_sale's credit-state path; and every other registered canonical balance reader. Each must raise credit_obligation_ledger_invalid or return only its established unavailable/fail-closed envelope. Assert no repayment, allocation, obligation, tender, or cash write escaped a failing writer call. Then force only SET CONSTRAINTS credit_settlement_conservation_guard IMMEDIATE and assert the independent deferred guard rejects the invalid state. Roll back to restore the canonical guard body and remove all fixture rows.

M16A replaces raw remaining with greatest(original−repaid−reduced,0); direct ledger raw-arithmetic/validity assertions kill it. M16B mutates one representative consumer to ignore ledger_valid; its reader fixture must fail, and the permanent consumer-registry test proves the explicit check across all readers.

**M17 — post-lock reduction time**

T1 acquires and holds the canonical customer lock. T2 begins the reduction fixture INSERT and reaches the enabled reduction BEFORE INSERT guard; lock inspection must show T2 WAITING on the canonical advisory lock. Only after that observation, T1 performs a canonical repayment/controlled settlement with a captured recorded_at marker and commits. T2 then acquires the lock and only then assigns the reduction recorded_at with clock_timestamp(). The ordinary fixture does not supply recorded_at. Assert the recorded_at was assigned after T2 acquired the lock and is later than T1's captured settlement marker; assert it is not copied from sale_amendments.recorded_at. Assert credit_decrement_events.event_at equals credit_obligation_reductions.recorded_at and is not sourced from the amendment. Amendment event_session_id remains the reduction event session. M17A changes stream event_at to sale_amendments.recorded_at; M17B moves guard timestamp assignment before the advisory wait or uses a precomputed/transaction-stable timestamp. The barrier/WAITING trace and chronology assertions kill both. No sleeps determine correctness.

M6 is a conservative candidate detector, not a proof of arbitrary SQL semantics. It inspects normalized function bodies and relevant view definitions for an obligation-balance source combined with an immutable settlement source and subtraction anywhere in the routine, so aggregate, joined, LATERAL, split-statement, and renamed-variable shapes do not depend on SUM or same-statement matching. It includes credit_obligation_view as an obligation source. The catalog-to-registry contract separately discovers direct source readers, canonical-helper consumers, and transitive view/function consumers with exact schema-qualified signatures. Every discovered consumer must be classified; approved direct-source exceptions are exact registry entries, not broad scanner bypasses. Legitimate history readers and original-fact readers remain classified by their source role. Rollback-only mutants cover all confirmed SQL shapes, helper-only and view-only consumers, and harmless history controls. Neither catalog discovery nor lexical candidate scanning is claimed to parse or prove arbitrary SQL semantics.

Concurrency uses deterministic barriers and lock inspection, with no sleep-based correctness. A participant correctly blocked on the advisory lock need not reach the same logical barrier: prove that T1 reached its hold point, T2 started, and pg_stat_activity/lock inspection shows T2 WAITING on the canonical customer advisory lock; then release/commit T1 and prove T2 proceeds:

- repayment versus reduction fixture targeting the same remaining obligation;
- two repayments;
- sale creation versus repayment;
- sale creation versus future reduction;
- credit-state read while settlement writer waits;
- deferred conservation under concurrent settlement.

The reduction and direct allocation fixtures take no customer lock themselves. Their BEFORE INSERT guards must acquire it. T1 repayment and T2 reduction target the same remaining obligation; confirm T2 waits, then T1 records a settlement marker and commits, after which T2 proceeds. Prove no committed result has R+X>original. M13a removes only the record_credit_repayment writer-level lock: the writer fingerprint must fail while allocation-guard serialization still succeeds. M13b removes the reduction-guard lock and must remove the expected blocking trace. M13c independently removes the allocation-guard lock; a direct allocation fixture, without a writer lock, must lose the expected blocking trace. Each mutation is restored transactionally.

The reduction concurrency harness commits its synthetic shop, memberships, devices, customer, active session/opening float, credit policy, products/prices, sales, obligations, amendments, and the repayment/allocation/reduction facts needed by independent connections. Commit visibility is required: transaction-local seed rows would be invisible to the competing participants and would not exercise the real shared customer lock against the same canonical facts. Each run rebinds fixture UUIDs, local sequence values, and synthetic emails from a fresh run ID, so committed rows from earlier runs cannot collide with later runs. These are local test facts only; the harness requires the canonical local RCSS database at migration 89 and makes no connection to production data. It does not delete the committed fixture. Repeated runs remain isolated, and `pnpm supabase:reset` on this exact local RCSS project removes the rows. A rollback-only fixture cannot preserve the intended independent-transaction visibility and lock race.

Local fault-injection fixtures (`supabase/local/sales-faults.setup.sql`, `inventory-faults.setup.sql`, `cash-faults.setup.sql`) are installed only by their setup scripts, and those scripts refuse any database other than the local RCSS database on port 54332. `scripts/run-local-credit-consumer-suite.mjs` holds an explicit ownership manifest for each setup: its triggers with their tables, its public wrappers with exact signatures, its private trigger functions, its barrier tables, and its temporary consumer registrations. After setup the runner verifies that every manifest object exists. It runs the suite, then tears the objects down in one transaction in dependency order (triggers, public wrappers, private functions, tables, registrations) inside `finally`, so a failed suite still cleans up. Teardown uses `drop ... if exists` on exact signatures and never uses CASCADE; an unexpected dependency fails the teardown instead of removing unrelated objects. The teardown transaction verifies that no manifest object remains before commit, and the runner repeats that check after commit. Fault triggers are gated on session settings and do nothing unless a suite sets them. Temporary consumer registrations live only in `private.credit_consumer_test_registry`, which has no API grants and is read only by the capability coverage check; the production registry and the M6 scanner do not read it.

### 28.16 Carried Sprint 13.1 regression fixture

Before the cumulative Sprint 13 commit, add one regression fixture: the same canonical subject UUID exists in Shop A and Shop B, and the caller is active in both. Subject resolution must fail with evidence_subject_missing_or_ambiguous and create zero evidence intents. Cover purchase and one additional canonical subject type where feasible. This is closed-13.1 regression hardening only; it does not reopen the accepted evidence architecture.

### 28.17 13.2B forward requirements

The already-frozen future credit-refund rule is not an open executive decision. A refund first reduces unpaid obligation debt. Any corresponding credit value already repaid must be returned through a real cash/card refund path. For original credit 15,000 cents, repaid 10,000, and remaining 5,000, a full refund yields reduction 5,000, money refund 10,000, final debt 0, and store credit 0.

13.2B MUST narrow/replace the transitional reduction guard body so production reductions require amendment_kind='refund', the correct canonical sale/amendment parent, satisfied credit-tender reversal semantics, and a reduction child created in the SAME transaction as the refund amendment. Enforce current-transaction identity using the repository's existing child-write provenance pattern, including creation_xid/current transaction identity. This is a guard-body narrowing; it requires no reduction-table schema redesign. The 13.2A correction-kind allowance exists only for rollback-only fixture provenance and must not survive as production permission.

When 13.2B activates a real writer, enforce per sale/obligation (identity corrected by the 2026-10-20 executive amendment, §29.2; the superseded identity omitted completed reimbursements of previously repaid credit and contradicted the worked example above):

    original credit − effective credit tender
      = Σ credit obligation reductions + Σ completed reimbursements of previously repaid credit
    Σ reductions <= cumulative credit-tender reversal amount

These are forward 13.2B invariants, not 13.2A production guards or commands. §29 defines the notation, the per-refund waterfall, and the verified worked examples.

### 28.18 Open state

No unresolved executive decision or architecture contradiction is known for this design correction. No BLOCKER, HIGH, MEDIUM, or LOW-A remains in the corrected 13.2A design.

Carried LOW-C, outside 13.2A: recentSales[].cashCents and recentSales[].cardCents still read raw sale_payments under adjacent pre-existing 13.0C behavior. Do not expand 13.2A to change those fields.

## 29. Sprint 13.2B — Executive Policy Amendment (2026-10-20)

**Status:** Executive policies 13.2B-D1, 13.2B-D2, 13.2B-D3, and 13.2B-D4 were APPROVED on 2026-10-20. This amendment freezes economic policy only. It authorizes no migration, production SQL, application code, or 13.2B implementation. Independent review of the 13.2B design has NOT occurred; §29.8 records what that review must examine. The labels 13.2B-D1 to 13.2B-D4 are distinct from the 13.2A reporting items D1 and D2 in §28.10. All other Sprint 13 decisions remain in force.

### 29.1 Origin of the amendment

The 13.2B design investigation found that the superseded §28.17 identity

    original credit − effective credit tender = Σ credit obligation reductions

cannot hold whenever previously repaid credit is reimbursed, including the §28.17 worked example. Under the existing amendment model, a refund's reversed line value equals its reversal-only tender effects and effective tender per type cannot become negative, so a full refund of a credit-only sale reverses all of its credit tender. The 13.2A reduction guard and settlement conservation cap reductions at remaining debt. The superseded identity would therefore demand a reduction larger than the debt. §28.17 now carries the corrected identity and refers here. No other §28 requirement changes.

### 29.2 13.2B-D1 — Credit conservation (APPROVED)

Notation, per refunded sale and its single credit obligation (one obligation per credit sale):

- O: original credit tender of the sale.
- E: effective credit tender of the sale after accepted amendments.
- R: cumulative repayment allocations to the obligation.
- X: cumulative obligation reductions of the obligation.
- P: cumulative completed reimbursements of previously repaid credit for the obligation.
- U: remaining debt of the obligation.

Required identities, in integer cents with exact numeric intermediates and no floating point:

    O − E = X + P
    U = O − R − X
    U >= 0
    R + X <= O
    X <= cumulative credit-tender reversal (O − E)

For each refund whose credit tender reversal is C > 0:

    D = min(C, U_before)     reduction appended by this refund; no reduction row when D = 0
    P_new = C − D            completed reimbursement of previously repaid credit

Derived consequences that implementation must enforce or prove:

- P_new > 0 only when U_after = 0.
- Cumulative P <= R. U never increases because R and X only grow. Once any P_new > 0, U stays 0, so X = O − R and P = (O − E) − X = R − E <= R.
- U <= E: E − U = R − P >= 0, so remaining debt never exceeds effective credit tender.

Preserved without change: append-only repayment allocations; append-only reductions; no synthetic repayment (a reimbursement is a payout and never a negative repayment or allocation); no negative customer debt; no store credit (credit reversal cannot exceed E and reimbursement is capped by repaid credit); original repayment provenance; existing delinquency episodes and ban history (reductions keep post-lock clock_timestamp() recorded_at and are never backdated; reimbursements do not enter the decrement stream); exact integer-cent arithmetic.

A reimbursement counts in P only when its canonical payout fact is complete under 13.2B-D3 and 13.2B-D4. A refund's credit reversal and the completion of its P_new must therefore become canonical in the same transaction. RCSS must not record a credit reversal whose reimbursement is still pending, because O − E = X + P would be false in that interval.

### 29.3 13.2B-D2 — Mixed-tender debt-first priority (APPROVED)

For a refund of value V on a sale, where V is the sum of reversed line values under the cumulative rounding rule, outstanding debt on the refunded sale takes priority over returning money:

    D_required = min(V, U_before, E_credit_before) = min(V, U_before)     because U <= E by 13.2B-D1
    C >= D_required, and therefore D = D_required

- Only the refunded sale's own obligation is reduced. Obligations from other sales are never reduced by this refund.
- After the debt-first requirement is satisfied, the residual value V − D_required may be allocated only within these capacities: cash tender reversal <= effective cash tender; card tender reversal <= effective card tender; additional credit reversal C − D_required (which is P_new) <= E_credit_before − D_required and subject to the 13.2B-D4 reimbursement rules.
- Interaction with the reimbursement waterfall: when V >= U_before, the credit reversal extinguishes the sale's debt and any further credit reversal is reimbursement P_new. When V < U_before, the whole refund value is credit reversal applied to debt; no money is returned and P_new = 0.
- An Owner-requested allocation is an instruction, never an authoritative amount. It cannot override the debt-first requirement. Trusted server logic recomputes V, D_required, every tender capacity, and every reimbursement cap after acquiring the required locks, rejects any mismatch without side effects, and persists only server-derived amounts.

### 29.4 13.2B-D3 — External card refund confirmation (APPROVED)

- RCSS has no card-terminal or payment-provider refund integration in V1. No provider API, transaction reference, or automated settlement mechanism is frozen.
- An internal refund authorization is not proof that an external card refund succeeded.
- A card refund, whether it reverses card tender or reimburses previously repaid credit, is recorded as completed only after the external transaction is confirmed as successfully executed. The confirmation carries attributable human provenance.
- An Owner may not certify a terminal event merely because the Owner approved the refund. Refund approval and external-execution confirmation are distinct facts. Refund authority remains Owner-only under §3 and §6; confirmation provenance is not refund authority.
- A database transaction cannot atomically control a card terminal. The design must account for external success followed by RCSS failure or connectivity loss, declined or failed external refunds, and unknown external outcomes. None of these may produce a completed card fact, a card tender reversal, or a P contribution unless the confirmation rule is satisfied; an external success that RCSS could not finalize must remain explicitly visible for resolution rather than silently absorbed.
- The confirmation mechanism is not frozen here. The independent design review must examine the remote-Owner and on-site-Worker confirmation boundary (§29.8).

### 29.5 13.2B-D4 — Reimbursement provenance (APPROVED)

- Previously repaid credit may be reimbursed in cash.
- Card reimbursement for an obligation is limited to the actual card repayments allocated to that obligation, less previous card reimbursements for that obligation:

      card reimbursement <= Σ allocations to the obligation from repayments with method 'card'
                            − Σ previous completed card reimbursements for the obligation

- No card reimbursement may be justified by another customer's payment or by an allocation to another obligation.
- All reimbursements are capped by credit actually repaid and eligible for reimbursement: cumulative P <= R, and P_new arises only through the 13.2B-D1 waterfall.
- Every completed reimbursement has exactly one canonical payout fact.
- Every till cash payout has exactly one corresponding canonical cash movement in the refund event session. A cash reimbursement cannot create an unrecorded custody effect.
- A card reimbursement creates no till cash movement and is completed only under 13.2B-D3.

### 29.6 Worked examples (verified for this amendment)

R150/R100/R50 full refund of a credit-only sale (§28.17):

    O 15,000  R 10,000  X 0  U 5,000  V 15,000  C 15,000
    D = min(15,000, 5,000) = 5,000    P_new = 10,000
    after: E 0  X 5,000  P 10,000  U 0  store credit 0
    O − E = 15,000 = 5,000 + 10,000    R + X = 15,000 <= 15,000    P 10,000 <= R 10,000

Partially refunded credit sale (O 15,000, R 10,000, U 5,000):

    refund 1: C 3,000  D 3,000  P_new 0      after: E 12,000  X 3,000  P 0       U 2,000
              O − E = 3,000 = 3,000 + 0
    refund 2: C 4,000  D 2,000  P_new 2,000  after: E 8,000   X 5,000  P 2,000   U 0
              O − E = 7,000 = 5,000 + 2,000     (superseded identity required X = 7,000 > reachable 5,000)
    refund 3: C 8,000  D 0      P_new 8,000  after: E 0       X 5,000  P 10,000  U 0
              O − E = 15,000 = 5,000 + 10,000    P = R

Fully repaid credit sale (O 15,000, R 15,000 from cash 9,000 and card 6,000 allocated to this obligation):

    full refund: C 15,000  D 0 (no reduction row)  P_new 15,000
    O − E = 15,000 = 0 + 15,000
    valid: card 6,000 + cash 9,000, or cash 15,000    invalid: card 6,001 or more

Mixed-tender sale (cash R30, card R20, credit R50; repaid R15; outstanding R35; refund R60):

    D_required = min(6,000, 3,500) = 3,500    residual 2,500
    capacities: cash 3,000; card 2,000; extra credit min(5,000 − 3,500, 1,500 − 0) = 1,500
    valid (a): credit 3,500 + cash 2,500     after: cash 500, card 2,000, credit 1,500; X 3,500  P 0      U 0
    valid (b): credit 3,500 + card 2,000 + cash 500
    valid (c): credit 5,000 (P_new 1,500, paid per 13.2B-D4) + cash 1,000
               after: cash 2,000, card 2,000, credit 0; X 3,500  P 1,500  O − E = 5,000 = 3,500 + 1,500
    invalid:   cash 3,000 + card 2,000 + credit 1,000   (credit reversal 1,000 < D_required 3,500)
    every valid case: remaining effective tender 4,000 = 10,000 − 6,000

Card repayment provenance: a customer's card repayment of 2,000 is allocated 1,500 to an older obligation Q and 500 to the refunded obligation, which also received a cash repayment of 1,000 (R 1,500). A reimbursement of 1,500 may use card for at most 500; card 600 is invalid even though the customer paid 2,000 by card.

No duplicate economic counting: refund value is counted once as reversed line value, equal to the sum of tender reversals. A reimbursement appears once as a payout custody fact and is part of the credit tender reversal in the sales view; these are distinct dimensions, as a cash repayment is both a credit settlement and a cash movement, and no single total adds them. The obligation ledger changes only by reductions; repayment allocations and R are never netted by reimbursements. Only till cash payouts create cash movements.

### 29.7 Concurrency and financial safety requirements

These are design requirements, not implementation. Every economic capacity is recomputed after the required locks: effective lines and quantities, effective tenders, U, R, card-repaid allocations, previous reimbursements, payouts, and count-overlap capacity. The frozen order operation → session → sale-subject → customer → obligations → products (§28.13), after the existing membership and operation claim (§27.14), is preserved. No client-supplied amount is authoritative.

- Refund versus repayment: both serialize on the active session and the canonical customer lock. The later transaction recomputes U and R after the lock; a refund whose expected debt-first split changed is rejected without side effects.
- Two refunds of the same sale: the sale-subject lock and amendment revision serialize them. The second recomputes effective capacity or is rejected as stale; cumulative caps prevent over-refund.
- Mixed-tender refund versus correction: a correction can reclassify cash and card capacity. Both serialize on the session and sale-subject lock; the later one recomputes capacity against the revised effective tender or is rejected as stale.
- Refund versus closing: the session row lock serializes them. A refund after the session leaves the active state is rejected; a refund that commits first is included in the closing basis.
- External card success versus failed RCSS finalization: no completed card fact or P contribution may be fabricated. The attempt remains durable and visible for explicit resolution, retrying the same operation must not duplicate effects, and any later finalization recomputes capacity after locks.
- Same operation ID replay: the stored result is returned and no economic fact is duplicated; a changed payload under the same ID conflicts with no effects.
- Different operation ID with the same intent: post-lock revision and capacity recomputation reject the duplicate, or accept it only where remaining capacity genuinely permits.

### 29.8 Required independent review scope

The independent 13.2B design review must examine: the remote-Owner and on-site-Worker card confirmation boundary, including who observes the terminal, who confirms, what a non-financial authorization record may contain, and how pending confirmations interact with capacity, revision, closing, and membership revocation; the same-transaction completion of credit reversal and reimbursement under 13.2B-D1; the canonical payout fact and its cash-movement binding; the sale-value, cash, and credit consumer registries; and the discrepancy surface for external success with RCSS failure.

### 29.9 Documentation reconciliation required

These documents are not edited by this amendment. Each conflict needs a follow-up reconciliation:

- docs/specs/V1_PRODUCT_ENGINEERING_SPEC.md §4.5 and §6 (offline expected-cash projection), §6 and §8 (offline action lists), and acceptance criteria 20 and 24 describe permitted offline cash refunds and offline same-day corrections. Sprint 13 mutations are online-only (§3, §7).
- docs/specs/V1_PRODUCT_ENGINEERING_SPEC.md §4.8 and acceptance criterion 8 state that a credit-funded refund reduces the obligation, but omit reimbursement of previously repaid credit (13.2B-D1, 13.2B-D4) and mixed-tender debt-first priority (13.2B-D2).
- docs/specs/V1_PRODUCT_ENGINEERING_SPEC.md §4.2, §6, and acceptance criterion 23 define external-terminal confirmation for card sales only; card refund completion and confirmation provenance (13.2B-D3) are not stated.
- docs/architecture/V1_TECHNICAL_ARCHITECTURE.md §8 (offline refund creation and local refundable-value reservations), §11 (pending refund reservation projection), §12 (pending refund reconciliation), §21 (offline refund end-to-end tests), and §30 step 10 (bounded offline refund reservations) conflict with the online-only rule.

### 29.10 Open state

No executive policy decision among 13.2B-D1 to 13.2B-D4 remains open. 13.2B implementation remains unauthorized pending the 13.2B design revision, independent review, and 13.2A closure.

Update (2026-10-20): 13.2A closure is satisfied (§28 closure note). The confirmation boundary left open in §29.4 and §29.8 is resolved by the engineering interpretation recorded in §30. Implementation remains unauthorized pending senior engineer assessment of the 13.2B design freeze candidate.

## 30. Sprint 13.2B — Approved Engineering Interpretation and Shared Overlap Correction (2026-10-20)

**Status:** Recorded 2026-10-20. This section records an already-approved engineering interpretation and a design correction; it introduces no new executive decision and does not change 13.2B-D1 to 13.2B-D4, which remain exactly as approved in §29. It authorizes no migration or implementation. Design authority for the mechanisms is docs/decisions/SPRINT_13_2B_REVISED_TECHNICAL_DESIGN.md.

### 30.1 Refund authority and execution (interprets §3, §6 and 13.2B-D3)

- Only an active Owner may authorize or cancel a refund.
- An eligible active Owner or Worker of the shop may start an external execution attempt, report its outcome, and finalize the refund. Each of these is a separate online operation that requires the actor's membership to be active when that operation executes.
- Owner approval and physical execution confirmation are distinct attributable actions with distinct operations and records. Approval is never evidence of execution (13.2B-D3).
- The same Owner may perform both, as separate actions.
- Execution operations cannot change the authorized plan: sale, shop, lines, tender allocation, customer, obligation, planned reduction, reimbursement amounts and methods are fixed at authorization.
- An already-attempted external refund remains recoverable after the authorizing Owner is revoked: once an attempt is unresolved or executed, another eligible active Owner or Worker may report it, start any remaining leg and finalize, without changing the authorized plan. The authorizing Owner's identity remains permanently recorded, and an executed leg is never repeated.
- An untouched authorization (no attempt unresolved or executed) whose authorizing Owner has been revoked cannot begin execution. It may be cancelled by an active Owner or expire safely; it never completes without a new authorization.
- Revocation prevents new operations by the revoked member and never erases an accepted authorization, attempt, outcome report or completion. No outcome is ever confirmed automatically.

### 30.2 Shared stock-count overlap correction (interprets §15)

- A positive count difference whose reconciliation decision is unresolved and not superseded is not proof of non-overlap and must not be treated as definitively not_absorbed.
- Sale corrections and refunds must defer or reject restoration of the affected units until safe canonical evidence exists: an approved decision (absorbed, subject to claim capacity), a rejected decision, supersession by a later canonical count, a later watermark, a non-positive difference, or an explicit inactive-zero exclusion.
- Deferral uses the existing Owner acknowledgement and deferred_to_count state; otherwise the operation is rejected without side effects. Refunds with external money legs require that acknowledgement at authorization.
- This correction applies to the existing 13.0C correction path and to 13.2B refunds, ships before or with any 13.2B refund writer, and changes no correction or refund economics.

### 30.3 Unchanged

13.2B-D1 to 13.2B-D4, strict FIFO repayment allocation, the 13.2A ledger and conservation guards, 13.0A watermarks, event-session attribution and online-only Sprint 13 mutations are unchanged. Sprint 13.2A remains CLOSED — VERIFIED — UNCOMMITTED.

## 31. Design Authority Amendment — Zero-Leg Refund Transition Identity (2026-10-20)

**Status:** Explicitly approved by design authority on 2026-10-20. This narrowly amends the transition uniqueness rule in the 13.2B implementation design. The original frozen technical design remains preserved unchanged for traceability; its historical one-transition-per-operation rule is superseded only for the zero-leg path stated here.

The required zero-leg lifecycle remains `none → authorized → completed` within the authorization transaction. One canonical authorization operation may therefore produce two distinct transition events. The prior uniqueness rule allowing only one transition row for each `(shop_id, operation_id)` conflicts with that lifecycle requirement and is amended as follows:

- Each transition event has a unique identity qualified by shop, authorization, and monotonically increasing sequence number.
- Events are inserted in deterministic sequence order. Each event's `from_state` must equal the prior event's `to_state`.
- The sole permitted operation reuse is exactly the pair `none → authorized` then `authorized → completed`, in sequence 1 and 2, for an owner-authorized refund created in the same transaction, with no authorized payment legs, and with the matching immediate finalisation phase and completion.
- All other operations may create at most one transition event. The immediate pair remains immutable and attributable to its single canonical operation; operation replay returns the recorded result and cannot repeat financial effects.
- Refunds with any external payment leg retain the existing durable multi-operation authorization, attempt, report, and finalization lifecycle.

This amendment changes transition event identity/cardinality only. It does not change role authority, tenant binding, transition legality, plan immutability, operation idempotency, financial conservation, debt-first allocation, or the prohibition on duplicate economic facts. The database must enforce the exception in both the immediate insert guard and deferred commit assertion.
