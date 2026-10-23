# Sprint 13.3 — Operation Resolution: Technical Design (Rev 4)

**Labels:** [FROZEN] earlier frozen record · [APPROVED Dn] Co-CEO policy of 2026-10-21 · [EXISTING] verified in
the current migrations or local catalog · [PROPOSED] this design.

> **Status (2026-10-21):** Design only. **Implementation is NOT authorised.** Revision 4 is a narrowly scoped
> security-gate amendment: it registers **F-NET** as a production-activation security gate (§21). Independent
> confirmation of Revision 3 passed R-1, R-2, R-3, R-4 and P-2; none is reopened, and no design contract, test
> specification or invariant is changed by this revision. Approved policies D1–D8, the append-only chain, Owner-only
> decisions, controlled LOCAL_RECOVERY reconciliation, the refund-lifecycle exclusion, the Q1–Q4 defaults and the
> late-sale/count precedence are unchanged. No earlier frozen document is edited.
>
> **Revision history (non-normative):**
>
> - Rev 1 — first complete design (SHA-256 `2cf647f8c26b6502d55ef4431c5f3cdf55d8d1765ef8c03b1e75e2a8bb7a986e`).
> - Rev 2 — SHA-256 `2ecc23854cfa239a893c8843ea76cd314c89d701b8f9c18dd989044820c9a003`. R-1: `no_external_effect_by_type` is no longer derived from `owner_operation_effect_risk`;
>   a versioned exposure classifier (`rcss.resolution.exposure.v1`) with an exhaustive sale matrix and a pinned
>   no-effect type list (§3). R-2: a privilege-separated writer role, a fingerprint-pinned transitive call graph, a
>   runtime and activation boundary check and layered guards (§12.1–§12.5). R-3: a catalog-complete conservation
>   manifest of 94 existing tables plus sequences, fail-closed on schema additions (§12.6–§12.9). R-4:
>   barrier-controlled concurrency with single-waiter proofs, and a monotonic device merge protocol (§11, §13, §17.7).
>   The Revision 1 statement that `owner_operation_effect_risk = NO_EXTERNAL_EFFECT` proves absence of effect, and
>   the Revision 1 regex body scan as the zero-effect enforcement, are **withdrawn**. §22 maps every correction.
> - Rev 3 — SHA-256 `1c86d6d8439d2e14bfb8d1ceb2e59d1eeec0eb9664faecbca470b24d3e3b4d76`. R-2: the Rev 2 per-schema `ALTER DEFAULT PRIVILEGES` (§9.6) was ineffective against the
>   built-in global `PUBLIC` EXECUTE and is **withdrawn**. It is replaced by an effective-privilege contract C-1..C-7,
>   a dedicated schema `rcss_resolution`, an exact migration sequence, pinned `PUBLIC` baselines and verified
>   PostgreSQL facts PF-1..PF-7 (§12.1–§12.5). R-3: collation only on text keys (§12.7). P-2: L5 hashing is
>   test-time evidence only (§12.3, §12.7). Gates F-V (HIGH) and P-1 (§21). Finding F-NET reported. §22.4 maps
>   the Rev 3 changes.
> - Rev 4 (this file) — F-NET security disposition only: §21 registers F-NET as an explicit production-activation
>   security gate (conditional acceptance, acceptance evidence, stop conditions); §12.2.1, §18, §19 and §20 are
>   aligned by cross-reference; §22.5 records the amendment. F-V and P-1 are preserved unchanged.

## 0. Repository identity and verification performed

- Repository `/Users/siyazingcaqithi/Documents/remote-shop-control-system`, branch `main`, HEAD `0cc474b`.
- 98 migrations on disk; the local RCSS database (port 54332, PostgreSQL 17.11) is at the same 98 (`20261102096000`).
- All of Sprint 13 (13.0A–13.2B) is uncommitted. Sprint 13.2B is CLOSED — VERIFIED — UNCOMMITTED.
- Database inspection was read-only (`default_transaction_read_only=on`).

| #   | Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Evidence                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| V1  | Terminal operation rows are immutable; resolution must be a linked append-only fact                                                                                                                                                                                                                                                                                                                                                                                                                                   | Sprint 5 decisions §45; `private.guard_operation_write`                                  |
| V2  | `private.finish_operation` changes only `claimed`/`awaiting_dependencies` rows and requires the claim and execute settings                                                                                                                                                                                                                                                                                                                                                                                            | Catalog                                                                                  |
| V3  | `result_metadata` accepts only `{entity_refs:[{type,id}]}` (≤16 entries)                                                                                                                                                                                                                                                                                                                                                                                                                                              | `private.validate_operation_result_metadata`                                             |
| V4  | `stock_counts` and `stock_reconciliation_decision_lines` reject UPDATE/DELETE; count `validity` is fixed at insert                                                                                                                                                                                                                                                                                                                                                                                                    | Triggers `stock_counts_immutable`, `stock_decision_lines_immutable`                      |
| V5  | `open_shop_session` locks `shops … FOR NO KEY UPDATE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Catalog                                                                                  |
| V6  | `owner_operation_effect_risk` returns `UNKNOWN_EFFECT` for all `sale.refund.*` types                                                                                                                                                                                                                                                                                                                                                                                                                                  | Live evaluation (§15.1)                                                                  |
| V7  | The evidence intent RPC selects `kind_version=1` only and requires `state='accepted'`; the evidence capability check pins exactly 5 registry rows                                                                                                                                                                                                                                                                                                                                                                     | `20261102050000…:497,513,918-930`                                                        |
| V8  | The 11.4b association view classifies late `sale.create` against approved adjustments by session ordinal                                                                                                                                                                                                                                                                                                                                                                                                              | `20261028030000…:83-110`                                                                 |
| V9  | Device `LOCAL_RECOVERY` codes and projection behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `sync-coordinator.ts:253-392`, `outbox-repository.ts:1261-1373`, `projection.ts:543-546` |
| V10 | The attention page lists operations in `awaiting_dependencies`/`rejected`/`needs_attention`, except `rejected` with `NO_EXTERNAL_EFFECT`                                                                                                                                                                                                                                                                                                                                                                              | Current `owner_attention_page`                                                           |
| V11 | `product_kind` is exactly `{physical, digital_service}`; `products.kind` is immutable (`guard_product_mutation`)                                                                                                                                                                                                                                                                                                                                                                                                      | `pg_enum`; guard body                                                                    |
| V12 | `sale.create` payload versions 1–3 have exact validators `private.parse_sale_payload_v1/v2/v3`. v1 has **no tenders**, and `create_sale` finishes v1 as `needs_attention / payment_allocation_required`. v2 tenders are `cash`/`card`. v3 requires `credit` (credit-only or credit+cash) and a `customerId`. Lines carry `productId` but no product kind                                                                                                                                                              | Catalog                                                                                  |
| V13 | `owner_operation_effect_risk` derives `sale.create` from physical lines and cash/card tenders only. A **credit-only** sale whose lines are all `digital_service` evaluates to `NO_EXTERNAL_EFFECT`. A line whose `productId` is not found counts as non-physical. Credit is ignored (frozen Sprint 12 §7.1: "credit → an obligation, no money")                                                                                                                                                                       | Catalog body                                                                             |
| V14 | `postgres` is not a superuser but has `BYPASSRLS` and `CREATEROLE`; `service_role` has `BYPASSRLS`. Forced RLS therefore does **not** bind `postgres`                                                                                                                                                                                                                                                                                                                                                                 | `pg_roles`                                                                               |
| V15 | **Corrected in Rev 3.** No global default-ACL entry exists. Every function created without an explicit ACL is executable by `PUBLIC` (built-in default, PF-1), in every schema; the per-schema entry `postgres/public/f {postgres=X}` cannot remove that. All 99 `public` application functions have `PUBLIC` revoked explicitly (repository convention). Four `private` functions remain `PUBLIC`-executable: `inventory_uuid`, `credit_reservation_quota`, `credit_reservation_ttl`, `reject_owner_review_mutation` | `pg_default_acl`; `has_function_privilege`; probe P1                                     |
| V16 | The transitive callee closure of the kernel entry points and the reused read helpers is 28 functions. Exactly four are volatile (`begin_operation`, `finish_operation`, `enroll_device_actor`, `preserve_revoked_operation`). They write only `operations`, `operation_payloads`, `operation_conflicts`, `operation_dependencies`, `devices` and `device_actors`. None contains a dynamic `EXECUTE`                                                                                                                   | Catalog body references (§12.2)                                                          |
| V17 | Triggers on the kernel tables resolve to 19 functions. None contains DML                                                                                                                                                                                                                                                                                                                                                                                                                                              | Catalog (§12.2)                                                                          |
| V18 | `private.sale_refund_complete` (postgres-owned, `SECURITY DEFINER`) writes refund financial facts, but first requires the given operation to be `claimed`, owned by `auth.uid()` and of type `sale.refund.finalize`/`sale.refund.authorize` (else `refund_completion_operation_invalid`, 42501)                                                                                                                                                                                                                       | Catalog body                                                                             |
| V20 | `PUBLIC` has USAGE on `public`, `pg_catalog`, `information_schema` and `net`; EXECUTE on 10 non-built-in functions (all in `net`); full DML on `net.http_request_queue` and `net._http_response`; USAGE/SELECT/UPDATE on `net.http_request_queue_id_seq`; TEMP but not CREATE on the database. No function in `pg_catalog` has `oid ≥ 16384`                                                                                                                                                                          | Catalog (read-only)                                                                      |
| V21 | Rolled-back probe (one transaction ending in `ROLLBACK`; afterwards no probe schema or role existed and no global default-ACL row existed): P1 a per-schema default revoke leaves `PUBLIC` EXECUTE; P2 the global revoke removes it; P3 the creator holds ADMIN only; P4/P5 `ALTER OWNER` needs SET ROLE and schema CREATE; P6 ownership survives revoking that CREATE; P7 a fresh `NOINHERIT` role can call 10 non-built-in functions through `PUBLIC`; P8/P9 a non-inheriting grant stays non-inheriting            | Probe transcript (Rev 3 session)                                                         |
| V19 | 94 tables (92 in `public`/`private`, plus `storage.objects`/`storage.buckets`), all with a primary key. Four sequences: `inventory_movement_ledger_seq`, `cash_movements_ledger_seq_seq`, `customer_identity_reveal_audit_id_seq`, `evidence_access_handle_audit_id_seq`. Non-system schemas: `_realtime, auth, extensions, graphql, graphql_public, net, private, public, realtime, storage, supabase_functions, supabase_migrations, vault`                                                                         | Catalog                                                                                  |

## 1. Policy traceability (D1–D8)

| Policy             | Requirement                                                                                                 | Design sections | Enforcement                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| D1 Scope           | Eligible C1/A1 terminal operations and late-sale/count overlap; exclude the 13.2B refund lifecycle and A8   | §2, §3.1        | Eligibility predicate; refund tables are never written (§12)                                                                           |
| D2 Zero effect     | No create/alter/reverse/delete of any canonical financial or inventory fact                                 | §12             | Writer role privileges, pinned call graph, runtime and activation boundary, immutable-fact guards, full-database conservation manifest |
| D3 Canonical proof | Only canonical records establish facts; acknowledgement never closes                                        | §3, §4, §14     | Versioned classifier; pinned no-effect type list; tier CHECKs; closure requires all-verified                                           |
| D4 Authority       | Active Owner only for decisions                                                                             | §8              | Record role CHECK; writer RPC role check                                                                                               |
| D5 Revision        | Append-only superseding chain with reason, actor, session, predecessor                                      | §7, §9.3        | Immutable rows; linear chain keys                                                                                                      |
| D6 LOCAL_RECOVERY  | Claims preserved, deduplicated, compared, never posted; device clearing defined                             | §6, §13         | Claim table, device fences, monotonic merge protocol                                                                                   |
| D7 Evidence        | Investigation only                                                                                          | §16             | Writer role has no evidence privileges; classifier never reads evidence                                                                |
| D8 Late sale/count | Pending unresolved; explicit no-valid-decision outcome; zero difference proves nothing; no double deduction | §5              | Derivation precedence; nothing posted                                                                                                  |

## 2. Scope

### 2.1 In scope

1. **Operation subjects:** every terminal operation that the attention page shows as **C1** or **A1** (V10), using the corrected effect-risk function of §15. The effect-risk function decides **attention membership only**. It is never a proof oracle (§3).
2. **Late-sale/count overlap:** the goods rows of a `sale.create` subject (§5).
3. **LOCAL_RECOVERY claims** submitted from devices (§6).

### 2.2 Attention categories

- **In scope:** C1/A1 operation items (`operation:<id>`), plus claim items `local_claim:<id>` (§14).
- **Out of scope:** A2, W7, A3, A4, A6, A7, **A8** (D1), A9, W1–W6, I1, and the 13.2B `refund:<authorization_id>` items (D1).

## 3. Exposure classification (R-1 correction)

### 3.1 Subjects and eligibility

A subject is `(shop_id, subject_kind ∈ {'operation','local_claim'}, subject_id)`. It is always resolved by
`(shop_id, id)`; a subject in another shop is indistinguishable from a missing one.

`rcss_resolution.resolution_subject_eligible(shop, kind, id)`:

- **operation:** the row exists in `shop`, `state ∈ {needs_attention, rejected}`, and it is not (`rejected` and effect risk `NO_EXTERNAL_EFFECT`). This is the attention membership rule, and the only use of `owner_operation_effect_risk` in 13.3.
- **local_claim:** the claim exists in `shop`.

### 3.2 Versioned classifier `rcss.resolution.exposure.v1`

`rcss_resolution.resolution_exposure_v1(p_shop, p_type, p_version, p_payload)` is a postgres-owned, `STABLE`,
`SECURITY DEFINER` function with `search_path=''` and no client grants. It returns ordered rows
`(line_no, domain, product_id, claimed_amount_cents, claimed_quantity, derivation_status)`. The version string
`rcss.resolution.exposure.v1` is stored on every record (§9.3). A behavioural change requires a new function
version, a new string and a reviewed re-pin. A record is always re-derived with the classifier version it names.

**Domains in v1:** `none`, `cash`, `external_payment`, `credit_receivable`, `goods` (per product), `service` (per
product), `unknown`, `integrity`.

**Inputs (all canonical and immutable):**

- the `operations` row (type, payload version, state);
- the `operation_payloads` row;
- `products` rows looked up by `(shop_id, id)`. The kind is immutable (V11).

The claimed amounts and quantities are display-only. No outcome depends on them.

**Algorithm for `sale.create`:**

1. Missing payload → one row `unknown/payload_missing`. Stop.
2. If `p_version ∉ {1,2,3}` → `unknown/version_unsupported`. Stop.
3. Run the exact validator for the version (V12). A null result → `unknown/payload_invalid`. Stop.
4. For each validated line, look up `products(shop_id = p_shop, id = productId)`:
   - not found → one `unknown/product_unresolved` row for that line (the other lines still classify);
   - `kind='physical'` → one `goods` row per distinct product (`claimed_quantity` = Σ `quantityThousandths`/1000);
   - `kind='digital_service'` → one `service` row per distinct product;
   - any other kind → `unknown/kind_unrecognised`. Unreachable in v1, because the enum is pinned by the capability check and an enum change fails activation.
5. Tenders:
   - v1 has none → one `unknown/tender_unspecified` row.
   - v2/v3: `cash` → one `cash` row; `card` → one `external_payment` row; `credit` → one `credit_receivable` row (customer identity is not copied).
6. No path produces `none` for `sale.create`. **`no_external_effect_by_type` can never apply to a sale** (§3.3).

**Other types:**

| Type (versions)                                                                                      | Rows (v1 semantics)                                                                                                                      |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `expense.record` v2                                                                                  | validator `private.expense_payload_v2_valid`. `till_cash` → `cash`; `non_till` → `external_payment`; invalid → `unknown/payload_invalid` |
| `expense.record` v1                                                                                  | `unknown/derivation_unsupported` (no standalone v1 validator exists; fail closed)                                                        |
| `credit.repayment.record` v1                                                                         | `method='cash'` → `cash`; `'card'` → `external_payment`; else `unknown`                                                                  |
| `bank_deposit.record` v1                                                                             | `cash`                                                                                                                                   |
| `purchase.record_emergency` v1–v2, `purchase.receive`, `inventory.convert`, `inventory.write_off` v1 | `unknown/derivation_unsupported` (no reviewed per-product parser in v1)                                                                  |
| `sale.correct` v1                                                                                    | `unknown/derivation_unsupported`                                                                                                         |
| `sale.refund.attempt_start` v1                                                                       | `method='card'` → `external_payment`; `'cash'` → `cash`; else `unknown`                                                                  |
| Types in the no-effect list (§3.3), listed versions only                                             | `none`                                                                                                                                   |
| Any other type or version                                                                            | `unknown/type_unsupported`                                                                                                               |

**Residue (all types, after the rows above):** if any row of the canonical residue set (§12.9) references the
operation, append one `integrity/canonical_residue_present` row. A terminal non-accepted operation should have no
residue, so a hit means corruption, and the subject can never close. The **absence** of residue is never used to
infer that a physical event did not occur.

### 3.3 No-effect type list `rcss.resolution.no_effect_types.v1` (pinned constant)

`no_external_effect_by_type` is provable only by the predicate:

```
P_NE(op) := (op.operation_type, op.payload_version) ∈ NO_EFFECT_TYPES_v1
            AND op.state ∈ {'needs_attention','rejected'}
            AND NOT residue(op)                        -- §12.9, a necessary integrity condition only
```

The predicate does not read the payload, `owner_operation_effect_risk`, any amount, or any absence of financial rows
as evidence of physical non-occurrence. It is sufficient because **the operation type's contract contains no
transfer of cash, payment, credit, goods or service**, so no outcome of that operation can have carried one.

| Type                                                                                                | Versions | Why the contract carries no external effect                                                               | Canonical writer evidence                                                       |
| --------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `cash.count`                                                                                        | 1, 2     | Records a count of cash already in custody; nothing changes hands                                         | `cash_count` writes only `cash_counts`                                          |
| `stock.count_submit`                                                                                | 1        | Records counted quantities; nothing moves                                                                 | writes only `stock_counts`, `stock_count_lines`, `stock_count_scope_exclusions` |
| `stock.reconciliation_decide`                                                                       | 1        | Owner ledger decision on a past count                                                                     | writes decisions, decision lines and the ledger adjustment only on acceptance   |
| `purchase.record`                                                                                   | 1        | Owner procurement order; goods arrive only through `purchase.receive`; no payment is part of the contract | writes `purchases`, `purchase_lines`, `purchase_line_costs` only                |
| `inventory.opening_balance`                                                                         | 1        | Declares pre-existing stock; no physical event                                                            | writes opening rows and the opening movement only on acceptance                 |
| `sale.refund.authorize`, `sale.refund.attempt_report`, `sale.refund.finalize`, `sale.refund.cancel` | 1        | 13.2B §4: none of these sanctions a physical act; physical acts belong to accepted `attempt_start` only   | 13.2B §8.16/§16                                                                 |
| `resolution.verify`, `resolution.acknowledge`, `resolution.withdraw`, `recovery.claim_submit`       | 1        | 13.3 records only (§12)                                                                                   | §12                                                                             |

Excluded with reason:

- `sale.create`, `sale.correct`, `expense.record`, `credit.repayment.record`, `bank_deposit.record`, `purchase.record_emergency`, `purchase.receive`, `inventory.convert`, `inventory.write_off`: their contracts carry goods, money, credit or service.
- `sale.refund.attempt_start`: it sanctions a physical act (13.2B §23 item 2).
- Any new type or payload version is absent until a reviewed list version adds it.

### 3.4 Exhaustive `sale.create` exposure matrix

"Residue" means the §12.9 set for the operation. "Verifiable rows" are the only rows that any v1 proof can close.
Every row applies equally to `rejected` and `needs_attention`; the state affects only eligibility (§3.1).

| #       | Payload claims                                                     | Server establishes canonically                                                           | Effect that may remain                 | v1 rows                                                                  | `no_external_effect_by_type` provable? | Proof predicate for any verified row     | Rejecting test                                                    |
| ------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| S-1     | Physical lines; cash                                               | Validated payload; product kinds; terminal non-accepted state; residue present or absent | Goods left; cash received              | `goods(P…)`, `cash`                                                      | No                                     | `goods`: §5 represented; `cash`: none    | DER-S1                                                            |
| S-2     | Physical; card                                                     | as S-1                                                                                   | Goods left; card charged               | `goods`, `external_payment`                                              | No                                     | `goods`: §5                              | DER-S2                                                            |
| S-3     | Physical; credit only (v3)                                         | as S-1                                                                                   | Goods left; debt unrecorded            | `goods`, `credit_receivable`                                             | No                                     | `goods`: §5                              | DER-S3                                                            |
| S-4     | Physical; cash + card (v2)                                         | as S-1                                                                                   | Goods, cash, card                      | `goods`, `cash`, `external_payment`                                      | No                                     | `goods`: §5                              | DER-S4                                                            |
| S-5     | Physical; cash + credit (v3)                                       | as S-1                                                                                   | Goods, cash, debt                      | `goods`, `cash`, `credit_receivable`                                     | No                                     | `goods`: §5                              | DER-S5                                                            |
| S-6     | Service lines; cash                                                | as S-1                                                                                   | Service delivered; cash received       | `service(P…)`, `cash`                                                    | No                                     | none                                     | DER-S6                                                            |
| S-7     | Service; card                                                      | as S-1                                                                                   | Service; card                          | `service`, `external_payment`                                            | No                                     | none                                     | DER-S7                                                            |
| **S-8** | **Service only; credit only (v3)**                                 | as S-1                                                                                   | **Service delivered; debt unrecorded** | `service`, `credit_receivable`                                           | **No** (Rev 1 defect)                  | none                                     | **DER-R1**                                                        |
| S-9     | Service; cash + credit                                             | as S-1                                                                                   | Service, cash, debt                    | `service`, `cash`, `credit_receivable`                                   | No                                     | none                                     | DER-S9                                                            |
| S-10    | Physical and service lines; any tender                             | as S-1                                                                                   | All of the above                       | `goods` per physical product, `service` per service product, tender rows | No                                     | `goods`: §5                              | DER-S10                                                           |
| S-11    | v1 lines, no tenders                                               | Validated lines; `payment_allocation_required`                                           | Goods or service; unknown money        | line rows + `unknown/tender_unspecified`                                 | No                                     | `goods`: §5 (cannot close: unknown row)  | DER-S11                                                           |
| S-12    | Payload missing                                                    | Absence of the payload row                                                               | Unknown                                | `unknown/payload_missing`                                                | No                                     | none                                     | DER-S12                                                           |
| S-13    | Malformed payload                                                  | Validator rejects                                                                        | Unknown                                | `unknown/payload_invalid`                                                | No                                     | none                                     | DER-S13                                                           |
| S-14    | Unsupported version                                                | Version outside 1–3                                                                      | Unknown                                | `unknown/version_unsupported`                                            | No                                     | none                                     | DER-S14                                                           |
| S-15    | `productId` absent in this shop (other shop's product, fabricated) | Lookup by `(shop,id)` fails                                                              | Unknown goods or service               | `unknown/product_unresolved` + others                                    | No                                     | none for that line; subject cannot close | DER-S15                                                           |
| S-16    | Product kind outside `{physical, digital_service}`                 | Enum pinned                                                                              | Unknown                                | `unknown/kind_unrecognised`                                              | No                                     | none                                     | DER-S16 (activation check on enum)                                |
| S-17    | Any of S-1..S-16 **with** residue                                  | Residue rows exist                                                                       | Corrupt state                          | rows + `integrity/canonical_residue_present`                             | No                                     | none; cannot close                       | DER-S17                                                           |
| S-18    | Any of S-1..S-16 **without** residue                               | No residue                                                                               | Unchanged; absence ≠ non-occurrence    | rows only                                                                | No                                     | as the row                               | DER-S18 (asserts residue absence never verifies money or service) |

**Proof soundness:**

- Only `goods` rows (via §5) and the claim-match code can become verified for a sale.
- A subject closes only if every row is verified.
- `cash`, `external_payment`, `credit_receivable`, `service`, `unknown` and `integrity` rows are never verified in v1.

Therefore no sale subject that may carry money, debt or service can close. The only sale that can close is one whose
every row is `goods` and represented by an approved count (§5).

### 3.5 Carried finding F-V (outside 13.3, reported)

A **rejected** credit-only or service-only sale has effect risk `NO_EXTERNAL_EFFECT` under the frozen Sprint 12
§7.1 derivation (V13). The attention page therefore treats it as INFORMATIONAL, and it is not a 13.3 subject. 13.3
cannot close it wrongly because it never sees it. Correcting its **visibility** would amend Sprint 12 §7.1 (§21).

## 4. Outcome taxonomy and proof matrix

Tiers: **verified** (canonical proof; closes; monotonic), **acknowledged** (Owner statement; never closes),
**unresolved** (explicit classification; never closes). **Superseded** = any non-latest record.

| Code                                          | Rows                                                                         | Tier         | Proof requirement (canonical, evaluated in the command)                                                                                         | Proof refs                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `no_external_effect_by_type`                  | `none`                                                                       | verified     | `P_NE(op)` (§3.3)                                                                                                                               | none (type, version and state are on the subject)  |
| `represented_by_count_adjustment`             | `goods(P)`, `sale.create` only                                               | verified     | §5 selects a candidate count with a complete approved decision [FROZEN Sprint 11 W3/X2/I72]                                                     | count, decision line, decision operation, movement |
| `claim_matches_accepted_operation`            | every row of a claim                                                         | verified     | Operation `(shop, original_operation_id)` is `accepted`, with equal `semantic_hash`, actor, type and version                                    | operation                                          |
| `count_decision_pending`                      | goods                                                                        | unresolved   | §5 [APPROVED D8]                                                                                                                                | count                                              |
| `no_valid_approved_count_decision`            | goods                                                                        | unresolved   | §5, detail `rejected` / `superseded_undecided` [APPROVED D8]                                                                                    | count                                              |
| `zero_difference_no_inference`                | goods                                                                        | unresolved   | §5 [APPROVED D8]                                                                                                                                | count                                              |
| `count_evidence_incomplete`                   | goods                                                                        | unresolved   | approve line without an accepted decide operation or its movement                                                                               | count                                              |
| `session_order_unknown`                       | goods                                                                        | unresolved   | §5 [FROZEN Sprint 11 X2]                                                                                                                        | count                                              |
| `no_later_count`                              | goods                                                                        | unresolved   | no candidate                                                                                                                                    | —                                                  |
| `no_canonical_proof_available`                | `cash`, `external_payment`, `credit_receivable`, `service`, non-sale `goods` | unresolved   | always in v1. A cash count variance, a deposit variance or any count is never proof of a particular sale, expense, repayment, payout or service | —                                                  |
| `exposure_unknown`                            | `unknown`                                                                    | unresolved   | always                                                                                                                                          | —                                                  |
| `canonical_residue_present`                   | `integrity`                                                                  | unresolved   | residue found                                                                                                                                   | —                                                  |
| `claim_tracked_by_operation`                  | claim                                                                        | unresolved   | matching terminal non-accepted operation; the claim follows that operation's chain (§6.4)                                                       | operation                                          |
| `canonical_operation_not_terminal`            | claim                                                                        | unresolved   | matching operation not terminal                                                                                                                 | operation                                          |
| `operation_id_held_by_different_operation`    | claim                                                                        | unresolved   | same id, different hash, actor, type or version                                                                                                 | operation                                          |
| `device_sequence_held_by_different_operation` | claim                                                                        | unresolved   | `(shop, device, local_sequence)` held by another operation                                                                                      | operation                                          |
| `no_canonical_operation`                      | claim                                                                        | unresolved   | neither key held                                                                                                                                | —                                                  |
| `claim_unparseable`                           | claim `unknown`                                                              | unresolved   | envelope failed validation                                                                                                                      | —                                                  |
| `owner_acknowledged`                          | any non-verified row                                                         | acknowledged | none: the Owner's statement, reason, note and links (§7.3)                                                                                      | links                                              |

**Rules:**

- **Acknowledgement layering.** An active acknowledgement sets `tier='acknowledged'` and `code='owner_acknowledged'` on each non-verified row. The server classification stays in `classification_code`.
- **Closure.** `closes_subject` holds if and only if there is at least one row and every row is `verified`.

Category mapping:

- **Verified factual resolution:** the three verified codes.
- **Administrative acknowledgement:** `owner_acknowledged`.
- **Unresolved uncertainty:** every unresolved code.
- **Superseded resolution:** any non-latest record.
- **Late-sale/count specific:** the seven §5 codes.

## 5. Late-sale/count derivation (D8; unchanged from Rev 1)

`rcss_resolution.resolution_goods_count_disposition(shop, operation_id, product_id)` is a postgres-owned, `STABLE` function.
It runs for each `goods` row of a `sale.create` subject.

**Candidates:** counts `C` in `shop` with:

- `C.validity='valid'`;
- a `stock_count_lines` row for the product;
- `ord(So) is null or ord(Sc) is null or ord(So) ≤ ord(Sc)`.

**Per candidate:**

1. Null ordinal → `session_order_unknown`.
2. Else `difference = 0` → `zero_difference_no_inference`.
3. Else by `private.stock_count_line_decision_state`:
   - `approved` with a complete decision (approve, `approved_delta ≠ 0`, accepted `stock.reconciliation_decide`, `count_adjustment` movement present) → `represented_by_count_adjustment`; incomplete → `count_evidence_incomplete`;
   - `rejected` → `no_valid_approved_count_decision/rejected`;
   - `superseded_undecided` → `no_valid_approved_count_decision/superseded_undecided`;
   - `pending` → `count_decision_pending`.

**Fold:** `represented_by_count_adjustment` > `session_order_unknown` > `count_decision_pending` >
`count_evidence_incomplete` > `no_valid_approved_count_decision` > `zero_difference_no_inference` >
`no_later_count`. Ties go to the lowest `shop_count_ordinal`.

13.3 posts nothing, so representation consumes no capacity and cannot double-deduct inventory. Counts and decisions
are insert-only (V4) and a READ COMMITTED snapshot never sees uncommitted rows, so a later evaluation can only move a
product towards `represented_by_count_adjustment`.

All rows of one record are derived by **one SQL statement**, so a record reflects a single snapshot.

## 6. LOCAL_RECOVERY claims (D6; unchanged except §6.2 step 3)

### 6.1 Non-goals

A claim is never executed, posted, promoted or used as a dependency. It never enters `operations` under its
original id, and no financial reader reads it.

### 6.2 Submission (`recovery.claim_submit` v1, online-only)

The payload is exactly `{claimEnvelope, deviceRecoveryCode}`.

1. `claimEnvelope.shop_id` equals the submission shop (else `claim_shop_mismatch`). `claimEnvelope.device_id` equals the submission envelope's `device_id` (else `claim_device_mismatch`).
2. **Submitter:**
   - an active Owner; or
   - the active Worker who is the claimed actor. A Worker submitting another actor's claim gets `rejected / claim_actor_not_authorized`.

   Non-members and revoked callers are denied by the kernel.

3. **Parse** with `private.parse_operation_envelope` plus the type's exact validator. On success, the claim's exposure rows come from **the same classifier `rcss.resolution.exposure.v1`** applied to the claim payload, with products looked up in the claim's shop. `envelope_hash = sha256(canonical_json_text(claimEnvelope))`, capped at 64 KiB. An unparseable envelope stores no payload and has one `unknown` row.
4. **Actor provenance:** `enrollment_verified` / `enrollment_unproven` from `device_actors`, mirroring `authorize_revoked_local_recovery`. Registered either way.
5. **Fences:** unique `(shop_id, device_id, original_operation_id)` and `(shop_id, device_id, original_local_sequence)`. Same key and same hash → `claim_already_registered`; different hash → `claim_key_conflict`. Both carry the claim reference, and the conflicting envelope stays in the submission operation's payload.

### 6.3 Comparison

Readers show the live claim match code and, for parsed sale claims, an **informational** §5 comparison using the
claimed session. This comparison is never stored as verified.

### 6.4 Folding and closure

- **Matching accepted operation:** an Owner verify closes the claim with `claim_matches_accepted_operation`.
- **Tracked by a terminal non-accepted operation:** the claim folds into that operation's attention item and ends when that operation's chain closes.
- **Other codes:** remain open until re-derivation changes them.

## 7. State machine and revision semantics (D5; unchanged)

### 7.1 Derived states

| State             | Condition                                            |
| ----------------- | ---------------------------------------------------- |
| `UNRESOLVED`      | no record                                            |
| `CLASSIFIED`      | latest record not closing, no active acknowledgement |
| `ACKNOWLEDGED`    | latest record not closing, acknowledgement active    |
| `CLOSED_VERIFIED` | latest record `closes_subject` (terminal)            |

### 7.2 Legal transitions (active Owner only)

| From                    | Command     | To                                                        | Guard                                                  |
| ----------------------- | ----------- | --------------------------------------------------------- | ------------------------------------------------------ |
| UNRESOLVED              | verify      | CLOSED_VERIFIED / CLASSIFIED                              | `expectedResolutionSeq=0`                              |
| UNRESOLVED              | acknowledge | ACKNOWLEDGED (or CLOSED_VERIFIED when every row verifies) | seq 0; reason                                          |
| CLASSIFIED              | verify      | CLOSED_VERIFIED / CLASSIFIED                              | seq = latest; must differ, else `resolution_unchanged` |
| CLASSIFIED              | acknowledge | ACKNOWLEDGED / CLOSED_VERIFIED                            | seq = latest; reason                                   |
| ACKNOWLEDGED            | verify      | CLOSED_VERIFIED / ACKNOWLEDGED (acknowledgement carried)  | seq = latest; must differ                              |
| ACKNOWLEDGED            | acknowledge | ACKNOWLEDGED (replaced) / CLOSED_VERIFIED                 | seq = latest; reason                                   |
| ACKNOWLEDGED            | withdraw    | CLASSIFIED / CLOSED_VERIFIED                              | seq = latest; reason                                   |
| CLASSIFIED / UNRESOLVED | withdraw    | —                                                         | `acknowledgement_not_active`                           |
| CLOSED_VERIFIED         | any         | —                                                         | `resolution_closed`                                    |

### 7.3 Record contents and carry-forward

- `record_kind`, and `reason_code`:
  - verify: `initial_review`, `recheck_after_count_decision`, `recheck_after_new_operation`, `recheck_other`;
  - acknowledge: `investigated_cause_unknown`, `owner_believes_effect_occurred`, `owner_believes_effect_did_not_occur`, `corrected_by_separate_command`, `awaiting_external_information`, `other_reviewed`;
  - withdraw: `acknowledgement_entered_in_error`, `new_information`.
- `note`: optional, ≤200 characters, sanitized. It belongs to the record that wrote it; verify records carry none.
- `supersedes_record_id`, the resolving operation's provenance, `classifier_version`, `exposure_fingerprint`, `closes_subject`.
- The acknowledgement block: `ack_active`, `ack_reason_code`, `ack_set_by_record_id`, plus link rows.

Carry-forward is server-copied: verify copies the acknowledgement and links, acknowledge replaces them, withdraw
clears them. `corrected_by_separate_command` requires 1–10 accepted links. Links never change a tier.

### 7.4 Chain invariants (immediate guard plus deferred commit check)

- Gapless `seq` and a single predecessor, so the chain is linear.
- One record per resolving operation.
- **Soundness:** every verified row re-derives verified with identical proof refs and the same classifier version.
- **Monotonicity:** every row verified in the predecessor is verified in the successor.
- The row set matches `exposure_fingerprint`.

## 8. Authority and revocation (D4; unchanged)

| Act                                      | Owner (active)               | Worker (active)                               | Revoked / non-member / anonymous          |
| ---------------------------------------- | ---------------------------- | --------------------------------------------- | ----------------------------------------- |
| verify / acknowledge / withdraw          | yes                          | `rejected / not_authorized`                   | kernel `not_authorized`, no operation row |
| `recovery.claim_submit`                  | yes, from the holding device | own claims only, from the holding device      | denied                                    |
| Evidence upload for an operation subject | 13.1 §27.7                   | source actor only (13.1 §27.7)                | denied                                    |
| Owner readers                            | yes                          | denied                                        | denied                                    |
| `worker_resolution_observations`         | whole shop                   | own operations and claims on the named device | denied                                    |

Records, claims and acknowledgements are immutable and survive revocation. Membership is read `FOR SHARE` by the
kernel, so revocation serialises with commands (RC-5).

## 9. Schema contract [PROPOSED]

### 9.0 Common rules

- **Tables:** in the dedicated schema `rcss_resolution` (Rev 3; reason in §12.4.1); RLS enabled and **forced**. The only policy on each 13.3 table is `INSERT TO rcss_resolution_writer WITH CHECK (true)`. No `SELECT`/`UPDATE`/`DELETE` policy and no table grant exists for `anon`, `authenticated` or `service_role`. `postgres` reads through `BYPASSRLS` (V14).
- **Writer role:** each 13.3 table grants `INSERT` only, to `rcss_resolution_writer` (§12.2, C-2).
- **Insert guards (BEFORE INSERT, row level) are `SECURITY INVOKER`.** Their first check is `current_user = 'rcss_resolution_writer'`, so a row can be inserted only while the writer role executes the statement. Every postgres-owned function, including any trusted Sprint 13 writer, runs as `postgres` and is rejected (`resolution_writer_role_required`). The remaining checks call `rcss_resolution.resolution_guard_context(...)`, a postgres-owned `STABLE` definer function that reads canonical rows:
  - the context-bound token `shop:row:operation:xid` (defence in depth);
  - `creation_xid = pg_current_xact_id()`;
  - the resolving operation is `claimed`, of an allowed 13.3 type, with `actor_user_id = auth.uid()`;
  - `rcss_resolution.resolution_boundary_intact()` (§12.5).

  Once `finish_operation` runs, the operation is no longer `claimed`, so no row can be added later in the same transaction.

- UPDATE, DELETE and TRUNCATE are rejected by triggers on every table.

### 9.1 `local_recovery_claims`

| Item    | Specification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns | `shop_id, id, device_id, original_operation_id, original_local_sequence bigint 1..2^53−1, claimed_actor_user_id, operation_type, payload_version int ≥1, claimed_session_id uuid` (claimed value, deliberately no FK), `claimed_client_created_at, device_recovery_code, envelope_hash bytea(32), parse_status ('parsed','unparseable'), actor_provenance_status ('enrollment_verified','enrollment_unproven'), submit_operation_id, submit_session_id, submitted_by, submitted_role CHECK IN ('owner','worker'), recorded_at, creation_xid`; **nullable:** `claimed_actor_membership_id` (FK `shop_memberships(id)`; guard checks same shop and user), `semantic_hash bytea(32)` |
| CHECKs  | `(parse_status='parsed') = (semantic_hash IS NOT NULL)`; machine-code regex on `device_recovery_code`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Keys    | PK `(shop_id,id)`; unique `(shop_id,device_id,original_operation_id)`, `(shop_id,device_id,original_local_sequence)`, `(shop_id,submit_operation_id)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| FKs     | `(shop_id,device_id)` → `devices`; `(shop_id,submit_operation_id,submit_session_id,submitted_by,submitted_role)` → `operations_amendment_provenance_unique`; `claimed_actor_user_id` → `auth.users`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### 9.2 `local_recovery_claim_payloads` (exists iff `parse_status='parsed'`)

`shop_id, claim_id, payload jsonb (≤131072 bytes storage backstop), creation_xid`. PK and FK `(shop_id,claim_id)` → 9.1.
A deferred check requires parent `parsed` ⇔ exactly one payload row.

### 9.3 `resolution_records`

| Item    | Specification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Columns | `shop_id, id, subject_kind ('operation','local_claim'), subject_id GENERATED (coalesce(subject_operation_id,subject_claim_id)) STORED, seq ≥1, record_kind ('verify','acknowledge','withdraw'), reason_code, classifier_version text CHECK = 'rcss.resolution.exposure.v1', operation_id, session_id, actor_user_id, actor_role CHECK ='owner', exposure_fingerprint bytea(32), closes_subject, ack_active, recorded_at, creation_xid`; **discriminators:** `subject_operation_id`, `subject_claim_id`, `supersedes_record_id` + `supersedes_seq`; **nullable:** `ack_reason_code`, `ack_set_by_record_id`, `note` |
| CHECKs  | `num_nonnulls(subject_operation_id,subject_claim_id)=1`; `(subject_kind='operation') = (subject_operation_id IS NOT NULL)`; `(seq=1) = (supersedes_record_id IS NULL)`; `num_nulls(supersedes_record_id,supersedes_seq) IN (0,2)`; `supersedes_seq IS NULL OR supersedes_seq = seq−1`; `ack_active = (ack_reason_code IS NOT NULL)`; `ack_active = (ack_set_by_record_id IS NOT NULL)`; `record_kind='withdraw' ⇒ NOT ack_active`; `record_kind='acknowledge' ⇒ ack_active AND ack_set_by_record_id = id`; `record_kind='verify' ⇒ note IS NULL`; reason enum per kind; `char_length(note) ≤ 200`                  |
| Keys    | PK `(shop_id,id)`; unique `(shop_id,subject_kind,subject_id,seq)`, `(shop_id,operation_id)`, `(shop_id,id,subject_kind,subject_id,seq)`, `(shop_id,id,creation_xid)`; partial unique `(shop_id,supersedes_record_id) WHERE NOT NULL`                                                                                                                                                                                                                                                                                                                                                                               |
| FKs     | `(shop_id,subject_operation_id)` → `operations`; `(shop_id,subject_claim_id)` → 9.1; resolver `(shop_id,operation_id,session_id,actor_user_id,actor_role)` → `operations_amendment_provenance_unique`; predecessor `(shop_id,supersedes_record_id,subject_kind,subject_id,supersedes_seq)` → own 5-column key; `(shop_id,ack_set_by_record_id)` → own PK                                                                                                                                                                                                                                                           |
| Indexes | `(shop_id,subject_operation_id,seq desc) WHERE subject_operation_id IS NOT NULL`; `(shop_id,subject_claim_id,seq desc) WHERE subject_claim_id IS NOT NULL`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### 9.4 `resolution_dispositions`

| Item    | Specification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns | `shop_id, record_id, line_no smallint 1..400, domain ('none','unknown','integrity','cash','external_payment','credit_receivable','goods','service'), tier ('verified','acknowledged','unresolved'), code, classification_code, derivation_status, creation_xid`; **discriminator:** `product_id` (non-null iff `domain IN ('goods','service')`); **proof columns:** `proof_count_id`, `proof_decision_line_id`, `proof_decision_operation_id`, `proof_movement_id`, `proof_operation_id`; **nullable:** `claimed_amount_cents`, `claimed_quantity numeric(14,3)`, `detail`                                                                                                                                                                        |
| CHECKs  | `(domain IN ('goods','service')) = (product_id IS NOT NULL)`; `tier='verified' ⇔ code IN ('no_external_effect_by_type','represented_by_count_adjustment','claim_matches_accepted_operation')`; `code='no_external_effect_by_type' ⇒ domain='none'`; `code='represented_by_count_adjustment' ⇒ domain='goods' AND` all four count-proof columns non-null; `domain IN ('cash','external_payment','credit_receivable','service','unknown','integrity') ⇒ code <> 'represented_by_count_adjustment' AND code <> 'no_external_effect_by_type'`; `tier='acknowledged' ⇔ code='owner_acknowledged'`; `tier <> 'acknowledged' ⇒ classification_code = code`; claim codes ⇔ `proof_operation_id` non-null; `detail` iff `no_valid_approved_count_decision` |
| Keys    | PK `(shop_id,record_id,line_no)`; unique `(shop_id,record_id,domain,coalesce(product_id,'00000000-0000-0000-0000-000000000000'))`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| FKs     | `(shop_id,record_id,creation_xid)` → 9.3; `(shop_id,proof_count_id)` → `stock_counts`; `(shop_id,proof_decision_line_id)` → decision lines PK; `(shop_id,proof_operation_id)` and `(shop_id,proof_decision_operation_id)` → `operations`; `proof_movement_id` → `inventory_movements(id)`; `(product_id,shop_id)` → `products`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Guard   | For a represented row, the decision line, decision operation and movement agree with the count, product and shop. All are immutable (V4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### 9.5 `resolution_links`

`shop_id, record_id, linked_operation_id, creation_xid`. PK `(shop_id,record_id,linked_operation_id)`. FKs to the
record (same transaction) and to `operations`.

Guard:

- the parent's `ack_active`;
- the linked operation is `accepted` and is not the subject (or the subject claim's submit operation);
- ≤10 per record.

Links never change a tier.

### 9.6 Changes to existing objects

- `operation_types`: insert the four 13.3 types `(1,1)`.
- `operation_execution_policy`: four branches `{required, require_empty, terminal_needs_attention, gate:null}` (re-pin, §16.3).
- `owner_operation_effect_risk`: §15.
- **New role `rcss_resolution_writer`** and **new schema `rcss_resolution`**, created by the exact sequence of §12.4.3.
- **No default-privilege change of any kind.** The Rev 2 per-schema `ALTER DEFAULT PRIVILEGES … IN SCHEMA private REVOKE EXECUTE … FROM PUBLIC` is **withdrawn**: a per-schema revoke cannot cancel the built-in global `PUBLIC` EXECUTE (PF-1, probe P1). The global alternative was assessed and rejected (§12.4.2). Safety rests on the effective-privilege contract C-1..C-7 (§12.2).
- No existing application function's ACL and no existing schema's ACL is changed.
- No change to `operations`, the kernel functions, any financial table or writer, or any 13.2B lifecycle object.

## 10. RPC contracts [PROPOSED]

### 10.1 Commands

The writer RPCs are owned by `rcss_resolution_writer` and are `SECURITY DEFINER`, `search_path=''`. Each has
`REVOKE ALL FROM PUBLIC, anon, authenticated, service_role`, then `GRANT EXECUTE TO authenticated`, and an explicit non-null ACL (§12.4.3 step 5):

- `public.resolution_verify(p_envelope jsonb) returns jsonb`
- `public.resolution_acknowledge(p_envelope jsonb) returns jsonb`
- `public.resolution_withdraw(p_envelope jsonb) returns jsonb`
- `public.recovery_claim_submit(p_envelope jsonb) returns jsonb`

| Type                     | Payload keys (exact)                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `resolution.verify`      | `subjectKind, subjectId, expectedResolutionSeq, reasonCode`                                           |
| `resolution.acknowledge` | `subjectKind, subjectId, expectedResolutionSeq, reasonCode, note, linkedOperationIds (0–10 distinct)` |
| `resolution.withdraw`    | `subjectKind, subjectId, expectedResolutionSeq, reasonCode, note`                                     |
| `recovery.claim_submit`  | `claimEnvelope, deviceRecoveryCode`                                                                   |

**Results:**

- Accepted: `entity_refs=[{type:'operation_resolution'|'local_recovery_claim', id}]`.
- Rejected codes:
  - `not_authorized`, `invalid_payload`
  - `resolution_session_stale`
  - `resolution_subject_not_found`, `resolution_subject_ineligible`
  - `resolution_seq_stale`, `resolution_closed`, `resolution_unchanged`
  - `acknowledgement_not_active`, `linked_operation_invalid`
  - `claim_shop_mismatch`, `claim_device_mismatch`, `claim_actor_not_authorized`, `claim_already_registered`, `claim_key_conflict`

Every rejection is decided before the first 13.3 insert.

`resolution_boundary_changed` is raised as an exception, so the whole transaction rolls back and no operation row
remains. Replay, payload conflict and exception semantics are the kernel's, unchanged. `expectedResolutionSeq` fences
stale intent across operation ids.

### 10.2 Command algorithm

The writer runs as `rcss_resolution_writer`.

1. `rcss_resolution.resolution_begin(p_envelope, <type>)` (postgres-owned bridge K1): checks `resolution_boundary_intact()` → `begin_operation`.
2. Role check (owner) → parse.
3. `rcss_resolution.resolution_lock_context(shop, envelope_session)` (K3): `shops FOR SHARE` → latest-session check.
4. `pg_advisory_xact_lock(hashtextextended('resolution-subject:'||shop||':'||kind||':'||id,0))`.
5. `rcss_resolution.resolution_snapshot(shop, kind, id)` (read layer, one statement): eligibility, latest record, re-derived rows.
6. Checks: seq, closed, acknowledgement and unchanged.
7. `rcss_resolution.resolution_append(...)`: role-owned; sets the token; inserts the record, dispositions and links.
8. `rcss_resolution.assert_resolution_record(shop, record, 'pre_finish')` (read layer).
9. `rcss_resolution.resolution_finish(shop, op, 'accepted', refs)` (K2).

At commit, the deferred `check_resolution_record_commit` runs (§7.4).

Steps 7–9 have no exception handler. A handler that maps errors to rejections must enclose all of steps 7–9
(13.2B §8.16 rule).

`recovery_claim_submit` uses K1, then K4 `recovery_claim_lock_context` (`shops FOR SHARE`, device claim advisory lock,
claimed-actor memberships `FOR SHARE` sorted by id), then the read layer `recovery_claim_snapshot`, then insert, then
K2.

### 10.3 Readers (postgres-owned, `STABLE`, unchanged from Rev 1)

- `public.owner_resolution_subject(p_shop_id, p_subject_kind, p_subject_id)`
- `public.owner_local_recovery_claims_page(p_shop_id, p_limit, p_cursor)`
- `public.worker_resolution_observations(p_shop_id, p_device_id, p_operation_ids uuid[≤200])`

Each latest record is returned with its `resolutionSeq`, `recordId` and per-row `tier`. The scope rules of Rev 1 §10.3
apply: Worker = own operations and claims on the named device; Owner = shop. They expose no payload, path, hash or
credential.

## 11. Lock order and concurrency

**Prefix (existing):** membership `FOR SHARE` → operation advisory lock → operation row `FOR UPDATE` (`begin_operation`).

| Path                | After the prefix                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| resolution commands | `shops FOR SHARE` (K3) → subject advisory lock → single-statement reads (no row locks) → inserts. FK checks take `KEY SHARE` on referenced rows |
| claim submit        | `shops FOR SHARE` (K4) → device claim advisory lock → claimed-actor memberships `FOR SHARE` (sorted) → reads → inserts                          |
| readers             | one statement snapshot; no locks                                                                                                                |

| Existing writer                             | Its order                                                     | Interaction with 13.3                                                              |
| ------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `open_shop_session`, closing transitions    | shop `NO KEY UPDATE` → session                                | Serialise at the shop row (RC-7). 13.3 takes no session lock, so there is no cycle |
| `record_credit_repayment`; 13.2B refund ops | shop `SHARE` → session `UPDATE`                               | Compatible; no wait (RC-8)                                                         |
| `stock.count_submit`                        | count session `FOR UPDATE` → count rows                       | No shared lock; insert-only rows read under MVCC (RC-4)                            |
| `stock_reconciliation_decide`               | shop `SHARE` → count session `UPDATE` → products `FOR UPDATE` | Compatible shop lock; 13.3 never locks products; derivation is monotonic (RC-4)    |
| `begin_operation` replay of a target        | target advisory lock → target row `FOR UPDATE`                | 13.3 FK `KEY SHARE` waits for it; the replay holds nothing 13.3 holds (RC-6)       |
| Membership revocation                       | single-row UPDATE                                             | Serialised by the prefix `FOR SHARE` (RC-5)                                        |
| Evidence intents/finalize                   | evidence locks                                                | Disjoint                                                                           |

**Barrier points** (local fault fixture only, §17.7) are placed after all 13.3 locks are acquired:

- **B1:** BEFORE INSERT on `resolution_records`. All locks are held and nothing is written.
- **B2:** AFTER INSERT on `resolution_dispositions` when `line_no = 1`. The record and a partial disposition set are written but not committed.
- **B3:** BEFORE INSERT on `local_recovery_claims`. The claim locks are held.

## 12. Zero financial and inventory effect (R-2, R-3 corrections)

### 12.1 PostgreSQL privilege facts the contract relies on (verified, Rev 3)

Each fact was verified on the local database (PostgreSQL 17.11): by read-only catalog queries, and by one probe
transaction that ended in `ROLLBACK` (V21). Nothing persisted.

| #    | Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Evidence                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| PF-1 | A function created with no explicit ACL (`proacl` null) carries the built-in global default: EXECUTE for its owner **and for `PUBLIC`**. A per-schema `ALTER DEFAULT PRIVILEGES … IN SCHEMA s REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` **cannot** remove that grant, because per-schema defaults only add to the global defaults. **Rev 2 §9.6 relied on such a statement; it was ineffective and is withdrawn**                                                                                                                                                         | Probe P1: a function created after the per-schema revoke was still executable by `PUBLIC`, with a null ACL    |
| PF-2 | Only the global form `ALTER DEFAULT PRIVILEGES FOR ROLE r REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` (no `IN SCHEMA`) removes it, for functions later created by `r` in **any** schema. The database has no global default-ACL entries today                                                                                                                                                                                                                                                                                                                               | Probe P2; `pg_default_acl` with `defaclnamespace = 0`: 0 rows                                                 |
| PF-3 | Calling `schema.f()` requires EXECUTE on `f` **and** USAGE on `schema`. Either can come from ownership, a direct grant, a grant to `PUBLIC`, or a grant to a role reached through a membership whose grant has `INHERIT`. PostgreSQL has no deny ACL: a `PUBLIC` grant cannot be withheld from one role                                                                                                                                                                                                                                                                  | PostgreSQL privilege model; `has_function_privilege` and `has_schema_privilege` evaluate all of these sources |
| PF-4 | In PostgreSQL 16 and later, inheritance is a per-grant option fixed when the grant is made. A grant made while the member was `NOINHERIT` stays non-inheriting even if the member is later altered to `INHERIT`                                                                                                                                                                                                                                                                                                                                                          | Probes P8 and P9: both returned `false`                                                                       |
| PF-5 | `CREATE ROLE` by a `CREATEROLE` role gives the creator ADMIN only (`createrole_self_grant` is empty here). `ALTER … OWNER TO r` requires (a) the ability to `SET ROLE r` and (b) CREATE privilege for `r` on the object's schema. Ownership persists after that CREATE is revoked                                                                                                                                                                                                                                                                                        | Probes P3–P6 (`must be able to SET ROLE`; `permission denied for schema`; owner persisted after the revoke)   |
| PF-6 | A `SECURITY DEFINER` function runs with its owner's privileges. A `SECURITY INVOKER` trigger function runs as the role that executes the triggering statement. `SET ROLE` and `SET SESSION AUTHORIZATION` are refused inside security-definer functions                                                                                                                                                                                                                                                                                                                  | PostgreSQL semantics                                                                                          |
| PF-7 | **The `PUBLIC` baseline that every role, including a new one, inherits in this database:** USAGE on `public`, `pg_catalog`, `information_schema` and `net`; EXECUTE on exactly 10 non-built-in functions, all in `net` (pg_net, owned by `supabase_admin`); full DML on `net.http_request_queue` and `net._http_response`; USAGE/SELECT/UPDATE on `net.http_request_queue_id_seq`; TEMP on the database; no database CREATE. No non-built-in function in `public` is `PUBLIC`-executable today: every application function revokes it explicitly (repository convention) | V20, and probe P7 (a fresh `NOINHERIT` role could call 10 non-built-in functions)                             |

### 12.2 Effective-privilege contract (normative)

Let `W = rcss_resolution_writer`. The contract is defined on **effective** privileges. Configured defaults are not
the object of the contract, so the outcome does not depend on how a right was obtained.

| Set                      | Definition (catalog query evaluated by R7)                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `callable(W)`            | every `pg_proc` row with `oid ≥ 16384` such that `has_function_privilege(W, oid, 'EXECUTE')` **and** `has_schema_privilege(W, pronamespace, 'USAGE')`, in **every** schema, all `prokind` values included                                                                                                                                                                                           |
| `relpriv(W)`             | every `(relation, privilege)` with `relation.oid ≥ 16384`, `has_schema_privilege(W, relnamespace, 'USAGE')`, and the privilege effective. For `r`/`p`/`v`/`m`/`f` relations the privileges checked are `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES` and `TRIGGER`; for sequences, `USAGE`, `SELECT` and `UPDATE`. Column privileges are checked with `has_any_column_privilege` |
| `usage(W)` / `create(W)` | schemas where `has_schema_privilege(W, n, 'USAGE' / 'CREATE')`; plus `has_database_privilege(W, current_database(), 'CREATE')`                                                                                                                                                                                                                                                                      |
| `memb(W)`                | `pg_auth_members` rows with `member = W` or `roleid = W`, including `admin_option`, `inherit_option` and `set_option`                                                                                                                                                                                                                                                                               |

`oid < 16384` (`FirstNormalObjectId`) is exactly the set of objects created by `initdb`: the built-ins in
`pg_catalog` and `information_schema`. Any extension or application object, **in any schema including
`pg_catalog`**, has `oid ≥ 16384` and is enumerated.

Built-ins are accepted as a class:

- none writes an RCSS relation by itself;
- built-ins that execute SQL (for example `query_to_xml`) run it with the caller's privileges, so `relpriv(W)` bounds them;
- privileged built-ins (server file access, signalling backends) require predefined roles that `W` lacks under C-4;
- the remaining side effects (`set_config`, advisory locks, `pg_notify`, temporary objects, `lo_create`) are non-financial (§20 residuals).

**Contract** (R7 returns false, and the assertion raises, on any deviation in either direction):

| #   | Requirement                                                                                                                                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C-1 | `callable(W)` = `A_W` ∪ `B_PUBLIC`, exactly. A function outside it fails, whether reached through `PUBLIC`, a membership, ownership or a direct grant                                                                                                                                                                                                                    |
| C-2 | `relpriv(W)` = {INSERT on each of the five `rcss_resolution` tables} ∪ `B_PUBLIC_REL`, exactly. No column privilege exists except on `B_PUBLIC_REL` relations                                                                                                                                                                                                            |
| C-3 | `usage(W)` = {`rcss_resolution`} ∪ {`public`, `pg_catalog`, `information_schema`, `net`}; `create(W)` = ∅; database CREATE = false                                                                                                                                                                                                                                       |
| C-4 | `W` is `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT`. `memb(W)` = exactly one row: `roleid = W`, `member = postgres`, `admin_option = true`, `inherit_option = false`, `set_option = true`. `W` is a member of no role, and no other role (including `authenticated`, `anon`, `service_role` and `authenticator`) is a member of `W` |
| C-5 | `W` owns exactly W1–W5 and no relation, type, schema, sequence or large object                                                                                                                                                                                                                                                                                           |
| C-6 | Every function in `A_W`, every 13.3 guard, deferred check and manifest function, and every 13.3 reader has a **non-null** `proacl` equal to its pinned ACL, its pinned owner and `prosecdef`, and `proconfig = {search_path=""}`                                                                                                                                         |
| C-7 | The fingerprints of W, K, R, C and T (§12.2.2) equal their pinned values. The fingerprint is `sha256` of `pg_get_functiondef`, which includes language, volatility, security mode, `SET` clauses and body; `proowner` and `proacl` are pinned separately under C-5 and C-6                                                                                               |

#### 12.2.1 Reviewed capability set `A_W` and platform baseline `B_PUBLIC`

| Function(s)                                                                                                                                                                                                                                                                                    | Schema            | Owner      | Security                      | EXECUTE ACL (exact)        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ---------- | ----------------------------- | -------------------------- |
| W1 `resolution_verify(jsonb)`, W2 `resolution_acknowledge(jsonb)`, W3 `resolution_withdraw(jsonb)`, W4 `recovery_claim_submit(jsonb)`                                                                                                                                                          | `public`          | `W`        | definer                       | owner `W`; `authenticated` |
| W5 `resolution_append(...)`                                                                                                                                                                                                                                                                    | `rcss_resolution` | `W`        | definer                       | owner `W` only             |
| K1 `resolution_begin(jsonb,text)`, K2 `resolution_finish(uuid,uuid,text,text,jsonb)`, K3 `resolution_lock_context(uuid,uuid)`, K4 `recovery_claim_lock_context(uuid,uuid,uuid[])`                                                                                                              | `rcss_resolution` | `postgres` | definer                       | owner; `W`                 |
| R1 `resolution_snapshot`, R2 `resolution_exposure_v1`, R3 `resolution_goods_count_disposition`, R4 `resolution_residue_present`, R5 `recovery_claim_snapshot`, R6 `assert_resolution_record`, R7 `resolution_boundary_intact`, R8 `resolution_guard_context`, R9 `resolution_subject_eligible` | `rcss_resolution` | `postgres` | definer, `STABLE`/`IMMUTABLE` | owner; `W`                 |

The 13.3 insert guards (`SECURITY INVOKER` trigger functions), the deferred checks, `resolution_boundary_manifest()`
and the boundary assertion live in `rcss_resolution`. Their ACL is owner-only: trigger functions need no EXECUTE at
fire time, and the others are called only by postgres-owned code. They are therefore **not** in `callable(W)`.

**`B_PUBLIC`** (pinned exact signatures):

- `net.check_worker_is_up()`, `net._await_response(bigint)`, `net._urlencode_string(character varying)`, `net._encode_url_with_params_array(text,text[])`;
- `net.worker_restart()`, `net.wait_until_running()`, `net.wake()`;
- `net.http_delete(text,jsonb,jsonb,integer,jsonb)`, `net._http_collect_response(bigint,boolean)`, `net.http_collect_response(bigint,boolean)`.

**`B_PUBLIC_REL`:** every privilege on `net.http_request_queue` and `net._http_response`, and USAGE/SELECT/UPDATE on
`net.http_request_queue_id_seq`.

**Assessment of `B_PUBLIC`:**

- These are pg_net platform grants to `PUBLIC`, so every database role holds them, and they cannot be withheld from one role (PF-3).
- They reach no RCSS schema. The `net` schema is outside the conservation scope (§12.6).
- The pinned `W` bodies never reference `net` (C-7).
- Revoking `PUBLIC` on platform extension objects would be a platform-wide change outside 13.3. The residual capability is governed by the production-activation security gate **F-NET** (§21, Rev 4).
- Because the set is pinned exactly, any growth fails closed: a new `net` function, a new `PUBLIC` grant anywhere, or a different hosted pg_net version.

#### 12.2.2 Call graph (layers; unchanged in content, renamed into `rcss_resolution`)

| Layer                                                                                  | Functions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Owner / mode                      | Volatility                                     | Writes                                                  |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------- | ------------------------------------------------------- |
| W (writers)                                                                            | W1–W4 (`public`), W5 (`rcss_resolution`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `W`, definer                      | volatile                                       | the five 13.3 tables only (bounded by C-2)              |
| K (kernel bridges)                                                                     | K1: the type must be one of the four 13.3 types; checks the boundary; calls `private.begin_operation`. K2: the operation must be a `claimed` 13.3-type operation equal to `avyl.operation_claim`; calls `private.finish_operation`. K3, K4: locks only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `postgres`, definer               | volatile                                       | K1/K2: kernel tables via the kernel; K3/K4: none        |
| R (read layer)                                                                         | R1–R9                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `postgres`, definer               | `STABLE`/`IMMUTABLE`                           | none (PostgreSQL rejects DML in non-volatile functions) |
| C (existing; 28 functions, V16)                                                        | `begin_operation`, `finish_operation`, `enroll_device_actor`, `preserve_revoked_operation`, `operation_result_json`, `evaluate_operation_dependencies`, `operation_dependency_cycle`, `operation_origin_membership`, `operation_execution_policy`, `operation_minimum_gate`, `run_operation_gate`, `offline_operation_eligible`, `parse_operation_envelope`, `operation_semantic_hash`, `canonical_json_text`, `validate_canonical_keys`, `validate_operation_result_metadata`, `revoked_preservation_limit`, `cash_payload_valid`, `expense_payload_v2_valid`, `parse_sale_payload_v1/v2/v3`, `owner_operation_effect_risk`, `stock_count_line_decision_state`, `stock_operation_quantity_provenance`, `contains_control_or_format`, `contains_id_like_digits` (all in `private`) | `postgres`                        | four volatile kernel writers; the rest `s`/`i` | kernel tables only (V16)                                |
| T (trigger functions fired by K writes, V17; plus the 13.3 guards and deferred checks) | `guard_operation_write`, `guard_operation_payload`, `guard_operation_conflict`, `guard_operation_dependency`, `guard_device_identity`, `guard_device_actor`, `reject_operation_truncate`, `check_operation_commit`/`assert_operation_commit`, `check_operation_sale_commit`/`assert_operation_sale_commit`, `check_inventory_source`/`assert_inventory_source`, `check_cash_operation_commit`/`assert_cash_operation`, `check_repayment_operation_commit`/`assert_repayment_operation`, `check_sale_correction_integrity`/`assert_sale_correction_integrity`; 13.3 invoker guards; `check_resolution_record_commit`                                                                                                                                                                | `postgres` (13.3 guards: invoker) | volatile trigger functions                     | none (DML-free, V17)                                    |

**Rules:**

- **C is reachable from `W` only through K and R.** `W` has no USAGE on `private`, so no `private` function is callable by `W`, including the four `PUBLIC`-executable ones and any created in future (§12.4.1).
- **Indirect paths:**
  - **Triggers:** the trigger inventory of every table that W or K writes is pinned.
  - **Rules, policies and FK actions:** none apply. No `ON DELETE/UPDATE` action is used, and FK checks run as the table owner and are read-only.
  - **Event triggers:** the existing set is pinned.

### 12.3 Layered enforcement, and production protection versus test-time evidence

Mutation ZM-1 (§17.10): W5 is changed to call `private.sale_refund_complete(shop, authorization, op, 'finalize')`
instead of inserting a financial row.

| Layer                                                                 | Mechanism                                                                                                                                                                                                                                                                                                                                                  | Runs in production?                                                        | Outcome for ZM-1 and variants                                           |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| L1 Effective privileges                                               | `W` has no USAGE on `private` and no EXECUTE on `sale_refund_complete` (C-1, C-3)                                                                                                                                                                                                                                                                          | **yes** (PostgreSQL ACL checks)                                            | `42501` before any write                                                |
| L2 Migration and activation capability check                          | `assert_writer_privilege_graph()` and `assert_sprint13_3_capabilities()` (C-1..C-7). A W5 fingerprint change, a grant, or a USAGE on `private` each fails it                                                                                                                                                                                               | **yes**, at migration and at shop activation                               | the migration aborts; activation fails                                  |
| L3 Runtime boundary (R7, called by K1 and by every 13.3 insert guard) | C-1..C-7 recomputed from the **catalog**                                                                                                                                                                                                                                                                                                                   | **yes**, on every resolution command (catalog reads only; no data hashing) | `resolution_boundary_changed` before the first kernel or 13.3 write     |
| L4 Immutable-fact guards and transaction-scoped authority             | `sale_refund_complete` requires a claimed `sale.refund.finalize`/`authorize` operation (V18); refund child guards require an open refund phase (13.2B §8.14); financial ledgers keep their immutability and source triggers. 13.3 inserts require `current_user = W`, the context-bound token, `creation_xid`, and the resolving operation still `claimed` | **yes**                                                                    | `refund_completion_operation_invalid` (42501) if L1–L3 were all removed |
| L4b Transactional integrity constraints                               | deferred `check_resolution_record_commit` (§7.4) and every existing deferred financial assertion                                                                                                                                                                                                                                                           | **yes**, at commit                                                         | an incomplete or unsound chain cannot commit                            |
| L5 Conservation differential                                          | full-database before/after hashes (§12.6–12.8)                                                                                                                                                                                                                                                                                                             | **no — TEST-TIME EVIDENCE ONLY**                                           | DIF-CM fails on any changed F/C row                                     |

**P-2 statement (normative).** L5 is test-time evidence only. It runs in the local and CI suites (§17.4) and is never
run by, or required of, production commands. Production zero-effect protection is L1–L4b:

- effective privileges;
- the restricted execution context (§12.4.4);
- the pinned call graph and capability checks;
- transaction-scoped write authority;
- immutable-fact guards;
- transactional integrity constraints.

No production path performs database-wide hashing.

### 12.4 Placement, default privileges, migration sequence and execution context

#### 12.4.1 Dedicated schema `rcss_resolution`

**Why a dedicated schema.**

- `W` needs USAGE on the schema that holds its tables and callees. Granting USAGE on `private` would make every `PUBLIC`-executable `private` function callable by `W`: four today (V15), and every function a future migration creates in `private` without revoking `PUBLIC` (PF-1).
- A dedicated `postgres`-owned schema whose USAGE is held only by `W`, and not by `PUBLIC`, confines `W`'s reachable application surface to reviewed objects. It changes no existing function's privileges and no default privileges.

**Contents of `rcss_resolution`:**

- the five 13.3 tables (moved from `private` in Rev 2);
- K1–K4, R1–R9 and W5;
- the insert guards, deferred checks, `resolution_boundary_manifest()` and `assert_writer_privilege_graph()`.

**What stays in `public`:** W1–W4 and the readers, because PostgREST exposes `public`.

**Exposure:** `authenticated` gets no USAGE on `rcss_resolution`. K and R are therefore not callable by any client,
which is stricter than `private`, where `authenticated` has USAGE.

#### 12.4.2 Default privileges: no change (decision and assessment)

**No `ALTER DEFAULT PRIVILEGES` of any kind in 13.3.** The Rev 2 per-schema statement is withdrawn (PF-1).

The global revoke (PF-2) was assessed and **rejected for 13.3**:

- It would change the ACL of every function that `postgres` creates anywhere in the future. That includes helpers executed as `authenticated` through RLS policies or invoker functions that might rely on the default.
- It is not needed: C-1..C-3 constrain **effective** rights, and `W` reaches only `rcss_resolution` (fully controlled) and the pinned `PUBLIC`-usable schemas.

**Impact on future function creation (documented and tested):**

| Future object                                                                                                 | Effect on `W`                                             | Result                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A function created in `private` or any schema without `PUBLIC` USAGE, with or without revoking `PUBLIC`       | none (`W` lacks USAGE)                                    | 13.3 unaffected                                                                                                                                             |
| A function created in `public` that keeps its default `PUBLIC` EXECUTE, contrary to the repository convention | enters `callable(W)`                                      | R7 fails closed: 13.3 commands raise `resolution_boundary_changed` until `PUBLIC` is revoked on it or it is reviewed into `A_W`. Test 455 fails in CI first |
| A function created in `rcss_resolution` without its explicit revoke and grant                                 | enters `callable(W)` through the default `PUBLIC` EXECUTE | fails closed as above                                                                                                                                       |
| A new `PUBLIC` grant on a `net` object, or a new `PUBLIC`-usable schema                                       | changes `B_PUBLIC` or C-3                                 | fails closed                                                                                                                                                |
| A new grant to `W`, a membership, or an inherited grant                                                       | C-1..C-4                                                  | fails closed                                                                                                                                                |

Compatibility tests: PRIV-C1..C5 (§17.5).

#### 12.4.3 Exact migration sequence (13.3b; repeated for the functions created in 13.3c/13.3d)

Everything runs in one migration transaction. Catalog changes are invisible to other sessions until commit, and any
failing step aborts the whole migration.

1. **Preconditions.** `current_user = 'postgres'`; `rolcreaterole`; the role `rcss_resolution_writer` and the schema `rcss_resolution` do not exist. If either exists, raise `rcss_resolution_preexisting_object` (stop path; no reuse of an unknown object).
2. **Role:**
   ```
   CREATE ROLE rcss_resolution_writer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
   GRANT rcss_resolution_writer TO postgres WITH INHERIT FALSE, SET TRUE;   -- ADMIN already held by the creator (PF-5)
   ```
3. **Schema:**
   ```
   CREATE SCHEMA rcss_resolution AUTHORIZATION postgres;
   REVOKE ALL ON SCHEMA rcss_resolution FROM PUBLIC;
   GRANT USAGE ON SCHEMA rcss_resolution TO rcss_resolution_writer;
   ```
4. **Tables:** create in `rcss_resolution`, then:
   - `REVOKE ALL ON TABLE … FROM PUBLIC, anon, authenticated, service_role;`
   - `GRANT INSERT ON TABLE … TO rcss_resolution_writer;`
   - `ENABLE` and `FORCE ROW LEVEL SECURITY`;
   - `CREATE POLICY … FOR INSERT TO rcss_resolution_writer WITH CHECK (true);`
5. **Functions.** For **every** function created (K, R, guards, deferred checks, manifest and assertion functions, W5; and in 13.3c/d, W1–W4), immediately after `CREATE FUNCTION`:
   ```
   REVOKE ALL ON FUNCTION <sig> FROM PUBLIC, anon, authenticated, service_role;
   ```
   This turns the null ACL into an explicit owner-only ACL (PF-1). Then grant exactly per §12.2.1:
   ```
   GRANT EXECUTE ON FUNCTION <K1–K4, R1–R9> TO rcss_resolution_writer;
   GRANT EXECUTE ON FUNCTION <W1–W4> TO authenticated;
   ```
   No function is left with a null ACL.
6. **Ownership transfer** (W1–W5 only):
   ```
   GRANT CREATE ON SCHEMA rcss_resolution TO rcss_resolution_writer;      -- and on public in 13.3c/d
   ALTER FUNCTION rcss_resolution.resolution_append(...) OWNER TO rcss_resolution_writer;
   ALTER FUNCTION public.resolution_verify(jsonb) OWNER TO rcss_resolution_writer;   -- 13.3c/d
   …
   REVOKE CREATE ON SCHEMA rcss_resolution FROM rcss_resolution_writer;   -- and on public
   ```
   The CREATE grant exists only inside this transaction (PF-5). `ALTER OWNER` reassigns the existing explicit ACL entries to the new owner, and the resulting ACL is asserted exactly in step 8.
7. **Triggers.** Insert guards (`SECURITY INVOKER`) and deferred constraint triggers.
8. **Assertion:** `SELECT rcss_resolution.assert_writer_privilege_graph();`. It raises with the list of every deviation from C-1..C-7, so the migration aborts. 13.3g chains it into `assert_sprint13_3_capabilities()` and the activation chain. The boundary manifest literal is updated in the same migration that adds functions (anchored re-pin).

No step changes an existing application function's ACL, an existing schema's ACL, or any default privilege.

#### 12.4.4 Execution context, search path and dynamic SQL

| Code                                                      | Runs as                       | Consequence                                                                                                                                                   |
| --------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1–W5 (`W`-owned definer)                                 | `W`                           | every statement is bounded by C-1..C-3                                                                                                                        |
| K, R, readers, deferred checks (`postgres`-owned definer) | `postgres`                    | reachable by `W` only through the `A_W` grants; bodies and transitive closures pinned (C-7); R is non-volatile (no DML); K performs kernel DML only through C |
| 13.3 insert guards (invoker)                              | the role executing the INSERT | first check `current_user = 'rcss_resolution_writer'`; so `postgres`-owned code, including any trusted Sprint 13 writer, cannot insert 13.3 rows              |

**Role switching.** `SET ROLE` and `SET SESSION AUTHORIZATION` are refused inside security-definer functions (PF-6).
`W` is a member of no role (C-4), so it can assume no other identity.

**Search path:**

- Every 13.3 function has `proconfig = {search_path=""}` (C-6), and every identifier is schema-qualified, relations included.
- An unqualified relation name could resolve to a session temporary table even under an empty path. Qualification removes that shadowing. `TEMP` remains a `PUBLIC` baseline right (§20 residual).

**Dynamic SQL:**

- The bodies of W, K, R, C and T contain no PL/pgSQL `EXECUTE` and no SQL-executing built-in such as `query_to_xml` (V16, V17; pinned by C-7).
- If a mutated `W` executed dynamic SQL, it would still run as `W` under C-1..C-3 (ZM-5), and C-7 would fail the boundary.

### 12.5 Boundary manifest, post-activation change and fail-closed behaviour

`rcss_resolution.resolution_boundary_manifest()` (`IMMUTABLE`, owner-only ACL) returns constant rows covering:

- the fingerprints of W, K, R, C and T;
- the exact `A_W`, `B_PUBLIC` and `B_PUBLIC_REL`;
- the `usage`/`create`/membership expectations and pinned ACLs;
- the trigger and policy inventories of the 13.3 tables, and the event-trigger set;
- the `product_kind` enum labels, the no-effect type list (§3.3) and the residue set (§12.9).

`rcss_resolution.resolution_boundary_intact()` (R7) recomputes C-1..C-7 from the catalog. It is evaluated:

1. at the end of every 13.3 migration, and by any later migration that touches a member (anchored re-pin);
2. by pgTAP 455;
3. by `assert_sprint13_3_capabilities()` in the activation chain;
4. **at runtime**, by K1 before `begin_operation` and by every 13.3 insert guard.

**If a trusted function changes after activation:**

- A migration that replaces any member must re-pin it under review in the same migration, or its own assertion aborts it.
- A change that reaches the database without a re-pin (manual hotfix, partial deploy) makes every 13.3 command fail closed with `resolution_boundary_changed` until a reviewed migration re-pins.
- Readers and every non-13.3 path are unaffected.

**Fail-closed summary.** Any unlisted callable function (§12.4.2) fails C-1 or C-2, however the right was obtained:
through `PUBLIC`, a membership, a direct grant, ownership, a new schema USAGE, or a new table, column or sequence
privilege. New triggers or policies on 13.3 tables fail the inventories. New tables anywhere are covered by the
conservation manifest test (§12.6).

### 12.6 Conservation manifest rules (R-3)

- **Scope.** Every relation of kind `r`/`p` in schemas `public`, `private`, `storage` and (from 13.3b) `rcss_resolution`, and every sequence in `public`/`private`/`rcss_resolution`, has exactly one manifest entry. Today this is 94 tables and 4 sequences (V19); 13.3 adds the 5 R-class tables in `rcss_resolution`. Rev 3 changes only the schema of those 5 rows; completeness is unchanged.
- **Schema list.** Every other non-system schema must appear in the excluded list, each with a reason:
  - `auth`: platform identity and session state, mutated by test logins;
  - `realtime`, `_realtime`: platform broadcast;
  - `net`: pg_net queue, not RCSS. Its `PUBLIC` DML grants are pinned as `B_PUBLIC_REL` and assessed in §12.2.1 (F-NET);
  - `vault`: secrets;
  - `supabase_functions`, `supabase_migrations`: platform metadata;
  - `graphql`, `graphql_public`, `extensions`: platform or extension objects.
- **Fail closed:**
  - a catalog table or sequence without an entry, an entry without a catalog object, a table without a primary key, or a schema in neither list fails test 457 (`supabase/tests/457_sprint_13_3_conservation_manifest.test.sql`);
  - the manifest literal lives in `scripts/fixtures/sprint-13-3-conservation-manifest.json` and is loaded by both 457 and the Node differential.
- **Use:** test-time evidence only (§12.3, P-2).
- **Classes:**
  - **F**: canonical effect fact; allowed Δ = 0.
  - **C**: configuration or registry; allowed Δ = 0.
  - **K**: kernel; exact allowed Δ in §12.8.
  - **R**: 13.3 tables; exact allowed Δ in §12.8.

  Every F and C table must be byte-identical before and after **every** 13.3 command, on every outcome path, for the **whole database**, not only the test shop, so cross-shop writes are caught.

### 12.7 Deterministic hash method H1 (TEST-TIME EVIDENCE ONLY; Rev 3 ordering clarification)

H1 is used only by the local and CI differential suites (§17.4). It is never part of a production command (§12.3, P-2).

**Statement generation.** The harness builds one statement per manifest relation from the catalog:

- **Ordering key:** the relation's primary-key columns in key order (`pg_constraint.conkey`), from `pg_index`/`pg_attribute`.
- **Per key column, by its type's collation** (`pg_type.typcollation`, or `pg_attribute.attcollation` when set):
  - **collatable types** (`text`, `varchar`, `bpchar`, `name`, and domains over them) → `ORDER BY t.<col> COLLATE "C"`;
  - **every other type** (`uuid`, `smallint`/`integer`/`bigint`, `numeric`, `date`, `timestamp`, `timestamptz`, `boolean`, enums, `bytea`, `xid8`) → `ORDER BY t.<col>`, with its native deterministic btree order. `COLLATE` is **never** applied to a non-collatable type, so the generated SQL cannot raise `collations are not supported by type …`.
- **Nulls in keys:** primary-key columns are `NOT NULL`, so key ordering never meets a null. The generator asserts `attnotnull` for every key column and refuses (fails the test) otherwise.
- **Row content:** `to_jsonb(t)::text` covers every column, including generated ones (system columns excluded):
  - nulls become explicit JSON `null` under their key;
  - `jsonb` and `json` columns become canonical `jsonb`, with a single deterministic key order and de-duplicated keys;
  - `numeric` keeps its stored scale;
  - `timestamptz` renders in UTC because of `SET LOCAL timezone='UTC'`;
  - `interval` renders under the fixed `intervalstyle`, `bytea` as hex, and arrays and composites as JSON arrays and objects.
- **Text encoding:** the concatenation is converted with `convert_to(…, 'UTF8')` before `sha256`, so the digest depends only on content.

**Example output:** `private.credit_consumer_registry` (text key), `public.sales` (uuid keys) and `public.stock_counts` (uuid keys).

```
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL timezone = 'UTC';
SET LOCAL datestyle = 'ISO, YMD';
SET LOCAL intervalstyle = 'iso_8601';
SET LOCAL extra_float_digits = 3;
SET LOCAL bytea_output = 'hex';

SELECT count(*)::bigint,
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text, E'\n'
              ORDER BY t.consumer_signature COLLATE "C"), ''), 'UTF8')), 'hex')
FROM private.credit_consumer_registry t;            -- text key: COLLATE "C"

SELECT count(*)::bigint,
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text, E'\n'
              ORDER BY t.shop_id, t.id), ''), 'UTF8')), 'hex')
FROM public.sales t;                                 -- uuid keys: native order, no COLLATE

SELECT last_value, is_called FROM private.inventory_movement_ledger_seq;   -- each manifest sequence
COMMIT;
```

**Self-tests (§17.4):**

- **CM-D1:** for every manifest relation, the generated statement executes without error, so no type error is possible.
- **CM-D2:** two snapshots of identical content inserted in different physical orders, including rows with nulls and `jsonb` with different key order, produce equal digests.
- **CM-D3:** one changed column in one row, including null ↔ value, changes the digest.

**Mutants:**

- M-C1: `COLLATE "C"` removed from text keys;
- M-C2: `COLLATE` applied to a uuid key (must fail CM-D1);
- M-C3: content hashed with `row_to_json` without the `jsonb` canonicalisation (must fail CM-D2).

The snapshots bracket a command that runs in its own transaction. Suites run sequentially
(`scripts/integration-suites.mjs`), so unexpected concurrent activity makes the test fail rather than pass.

### 12.8 Allowed deltas for K and R classes (per command outcome)

| Outcome                                         | `operations` | `operation_payloads` | `operation_conflicts`                                        | `operation_dependencies` | `devices` / `device_actors`                        | 13.3 tables                                                                                                                                    |
| ----------------------------------------------- | ------------ | -------------------- | ------------------------------------------------------------ | ------------------------ | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Accepted (new operation id)                     | +1 row       | +1                   | 0                                                            | 0                        | +0 or +1 each (first sight of the device or actor) | verify/ack/withdraw: records +1, dispositions +n (n = classifier rows), links +k (carry-forward or new); claim: claims +1, claim payloads +0/1 |
| Rejected after claim                            | +1           | +1                   | 0                                                            | 0                        | +0/+1                                              | 0                                                                                                                                              |
| Exact replay                                    | 0            | 0                    | 0                                                            | 0                        | 0                                                  | 0                                                                                                                                              |
| Payload conflict                                | 0            | 0                    | +1 row or one row's `attempt_count`/`last_attempt_*` changed | 0                        | 0                                                  | 0                                                                                                                                              |
| Exception (incl. `resolution_boundary_changed`) | 0            | 0                    | 0                                                            | 0                        | 0                                                  | 0                                                                                                                                              |
| Revoked or non-member caller (online-only path) | 0            | 0                    | 0                                                            | 0                        | 0                                                  | 0                                                                                                                                              |

Every other column of an existing K row, and every F/C table and sequence, must be identical. The kernel-class
expectations are compared row by row, not only by count.

### 12.9 Canonical residue set (catalog-derived, pinned)

**Residue tables** are every table with a foreign key to `public.operations`, or an `*operation_id` column, that
holds a canonical business fact:

- `sales`, `sale_payments`, `credit_obligations` (`operation_id`, no FK), `sale_amendments`;
- `expenses`, `bank_deposits`, `cash_counts`, `cash_movements`, `credit_repayments`;
- `purchases`, `receipts`, `inventory_openings`, `inventory_conversions`, `stock_write_offs`, `inventory_movements`;
- `stock_counts`, `stock_reconciliation_decisions`;
- `private.sale_refund_authorizations`, `_authorization_transitions`, `_attempts` (`start_operation_id`), `_attempt_reports`, `_finalization_phases`, `_completions` (`completion_operation_id`), `_payouts` (`completion_operation_id`).

**Excluded with reasons:**

- kernel tables: `operation_payloads`, `operation_dependencies` (both columns), `operation_conflicts`;
- `private.evidence_records`: supplementary (D7), and may legitimately bind to a subject;
- `stock_count_line_unresolved_ops`, `receipt_excess_attention`: association rows that intentionally reference non-accepted operations;
- `sale_amendments.original_sale_operation_id`: refers to the original sale, not the amendment's own operation.

A new FK to `operations`, or a new `*operation_id` column, that is in neither list fails R7 and test 457.

### 12.10 Table-by-table conservation manifest

| ID     | Table                                                 | Business effect                                      | Class | Direct DML grants                                  | Guards (triggers)                                                                                                                                                                                                                                                                                                                        | Order key                                             | Readers / projections                                                         | Allowed Δ        | Test            |
| ------ | ----------------------------------------------------- | ---------------------------------------------------- | ----- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------- | --------------- |
| CM-001 | `private.credit_consumer_registry`                    | Credit consumer registry                             | C     | auth `-` / svc `-`                                 | none (registry/counter; DML not granted)                                                                                                                                                                                                                                                                                                 | `consumer_signature`                                  | capability checks                                                             | 0                | DIF-CM (CM-001) |
| CM-002 | `private.credit_consumer_test_registry`               | Test-only consumer registrations                     | C     | auth `-` / svc `-`                                 | none (registry/counter; DML not granted)                                                                                                                                                                                                                                                                                                 | `consumer_signature`                                  | capability coverage                                                           | 0                | DIF-CM (CM-002) |
| CM-003 | `private.credit_obligation_reductions`                | Refund debt reductions                               | F     | auth `-` / svc `-`                                 | `credit_obligation_reductions_guard`, `credit_obligation_reductions_no_truncate`, `credit_settlement_conservation_guard`                                                                                                                                                                                                                 | `shop_id,id`                                          | ledger; decrement events; delinquency                                         | 0                | DIF-CM (CM-003) |
| CM-004 | `private.customer_identity_reservations`              | ID-number uniqueness reservations                    | C     | auth `-` / svc `-`                                 | `identity_reservations_immutable`, `reservations_no_truncate`                                                                                                                                                                                                                                                                            | `shop_id,blind_index`                                 | customer registration                                                         | 0                | DIF-CM (CM-004) |
| CM-005 | `private.customer_identity_reveal_audit`              | ID reveal audit                                      | F     | auth `-` / svc `-`                                 | `reveal_audit_immutable`, `reveal_audit_no_truncate`                                                                                                                                                                                                                                                                                     | `id`                                                  | privacy audit                                                                 | 0                | DIF-CM (CM-005) |
| CM-006 | `private.customer_identity_versions`                  | Protected ID-number versions                         | C     | auth `-` / svc `-`                                 | `identities_no_truncate`, `identity_versions_immutable`, `identity_versions_insert_guard`                                                                                                                                                                                                                                                | `shop_id,customer_id,version_no`                      | reveal_customer_id_number                                                     | 0                | DIF-CM (CM-006) |
| CM-007 | `private.evidence_access_handle_audit`                | Retrieval audit                                      | F     | auth `-` / svc `-`                                 | `evidence_access_handle_audit_append_only`, `evidence_access_handle_audit_guard`, `evidence_access_handle_audit_no_truncate`                                                                                                                                                                                                             | `id`                                                  | audit                                                                         | 0                | DIF-CM (CM-007) |
| CM-008 | `private.evidence_kind_registry`                      | Evidence kind registry                               | C     | auth `-` / svc `-`                                 | `evidence_kind_registry_immutable`, `evidence_kind_registry_no_truncate`                                                                                                                                                                                                                                                                 | `kind_code,kind_version`                              | evidence intents                                                              | 0                | DIF-CM (CM-008) |
| CM-009 | `private.evidence_records`                            | Evidence metadata                                    | F     | auth `-` / svc `-`                                 | `evidence_records_guard`, `evidence_records_no_truncate`, `evidence_records_transition_history`                                                                                                                                                                                                                                          | `evidence_id`                                         | evidence readers                                                              | 0                | DIF-CM (CM-009) |
| CM-010 | `private.evidence_reviews`                            | Evidence reviews                                     | F     | auth `-` / svc `-`                                 | `evidence_reviews_append_only`, `evidence_reviews_guard`, `evidence_reviews_no_truncate`                                                                                                                                                                                                                                                 | `evidence_id,review_seq`                              | evidence readers                                                              | 0                | DIF-CM (CM-010) |
| CM-011 | `private.evidence_state_transitions`                  | Evidence lifecycle                                   | F     | auth `-` / svc `-`                                 | `evidence_state_transitions_append_only`, `evidence_state_transitions_no_truncate`                                                                                                                                                                                                                                                       | `evidence_id,transition_seq`                          | evidence readers                                                              | 0                | DIF-CM (CM-011) |
| CM-012 | `private.refund_consumer_registry`                    | Refund consumer registry                             | C     | auth `-` / svc `-`                                 | none (registry/counter; DML not granted)                                                                                                                                                                                                                                                                                                 | `consumer_signature`                                  | capability checks                                                             | 0                | DIF-CM (CM-012) |
| CM-013 | `private.sale_refund_attempt_reports`                 | Execution attestations                               | F     | auth `-` / svc `-`                                 | `sale_refund_attempt_report_write_guard`, `sale_refund_attempt_reports_commit_assertion`, `sale_refund_attempt_reports_no_truncate`                                                                                                                                                                                                      | `shop_id,attempt_id,seq`                              | lifecycle                                                                     | 0                | DIF-CM (CM-013) |
| CM-014 | `private.sale_refund_attempts`                        | Physical execution attempts                          | F     | auth `-` / svc `-`                                 | `sale_refund_attempt_write_guard`, `sale_refund_attempts_commit_assertion`, `sale_refund_attempts_no_truncate`                                                                                                                                                                                                                           | `shop_id,id`                                          | refund_execution_tasks; close blocker                                         | 0                | DIF-CM (CM-014) |
| CM-015 | `private.sale_refund_authorization_credit`            | Refund credit binding                                | F     | auth `-` / svc `-`                                 | `sale_refund_authorization_credit_guard`, `sale_refund_authorization_credit_no_truncate`                                                                                                                                                                                                                                                 | `shop_id,authorization_id`                            | refund plan                                                                   | 0                | DIF-CM (CM-015) |
| CM-016 | `private.sale_refund_authorization_legs`              | Refund legs                                          | F     | auth `-` / svc `-`                                 | `sale_refund_authorization_legs_guard`, `sale_refund_authorization_legs_no_truncate`                                                                                                                                                                                                                                                     | `shop_id,authorization_id,method`                     | refund_execution_tasks; plan                                                  | 0                | DIF-CM (CM-016) |
| CM-017 | `private.sale_refund_authorization_lines`             | Refund lines                                         | F     | auth `-` / svc `-`                                 | `sale_refund_authorization_lines_guard`, `sale_refund_authorization_lines_no_truncate`                                                                                                                                                                                                                                                   | `shop_id,authorization_id,line_number`                | plan; completion                                                              | 0                | DIF-CM (CM-017) |
| CM-018 | `private.sale_refund_authorization_transitions`       | Refund lifecycle transitions                         | F     | auth `-` / svc `-`                                 | `sale_refund_authorization_transitions_commit_assertion`, `sale_refund_authorization_transitions_no_truncate`, `sale_refund_transitions_guard`                                                                                                                                                                                           | `shop_id,authorization_id,seq`                        | lifecycle; activity                                                           | 0                | DIF-CM (CM-018) |
| CM-019 | `private.sale_refund_authorizations`                  | Refund authorisation and reservation                 | F     | auth `-` / svc `-`                                 | `sale_refund_authorizations_commit_assertion`, `sale_refund_authorizations_insert_guard`, `sale_refund_authorizations_no_truncate`, `sale_refund_authorizations_state_guard`                                                                                                                                                             | `shop_id,id`                                          | refund lifecycle; record_credit_repayment reservation; attention refund_items | 0                | DIF-CM (CM-019) |
| CM-020 | `private.sale_refund_completions`                     | Refund completions                                   | F     | auth `-` / svc `-`                                 | `sale_refund_completions_commit_assertion`, `sale_refund_completions_no_truncate`, `sale_refund_completions_write_guard`                                                                                                                                                                                                                 | `shop_id,authorization_id`                            | refund conservation                                                           | 0                | DIF-CM (CM-020) |
| CM-021 | `private.sale_refund_finalization_phases`             | Finalisation phase markers                           | F     | auth `-` / svc `-`                                 | `sale_refund_finalization_phases_commit_assertion`, `sale_refund_finalization_phases_no_truncate`, `sale_refund_phase_guard`, `sale_refund_phase_no_truncate`                                                                                                                                                                            | `shop_id,authorization_id`                            | refund child guards                                                           | 0                | DIF-CM (CM-021) |
| CM-022 | `private.sale_refund_payout_reimbursements`           | Reimbursements of repaid credit                      | F     | auth `-` / svc `-`                                 | `sale_refund_payout_reimbursements_commit_assertion`, `sale_refund_payout_reimbursements_no_truncate`, `sale_refund_reimbursements_write_guard`                                                                                                                                                                                          | `shop_id,payout_id`                                   | refund conservation (P)                                                       | 0                | DIF-CM (CM-022) |
| CM-023 | `private.sale_refund_payouts`                         | Completed payouts                                    | F     | auth `-` / svc `-`                                 | `sale_refund_payouts_commit_assertion`, `sale_refund_payouts_no_truncate`, `sale_refund_payouts_write_guard`                                                                                                                                                                                                                             | `shop_id,id`                                          | cash custody; refund conservation                                             | 0                | DIF-CM (CM-023) |
| CM-024 | `public.bank_deposits`                                | Bank deposits (custody out)                          | F     | auth `-` / svc `-`                                 | `bank_deposits_guard`, `bank_deposits_immutable`, `bank_deposits_no_truncate`, `cash_operation_guard_from_deposit`, `deposits_zz_custody_open`                                                                                                                                                                                           | `shop_id,id`                                          | cash position; bank_deposit_view; W1                                          | 0                | DIF-CM (CM-024) |
| CM-025 | `public.cash_counts`                                  | Till counts and variances                            | F     | auth `-` / svc `-`                                 | `cash_counts_guard`, `cash_counts_immutable`, `cash_counts_no_truncate`, `cash_operation_guard_from_count`, `close_integrity_from_cash_count`                                                                                                                                                                                            | `shop_id,id`                                          | cash basis; A4 attention; cash variance review                                | 0                | DIF-CM (CM-025) |
| CM-026 | `public.cash_movements`                               | Till custody ledger                                  | F     | auth `-` / svc `-`                                 | `cash_movements_correction_source_guard`, `cash_movements_guard`, `cash_movements_immutable`, `cash_movements_no_truncate`, `cash_movements_refund_source_guard`, `cash_movements_zz_custody_open`, `cash_operation_guard_from_movement`, `credit_repayment_cash_movement_guard`, `sale_correction_integrity_from_cash`                  | `shop_id,id`                                          | cash position/basis; owner_cash_summary; worker_sync_snapshot_v3              | 0                | DIF-CM (CM-026) |
| CM-027 | `public.cash_opening_floats`                          | Opening float anchor                                 | F     | auth `-` / svc `-`                                 | `cash_opening_floats_guard`, `cash_opening_floats_immutable`, `cash_opening_floats_no_truncate`                                                                                                                                                                                                                                          | `shop_id,id`                                          | cash basis                                                                    | 0                | DIF-CM (CM-027) |
| CM-028 | `public.cash_policies`                                | Cash policy versions                                 | C     | auth `-` / svc `-`                                 | `cash_policies_guard`, `cash_policies_immutable`, `cash_policies_no_truncate`                                                                                                                                                                                                                                                            | `shop_id,id`                                          | cash readers; Worker policy                                                   | 0                | DIF-CM (CM-028) |
| CM-029 | `public.closing_attempt_contexts`                     | Closing attempts                                     | F     | auth `-` / svc `-`                                 | `closing_attempt_context_guard`, `closing_attempt_context_no_truncate`                                                                                                                                                                                                                                                                   | `shop_id,session_id,closing_attempt_seq`              | A3; resume                                                                    | 0                | DIF-CM (CM-029) |
| CM-030 | `public.closing_regime_activation_gate`               | Closing activation gate                              | C     | auth `-` / svc `-`                                 | `closing_gate_immutable`, `closing_gate_no_truncate`                                                                                                                                                                                                                                                                                     | `id`                                                  | activation                                                                    | 0                | DIF-CM (CM-030) |
| CM-031 | `public.closing_regime_activations`                   | Closing regime activations                           | C     | auth `-` / svc `-`                                 | `closing_activation_choke`, `closing_activation_immutable`, `closing_activation_no_truncate`                                                                                                                                                                                                                                             | `shop_id`                                             | activation                                                                    | 0                | DIF-CM (CM-031) |
| CM-032 | `public.closing_regime_cutover_classification`        | Cutover classification                               | C     | auth `-` / svc `-`                                 | `closing_classification_immutable`, `closing_classification_no_truncate`                                                                                                                                                                                                                                                                 | `shop_id`                                             | activation                                                                    | 0                | DIF-CM (CM-032) |
| CM-033 | `public.conversion_lines`                             | Conversion input/output lines                        | F     | auth `-` / svc `-`                                 | `conversion_lines_guard`, `conversion_lines_no_truncate`, `conversion_lines_precision`                                                                                                                                                                                                                                                   | `shop_id,id`                                          | stock                                                                         | 0                | DIF-CM (CM-033) |
| CM-034 | `public.credit_obligations`                           | Credit obligations (debt)                            | F     | auth `-` / svc `-`                                 | `cash_operation_guard_from_credit_obligation`, `credit_obligations_guard`, `credit_obligations_no_truncate`, `credit_obligations_repayment_bootstrap_guard`                                                                                                                                                                              | `shop_id,id`                                          | credit_obligation_ledger and every registered credit reader                   | 0                | DIF-CM (CM-034) |
| CM-035 | `public.credit_policies`                              | Shop credit policy                                   | C     | auth `-` / svc `-`                                 | `credit_policies_guard`, `credit_policies_no_truncate`                                                                                                                                                                                                                                                                                   | `shop_id,version_no`                                  | eligibility; customer_credit_state                                            | 0                | DIF-CM (CM-035) |
| CM-036 | `public.credit_repayment_allocations`                 | FIFO allocations                                     | F     | auth `-` / svc `-`                                 | `credit_repayment_allocations_guard`, `credit_repayment_allocations_no_truncate`, `credit_settlement_conservation_guard`                                                                                                                                                                                                                 | `shop_id,repayment_id,allocation_seq`                 | ledger; conservation guard                                                    | 0                | DIF-CM (CM-036) |
| CM-037 | `public.credit_repayments`                            | Repayments                                           | F     | auth `-` / svc `-`                                 | `credit_repayments_cash_guard`, `credit_repayments_guard`, `credit_repayments_no_truncate`, `credit_settlement_conservation_guard`, `repayment_fact_deferred_guard`                                                                                                                                                                      | `shop_id,id`                                          | ledger; repayment history                                                     | 0                | DIF-CM (CM-037) |
| CM-038 | `public.customer_credit_limits`                       | Customer credit limits                               | C     | auth `-` / svc `-`                                 | `customer_credit_limits_guard`, `customer_credit_limits_no_truncate`                                                                                                                                                                                                                                                                     | `shop_id,customer_id,version_no`                      | eligibility                                                                   | 0                | DIF-CM (CM-038) |
| CM-039 | `public.customer_profile_versions`                    | Customer profile history                             | C     | auth `-` / svc `-`                                 | `customer_profiles_immutable`, `customer_profiles_insert_guard`, `profiles_no_truncate`                                                                                                                                                                                                                                                  | `shop_id,customer_id,version_no`                      | customer readers                                                              | 0                | DIF-CM (CM-039) |
| CM-040 | `public.customers`                                    | Customer identities                                  | C     | auth `-` / svc `-`                                 | `customers_immutable`, `customers_insert_guard`, `customers_no_truncate`                                                                                                                                                                                                                                                                 | `shop_id,id`                                          | credit readers                                                                | 0                | DIF-CM (CM-040) |
| CM-041 | `public.device_actors`                                | Device enrolment                                     | K     | auth `-` / svc `-`                                 | `device_actors_guard`, `device_actors_no_truncate`                                                                                                                                                                                                                                                                                       | `shop_id,device_id,actor_user_id,membership_id`       | revoked recovery; claim provenance                                            | kernel Δ (§12.6) | DIF-CM (CM-041) |
| CM-042 | `public.devices`                                      | Device identities                                    | K     | auth `-` / svc `-`                                 | `devices_immutable`, `devices_no_truncate`                                                                                                                                                                                                                                                                                               | `shop_id,id`                                          | kernel                                                                        | kernel Δ (§12.6) | DIF-CM (CM-042) |
| CM-043 | `public.expense_categories`                           | Expense category registry                            | C     | auth `-` / svc `-`                                 | `expense_categories_immutable`, `expense_categories_no_truncate`                                                                                                                                                                                                                                                                         | `code`                                                | expense validation                                                            | 0                | DIF-CM (CM-043) |
| CM-044 | `public.expenses`                                     | Expenses (till or non-till)                          | F     | auth `-` / svc `-`                                 | `cash_operation_guard_from_expense`, `expenses_guard`, `expenses_immutable`, `expenses_no_truncate`, `expenses_zz_custody_open`                                                                                                                                                                                                          | `shop_id,id`                                          | cash position; expense readers; owner summaries                               | 0                | DIF-CM (CM-044) |
| CM-045 | `public.inventory_conversions`                        | Conversion headers                                   | F     | auth `-` / svc `-`                                 | `conversions_guard`, `inventory_conversions_no_truncate`                                                                                                                                                                                                                                                                                 | `shop_id,id`                                          | stock                                                                         | 0                | DIF-CM (CM-045) |
| CM-046 | `public.inventory_movements`                          | Inventory ledger (sequenced)                         | F     | auth `-` / svc `-`                                 | `inventory_movements_correction_source_guard`, `inventory_movements_guard`, `inventory_movements_ledger_sequence`, `inventory_movements_no_truncate`, `inventory_movements_precision`, `inventory_source_movement_guard`, `opening_earliest_guard`, `sale_correction_integrity_from_inventory`, `stock_movement_adjustment_commit_check` | `id`                                                  | stock balance; count expected; owner_stock_summary; worker snapshot           | 0                | DIF-CM (CM-046) |
| CM-047 | `public.inventory_opening_lines`                      | Opening-balance lines                                | F     | auth `-` / svc `-`                                 | `inventory_opening_lines_no_truncate`, `opening_lines_guard`, `opening_lines_precision`                                                                                                                                                                                                                                                  | `shop_id,id`                                          | stock initialisation                                                          | 0                | DIF-CM (CM-047) |
| CM-048 | `public.inventory_openings`                           | Opening-balance headers                              | F     | auth `-` / svc `-`                                 | `inventory_openings_no_truncate`, `openings_guard`                                                                                                                                                                                                                                                                                       | `shop_id,id`                                          | stock initialisation                                                          | 0                | DIF-CM (CM-048) |
| CM-049 | `public.operation_conflicts`                          | Payload conflicts                                    | K     | auth `-` / svc `-`                                 | `operation_conflicts_guard`, `operation_conflicts_no_truncate`                                                                                                                                                                                                                                                                           | `shop_id,operation_id`                                | operation status                                                              | kernel Δ (§12.6) | DIF-CM (CM-049) |
| CM-050 | `public.operation_dependencies`                       | Declared dependencies                                | K     | auth `-` / svc `-`                                 | `operation_dependencies_guard`, `operation_dependencies_no_truncate`                                                                                                                                                                                                                                                                     | `shop_id,operation_id,depends_on_operation_id`        | dependency evaluation                                                         | kernel Δ (§12.6) | DIF-CM (CM-050) |
| CM-051 | `public.operation_payloads`                           | Validated operation payloads                         | K     | auth `-` / svc `-`                                 | `operation_payloads_guard`, `operation_payloads_no_truncate`                                                                                                                                                                                                                                                                             | `shop_id,operation_id`                                | effect risk; classifier                                                       | kernel Δ (§12.6) | DIF-CM (CM-051) |
| CM-052 | `public.operation_types`                              | Operation type registry                              | C     | auth `-` / svc `-`                                 | `operation_types_append_only`, `operation_types_no_truncate`                                                                                                                                                                                                                                                                             | `code`                                                | kernel                                                                        | 0                | DIF-CM (CM-052) |
| CM-053 | `public.operations`                                   | Operation kernel rows                                | K     | auth `-` / svc `-`                                 | `cash_operation_guard_from_operation`, `inventory_source_operation_guard`, `operation_sale_guard_from_operation`, `operations_commit_guard`, `operations_guard`, `operations_no_truncate`, `repayment_operation_deferred_guard`, `sale_correction_integrity_from_operation`                                                              | `shop_id,operation_id`                                | every reader of operations                                                    | kernel Δ (§12.6) | DIF-CM (CM-053) |
| CM-054 | `public.owner_cash_variance_review_commands`          | Idempotency of cash-variance review commands         | F     | auth `-` / svc `-`                                 | `owner_cash_variance_review_commands_immutable`, `owner_cash_variance_review_commands_no_truncate`                                                                                                                                                                                                                                       | `shop_id,review_command_id`                           | review_cash_variance replay                                                   | 0                | DIF-CM (CM-054) |
| CM-055 | `public.owner_cash_variance_reviews`                  | Owner cash-variance review decisions                 | F     | auth `-` / svc `-`                                 | `owner_cash_variance_reviews_immutable`, `owner_cash_variance_reviews_no_truncate`                                                                                                                                                                                                                                                       | `shop_id,cash_count_id,revision`                      | A4 closure; cash review readers                                               | 0                | DIF-CM (CM-055) |
| CM-056 | `public.product_prices`                               | Price versions                                       | C     | auth `-` / svc `iud`                               | `product_prices_guard`, `product_prices_no_truncate`, `product_pricing_from_price`                                                                                                                                                                                                                                                       | `id`                                                  | sale pricing                                                                  | 0                | DIF-CM (CM-056) |
| CM-057 | `public.product_stock_threshold_history`              | Low-stock thresholds                                 | C     | auth `-` / svc `-`                                 | `product_stock_threshold_history_guard`, `product_stock_threshold_history_no_truncate`                                                                                                                                                                                                                                                   | `shop_id,product_id,version`                          | stock state; W2/W3                                                            | 0                | DIF-CM (CM-057) |
| CM-058 | `public.products`                                     | Catalogue (kind immutable)                           | C     | auth `-` / svc `iud`                               | `product_pricing_from_product`, `products_guard`, `products_no_truncate`                                                                                                                                                                                                                                                                 | `id`                                                  | every sale/stock reader; classifier v1                                        | 0                | DIF-CM (CM-058) |
| CM-059 | `public.purchase_line_costs`                          | Purchase line costs (valuation)                      | F     | auth `-` / svc `-`                                 | `purchase_line_costs_guard`, `purchase_line_costs_no_truncate`                                                                                                                                                                                                                                                                           | `shop_id,purchase_line_id`                            | valuation; emergency cost attention                                           | 0                | DIF-CM (CM-059) |
| CM-060 | `public.purchase_lines`                               | Purchase lines                                       | F     | auth `-` / svc `-`                                 | `purchase_lines_guard`, `purchase_lines_no_truncate`, `purchase_lines_precision`                                                                                                                                                                                                                                                         | `shop_id,id`                                          | receiving; valuation                                                          | 0                | DIF-CM (CM-060) |
| CM-061 | `public.purchases`                                    | Purchase orders and emergency purchases              | F     | auth `-` / svc `-`                                 | `purchases_guard`, `purchases_no_truncate`                                                                                                                                                                                                                                                                                               | `shop_id,id`                                          | procurement readers; emergency cost attention                                 | 0                | DIF-CM (CM-061) |
| CM-062 | `public.receipt_excess_attention`                     | Excess delivery reports (A8)                         | F     | auth `-` / svc `-`                                 | `receipt_excess_attention_guard`, `receipt_excess_attention_no_truncate`                                                                                                                                                                                                                                                                 | `shop_id,operation_id,purchase_line_id`               | A8 attention                                                                  | 0                | DIF-CM (CM-062) |
| CM-063 | `public.receipt_lines`                                | Received quantities                                  | F     | auth `-` / svc `-`                                 | `receipt_lines_guard`, `receipt_lines_no_truncate`, `receipt_lines_precision`                                                                                                                                                                                                                                                            | `shop_id,id`                                          | stock; receiving                                                              | 0                | DIF-CM (CM-063) |
| CM-064 | `public.receipts`                                     | Goods receipts                                       | F     | auth `-` / svc `-`                                 | `receipts_guard`, `receipts_no_truncate`                                                                                                                                                                                                                                                                                                 | `shop_id,id`                                          | receiving readers                                                             | 0                | DIF-CM (CM-064) |
| CM-065 | `public.sale_amendment_inventory_overlap_claims`      | Count-absorption claims of corrections/refunds       | F     | auth `-` / svc `-`                                 | `sale_amendment_inventory_claim_guard`, `sale_amendment_inventory_claim_no_truncate`, `sale_correction_integrity_from_claim`                                                                                                                                                                                                             | `shop_id,id`                                          | sale_correction_stock_overlap capacity                                        | 0                | DIF-CM (CM-065) |
| CM-066 | `public.sale_amendment_lines`                         | Reversed/replacement lines                           | F     | auth `-` / svc `-`                                 | `sale_amendment_line_integrity`, `sale_amendment_lines_guard`, `sale_amendment_lines_no_truncate`, `sale_correction_integrity_from_line`                                                                                                                                                                                                 | `shop_id,id`                                          | sale_effective_line_rows; overlap                                             | 0                | DIF-CM (CM-066) |
| CM-067 | `public.sale_amendment_tenders`                       | Tender deltas of amendments                          | F     | auth `-` / svc `-`                                 | `sale_amendment_tender_integrity`, `sale_amendment_tenders_guard`, `sale_amendment_tenders_no_truncate`, `sale_correction_integrity_from_tender`                                                                                                                                                                                         | `shop_id,id`                                          | effective_sale_tenders; owner_sales_summary                                   | 0                | DIF-CM (CM-067) |
| CM-068 | `public.sale_amendments`                              | Correction/refund amendment header                   | F     | auth `-` / svc `-`                                 | `sale_amendment_header_integrity`, `sale_amendments_guard`, `sale_amendments_no_truncate`, `sale_correction_integrity_from_amendment`                                                                                                                                                                                                    | `shop_id,id`                                          | assert_amendment_event; effective sale/tender; event-session reports          | 0                | DIF-CM (CM-068) |
| CM-069 | `public.sale_lines`                                   | Sold lines (product, kind, quantity, value)          | F     | auth `-` / svc `-`                                 | `inventory_source_sale_line_guard`, `sale_lines_guard`, `sale_lines_no_truncate`, `sale_lines_precision`, `sale_lines_total_guard`                                                                                                                                                                                                       | `shop_id,id`                                          | sale_effective_line_rows; owner_sales_summary; inventory source checks        | 0                | DIF-CM (CM-069) |
| CM-070 | `public.sale_payments`                                | Original tender (cash/card/credit)                   | F     | auth `-` / svc `-`                                 | `cash_operation_guard_from_payment`, `sale_payments_guard`, `sale_payments_immutable`, `sale_payments_no_truncate`                                                                                                                                                                                                                       | `shop_id,id`                                          | effective_sale_tenders; sale_tender_view; cash basis via movements            | 0                | DIF-CM (CM-070) |
| CM-071 | `public.sales`                                        | Sale header (value, session, actor, credit customer) | F     | auth `-` / svc `-`                                 | `inventory_source_sale_guard`, `operation_sale_guard_from_sale`, `sales_guard`, `sales_no_truncate`, `sales_total_guard`                                                                                                                                                                                                                 | `shop_id,id`                                          | effective sale/tender helpers; owner_sales_summary; sale_tender_view          | 0                | DIF-CM (CM-071) |
| CM-072 | `public.shop_memberships`                             | Membership and revocation                            | C     | auth `-` / svc `iud`                               | `seed_shop_credit_policy`, `shop_memberships_append_or_revoke`                                                                                                                                                                                                                                                                           | `id`                                                  | authority                                                                     | 0                | DIF-CM (CM-072) |
| CM-073 | `public.shop_session_close_exception_items`           | Exception items                                      | F     | auth `-` / svc `-`                                 | `close_integrity_from_item`, `shop_session_close_exception_items_guard`, `shop_session_close_items_no_truncate`                                                                                                                                                                                                                          | `shop_id,close_id,item_code`                          | closing                                                                       | 0                | DIF-CM (CM-073) |
| CM-074 | `public.shop_session_close_exceptions`                | Exception closes                                     | F     | auth `-` / svc `-`                                 | `close_integrity_from_exception`, `shop_session_close_exceptions_guard`, `shop_session_close_exceptions_no_truncate`                                                                                                                                                                                                                     | `shop_id,close_id`                                    | closing; A3                                                                   | 0                | DIF-CM (CM-074) |
| CM-075 | `public.shop_session_closes`                          | Session closes                                       | F     | auth `-` / svc `-`                                 | `close_integrity_from_close`, `shop_session_closes_guard`, `shop_session_closes_no_truncate`                                                                                                                                                                                                                                             | `shop_id,close_id`                                    | closing                                                                       | 0                | DIF-CM (CM-075) |
| CM-076 | `public.shop_session_counters`                        | Session ordinal counters                             | F     | auth `-` / svc `-`                                 | none (registry/counter; DML not granted)                                                                                                                                                                                                                                                                                                 | `shop_id`                                             | session ordinal allocation                                                    | 0                | DIF-CM (CM-076) |
| CM-077 | `public.shop_session_state_history`                   | Session transitions                                  | F     | auth `-` / svc `iud`                               | `shop_session_history_guard`, `shop_session_history_no_truncate`, `shop_session_history_visibility_generation`, `shop_session_history_visibility_signal`, `shop_session_state_consistency_from_history`                                                                                                                                  | `id`                                                  | closing; activity                                                             | 0                | DIF-CM (CM-077) |
| CM-078 | `public.shop_session_visibility_signals`              | Blind-count visibility signals                       | F     | auth `-` / svc `-`                                 | `shop_session_visibility_signals_immutable`, `shop_session_visibility_signals_no_truncate`                                                                                                                                                                                                                                               | `shop_id,session_id,visibility_generation`            | Worker visibility                                                             | 0                | DIF-CM (CM-078) |
| CM-079 | `public.shop_sessions`                                | Business sessions and ordinals                       | F     | auth `-` / svc `iud`                               | `shop_session_state_consistency_from_session`, `shop_sessions_guard`, `shop_sessions_no_truncate`, `shop_sessions_order_guard`, `shop_sessions_refund_cash_close_guard`                                                                                                                                                                  | `id`                                                  | session readers; §5 ordering                                                  | 0                | DIF-CM (CM-079) |
| CM-080 | `public.shops`                                        | Shops                                                | C     | auth `-` / svc `iud`                               | `shops_session_counter`                                                                                                                                                                                                                                                                                                                  | `id`                                                  | everything                                                                    | 0                | DIF-CM (CM-080) |
| CM-081 | `public.stock_count_line_unresolved_ops`              | Ops known unresolved at count                        | F     | auth `-` / svc `-`                                 | `stock_count_line_unresolved_ops_immutable`, `stock_count_line_unresolved_ops_no_truncate`                                                                                                                                                                                                                                               | `shop_id,count_id,count_line_product_id,operation_id` | decidability                                                                  | 0                | DIF-CM (CM-081) |
| CM-082 | `public.stock_count_lines`                            | Counted lines and differences                        | F     | auth `-` / svc `-`                                 | `stock_count_line_capture_unresolved_ops`, `stock_count_lines_immutable`, `stock_count_lines_no_truncate`, `stock_count_scope_total_line_check`                                                                                                                                                                                          | `shop_id,count_id,product_id`                         | A6; §5 derivation                                                             | 0                | DIF-CM (CM-082) |
| CM-083 | `public.stock_count_regime_activations`               | Count regime activation                              | C     | auth `-` / svc `-`                                 | `stock_activation_choke`, `stock_count_activation_immutable`, `stock_count_activations_no_truncate`                                                                                                                                                                                                                                      | `shop_id`                                             | activation                                                                    | 0                | DIF-CM (CM-083) |
| CM-084 | `public.stock_count_scope_exclusions`                 | Count scope exclusions                               | F     | auth `-` / svc `-`                                 | `stock_count_exclusions_immutable`, `stock_count_exclusions_no_truncate`, `stock_count_scope_total_exclusion_check`                                                                                                                                                                                                                      | `shop_id,count_id,product_id`                         | supersession                                                                  | 0                | DIF-CM (CM-084) |
| CM-085 | `public.stock_counts`                                 | Canonical counts (watermark, validity)               | F     | auth `-` / svc `-`                                 | `close_integrity_from_stock_count`, `stock_count_scope_total_header_check`, `stock_counts_immutable`, `stock_counts_no_truncate`, `stock_counts_watermark_capture`                                                                                                                                                                       | `shop_id,id`                                          | overlap derivation; A6; closing                                               | 0                | DIF-CM (CM-085) |
| CM-086 | `public.stock_reconciliation_decision_lines`          | Approved/rejected line decisions                     | F     | auth `-` / svc `-`                                 | `stock_decision_adjustment_commit_check`, `stock_decision_lines_immutable`, `stock_decision_lines_no_truncate`                                                                                                                                                                                                                           | `shop_id,id`                                          | §5 proof; overlap capacity                                                    | 0                | DIF-CM (CM-086) |
| CM-087 | `public.stock_reconciliation_decisions`               | Owner reconciliation decisions                       | F     | auth `-` / svc `-`                                 | `stock_decisions_immutable`, `stock_decisions_no_truncate`                                                                                                                                                                                                                                                                               | `shop_id,id`                                          | A6 closure; §5                                                                | 0                | DIF-CM (CM-087) |
| CM-088 | `public.stock_write_off_lines`                        | Write-off lines                                      | F     | auth `-` / svc `-`                                 | `stock_write_off_lines_no_truncate`, `write_off_lines_guard`, `write_off_lines_precision`                                                                                                                                                                                                                                                | `shop_id,id`                                          | stock; losses                                                                 | 0                | DIF-CM (CM-088) |
| CM-089 | `public.stock_write_offs`                             | Write-off headers                                    | F     | auth `-` / svc `-`                                 | `stock_write_offs_no_truncate`, `write_offs_guard`                                                                                                                                                                                                                                                                                       | `shop_id,id`                                          | stock; losses                                                                 | 0                | DIF-CM (CM-089) |
| CM-090 | `public.suppliers`                                    | Supplier registry                                    | C     | auth `-` / svc `-`                                 | `suppliers_guard`, `suppliers_no_truncate`                                                                                                                                                                                                                                                                                               | `shop_id,id`                                          | procurement                                                                   | 0                | DIF-CM (CM-090) |
| CM-091 | `public.units`                                        | Unit registry                                        | C     | auth `-` / svc `-`                                 | `units_no_truncate`                                                                                                                                                                                                                                                                                                                      | `code`                                                | quantity precision                                                            | 0                | DIF-CM (CM-091) |
| CM-092 | `public.worker_sync_checkin_heads`                    | Worker device check-in heads                         | F     | auth `-` / svc `-`                                 | none (registry/counter; DML not granted)                                                                                                                                                                                                                                                                                                 | `shop_id,device_id`                                   | W5 attention                                                                  | 0                | DIF-CM (CM-092) |
| CM-093 | `storage.objects`                                     | Evidence bytes metadata (bucket shop-evidence)       | F     | auth/svc: table grants, constrained by Storage RLS | Storage RLS (per-object INSERT/SELECT policies; no UPDATE/DELETE policy) — 13.1                                                                                                                                                                                                                                                          | `id`                                                  | evidence retrieval                                                            | 0                | DIF-CM (CM-093) |
| CM-094 | `storage.buckets`                                     | Bucket configuration                                 | C     | auth/svc: table grants, constrained by Storage RLS | Storage RLS (per-object INSERT/SELECT policies; no UPDATE/DELETE policy) — 13.1                                                                                                                                                                                                                                                          | `id`                                                  | evidence                                                                      | 0                | DIF-CM (CM-094) |
| CM-095 | `rcss_resolution.resolution_records` (new)            | Resolution chain                                     | R     | none (writer role INSERT only)                     | 13.3 invoker guard, immutable, no-truncate, deferred chain check                                                                                                                                                                                                                                                                         | `shop_id,id`                                          | attention; subject reader; worker observations                                | §12.8            | DIF-CM (CM-095) |
| CM-096 | `rcss_resolution.resolution_dispositions` (new)       | Per-row outcomes                                     | R     | as CM-095                                          | as CM-095                                                                                                                                                                                                                                                                                                                                | `shop_id,record_id,line_no`                           | as CM-095                                                                     | §12.8            | DIF-CM (CM-096) |
| CM-097 | `rcss_resolution.resolution_links` (new)              | Acknowledgement links                                | R     | as CM-095                                          | as CM-095                                                                                                                                                                                                                                                                                                                                | `shop_id,record_id,linked_operation_id`               | subject reader                                                                | §12.8            | DIF-CM (CM-097) |
| CM-098 | `rcss_resolution.local_recovery_claims` (new)         | Device claims                                        | R     | as CM-095                                          | as CM-095                                                                                                                                                                                                                                                                                                                                | `shop_id,id`                                          | claims page; attention                                                        | §12.8            | DIF-CM (CM-098) |
| CM-099 | `rcss_resolution.local_recovery_claim_payloads` (new) | Validated claim payloads                             | R     | as CM-095                                          | as CM-095                                                                                                                                                                                                                                                                                                                                | `shop_id,claim_id`                                    | classifier                                                                    | §12.8            | DIF-CM (CM-099) |
| CM-S01 | `private.inventory_movement_ledger_seq`               | Inventory ledger sequence                            | F     | —                                                  | sequence owned by trigger                                                                                                                                                                                                                                                                                                                | `last_value,is_called`                                | `ledger_seq`                                                                  | 0                | DIF-CM (CM-S01) |
| CM-S02 | `public.cash_movements_ledger_seq_seq`                | Cash ledger sequence                                 | F     | —                                                  | —                                                                                                                                                                                                                                                                                                                                        | `last_value,is_called`                                | cash ordering                                                                 | 0                | DIF-CM (CM-S02) |
| CM-S03 | `private.customer_identity_reveal_audit_id_seq`       | Audit identity                                       | F     | —                                                  | —                                                                                                                                                                                                                                                                                                                                        | `last_value,is_called`                                | audit                                                                         | 0                | DIF-CM (CM-S03) |
| CM-S04 | `private.evidence_access_handle_audit_id_seq`         | Audit identity                                       | F     | —                                                  | —                                                                                                                                                                                                                                                                                                                                        | `last_value,is_called`                                | audit                                                                         | 0                | DIF-CM (CM-S04) |

The "Direct DML grants" column shows `authenticated` / `service_role` INSERT-UPDATE-DELETE grants (`-` = none). The
`service_role` grants on `products`, `product_prices`, `shops`, `shop_memberships`, `shop_sessions` and
`shop_session_state_history` are existing platform grants. 13.3 does not use `service_role`, and the conservation
check covers those tables regardless.

## 13. Worker device projection and safe clearing (R-4 correction)

Clearing removes a projected effect. It never mutates the envelope or transport history and never deletes the local row.

**Local state per outbox row (new optional field):**

```
resolutionObservation = { recordId, resolutionSeq, verifiedDomains: ('cash'|'inventory')[],
                          verifiedProducts: uuid[], classifierVersion }
```

**Merge protocol.** All of the following runs inside one Dexie `rw` transaction on `outbox`, scoped like the existing
`applyObservedProofs` refresh: scope-token compare, else `local_state_changed` and retry.

| #   | Incoming observation versus stored                                   | Action                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | none stored                                                          | store if `resolutionSeq ≥ 1`                                                                                                                                                                |
| M2  | `incoming.resolutionSeq < stored.resolutionSeq`                      | **ignore (stale)**; no field changes                                                                                                                                                        |
| M3  | equal seq, equal `recordId`                                          | no-op (idempotent)                                                                                                                                                                          |
| M4  | equal seq, different `recordId`                                      | integrity alarm `resolution_observation_conflict`; keep stored; no clearing change                                                                                                          |
| M5  | greater seq, and the incoming verified set ⊇ the stored verified set | replace; the clearing set becomes the incoming verified set                                                                                                                                 |
| M6  | greater seq, and the incoming lacks a stored verified row            | integrity alarm `resolution_regression_observed`; restore the affected effect (fail-closed visibility). The database forbids this (§7.4 monotonicity), so it signals corruption, not a race |

**Rules:**

- **Effect removal:** a domain's effect is removed only when its rows are `tier='verified'` in the stored observation. For goods, every product of the row must be verified.
- **No clearing from acknowledgement or registration:** `acknowledged` and `unresolved` rows never clear anything. Claim registration only sets `claimRegisteredId`.
- **Existing behaviour:** `observedPhysicalDomains` (movement-ID observation, C1) is unchanged and union-only.
- **Read failure:** a failed or out-of-scope read (`recordId: null`) changes nothing.

**Domain mapping:**

| Classifier row                                     | Projection effect                                                                            |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `goods(P)`                                         | inventory effect for P                                                                       |
| `cash`                                             | cash effect                                                                                  |
| `external_payment`, `credit_receivable`, `service` | no projected effect today; nothing to clear                                                  |
| `none` / `integrity` / `unknown`                   | `none` clears nothing (there is no projected effect); `integrity` and `unknown` never verify |

## 14. Attention closure versus acknowledgement (unchanged)

**Operation items:**

- Omitted if and only if the latest record has `closes_subject`.
- Otherwise child reasons are added (`owner_acknowledged`, `partially_verified`, `device_claim_registered`); type, severity, badge and ordering are unchanged.

**Claim items** (`local_claim:<id>`):

- C1 CRITICAL if any row is not `none`, otherwise A1.
- Omitted when the claim is closed or folded.

Acknowledgement never closes and never lowers severity.

**Sprint 12 enum additions:**

- `canonicalRef.kind`: `operation_resolution`, `local_recovery_claim`;
- child reason codes: the three above;
- identity prefix: `local_claim:`.

## 15. 13.2B integration and the `sale.refund.*` effect-risk gap (O-1) (unchanged)

The verification of Rev 1 §15.1 stands: all five refund types return `UNKNOWN_EFFECT`; rejected refund operations
become permanent A1 items; 13.2B §15 specified the mapping. Test EFR-0 must reproduce the defect first.

**Change:** insert the 13.2B §15 mapping before the final `else`:

- `attempt_start`: card → `POSSIBLE_EXTERNAL_PAYMENT`; cash → `POSSIBLE_CASH_CUSTODY`; else `UNKNOWN_EFFECT`;
- `authorize`, `attempt_report`, `finalize`, `cancel` → `NO_EXTERNAL_EFFECT`;
- the four 13.3 types → `NO_EXTERNAL_EFFECT`.

Every existing branch stays byte-identical.

The change affects **attention membership** only. Since Rev 2, it plays no part in proof: the refund types' no-effect
proof comes from the pinned list of §3.3. 13.3 writes no refund table, leaves the lifecycle, `refund_items` and
`refund_execution_tasks` untouched, and never treats `refund:<id>` items as subjects.

## 16. Evidence integration and capability re-pins (unchanged except §16.3)

### 16.1 Registry

Add `operation_resolution_support`/2 (operation subject; the 19 registered non-13.3 types; enabled) and
`local_recovery_claim_support`/1 (`recovery.claim_submit`; enabled). Version 1 of `operation_resolution_support`
stays intact and disabled.

### 16.2 Functions

- `create_evidence_upload_intent`: the highest enabled version for the kind; a kind-specific state gate for the two new kinds.
- `evidence_binding_valid`, `resolve_evidence_subject`: new branches.
- `eligible_evidence_for_operation`: unchanged.
- The writer role has no privilege on any evidence object, and the classifier never reads evidence (D7).

### 16.3 Re-pins

| Assertion                            | Change                                                                                                                                                         |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assert_evidence_capabilities`       | rows 5 → 7; fingerprints of the intent, binding and subject functions                                                                                          |
| `assert_sprint13c_capabilities`      | `operation_execution_policy` fingerprint                                                                                                                       |
| `assert_sprint13_2a_capabilities`    | `owner_attention_page` fingerprint                                                                                                                             |
| tests 130, 420, 421, 430, 445, 446   | inventories gain the new signatures; changed literals only                                                                                                     |
| New `assert_sprint13_3_capabilities` | §9 objects exactly; `resolution_boundary_intact()`; role attributes and privileges; effect-risk branches. Chained into activation without renumbering CK1–CK23 |

### 16.4 Registries

The new read-layer and reader functions are classified in the refund and credit consumer registries. The 444 pattern
proves an unclassified addition fails.

## 17. Test strategy

Every test builds its own shop with run-unique UUIDs, and concurrency never uses sleeps. Every test checks the §12.8
deltas and the full F/C conservation of §12.6.

**New suites:**

- pgTAP 450–457;
- Node `operation-resolution-api`, `local-recovery-claim-api`, `operation-resolution-concurrency`, `operation-resolution-differential`, `resolution-security-matrix`, `resolution-boundary-mutation`, `evidence-resolution-kinds`;
- Vitest device-merge tests.

### 17.1 Schema (450)

SCH-1..10 of Rev 1, plus:

| #      | Case                                                                                                               | Expected                                        |
| ------ | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| SCH-11 | Insert into each 13.3 table from a postgres-owned definer function with every token set (simulated trusted writer) | invoker guard `resolution_writer_role_required` |
| SCH-12 | `rcss_resolution_writer` attributes and memberships                                                                | exactly §12.2 C-4                               |
| SCH-13 | Disposition `domain='service'` or `'credit_receivable'` with a verified code                                       | CHECK violation                                 |

### 17.2 Classifier and derivation (451)

| #                           | Fixture                                                                                                                                                                                                                                                                                                                             | Expected                                                                                                                                                                                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **DER-R1** (discriminating) | `needs_attention` `sale.create` v3: one `digital_service` line, tender credit only. It reaches `needs_attention` through `create_sale`'s existing `session_not_active` branch (inactive session) or `product_inactive` branch (deactivated product). Its attention item is A1 (effect risk `NO_EXTERNAL_EFFECT`, V13). Owner verify | Rows `service(P)`, `credit_receivable` → both `no_canonical_proof_available`; `closes_subject=false`; item still listed. **Mutant M-R1** (Rev 1 behaviour: derive `none` from `owner_operation_effect_risk`) yields `no_external_effect_by_type` and closes; the test fails on it |
| DER-R2                      | The same sale `rejected`                                                                                                                                                                                                                                                                                                            | Not a subject (`resolution_subject_ineligible`; F-V); no record possible                                                                                                                                                                                                          |
| DER-S1..S18                 | One fixture per §3.4 row                                                                                                                                                                                                                                                                                                            | Exactly the rows and codes listed; no `none` row for any sale                                                                                                                                                                                                                     |
| DER-NE1                     | Each type and version of §3.3 in `needs_attention`                                                                                                                                                                                                                                                                                  | `none` → `no_external_effect_by_type`; closes                                                                                                                                                                                                                                     |
| DER-NE2                     | DER-NE1 plus residue (rollback-only fixture)                                                                                                                                                                                                                                                                                        | `integrity/canonical_residue_present`; not closing                                                                                                                                                                                                                                |
| DER-NE3                     | Mutant M-R2 adds `sale.create` (or a new payload version) to the list without a classifier version change                                                                                                                                                                                                                           | capability check fails (list pinned) and DER-R1 fails                                                                                                                                                                                                                             |
| DER-NE4                     | A no-effect type with an unlisted payload version                                                                                                                                                                                                                                                                                   | `unknown/type_unsupported`; never closes                                                                                                                                                                                                                                          |
| DER-P1                      | Parity: for every fixture, classifier rows versus effect risk (`none` only where the risk is `NO_EXTERNAL_EFFECT`; the converse is **not** required)                                                                                                                                                                                | holds; S-8 shows the asymmetry                                                                                                                                                                                                                                                    |
| OVR-1..13, NXE-1..2         | as Rev 1 (NXE now uses DER-NE)                                                                                                                                                                                                                                                                                                      | as Rev 1                                                                                                                                                                                                                                                                          |

### 17.3 State machine and API (452)

TR-1..10 of Rev 1, unchanged.

### 17.4 Differential and conservation (`operation-resolution-differential`, 457)

| #        | Case                                                                                                                                             | Expected                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| DIF-CM   | Before and after each 13.3 command × {accepted, rejected-after-claim, replay, conflict, exception, revoked caller}: H1 over every manifest entry | F/C and sequences identical; K and R exactly §12.8 |
| DIF-RD   | All registered financial, custody and inventory readers before and after                                                                         | byte-identical                                     |
| DIF-3..5 | as Rev 1 (claim never posts; late arrival processed once)                                                                                        | as Rev 1                                           |
| CM-FC1   | Create a scratch table in `public` inside a rollback-only test transaction; run 457                                                              | fails "unclassified relation"                      |
| CM-FC2   | Remove a manifest entry; add a table without a PK; add an unlisted schema                                                                        | each fails                                         |
| CM-FC3   | Add a scratch FK to `operations`                                                                                                                 | residue-set check fails (R7 and 457)               |

### 17.5 Security (`resolution-security-matrix`)

SEC-1..8 of Rev 1, plus:

| #      | Case                                                                                                                                                                                                            | Expected                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| SEC-9  | `SET ROLE rcss_resolution_writer` (as `postgres` in the test), then direct `INSERT` into `cash_movements`, `inventory_movements`, `sales`, `sale_refund_payouts`                                                | `42501`                                                                         |
| SEC-10 | As that role, `SELECT` from any non-13.3 table                                                                                                                                                                  | `42501`                                                                         |
| SEC-11 | As that role, call `public.create_sale`, `private.sale_refund_complete`, `private.purchase_record_emergency_v2`, `private.begin_operation`, `private.inventory_uuid` (a `PUBLIC`-executable `private` function) | `42501` (no USAGE on `private`; `begin_operation` is reachable only through K1) |

**Effective-privilege graph and compatibility (455; `resolution-boundary-mutation`):**

| #       | Case                                                                                                                                                                                                                                                                                                                                                                                   | Expected                                                                                                                                                                |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PRIV-1  | Clean build: `assert_writer_privilege_graph()`                                                                                                                                                                                                                                                                                                                                         | passes; `callable(W)` = `A_W` ∪ `B_PUBLIC` (18 + 10 functions: W1–W5, K1–K4, R1–R9; plus `B_PUBLIC`) exactly; `relpriv(W)` = 5 × INSERT ∪ `B_PUBLIC_REL`; C-3..C-7 hold |
| PRIV-2  | Every 13.3 function has a non-null ACL equal to its pinned ACL, and `proconfig = {search_path=""}`                                                                                                                                                                                                                                                                                     | holds                                                                                                                                                                   |
| PRIV-3  | `pg_auth_members` for `W`                                                                                                                                                                                                                                                                                                                                                              | exactly the C-4 row; `W` has no membership                                                                                                                              |
| PRIV-4  | `W` owns exactly W1–W5; `create(W)` = ∅ after migration (the transient CREATE was revoked)                                                                                                                                                                                                                                                                                             | holds                                                                                                                                                                   |
| PRIV-C1 | `pg_default_acl` digest before 13.3a and after 13.3g                                                                                                                                                                                                                                                                                                                                   | identical (no default-privilege change)                                                                                                                                 |
| PRIV-C2 | Rollback-only: create `private.zz_probe()` with the default ACL (`PUBLIC` EXECUTE)                                                                                                                                                                                                                                                                                                     | `callable(W)` unchanged (no USAGE on `private`); the assertion passes                                                                                                   |
| PRIV-C3 | Rollback-only: create `public.zz_probe()` with the default ACL                                                                                                                                                                                                                                                                                                                         | the assertion fails, naming `public.zz_probe()`; a resolution command raises `resolution_boundary_changed`                                                              |
| PRIV-C4 | Rollback-only: create `rcss_resolution.zz_probe()` without the revoke step                                                                                                                                                                                                                                                                                                             | the assertion fails                                                                                                                                                     |
| PRIV-C5 | Rollback-only: (a) `GRANT EXECUTE ON private.sale_refund_complete TO W`; (b) `GRANT USAGE ON SCHEMA private TO W`; (c) create role `zz_r` with `GRANT EXECUTE ON private.sale_refund_complete TO zz_r` and `GRANT zz_r TO W WITH INHERIT TRUE`; (d) `GRANT SELECT ON public.sales TO PUBLIC`; (e) `ALTER FUNCTION <W5> SECURITY INVOKER`; (f) remove the `search_path` setting from K1 | each fails the assertion: C-1/C-3/C-4 (membership row and inherited EXECUTE)/C-2/C-7/C-6                                                                                |

### 17.6 Effect risk (456)

EFR-0..5 of Rev 1, unchanged.

### 17.7 Deterministic concurrency (R-4 correction; `operation-resolution-concurrency`)

**Barrier mechanism.** `supabase/local/resolution-barriers.setup.sql` creates the test-only triggers B1/B2/B3 (§11):

- each runs `pg_advisory_xact_lock(hashtextextended('rcss-test-barrier:'||current_setting('avyl.test_resolution_barrier_key',true),0))`;
- each fires only when `current_setting('avyl.test_resolution_barrier',true)` names it;
- they are installed and removed by the runner's ownership manifest (13.2A §28.15 pattern) and refuse any database but local port 54332.

The gate connection holds `pg_advisory_lock` on the key. "Observed waiting" means `pg_stat_activity.wait_event_type='Lock'` and the expected pid in `pg_blocking_pids(pid)`. Every case has **exactly one waiter** per lock, so no queue order is relied on (13.2B M4 lesson). A failed observation fails as "barrier precondition not met". There are no sleeps; polling only waits for an observable condition.

| Race                                                | Steps                                                                                                                                                                                                                                                                                                                                                                                                                              | Proof of contested interleaving                                          | Expected                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RC-1 same subject, two Owner commands               | 1. Gate holds key K. 2. Tx A verify(S, seq 0) runs to B1 and waits on the gate (observed); A now holds the subject lock. 3. Tx B acknowledge(S, seq 0) starts and is observed waiting on **A** (`A.pid ∈ pg_blocking_pids(B)`). 4. Release the gate; A commits. 5. B proceeds                                                                                                                                                      | two single-waiter chains observed in order                               | A: record seq 1. B: `resolution_seq_stale`, no row. Variant RC-1b: A closes the subject and B uses seq 1 → `resolution_closed`. Variant RC-1c: the same on a `local_claim` subject                                                                                                                                                             |
| RC-2 attention reader versus writer (partial chain) | 1. Gate holds K. 2. Tx A verify runs to **B2**: record and disposition 1 inserted, the rest pending; A waits on the gate (observed). 3. While A is blocked, run `owner_attention_page`, `owner_resolution_subject` and `worker_resolution_observations` on new connections (READ COMMITTED). 4. Open Tx R in REPEATABLE READ and read once. 5. Release the gate; A finishes and commits. 6. Re-read on new connections and in Tx R | Readers complete while A is observed waiting at B2; they are not blocked | Step 3 returns exactly the pre-write snapshot JSON. Step 6 new connections return the complete post-write chain (record, all n dispositions, consistent `closes_subject` and item presence). Tx R still returns the pre-write state, then post-write after a new transaction. No reader ever returns a record without its full disposition set |
| RC-2b                                               | Same at **B1** (locks held, nothing written)                                                                                                                                                                                                                                                                                                                                                                                       | as RC-2                                                                  | pre-write state                                                                                                                                                                                                                                                                                                                                |
| RC-2c                                               | Mutant W5 commits a record without dispositions                                                                                                                                                                                                                                                                                                                                                                                    | —                                                                        | the deferred check rejects at commit, so a partial chain cannot become visible                                                                                                                                                                                                                                                                 |
| RC-3 claim double submission                        | 1. Gate holds K. 2. Tx A submits claim key Q and waits at B3 (observed). 3. Tx B submits Q (another operation) and is observed waiting on A (device lock). 4. Release; A commits                                                                                                                                                                                                                                                   | single-waiter chain                                                      | one claim; B `claim_already_registered` with A's claim id. Variant with a different envelope hash → `claim_key_conflict`; both envelopes preserved                                                                                                                                                                                             |
| RC-4 count decision versus verify                   | 1. A harness transaction runs `stock_reconciliation_decide` (approve line P) and stops before COMMIT; it is held open (`idle in transaction`, observed). 2. Tx B verify on the late sale of P runs to completion and is observed **not** waiting. 3. Commit A. 4. Tx C verify                                                                                                                                                      | B did not wait (no shared lock)                                          | B: `count_decision_pending`; C: `represented_by_count_adjustment`; never verified from uncommitted data                                                                                                                                                                                                                                        |
| RC-5 revocation versus verify                       | CASE A/B exactly as 13.2B §21.6.1 (privileged transaction holds the membership row, or the verify transaction holds `FOR SHARE` at B1)                                                                                                                                                                                                                                                                                             | single-waiter chain                                                      | A: `not_authorized`, no operation. B: record committed; later commands denied                                                                                                                                                                                                                                                                  |
| RC-6 target replay versus verify                    | 1. A privileged gate transaction holds the target operation row `FOR UPDATE` (as a replay does). 2. Verify runs to the FK check of the record insert and is observed waiting on the gate. 3. Release                                                                                                                                                                                                                               | single-waiter chain                                                      | proceeds; no deadlock                                                                                                                                                                                                                                                                                                                          |
| RC-7 closing versus verify                          | (a) Gate holds `shops FOR NO KEY UPDATE`; verify observed waiting at K3; release → proceeds. (b) Verify held at B1 (holding shop SHARE); `transition_shop_session(→closing)` observed waiting on verify; release → both succeed                                                                                                                                                                                                    | single-waiter chains                                                     | session state untouched by verify                                                                                                                                                                                                                                                                                                              |
| RC-8 refund start versus verify                     | Verify held at B1; `sale_refund_attempt_start` runs to completion                                                                                                                                                                                                                                                                                                                                                                  | refund observed **not** waiting                                          | both succeed                                                                                                                                                                                                                                                                                                                                   |
| RC-9 membership revocation versus claim submit      | as RC-5, at B3                                                                                                                                                                                                                                                                                                                                                                                                                     | single waiter                                                            | as RC-5                                                                                                                                                                                                                                                                                                                                        |

**Device overlap (Vitest with fake-indexeddb, `apps/web`).** Barriers are explicit deferred promises injected into a
fake transport and into the applier hook `beforeResolutionMerge`. Every step awaits a resolved promise; nothing uses a
timer.

| #    | Steps                                                                                                                                                                                                                        | Expected                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| DV-1 | Two appliers X and Y for the same `LOCAL_RECOVERY` row. X's fetch resolves with seq 2 (goods P verified); Y's fetch resolves with seq 1 (P unresolved). Y paused at `beforeResolutionMerge`; X merges and commits; release Y | Y ignored (M2); stored seq 2; P's inventory effect removed; cash effect retained                   |
| DV-2 | Reverse order: Y merges first, then X                                                                                                                                                                                        | X applies (M5); same final state as DV-1                                                           |
| DV-3 | X with seq 3: acknowledgement active, P verified carried, cash `acknowledged`                                                                                                                                                | merge M5; P stays cleared; **cash effect not cleared**                                             |
| DV-4 | X with seq 2 replayed twice concurrently                                                                                                                                                                                     | M3 no-op; one stored value                                                                         |
| DV-5 | A merge runs while a projection refresh holds its scope token (refresh paused before commit by a barrier)                                                                                                                    | the refresh detects `local_state_changed` and retries; the cleared domain persists after the retry |
| DV-6 | Server returns seq 4 lacking P (simulated corruption)                                                                                                                                                                        | M6 alarm; P effect restored; stored seq 3 kept                                                     |
| DV-7 | Observation for an acknowledged-only claim, and claim registration                                                                                                                                                           | no clearing; `claimRegisteredId` set only                                                          |

### 17.8 Claims (453)

CLM-1..6 of Rev 1, with classifier v1 rows for parsed claims (DER-S fixtures re-used as claim payloads).

### 17.9 Attention and client (454)

ATT-1..4 and CL-1..5 of Rev 1. CL rules are now the M1–M6 merge (§13).

### 17.10 Mutation matrix

| Mutant                                                                                                                                                                        | Killing test(s)                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M-R1 classifier derives `none` from `owner_operation_effect_risk`                                                                                                             | DER-R1                                                                                                                                                                                      |
| M-R2 no-effect list widened without a version change                                                                                                                          | DER-NE3, capability                                                                                                                                                                         |
| M-R3 unresolved product treated as non-physical                                                                                                                               | DER-S15                                                                                                                                                                                     |
| M-R4 credit tender ignored                                                                                                                                                    | DER-S3, DER-S8                                                                                                                                                                              |
| M-R5 v1 tender treated as none                                                                                                                                                | DER-S11                                                                                                                                                                                     |
| M-R6 residue absence used to verify a money or service row                                                                                                                    | DER-S18                                                                                                                                                                                     |
| **ZM-1 W5 calls `private.sale_refund_complete(...)`**                                                                                                                         | L1 `42501` (`resolution-boundary-mutation`); L2 capability; L3 runtime; L4 verified separately with L1–L3 lifted in a rollback-only fixture (`refund_completion_operation_invalid`); DIF-CM |
| ZM-2 ZM-1 plus `GRANT EXECUTE` to the writer                                                                                                                                  | L2 and L3 `resolution_boundary_changed`; no write                                                                                                                                           |
| ZM-3 W5 calls `public.create_sale` / `private.purchase_record_emergency_v2`                                                                                                   | L1 `42501`; SEC-11                                                                                                                                                                          |
| ZM-4 W5 direct `INSERT INTO public.cash_movements`                                                                                                                            | L1 `42501`; SEC-9                                                                                                                                                                           |
| ZM-5 W5 dynamic `EXECUTE 'insert into public.inventory_movements …'`                                                                                                          | L1 `42501`                                                                                                                                                                                  |
| ZM-6 read-layer function R3 body changed to call a volatile writer (re-pinned by a bad migration)                                                                             | closure manifest: new callee not in C → R7 fails; DIF-CM                                                                                                                                    |
| ZM-7 kernel member (`begin_operation`) changed after activation without re-pin                                                                                                | runtime `resolution_boundary_changed`; activation fails                                                                                                                                     |
| ZM-8 new `PUBLIC`-executable function in `private`                                                                                                                            | no effect on `W` (no USAGE), proven by PRIV-C2. Variant in `public` or `rcss_resolution`: R7 C-1 mismatch (PRIV-C3/C4)                                                                      |
| ZM-11 per-schema `ALTER DEFAULT PRIVILEGES … IN SCHEMA rcss_resolution REVOKE EXECUTE … FROM PUBLIC` relied on instead of the explicit per-function revoke (the Rev 2 defect) | PRIV-C4: the newly created function is still `PUBLIC`-callable; the assertion fails                                                                                                         |
| ZM-12 `W` given USAGE on `private`                                                                                                                                            | C-3 and C-1 fail (four `PUBLIC` `private` functions become callable)                                                                                                                        |
| ZM-13 inherited capability through a role membership                                                                                                                          | C-4 and C-1 fail (PRIV-C5c)                                                                                                                                                                 |
| ZM-14 transient schema CREATE not revoked                                                                                                                                     | C-3 fails (PRIV-4)                                                                                                                                                                          |
| ZM-15 null ACL left on a 13.3 function before `ALTER OWNER`                                                                                                                   | C-6 fails (PRIV-2)                                                                                                                                                                          |
| ZM-9 insert guard changed to `SECURITY DEFINER` (loses the role check)                                                                                                        | SCH-11; fingerprint                                                                                                                                                                         |
| ZM-10 writer granted `SELECT` on `operations`                                                                                                                                 | R7 privilege mismatch                                                                                                                                                                       |
| M-1..M-30 of Rev 1                                                                                                                                                            | unchanged killing tests                                                                                                                                                                     |
| M-C1 conservation snapshot ordered without `COLLATE "C"` / ignores nulls                                                                                                      | CM determinism self-test: two snapshots of identical state with permuted insertion order and null-bearing rows must match                                                                   |
| M-CC1 RC-2 run with the barrier removed                                                                                                                                       | "barrier precondition not met" (the test refuses to pass without the interleaving)                                                                                                          |
| M-DV1 merge accepts a lower seq                                                                                                                                               | DV-1                                                                                                                                                                                        |
| M-DV2 merge clears on acknowledgement                                                                                                                                         | DV-3                                                                                                                                                                                        |

## 18. Migration order, stop paths and local verification

| #     | Migration                                            | Content                                                                                                                                                                                                                                                                                                             | Stop path                                                                                                                                                           |
| ----- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13.3a | `20261102100000_sprint_13_3a_refund_effect_risk.sql` | §15 only                                                                                                                                                                                                                                                                                                            | EFR-0 not reproduced first; 130/420/421/445/446 regression                                                                                                          |
| 13.3b | `20261102110000_sprint_13_3b_resolution_schema.sql`  | §12.4.3 steps 1–8: role, schema `rcss_resolution`, tables, RLS policies, explicit function ACLs, W5 ownership transfer, invoker guards, deferred checks; operation types and policy (re-pin); read layer R1–R9; kernel bridges K1–K4; boundary manifest and `assert_writer_privilege_graph()`; **no public writer** | SCH-1..13; DER-\*; PRIV-1..4, PRIV-C1..C5; any precondition of step 1 unmet; any platform refusal of role, membership, transient CREATE or ownership transfer (P-1) |
| 13.3c | `…120000_sprint_13_3c_resolution_commands.sql`       | W1–W3 (steps 5, 6 and 8 for each), `owner_resolution_subject`                                                                                                                                                                                                                                                       | OVR/NXE/TR/DIF/SEC/ZM failures                                                                                                                                      |
| 13.3d | `…130000_sprint_13_3d_local_recovery_claims.sql`     | W4 (steps 5, 6 and 8), claims page                                                                                                                                                                                                                                                                                  | CLM; DIF-3/5                                                                                                                                                        |
| 13.3e | `…140000_sprint_13_3e_attention_and_observation.sql` | attention patch (anchor, re-pin), `worker_resolution_observations`                                                                                                                                                                                                                                                  | anchor missing; ATT; Sprint 12 suites                                                                                                                               |
| 13.3f | `…150000_sprint_13_3f_evidence_kind_versions.sql`    | §16                                                                                                                                                                                                                                                                                                                 | 430 / evidence suites; M-26                                                                                                                                         |
| 13.3g | `…160000_sprint_13_3g_capabilities.sql`              | `assert_sprint13_3_capabilities`, registries, activation chain, manifest fixture                                                                                                                                                                                                                                    | any capability or manifest test accepting a mutant                                                                                                                  |

**Global stops:**

- any F/C or sequence delta;
- any verified row derivable from attestation, evidence or residue absence;
- any sale closable while it carries money, debt or service;
- any non-writer insert into 13.3 tables;
- any effective writer privilege outside C-1..C-7 (§12.2);
- any Worker-created record, cross-shop resolution or duplicate claim;
- any weakened inherited assertion;
- any change to 13.2B lifecycle behaviour.

**Rollback:** forward-only additive migrations. Before commit, a failing slice is removed and `pnpm supabase:reset`
rebuilds the local project only. There is no hosted rollout.

**Hosted activation:** gates F-V, P-1 and F-NET (§21) must all be satisfied before production activation. There is
no weaker fallback.

**Local verification:**

1. `pnpm supabase:reset`
2. `pnpm supabase:test` (450–457)
3. `pnpm test:integration`, with the new suites placed before `migration-stop-paths`, which stays last
4. `pnpm supabase:types:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`
5. Mutation runs (§17.10)
6. Independent implementation review

Hosted RCSS and the AVYL stack are not touched.

## 19. Exclusions and deferred decisions

**Exclusions:** as Rev 1 — A8; the refund lifecycle; non-operation attention; any posting; verification of `cash`,
`external_payment`, `credit_receivable` or `service`; non-sale goods; UI; Activity entries; retention.

**Deferred** (fail-closed defaults, unchanged): Q1 linked corrections never close; Q2 acknowledged items keep
severity and badge; Q3 no count verification beyond sales; Q4 retention. **Activation gates** (not deferrable past
production activation): **F-V**, **P-1** and **F-NET** (§21).

## 20. Design quality gate (self-check)

| Gate                           | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Internal contradictions        | **Resolved:** Rev 1's use of effect risk as proof (withdrawn, §3); the claim that forced RLS binds `postgres` (false, V14; replaced by invoker role guards, §9.0); regex scan as enforcement (withdrawn, §12.1–12.5)                                                                                                                                                                                                                                                                                                                 |
| Outcome → proof                | §4 table; verified codes need P_NE (pinned type list), §5 complete approval, or an exact accepted-operation match                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Transition → actor             | §7.2 Owner only; record CHECK `actor_role='owner'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Write → immutable fact         | only five append-only tables, writable only by the writer role (§9.0, §12.2); kernel writes via K1/K2 only                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Closure → canonical resolution | §14; verified-only `closes_subject`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Zero-effect conservation       | layers L1–L5 (§12.3); full-database manifest (§12.6–12.10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Tenant isolation               | shop-led keys and lookups; SEC-3/6                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Replay safety                  | kernel replay, `expectedResolutionSeq`, unique per operation, claim device keys, device M2/M3                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Physical exactly-once          | not claimed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Residuals                      | database owner, superuser or `supabase_admin` can disable triggers or alter roles (outside the threat model, as for all Sprint 13 guards); built-ins (`oid < 16384`) callable by `W` are non-financial or bounded by `W`'s privileges (§12.2); the `B_PUBLIC`/`B_PUBLIC_REL` pg_net grants exist for every role and are pinned; pinning detects change but does not remove the capability, which is governed by gate F-NET (§21); `TEMP` on the database is a `PUBLIC` baseline right, neutralised by schema qualification (§12.4.4) |
| Default privileges             | none changed; the effective-privilege contract does not depend on defaults (§12.2, §12.4.2)                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## 21. Remaining blockers and activation gates

**No design blocker remains for Sprint 13.3. No new executive policy decision is required to implement it.** Three
gates must be satisfied before **production activation**: F-V, P-1 and F-NET (Rev 4).

| Gate / finding                                                      | Severity                                        | Statement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Required disposition                                                                                                                                                                                    | If unmet                                                                                                                         |
| ------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **F-V** — visibility of rejected credit-only and service-only sales | **HIGH (operational visibility)**               | Under the frozen Sprint 12 §7.1 derivation (V13), a **rejected** `sale.create` whose lines are all `digital_service` and whose tenders are credit-only (or otherwise carry no cash, card or physical-goods component) has effect risk `NO_EXTERNAL_EFFECT`. It is therefore INFORMATIONAL and excluded from Owner attention, although a service may have been delivered on unrecorded credit. 13.3 never treats these as subjects and can never close them (§3.5), so 13.3 correctness is unaffected. Owner visibility of the exposure is not                                                                               | An approved visibility disposition before production activation (for example an amendment of Sprint 12 §7.1, or an explicit accepted-risk decision). **13.3 does not amend Sprint 12 attention policy** | Production activation does not proceed                                                                                           |
| **P-1** — hosted privilege-model parity                             | **Fail-closed activation gate**                 | The hosted Supabase environment must support exactly: `CREATE ROLE rcss_resolution_writer` with the C-4 attributes by `postgres`; `GRANT … WITH INHERIT FALSE, SET TRUE`; transient schema CREATE and `ALTER … OWNER TO` the role (PF-5); `FORCE ROW LEVEL SECURITY` with a role-scoped INSERT policy; and an effective privilege graph equal to C-1..C-7. That includes a hosted `PUBLIC` baseline (`B_PUBLIC`, `B_PUBLIC_REL`, `PUBLIC`-usable schemas) **identical to the reviewed set**. It is checked by running `assert_writer_privilege_graph()` and PRIV-1..4 against the hosted target in the activation procedure | A passing hosted assertion. Any hosted difference (for example another pg_net version) needs a reviewed manifest change before activation; no runtime override exists                                   | Activation stops. **No weaker fallback**: no `postgres`-owned writer, no dropped role check, no widened allowlist without review |
| **F-NET** — residual platform pg_net capability of the writer role  | **Production-activation security gate (Rev 4)** | See §21.1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Conditional acceptance under §21.1, with all acceptance evidence of §21.2 and formal residual-risk approval                                                                                             | Activation stops on any stop condition of §21.3                                                                                  |

### 21.1 F-NET — production-activation security gate (Rev 4)

**Finding.** The proposed writer role `rcss_resolution_writer` inherits platform-granted pg_net capabilities through
`PUBLIC`, which cannot be withheld from a single role (PF-3, PF-7, V20):

- EXECUTE on the 10 `net` functions of `B_PUBLIC`, including the network-request function
  `net.http_delete(text,jsonb,jsonb,integer,jsonb)` and worker-control functions;
- full DML on the writable request and response queues `net.http_request_queue` and `net._http_response`, and
  USAGE/SELECT/UPDATE on `net.http_request_queue_id_seq` (`B_PUBLIC_REL`). Rows written to the request queue are
  processed by the pg_net worker as outbound network requests.

**Fingerprinting is detection, not removal.** Pinning `B_PUBLIC` and `B_PUBLIC_REL` in the boundary manifest (C-1, C-2)
detects any change to these privileges and fails closed when they change. It does **not** remove the underlying
capability. While the pinned baseline holds, the writer role retains it.

**Approved design approach (conditional acceptance).** The residual platform capability may be accepted for production
activation **only when all three conditions hold**:

1. **The restricted resolution call graph is verified.** Every function reachable from W1–W4 is pinned (C-7, §12.2.2)
   and none of them references `net` or any network-request function or queue.
2. **No arbitrary execution path exists.** No function reachable from W1–W4 contains dynamic SQL or a SQL-executing
   built-in. No client-supplied value can select a function, relation, URL or SQL text. `W` cannot assume another
   role (C-4, PF-6).
3. **The hosted privilege baseline matches the reviewed security manifest** exactly: C-1..C-7, including
   `B_PUBLIC`, `B_PUBLIC_REL` and the `PUBLIC`-usable schema set.

Under these conditions, the capability can be exercised only by code whose pinned bodies never use it. Any change to
that code or to the baseline fails closed at migration, activation and runtime (§12.5).

### 21.2 Activation acceptance evidence (all required)

| #     | Evidence                                          | How it is produced                                                                                                                                                                                                                           | Pass criterion                                                                                                         |
| ----- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| FN-E1 | Hosted effective-privilege manifest               | `rcss_resolution.assert_writer_privilege_graph()` and an export of `callable(W)`, `relpriv(W)`, `usage(W)` and `create(W)`, run read-only on the hosted production database                                                                  | Equal to the reviewed manifest, including `B_PUBLIC`/`B_PUBLIC_REL` signatures and privileges                          |
| FN-E2 | Hosted role and membership verification           | catalog export of `pg_roles` attributes and `pg_auth_members` rows for `W`                                                                                                                                                                   | Exactly C-4                                                                                                            |
| FN-E3 | Function ownership verification                   | catalog export of `proowner`, `prosecdef`, `proacl` and `proconfig` for W, K, R and the 13.3 guards                                                                                                                                          | Exactly C-5 and C-6                                                                                                    |
| FN-E4 | Pinned call-graph verification                    | `resolution_boundary_intact()` on the hosted target, plus the reviewed reachability listing from W1–W4                                                                                                                                       | All fingerprints equal (C-7); the reachable set contains no `net` function or relation                                 |
| FN-E5 | No dynamic SQL and no arbitrary network-call path | review record of every reachable body, bound to its pinned fingerprint                                                                                                                                                                       | No PL/pgSQL `EXECUTE`, no SQL-executing built-in, no `net` reference, no client-controlled identifier, URL or SQL text |
| FN-E6 | Negative security tests for unapproved calls      | the accepted SEC-9..11, PRIV-1..4 and PRIV-C1..C5 checks and ZM-mutants, run on a hosted verification environment proven baseline-identical to production by FN-E1..E3. Plus the activation-procedure checks below (these do not modify §17) | Every unapproved call is denied or fails closed, and no request-queue row appears                                      |
| FN-E7 | Formal residual-risk approval                     | a written acceptance of the residual pg_net capability, referencing FN-E1..E6, signed by the executive risk owner and recorded with the activation evidence                                                                                  | Present and referencing this revision                                                                                  |

**Activation-procedure negative checks (part of FN-E6):**

- **FN-N1.** On the hosted verification environment, W1–W4 are invoked through the normal authenticated path with
  adversarial payload values: URL-like strings in `note`, oversized or invalid `reasonCode` values, and unknown keys.
  Each is rejected or recorded without effect, and the request queue's row count and maximum id are unchanged.
- **FN-N2.** In a rollback-only privileged session, a mutated W5 that calls `net.http_delete`, or inserts into
  `net.http_request_queue`, is detected by `resolution_boundary_intact()` (fingerprint, C-7) before any write, and
  the migration-time assertion rejects it.
- **FN-N3.** `anon` and `authenticated` cannot call K1–K4, R1–R9 or W5 (no USAGE on `rcss_resolution`).

### 21.3 Stop conditions (activation does not proceed)

1. **Unexpected hosted privileges:** any difference between the hosted effective privileges and the reviewed manifest,
   including a different pg_net version, additional `PUBLIC` grants, or an additional `PUBLIC`-usable schema.
2. **Unpinned reachable functions:** any function reachable from W1–W4 that is not pinned, or whose fingerprint differs.
3. **Arbitrary execution capability:** any dynamic SQL, SQL-executing built-in, `net` reference, or client-controlled
   identifier, URL or SQL text on a reachable path.
4. **Failed negative security test:** any failure in FN-E6, including FN-N1..N3.
5. **Missing residual-risk approval:** FN-E7 absent, unsigned, or not referencing the evidence.
6. **Unsupported required role or ownership:** the hosted platform refuses the role, membership, transient CREATE or
   ownership transfer (shared with P-1).
7. **Any weakening of the zero-effect boundary:** any change that widens C-1..C-7, removes a guard or check, or
   substitutes a weaker fallback (for example a `postgres`-owned writer).

**Relationship to other gates.** F-NET is independent of F-V and requires P-1. A P-1 pass is necessary but not
sufficient for F-NET. All three gates must pass. F-V and P-1 are preserved unchanged from Rev 3.

## 22. Correction matrices and self-review (Rev 2 §22.1–22.3; Rev 3 §22.4; Rev 4 §22.5)

### 22.1 Changed sections

Header, §0 (V11–V19), §1, §2, **§3 (new: classifier, no-effect list, sale matrix, F-V)**, §4, §5 (single-statement
note), §6.2, §9.0, §9.3 (`classifier_version`), §9.4 (domains, CHECKs), §9.6 (role, default ACL), §10, §11 (writer
table, barrier points), **§12 (rewritten)**, **§13 (merge protocol)**, §15 (proof note), §16.2–16.3, **§17 (new
DER/ZM/CM/RC/DV)**, §18, §19, §20, §21, §22. Unchanged in substance: §7, §8, §14, §16.1.

### 22.2 Correction matrix

| Finding         | Reviewer failure scenario                                                                                                                                                                                                                       | Correction                                                                                                                                                                                                                                                                                                                                                            | Why the scenario is now impossible or fail-closed                                                                                                                                                                                                                                                                                                     | Proving tests                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| **R-1 BLOCKER** | A `needs_attention` credit-only sale of a service has effect risk `NO_EXTERNAL_EFFECT`. Rev 1 derived exposure `none` from it, verified `no_external_effect_by_type` and closed the item, although a service was delivered on unrecorded credit | Proof is separated from effect risk. `rcss.resolution.exposure.v1` classifies `service` and `credit_receivable` explicitly, and unresolved products as `unknown`. `no_external_effect_by_type` requires the pinned type list `P_NE`, which contains no sale type                                                                                                      | `sale.create` ∉ `NO_EFFECT_TYPES_v1`, and the classifier never emits `none` for a sale (§3.2 step 6). The S-8 rows are `service` + `credit_receivable`; the §9.4 CHECKs forbid a verified code on those domains; and closure needs all rows verified. So the subject cannot close by construction, enforced by CHECK and the deferred soundness check | DER-R1 (kills M-R1), DER-S1..18, DER-NE1..4, SCH-13 |
| **R-2 HIGH**    | A resolution writer calls an existing trusted financial helper (which sets its own tokens) instead of inserting a row, evading the Rev 1 regex scan                                                                                             | Writers are owned by `rcss_resolution_writer` with an exact EXECUTE and table allowlist; kernel access goes only through bridges; the transitive closure is pinned by fingerprint; the runtime and activation boundary (R7) is checked by K1 and every 13.3 guard; 13.3 tables are writable only by the role (invoker guard); new functions or privileges fail closed | The call fails at L1 (no EXECUTE, `42501`). Granting EXECUTE fails L2/L3. Disabling those still meets L4 (V18 operation-type binding) and L5. Dynamic SQL is bounded by the same privileges. A trusted function changed after activation makes R7 fail closed                                                                                         | ZM-1..10, SEC-9..11, SCH-11/12                      |
| **R-3 MEDIUM**  | The Rev 1 conservation set omitted procurement, inventory sub-ledgers and other tables, so a write there would go undetected                                                                                                                    | A catalog-complete manifest (94 tables, 4 sequences, 5 R tables) with classes F/C/K/R, exact K/R deltas, deterministic H1 hashing, schema include/exclude lists, and fail-closed completeness tests                                                                                                                                                                   | Every relation and sequence in the RCSS schemas is hashed whole-database on every outcome path. An unlisted table, schema, sequence, PK-less table or `operations` FK fails 457/R7                                                                                                                                                                    | DIF-CM, DIF-RD, CM-FC1..3, M-C1                     |
| **R-4 MEDIUM**  | Rev 1 R8 (reader versus writer) and the device overlap were not deterministically coordinated and could pass without the contested interleaving                                                                                                 | Barrier triggers B1/B2/B3 hold the writer after its locks, with single-waiter proofs. Readers run while the writer is provably blocked mid-chain. The device merge protocol M1–M6 has explicit promise barriers                                                                                                                                                       | Each case refuses to pass unless the interleaving is observed ("barrier precondition not met"; M-CC1). MVCC plus the deferred completeness check make a partial chain unobservable (RC-2/2c). M2 makes a stale observation unable to overwrite; M5/M6 make a confirmed clearing unable to regress silently; acknowledgement never clears (DV-3)       | RC-1..9, DV-1..7, M-DV1/2                           |

### 22.3 Self-review result

| Failure scenario re-run against Rev 2 contracts                          | Result                                                                                                                           |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Credit-only service sale closed by verify                                | Impossible: no `none` row; CHECK forbids verified codes on its domains                                                           |
| Unresolved product counted as non-physical                               | Impossible: `unknown/product_unresolved` blocks closure                                                                          |
| Missing financial rows read as non-occurrence                            | Impossible: residue absence is only a necessary condition inside `P_NE`, and `P_NE` excludes every type with an effect component |
| Writer reaches a financial table through a trusted helper or dynamic SQL | Rejected by privileges (L1); any widening fails closed (L2/L3); L4 and L5 independent                                            |
| Postgres-owned trusted code writes resolution rows                       | Rejected by the invoker role guard                                                                                               |
| New table escapes conservation                                           | Fails 457                                                                                                                        |
| Reader observes a partial chain                                          | Not observable (MVCC plus deferred completeness), proven at a mid-chain barrier                                                  |
| Concurrent device observations lose a clearing                           | Prevented by M2/M3; regression is alarmed and fails visible (M6)                                                                 |

Each finding is corrected at the contract level and has a discriminating test that fails on the reviewer's scenario.
No new executive policy decision is required (F-V is reported, not needed for 13.3 correctness).

### 22.4 Revision 3 changes

**Changed sections:**

- Header and revision history;
- §0: V15 corrected; V20, V21 added;
- §9.0: table schema;
- §9.6: default-privilege statement withdrawn; role and schema;
- §10.1–10.2 and §12.10: object names moved to `rcss_resolution`, a mechanical rename;
- **§12.1–§12.5 rewritten:** PF-1..PF-7, contract C-1..C-7, `A_W`/`B_PUBLIC`, layers with P-2, schema placement, default-privilege assessment, migration sequence, execution context, boundary manifest;
- §12.6: scope gains `rcss_resolution`, the `net` note, and the test-only use;
- **§12.7 rewritten:** collation only on text keys, P-2;
- §17.5: PRIV-1..4, PRIV-C1..C5 and SEC-11;
- §17.10: ZM-8 revised, ZM-11..15 added;
- §18: 13.3b–d content, hosted activation;
- §19, §20;
- **§21 rewritten:** gates F-V and P-1, finding F-NET;
- §22.4.

Unchanged: §1–§8, §11, §13–§16, §17.1–17.4, §17.6–17.9, §12.8–12.9, and the content of the manifest rows.

**Correction matrix:**

| Item                    | Confirmation finding                                                                                                                                                                                                                                                                          | Correction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Why it is now enforceable or clarified                                                                                                                                                                       | Tests                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| **R-2**                 | Rev 2 relied on `ALTER DEFAULT PRIVILEGES … IN SCHEMA private REVOKE EXECUTE … FROM PUBLIC`, which cannot cancel the built-in global `PUBLIC` EXECUTE. The privilege allowlist was therefore not guaranteed against newly created functions or rights obtained through `PUBLIC` or membership | The statement is withdrawn. Contract C-1..C-7 is defined on **effective** privileges over all schemas (`oid ≥ 16384`), so `PUBLIC`, membership, ownership and direct grants are all covered. A dedicated schema keeps `private` out of the writer's reach. Every 13.3 function gets an explicit revoke and grant (never a null ACL). The global default is unchanged and assessed. `PUBLIC` baselines are pinned. The migration sequence is exact. Runtime, migration and activation assertions apply | Verified facts PF-1..PF-7 (V21 probe). Any unlisted callable function, table privilege, schema usage, membership, ownership, ACL or setting fails C-1..C-7, at migration, at activation and on every command | PRIV-1..4, PRIV-C1..C5, ZM-1..15, SEC-9..11 |
| **R-3 (clarification)** | Rev 2 applied `COLLATE "C"` to every key; that is a type error for uuid and other non-collatable keys                                                                                                                                                                                         | Collation is applied only to collatable key types, from the catalog; other types use native order. Content is canonical `jsonb` with explicit nulls                                                                                                                                                                                                                                                                                                                                                   | Generated statements cannot raise collation errors; digests are deterministic                                                                                                                                | CM-D1..D3, M-C1..C3                         |
| **P-2 (clarification)** | It was unclear whether L5 hashing ran in production                                                                                                                                                                                                                                           | L5 is test-time evidence only. Production protection is L1–L4b                                                                                                                                                                                                                                                                                                                                                                                                                                        | Stated normatively in §12.3 and §12.7                                                                                                                                                                        | —                                           |
| **F-V / P-1**           | Gates not recorded                                                                                                                                                                                                                                                                            | Recorded as activation gates in §21 (F-V HIGH; P-1 fail-closed)                                                                                                                                                                                                                                                                                                                                                                                                                                       | Production activation cannot proceed without them                                                                                                                                                            | P-1: hosted run of PRIV-1..4                |

**Final self-check:**

| Check                       | Result                                                                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R-1 still satisfied         | Yes. §3, §4 and the §9.4 CHECKs are unchanged; DER-R1 still kills M-R1                                                                                                                       |
| R-2 precise and enforceable | Yes. The effective-privilege contract C-1..C-7 with exact sets; facts verified on PostgreSQL 17.11; fail-closed on `PUBLIC`, membership and new functions; no reliance on default privileges |
| R-3 conservation complete   | Yes. All 94 tables and 4 sequences remain; the 5 R rows moved to `rcss_resolution`, and the scope includes that schema; the ordering is now type-correct                                     |
| R-4 barriers intact         | Yes. §11 barrier points B1–B3, §17.7 RC-1..9 and DV-1..7 unchanged (the barrier triggers attach to the same tables, now in `rcss_resolution`)                                                |
| D1–D8 unchanged             | Yes                                                                                                                                                                                          |
| No unrelated redesign       | Yes. The only structural change is the table and function schema placement, required by R-2 (§12.4.1)                                                                                        |

### 22.5 Revision 4 changes (F-NET security disposition)

**Changed sections:**

- header status, revision history and title;
- §12.2.1: one bullet now cross-references gate F-NET;
- §18: hosted activation names three gates;
- §19: activation gates list;
- §20: residuals row;
- §21: introduction and gate table; F-NET row replaced; **new §21.1–§21.3**;
- §22: heading; this §22.5.

**Not changed:**

- D1–D8;
- the resolution state machine (§7);
- exposure classification (§3, §4);
- financial conservation rules (§12.6–§12.10);
- the concurrency design (§11, §17.7);
- evidence contracts (§16);
- the refund lifecycle and its exclusion (§15);
- every previously accepted test specification (§17). FN-N1..N3 are activation-procedure checks in §21.2, not §17 changes;
- contract C-1..C-7, §12.1–§12.5 (apart from the single cross-reference bullet), and gates F-V and P-1.
