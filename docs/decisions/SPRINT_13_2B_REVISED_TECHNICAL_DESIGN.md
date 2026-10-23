# Sprint 13.2B — Revised Technical Design and Invariant Specification

**Labels:** [FROZEN] = from the decisions record · [EXISTING] = current migrations and code · [PROPOSED] = this design.

> **Review status (2026-10-20):** Design document only. **Implementation is NOT authorised.** This revision is the
> **design-freeze candidate after the focused independent review**, which closed H1, H2 and H3 and left two
> MEDIUM findings, M3 (same-transaction late child insertion) and M4 (nondeterministic RACE 7(ii)); both are
> corrected here (§8.14–§8.16, §21.6, §21.8). It is **not independently approved**. It supersedes every earlier
> revision of this file; nothing in an earlier revision remains normative. The approved authority interpretation and
> the shared overlap correction are recorded in the Sprint 13 decisions record §30.
>
> **Revision history (non-normative):**
>
> - Rev 1 — first revised design after the first independent review (findings F-1 to F-4).
> - Rev 1a — an additive "authority amendment" allowing Owners to execute/confirm, layered over Worker-only text
>   (the inconsistency reported as H1).
> - Rev 2 (this file) — authority unified throughout (H1); shared stock-overlap correction (H2); revoked-authoriser
>   recovery (H3); complete schema contract (M1); barrier-controlled race and security matrices (M2).
>   The Rev 1 Worker-only confirmer rule, its Owner-only-shop limitation and its test "Owner submits a start or
>   report → not_authorized" are **historical and withdrawn**; they appear nowhere below as rules.
> - Rev 3 (this file) — canonical lifecycle phase guards that reject post-terminal child inserts inside the same
>   transaction (M3); deterministic two-case RACE 7 replacing the queue-order variant (M4). The Rev 2 edge
>   `none → completed` is replaced by `authorized → completed` (zero-leg, same transaction).

## 1. Repository identity

- Repository: `/Users/siyazingcaqithi/Documents/remote-shop-control-system`, branch `main`,
  HEAD `0cc474bd5a717545cf06a97dae6e310bf0237bb8`.
- Migrations: 89. The whole of Sprint 13 (13.0A–13.2A) remains **uncommitted**.
- Working tree: 62 status entries; this file is untracked. No production file was changed by this revision.

## 2. Sources and versions

| Source                                                                            | SHA-256 (prefix)                                                            |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Decisions record (§28, §29 / 13.2B-D1..D4)                                        | `8e3d5a6222992857`                                                          |
| Product engineering spec                                                          | `cc55dacd6b847cce`                                                          |
| Technical architecture                                                            | `1eecce6368303265`                                                          |
| 13.0A / 13.0B / PRE-13.0C float anchor / 13.0C / 13.1 / 13.2A migrations          | `3f4abe67` / `510f98f9` / `6f60d77d` / `758ba547` / `935e725d` / `6d0bc1b9` |
| 11.4b stock-count foundation / review corrections (`stock_reconciliation_decide`) | `10fec33518cb` / `8cb0f48d969e`                                             |
| Credit repayments FIFO / cash foundation                                          | `e26589f7579e` / `e1fb6f69c802`                                             |
| Tests 420 / 422 (13.0C correction, stock overlap)                                 | `929dd1917304` / `1a8c47f9cf08`                                             |
| First and second independent review reports                                       | supplied in the design session (not in the repository)                      |

## 3. Executive policy constraints (FROZEN, not reopened)

- **D1:** `O − E = X + P`, `U = O − R − X`, `U ≥ 0`, `R + X ≤ O`. Per refund `D = min(C, U_before)`,
  `P_new = C − D`. Only completed reimbursements count in P. Credit reversal and P_new complete in one transaction.
- **D2:** debt-first across tenders: the refunded sale's own debt absorbs `min(V, U_before)` before any money is
  returned. The Owner's split is an instruction revalidated after locks.
- **D3:** an external (card) refund is complete only after confirmed execution with attributable human provenance.
  Authorisation is never evidence of execution. No provider integration.
- **D4:** reimbursement may be cash; card reimbursement ≤ Σ card-repayment allocations to that obligation − prior
  card reimbursements; cumulative P ≤ R; one payout fact per reimbursement; one cash movement per till cash payout;
  none for card.
- **Approved authority rule (2026-10-20, this correction):** only an active Owner may authorise or cancel a refund;
  active Owners **and** active Workers may start and report physical execution attempts; authorisation and execution
  confirmation are distinct actions even when one Owner performs both; finalisation may be performed by an eligible
  active Owner or Worker.
- Also preserved: online-only refunds, event-session attribution, the §28.13 lock discipline, 13.0A watermarks,
  13.0C overlap semantics (narrowly corrected in §14), the 13.2A ledger and conservation guards, strict FIFO,
  exact integer cents, tenant isolation, immutable financial facts.

## 4. External-effect workflow

Authorisation, execution and financial completion are separate canonical facts written by separate transactions,
because no database transaction can contain a terminal action or a cash handover.

| Stage          | Who                        | Effect                                                                                                          |
| -------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Authorise      | active **Owner**           | Non-financial authorisation; fixes sale, lines, legs, amounts, obligation, planned reduction; reserves capacity |
| Attempt start  | active **Owner or Worker** | Claims one leg; only an accepted start sanctions the physical act; blocks duplicates                            |
| Physical act   | the operator who started   | Terminal refund or cash handover; RCSS is not involved                                                          |
| Attempt report | active **Owner or Worker** | Attributable outcome: `executed`, `not_executed` or `uncertain`                                                 |
| Finalise       | active **Owner or Worker** | One transaction writes amendment, tenders, reduction, payouts, cash movement, inventory                         |

1. **Authorise** (`sale.refund.authorize`). Stores the authorisation and one leg row per method with a positive amount:
   card leg = card tender reversal + card reimbursement; cash leg = cash tender reversal + cash reimbursement.
   If no leg exists (pure debt reduction) the same transaction completes the refund (§16). An authorisation with any
   leg can never complete inside the authorising operation.
2. **Start** (`sale.refund.attempt_start`). Before touching the terminal or till. The payload names the leg and echoes
   its amount; it cannot change anything (§6).
3. **Act.** Outside RCSS.
4. **Report** (`sale.refund.attempt_report`). Any active Owner or Worker of the shop, not only the starter.
5. **Finalise** (`sale.refund.finalize`). Only when every leg has an `executed` attempt; recomputes after locks.

**Ordering rule:** with both legs, the card leg must be `executed` before the cash leg can start, so the leg with an
uncertain outcome resolves before irreversible till cash leaves.

## 5. State machine and transitions

**Authorisation** (`current_state`; changed only by guarded transition functions, each change appending one
transition row; legal edges are also a CHECK on the transitions table, §8):

| From       | To         | Trigger (operation)                                            | Guard                                                                                           |
| ---------- | ---------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| none       | AUTHORIZED | authorize (plan seal, §8.16)                                   | Owner; post-lock validation                                                                     |
| AUTHORIZED | COMPLETED  | authorize with zero legs, after its plan seal                  | same transaction and operation as the authorisation; §14 stock rule; finalisation phase (§8.14) |
| AUTHORIZED | EXECUTING  | first attempt_start                                            | Owner or Worker; not expired; **authority-currency rule** (§6)                                  |
| EXECUTING  | AUTHORIZED | report `not_executed` leaves no attempt UNRESOLVED or EXECUTED | —                                                                                               |
| EXECUTING  | EXECUTED   | report `executed` completes the last leg                       | every leg has an EXECUTED attempt                                                               |
| EXECUTED   | COMPLETED  | finalize                                                       | §9–§14 rederivation passes                                                                      |
| AUTHORIZED | CANCELLED  | cancel (any active Owner) or lazy expiry                       | no attempt UNRESOLVED or EXECUTED                                                               |

- EXECUTING and EXECUTED are never cancellable: an attempted or executed refund requires recovery, not cancellation.
- COMPLETED and CANCELLED are terminal; no child row can be added afterwards (§8).
- Expiry (engineering parameter, 24 h) applies only to AUTHORIZED with no UNRESOLVED/EXECUTED attempt. It is
  _derived_ (`expires_at ≤ clock_timestamp()` after the session lock) and materialised lazily by the next sale-subject
  operation; readers and the repayment reservation treat a derived-expired authorisation as unreserved.

**Attempt:**

| From       | To           | Report                                           |
| ---------- | ------------ | ------------------------------------------------ |
| none       | UNRESOLVED   | attempt_start                                    |
| UNRESOLVED | EXECUTED     | `executed`                                       |
| UNRESOLVED | NOT_EXECUTED | `not_executed`                                   |
| UNRESOLVED | UNRESOLVED   | `uncertain` (report row stored; no state change) |

EXECUTED and NOT_EXECUTED are terminal. UNRESOLVED has no timeout and never releases a reservation.
A later success is reported `executed` and finalised; a later failure is reported `not_executed`, reopening the leg.

| Brief candidate                 | Design                                                     |
| ------------------------------- | ---------------------------------------------------------- |
| authorized / awaiting_execution | AUTHORIZED                                                 |
| execution_uncertain             | attempt UNRESOLVED (with or without `uncertain` reports)   |
| execution_confirmed             | attempt EXECUTED; authorisation EXECUTED when all legs are |
| execution_failed                | attempt NOT_EXECUTED                                       |
| completed / cancelled           | COMPLETED / CANCELLED                                      |

## 6. Authority and confirmation

| Act            | Eligible actor (active membership in the sale's shop) | Additional rule                                                            |
| -------------- | ----------------------------------------------------- | -------------------------------------------------------------------------- |
| authorize      | Owner                                                 | —                                                                          |
| cancel         | **any** active Owner (not only the authoriser)        | only from AUTHORIZED with no UNRESOLVED/EXECUTED attempt                   |
| attempt_start  | Owner or Worker                                       | authority-currency rule below; cannot alter the authorised plan            |
| attempt_report | Owner or Worker                                       | attempt must be UNRESOLVED; cash report in the execution session           |
| finalize       | Owner or Worker                                       | authorisation EXECUTED (or immediate zero-leg completion inside authorize) |

**Identity.** Every operation authenticates via `auth.uid()` = envelope actor and `begin_operation`
(`membershipProvenance='required'`): the membership row is read `FOR SHARE` with `revoked_at is null`, so each new
operation needs a currently active membership. The role recorded on the operation is the membership role; each
lifecycle row binds `(shop, operation, session, actor, role)` to `operations` by composite FK (§8). The role
allowlist is checked after the claim; a disallowed role finishes `rejected` / `not_authorized` with no lifecycle row.

**Distinct acts.** Authorisation and confirmation are different operation types with different operation IDs.
The authorize payload has no execution or outcome field; an attempt can be created only by `attempt_start` and
resolved only by `attempt_report`; `sale_refund_attempt_reports.operation_id` is unique and its operation type must be
`sale.refund.attempt_report`. An Owner who authorised may later start and report, and the record shows two separately
attributed operations. No act infers execution from approval (D3).

**Starting cannot alter the plan.** The start payload is exactly `{authorizationId, method, expectedAmountCents}`.
Method must name an existing leg; `expectedAmountCents` must equal the leg amount (else `refund_leg_mismatch`); the
attempt's amount comes from the leg row and is bound to it by FK. Sale, shop, customer, obligation, tender split,
planned reduction and reimbursement are not in any execution payload and cannot be changed by any operation after
authorisation (immutable columns, §8).

**Authority-currency rule (H3).** An authorisation has _external effect in progress_ when any of its attempts is
UNRESOLVED or EXECUTED.

- No external effect in progress: `attempt_start` requires the authorising Owner's membership to be active
  (read `FOR SHARE` after the authorisation lock). If revoked → `rejected / refund_authority_revoked`; the
  authorisation stays AUTHORIZED and may be cancelled by any active Owner or expire. Nothing external has happened,
  so requiring a current Owner's authority before money first moves is safe.
- External effect in progress: no check on the authorising Owner. Any active Owner or Worker may report, start the
  remaining leg and finalise. The attempt records `authority_basis = 'execution_in_progress'`.

| Revocation case                                                                | Effect                                                                                                    | Recovery                                                                                                                                   |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Authoriser revoked before any attempt (or after only NOT_EXECUTED attempts) | New starts rejected `refund_authority_revoked`                                                            | Any active Owner cancels and re-authorises, or the authorisation expires                                                                   |
| 2. After an UNRESOLVED attempt                                                 | No effect on reporting                                                                                    | Any active Owner/Worker reports; if `not_executed` and nothing executed, case 1 applies                                                    |
| 3. After the card leg EXECUTED, cash leg not started                           | Cash leg may start                                                                                        | Any active Owner/Worker starts and reports the cash leg with the authorised amount; the card leg cannot be repeated (partial unique index) |
| 4. After all legs EXECUTED                                                     | No effect                                                                                                 | Any active Owner/Worker finalises                                                                                                          |
| 5. Before finalisation (any of the above)                                      | `authorized_by` stays permanently recorded; completion links to it                                        | Finaliser recorded as completion actor                                                                                                     |
| Starter (not authoriser) revoked with attempt UNRESOLVED                       | Starter's own new operations rejected                                                                     | Any other active operator reports                                                                                                          |
| No eligible active operator exists                                             | Nothing can start, report or finalise; no automatic or fabricated confirmation; cash session cannot close | Restore an active membership through existing membership administration, then recover                                                      |

Revocation never deletes or alters an accepted authorisation, attempt, report or completion.

**Accepted limitation.** RCSS cannot verify physical presence or what a terminal displayed for either role
(architecture §9: device identity is not a credential). A report is an authenticated, attributable attestation;
exposure is bounded by the authorised leg amount and is auditable (§23).

## 7. Reservation model

Unit of reservation: the whole sale.

- Partial unique index `(shop_id, sale_id) WHERE current_state IN ('authorized','executing','executed')`: at most one
  open authorisation per sale. Derived-expired AUTHORIZED rows are materialised to CANCELLED by the next sale-subject
  operation before it inserts.
- `correct_sale` rejects `sale_refund_pending` after the subject lock; the amendment header guard is a backstop.

| Capacity                    | How it is held                                                                                                                                                                                                                                                                                                       | Why it cannot go stale                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Refundable line quantities  | Sale exclusivity; corrections blocked                                                                                                                                                                                                                                                                                | No other writer can reverse lines                                                                                 |
| Effective tender            | Same                                                                                                                                                                                                                                                                                                                 | No other amendment can be written                                                                                 |
| Reduction headroom `D_plan` | `reserved(o) = planned_reduction_cents` of the open, non-expired authorisation. Patched `record_credit_repayment` walks FIFO `(ledger_seq,id)` and allocates at most `remaining − reserved` per obligation; if FIFO would have to pass an obligation that still has reserved debt it rejects `credit_refund_pending` | U falls only through allocations (which respect the reservation) and reductions (exclusive); FIFO order unchanged |
| Card reimbursement capacity | `card_cap(o) = Σ card-repayment allocations to o − completed card reimbursements(o)`; exclusivity                                                                                                                                                                                                                    | Allocations only grow; reimbursements only come from this sale's finalisation                                     |
| Stock-return eligibility    | Not reserved; evaluated at finalisation (§14)                                                                                                                                                                                                                                                                        | Physical fact; a reservation would go stale                                                                       |

Concurrency proof: two open authorisations per sale are impossible (index + session row + subject lock); two live or
executed attempts per leg are impossible (partial unique index + authorisation row lock); completion happens once
(completion PK) and recomputes after locks. Races are specified in §21.2.

| Event during a pending refund         | Behaviour                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Repayment                             | Serialises at the session row then the customer lock; allocated within unreserved FIFO debt or rejected |
| Correction                            | `sale_refund_pending`                                                                                   |
| Stock count / reconciliation decision | Unaffected; finalisation evaluates overlap after product locks (§14, RACE 9)                            |
| Membership revocation                 | §6 authority-currency rule                                                                              |
| Session close                         | §11                                                                                                     |

## 8. Canonical schema contract

All new tables live in `private`, have RLS enabled **and forced**, and no grants to `anon`, `authenticated` or
`service_role`. Every column is `NOT NULL` unless the table lists it under _nullable_. "Insert provenance" names the
only writer and the transaction-local token it sets with `set_config(..., true)`; the BEFORE INSERT guard compares the
token with the row's own identity and requires `creation_xid = pg_current_xact_id()`. UPDATE is rejected except the
listed guarded mutable columns; DELETE and TRUNCATE are always rejected by triggers.

**Nullability rule.** No composite FK in this design contains a nullable _identity_ column alongside non-null
columns, except a **discriminator**: a column whose nullness is fixed exactly by a CHECK (the 13.0C
`sale_amendment_lines_role_linkage_ck` pattern). When the discriminator is non-null every other column of that FK is
`NOT NULL`, so the FK is fully evaluated; when it is null the relationship is intentionally absent. Optional
relationships that would otherwise need nullable identity (customer/obligation) are modelled as separate child tables
whose columns are all `NOT NULL`, plus a structural FK that lets the child exist only when the parent amount is
positive, plus a deferred existence check for the converse.

**Same-transaction children.** Each child that must be written with its parent includes the parent's `creation_xid`
in its FK; the guard forces the child's `creation_xid` to the current transaction, so no **later** transaction can add
a child. That alone does not stop a trusted writer from inserting a child **in the same transaction after** the
parent became terminal; §8.14–§8.16 close that gap with canonical phase guards that every child guard checks
immediately (BEFORE INSERT, row level), independent of any transaction-local token.

### 8.1 `sale_refund_authorizations`

| Item              | Specification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns           | `shop_id, id, sale_id, operation_id, authorization_session_id, authorized_by, authorized_role shop_role CHECK ='owner', expected_revision bigint ≥0, refund_value_cents >0, cash_reversal_cents ≥0, card_reversal_cents ≥0, credit_reversal_cents ≥0, planned_reduction_cents ≥0, reimb_cash_cents ≥0, reimb_card_cents ≥0, stock_effect_ack ('none','defer_to_count'), reason_code, authorized_at, expires_at, creation_xid xid8, current_state, state_seq int` (inserted as `authorized` / `0`; `state_seq = 0` is the **plan phase**, §8.16) |
| CHECKs            | `cash+card+credit = refund_value`; `planned_reduction ≤ credit`; `reimb_cash + reimb_card = credit − planned_reduction`; `expires_at > authorized_at`; `current_state IN ('authorized','executing','executed','completed','cancelled')`; `state_seq ≥ 0`; `(state_seq = 0) ⇒ current_state = 'authorized'`                                                                                                                                                                                                                                      |
| PK / unique       | PK `(shop_id,id)`; `(shop_id,operation_id)`; `(shop_id,id,sale_id)`; `(shop_id,id,sale_id,creation_xid)`; `(shop_id,id,sale_id,credit_reversal_cents,creation_xid)`; partial `(shop_id,sale_id) WHERE current_state IN ('authorized','executing','executed')`                                                                                                                                                                                                                                                                                   |
| FKs               | `(shop_id,operation_id,authorization_session_id,authorized_by,authorized_role)` → `operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role)` [EXISTING `operations_amendment_provenance_unique`]; `(shop_id,sale_id)` → `sales`                                                                                                                                                                                                                                                                                                |
| Immutable         | every column except `current_state`, `state_seq`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Guarded mutable   | `current_state`, `state_seq` — only `private.sale_refund_transition()` (token `avyl.refund_transition_write = shop:authorization:operation`), which first inserts the matching transition row; the UPDATE guard requires that row (same operation, `seq = state_seq + 1`) and, for `→ completed`, a phase row sealed by the same operation in this transaction (§8.14); deferred check `state_seq ≥ 1`, `state_seq = max(transitions.seq)` and `current_state = last to_state`                                                                  |
| Insert provenance | `public.sale_refund_authorize` only; token `avyl.refund_authorization_write = shop:sale:operation:xid`; operation type `sale.refund.authorize`, operation currently claimed                                                                                                                                                                                                                                                                                                                                                                     |

### 8.2 `sale_refund_authorization_credit` (exists iff `credit_reversal_cents > 0`)

| Item              | Specification                                                                                                                                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns           | `shop_id, authorization_id, sale_id, customer_id, obligation_id, credit_reversal_cents >0, creation_xid` (no nullable columns)                                                                                                                                                                                                  |
| PK / unique       | PK `(shop_id,authorization_id)`; `(shop_id,authorization_id,sale_id,customer_id,obligation_id)`                                                                                                                                                                                                                                 |
| FKs               | `(shop_id,authorization_id,sale_id,credit_reversal_cents,creation_xid)` → 8.1 (child only if the parent's credit equals this positive amount, same transaction); `(shop_id,customer_id,obligation_id,sale_id)` → `credit_obligations(shop_id,customer_id,id,sale_id)` [EXISTING `credit_obligations_reduction_identity_unique`] |
| Deferred          | parent `credit_reversal_cents > 0` ⇒ exactly one row; obligation is the sale's single obligation [EXISTING `credit_obligations_sale_unique`]                                                                                                                                                                                    |
| Immutable         | all columns                                                                                                                                                                                                                                                                                                                     |
| Insert provenance | authorize only, same token as 8.1                                                                                                                                                                                                                                                                                               |

### 8.3 `sale_refund_authorization_legs` (one per method whose leg amount is positive)

| Item                   | Specification                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Columns                | `shop_id, authorization_id, sale_id, method ('cash','card'), tender_reversal_cents ≥0, reimbursement_cents ≥0, amount_cents GENERATED (tender_reversal + reimbursement) STORED CHECK >0, creation_xid` |
| PK / unique            | PK `(shop_id,authorization_id,method)`; `(shop_id,authorization_id,sale_id,method,amount_cents)`; `(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,amount_cents)`   |
| FKs                    | `(shop_id,authorization_id,sale_id,creation_xid)` → 8.1                                                                                                                                                |
| Deferred               | per method, leg values equal the parent's `*_reversal_cents` / `reimb_*_cents`; a leg exists iff its sum > 0; a positive reimbursement requires the 8.2 row                                            |
| Immutable / provenance | all columns; authorize only                                                                                                                                                                            |

### 8.4 `sale_refund_authorization_lines`

| Item                   | Specification                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns                | `shop_id, authorization_id, sale_id, line_number smallint 1..200, source_type ('sale_line','amendment_replacement'), product_id, product_kind, quantity numeric(14,3) >0, planned_value_cents ≥0, return_disposition ('returned_sellable','returned_damaged','returned_expired','not_returned','digital'), creation_xid`; **discriminators (nullable):** `original_sale_line_id`, `original_amendment_line_id` |
| CHECKs                 | `(source_type='sale_line' AND original_sale_line_id IS NOT NULL AND original_amendment_line_id IS NULL) OR (source_type='amendment_replacement' AND original_amendment_line_id IS NOT NULL AND original_sale_line_id IS NULL)`; `(product_kind='physical') = (return_disposition <> 'digital')`                                                                                                                |
| PK / unique            | PK `(shop_id,authorization_id,line_number)`; partial unique `(shop_id,authorization_id,original_sale_line_id)` and `(shop_id,authorization_id,original_amendment_line_id)` where not null                                                                                                                                                                                                                      |
| FKs                    | `(shop_id,authorization_id,sale_id,creation_xid)` → 8.1; `(shop_id,original_sale_line_id,sale_id)` → `sale_lines(shop_id,id,sale_id)` [EXISTING 13.0C key]; `(shop_id,original_amendment_line_id,sale_id)` → `sale_amendment_lines(shop_id,id,sale_id)` [EXISTING 13.0C key]; `(product_id,shop_id)` → `products`                                                                                              |
| Guard                  | amendment source must have `line_role='replacement'`; quantity ≤ effective remaining quantity after locks                                                                                                                                                                                                                                                                                                      |
| Immutable / provenance | all columns; authorize only                                                                                                                                                                                                                                                                                                                                                                                    |

### 8.5 `sale_refund_authorization_transitions`

| Item                   | Specification                                                                                                                                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns                | `shop_id, authorization_id, sale_id, seq int ≥1, from_state, to_state, operation_id, session_id, actor_user_id, actor_role, reason_code, recorded_at, creation_xid`                                                                                                   |
| CHECKs                 | `(seq=1) = (from_state='none')`; `(from_state,to_state)` ∈ {(none,authorized), (authorized,completed), (authorized,executing), (executing,authorized), (executing,executed), (executed,completed), (authorized,cancelled)}; no edge leaves `completed` or `cancelled` |
| PK / unique            | PK `(shop_id,authorization_id,seq)`; `(shop_id,operation_id)` (one transition per operation)                                                                                                                                                                          |
| FKs                    | `(shop_id,authorization_id,sale_id)` → 8.1; `(shop_id,operation_id,session_id,actor_user_id,actor_role)` → `operations` provenance key                                                                                                                                |
| Guard                  | parent locked `FOR UPDATE`; `from_state` = parent's current state; `seq = state_seq + 1`; actor role allowed for the edge (§6)                                                                                                                                        |
| Immutable / provenance | all columns; `private.sale_refund_transition()` only                                                                                                                                                                                                                  |

### 8.6 `sale_refund_attempts`

| Item              | Specification                                                                                                                                                                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns           | `shop_id, id, authorization_id, sale_id, method, amount_cents >0, start_operation_id, execution_session_id, started_by, started_role shop_role CHECK IN ('owner','worker'), authority_basis ('authoriser_active','execution_in_progress'), started_at, outcome ('unresolved','executed','not_executed'), creation_xid`; **nullable:** `resolved_report_seq` |
| CHECKs            | `(outcome='unresolved') = (resolved_report_seq IS NULL)`                                                                                                                                                                                                                                                                                                    |
| PK / unique       | PK `(shop_id,id)`; `(shop_id,start_operation_id)`; `(shop_id,id,authorization_id,sale_id)`; `(shop_id,id,authorization_id,sale_id,method,amount_cents,execution_session_id,outcome)`; partial `(shop_id,authorization_id,method) WHERE outcome IN ('unresolved','executed')`                                                                                |
| FKs               | `(shop_id,authorization_id,sale_id,method,amount_cents)` → 8.3 (amount and method structurally equal to the leg); `(shop_id,start_operation_id,execution_session_id,started_by,started_role)` → `operations` provenance key                                                                                                                                 |
| Guarded mutable   | `outcome`, `resolved_report_seq`: only UNRESOLVED → EXECUTED / NOT_EXECUTED, only by the report writer in the same statement sequence as the resolving report row                                                                                                                                                                                           |
| Guard on insert   | authorisation `FOR UPDATE` in AUTHORIZED or EXECUTING; leg ordering (card EXECUTED before cash); authority-currency rule; cash requires the active session locked `FOR UPDATE`                                                                                                                                                                              |
| Insert provenance | `public.sale_refund_attempt_start` only; token `avyl.refund_attempt_write = shop:authorization:operation:xid`                                                                                                                                                                                                                                               |

### 8.7 `sale_refund_attempt_reports` (execution-confirmation fact)

| Item                   | Specification                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns                | `shop_id, attempt_id, authorization_id, sale_id, seq int ≥1, reported_outcome ('executed','not_executed','uncertain'), operation_id, report_session_id, reporter_user_id, reporter_role shop_role CHECK IN ('owner','worker'), recorded_at, creation_xid`; **nullable (not identity):** `external_reference text` (receipt or terminal reference, ≤120 chars) |
| PK / unique            | PK `(shop_id,attempt_id,seq)`; `(shop_id,operation_id)`                                                                                                                                                                                                                                                                                                       |
| FKs                    | `(shop_id,attempt_id,authorization_id,sale_id)` → 8.6; `(shop_id,operation_id,report_session_id,reporter_user_id,reporter_role)` → `operations` provenance key                                                                                                                                                                                                |
| Guard                  | attempt `FOR UPDATE` and UNRESOLVED (else `refund_attempt_already_resolved`); operation type `sale.refund.attempt_report`; cash: `report_session_id = execution_session_id`                                                                                                                                                                                   |
| Immutable / provenance | all columns; `public.sale_refund_attempt_report` only; token `avyl.refund_report_write = shop:attempt:operation:xid`                                                                                                                                                                                                                                          |

### 8.8 `sale_refund_completions`

| Item                   | Specification                                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns                | `shop_id, authorization_id, sale_id, amendment_id, amendment_kind CHECK ='refund', completion_operation_id, event_session_id, actor_user_id, actor_role, completion_path ('immediate','finalize'), recorded_at, creation_xid`                                                                                                                            |
| PK / unique            | PK `(shop_id,authorization_id)`; `(shop_id,amendment_id)`; `(shop_id,completion_operation_id)`; `(shop_id,authorization_id,amendment_id,sale_id,completion_operation_id,event_session_id,creation_xid)`                                                                                                                                                  |
| FKs                    | `(shop_id,authorization_id,sale_id)` → 8.1; `(shop_id,amendment_id,sale_id,completion_operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,creation_xid)` → `sale_amendments` via a **[PROPOSED]** unique key on those columns (so the amendment is a same-transaction refund amendment of the same sale, operation, session and actor) |
| Guard                  | authorisation `FOR UPDATE`; open phase of the same operation (§8.14); `finalize` path requires EXECUTED; `immediate` path requires zero legs and `completion_operation_id = authorization.operation_id`                                                                                                                                                  |
| Immutable / provenance | all columns; `private.sale_refund_complete()` only (called by authorize-immediate and finalize); token `avyl.refund_completion_write = shop:authorization:operation:xid`                                                                                                                                                                                 |

### 8.9 `sale_refund_payouts` (completed payout facts only)

| Item                   | Specification                                                                                                                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns                | `shop_id, id, authorization_id, sale_id, amendment_id, attempt_id, method, execution_session_id, attempt_outcome CHECK ='executed', amount_cents >0, tender_reversal_cents ≥0, reimbursement_cents ≥0, custody_state, completion_operation_id, event_session_id, actor_user_id, recorded_at, creation_xid` |
| CHECKs                 | `amount = tender_reversal + reimbursement`; `(method='cash' AND custody_state='till' AND execution_session_id = event_session_id) OR (method='card' AND custody_state='not_applicable')`                                                                                                                   |
| PK / unique            | PK `(shop_id,id)`; `(shop_id,attempt_id)`; `(shop_id,authorization_id,method)`; `(shop_id,id,amount_cents,method,completion_operation_id,event_session_id,actor_user_id)`; `(shop_id,id,authorization_id,sale_id,method,reimbursement_cents,creation_xid)`                                                 |
| FK → completion        | `(shop_id,authorization_id,amendment_id,sale_id,completion_operation_id,event_session_id,creation_xid)` → 8.8: binds authorisation, sale, amendment, operation, session and transaction                                                                                                                    |
| FK → attempt           | `(shop_id,attempt_id,authorization_id,sale_id,method,amount_cents,execution_session_id,attempt_outcome)` → 8.6: the attempt is this authorisation's, same method and amount, and EXECUTED (terminal, so it cannot change afterwards)                                                                       |
| FK → leg               | `(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,amount_cents)` → 8.3: split equals the authorised leg                                                                                                                                                                  |
| Deferred               | each leg has exactly one payout at completion; cash payout ⇒ exactly one `cash_refund` movement; card ⇒ none                                                                                                                                                                                               |
| Immutable / provenance | all columns; `private.sale_refund_complete()` only; token `avyl.refund_payout_write = shop:authorization:operation:xid`                                                                                                                                                                                    |

### 8.10 `sale_refund_payout_reimbursements` (exists iff `reimbursement_cents > 0`)

| Item                   | Specification                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns                | `shop_id, payout_id, authorization_id, sale_id, customer_id, obligation_id, method, reimbursement_cents >0, creation_xid` (no nullable columns)                                                                           |
| PK / unique            | PK `(shop_id,payout_id)`                                                                                                                                                                                                  |
| FKs                    | `(shop_id,payout_id,authorization_id,sale_id,method,reimbursement_cents,creation_xid)` → 8.9; `(shop_id,authorization_id,sale_id,customer_id,obligation_id)` → 8.2 (obligation is the authorised obligation of this sale) |
| Deferred               | payout reimbursement > 0 ⇒ exactly one row; card: Σ card reimbursements(o) ≤ Σ card-repayment allocations(o); cumulative P(o) ≤ R(o)                                                                                      |
| Immutable / provenance | all columns; `private.sale_refund_complete()` only                                                                                                                                                                        |

### 8.11 Changes to existing tables [PROPOSED]

- `cash_movements`: type `cash_refund` (direction `out`); discriminators `sale_refund_payout_id uuid`,
  `sale_refund_payout_method text CHECK (sale_refund_payout_method IS NULL OR = 'cash')`, CHECK both null or both
  non-null; one-source CHECK branch `movement_type='cash_refund' AND direction='out' AND sale_refund_payout_id IS NOT NULL`;
  FK `(shop_id,sale_refund_payout_id,amount_cents,sale_refund_payout_method,operation_id,shop_session_id,actor_user_id)`
  → 8.9's unique key (amount, method, operation, session and actor equal structurally); partial unique
  `(shop_id,sale_refund_payout_id)`.
- `inventory_movements`: type `refund_restore` (positive quantity, source `sale_amendment_line_id`); guard maps it to
  operation types `sale.refund.finalize` / `sale.refund.authorize` (immediate) only.
- `sale_amendment_lines`: `return_disposition` column; `not_restored` added to reversed-line inventory states.
- `sale_amendments`: refund amendments use kind `refund`; the [PROPOSED] unique key used by 8.8.
- Reductions (`private.credit_obligation_reductions`) and overlap claims: existing tables; guards narrowed (§20).
  Deferred refund check: the reduction for a refund amendment equals `planned_reduction_cents` on the 8.2 obligation.

### 8.12 Structural proof: no mismatched payout

A payout row must satisfy all of: completion FK (same shop, authorisation, sale, amendment, operation, session,
transaction); attempt FK (same shop, authorisation, sale, method, amount, execution session, outcome `executed`); leg
FK (same shop, authorisation, sale, method, split, amount); and, when reimbursing, the reimbursement child's FK to 8.2
(same shop, authorisation, sale, customer, obligation). Every FK leads with `shop_id` and carries `sale_id`; none
contains a nullable column. Hence: a cross-shop payout fails every FK; a cross-sale payout fails the completion and
attempt FKs; a different authorisation's attempt fails the attempt FK; another obligation fails the 8.2 FK; a wrong
amount fails the attempt and leg FKs and the sum CHECK; an unexecuted attempt fails the outcome column; a payout in a
later transaction fails the `creation_xid` FK, and a payout later in the same transaction after the seal fails the
open-phase guard (§8.14); a second payout per attempt or leg fails the unique keys.
A cash movement for a card payout fails the method column; a second movement fails the partial unique index.

### 8.13 Fact classes

| Fact                                                                                                                               | Writer                                                            | Class                       |
| ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------- |
| Authorisation, credit binding, legs, lines                                                                                         | authorize                                                         | non-financial               |
| Transitions                                                                                                                        | transition helper                                                 | non-financial               |
| Attempt                                                                                                                            | attempt_start                                                     | non-financial               |
| Report                                                                                                                             | attempt_report                                                    | non-financial, attributable |
| Finalisation phase marker (8.14)                                                                                                   | `private.sale_refund_complete()`; sealed by the transition helper | non-financial control row   |
| Completion, amendment, amendment lines/tenders, payouts, reimbursements, reduction, `cash_refund`, `refund_restore`, overlap claim | `private.sale_refund_complete()` in one transaction               | completed financial facts   |

Nothing pending is written into a financial table.

### 8.14 `sale_refund_finalization_phases` — canonical phase marker (M3)

| Item                     | Specification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose                  | The only marker that permits financial children. It is a canonical row, not a setting: it cannot be created by a token alone, cannot be created twice, and cannot be reopened                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Columns                  | `shop_id, authorization_id, sale_id, amendment_id` (pre-assigned for the refund amendment), `operation_id, session_id, actor_user_id, actor_role, path ('immediate','finalize'), phase ('open','sealed'), opened_at, creation_xid`; **guarded nullable:** `sealed_at`                                                                                                                                                                                                                                                                                                                                                                                          |
| CHECKs                   | `(phase='open') = (sealed_at IS NULL)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| PK / unique              | PK `(shop_id,authorization_id)` — at most one finalisation per authorisation, ever (a rolled-back attempt leaves no row); `(shop_id,operation_id)`; `(shop_id,amendment_id)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| FKs                      | `(shop_id,authorization_id,sale_id)` → 8.1; `(shop_id,operation_id,session_id,actor_user_id,actor_role)` → `operations` provenance key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Insert guard (immediate) | re-locks the parent `FOR UPDATE`; requires `creation_xid = pg_current_xact_id()`; requires the `operations` row for `operation_id` to be in progress (claimed, not yet finished), of type `sale.refund.finalize` (path `finalize`) or `sale.refund.authorize` (path `immediate`), with `actor_user_id = auth.uid()`; path `finalize` ⇒ parent `executed` and every leg has an EXECUTED attempt; path `immediate` ⇒ parent `authorized`, `state_seq = 1`, zero legs, `parent.operation_id = operation_id`, `parent.creation_xid = pg_current_xact_id()`; token `avyl.refund_phase_write = shop:authorization:operation:xid` is checked only as defence in depth |
| Guarded mutable          | `phase` / `sealed_at`: `open → sealed` once, only inside `private.sale_refund_transition()` when it performs the `→ completed` edge for the same operation and transaction; `sealed` is terminal                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| DML                      | no grants; forced RLS; UPDATE of any other column, DELETE and TRUNCATE rejected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

**Predicate used by every financial-child guard** — `private.refund_phase_open(shop, authorization, operation)`:
a phase row exists for the authorisation with `phase = 'open'`, `creation_xid = pg_current_xact_id()`,
`operation_id` = the child's operation, and the parent is still `executed` (path `finalize`) or `authorized`
(path `immediate`). It reads only canonical rows, so a trusted writer that holds or sets every transaction-local
token still cannot satisfy it after the seal: the row is `sealed`, it cannot be reopened (guard), a second row
violates the PK, and the parent is `completed` (no legal edge back).

### 8.15 Table-by-table lifecycle guard matrix (M3)

Columns: **A** child rows permitted · **B** parent states that permit the insert · **C** permitted during
finalisation · **D** statement position (§8.16) · **E** immediate guard (BEFORE INSERT, row level) ·
**F** deferred assertion (constraint trigger at commit, plus the explicit pre-seal call where stated) ·
**G** write paths that must be rejected.

| Table                                                                                                            | A                                     | B                                                                                                      | C                                                                                     | D                                                         | E                                                                                                                            | F                                                                                                                                                                       | G                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 8.2 credit binding, 8.3 legs, 8.4 lines (plan children)                                                          | the authorisation's plan rows         | parent `authorized`, `state_seq = 0`, `parent.creation_xid` = current transaction                      | no                                                                                    | P2                                                        | plan-phase guard: parent `FOR UPDATE`, `state_seq = 0`, same transaction, same operation                                     | `assert_refund_plan` (explicit at P3, deferred at commit): legs equal parent amounts; binding iff credit > 0; lines equal value and capacity; `state_seq ≥ 1` at commit | direct DML; any insert after the plan seal (`state_seq ≥ 1`), after cancel or completion — same or later transaction |
| 8.5 transitions                                                                                                  | one row per state change              | `from_state` = parent's current state; legal edge only                                                 | yes — exactly one (`executed → completed`, or `authorized → completed` for zero legs) | P4; A3; R3; F6 (first statement of the transition helper) | transition guard + legal-edge CHECK; `→ completed` requires an open phase of the same operation, which the helper then seals | `state_seq = max(seq)`; `current_state = last to_state`                                                                                                                 | direct DML; illegal edge; any edge from `completed` / `cancelled`; skipped seq                                       |
| 8.6 attempts                                                                                                     | one per try of a leg                  | parent `authorized` (`state_seq ≥ 1`, not expired, §6 authority rule) or `executing`; **no phase row** | no                                                                                    | A2                                                        | attempt guard: parent `FOR UPDATE`, state, phase absence, leg order, partial unique index                                    | `executing` ⇔ some UNRESOLVED attempt; at most one live/executed attempt per leg                                                                                        | insert when parent `executed`/`completed`/`cancelled` or any phase row exists, including the same transaction        |
| 8.7 reports                                                                                                      | outcome attestations                  | attempt `unresolved`; parent `executing`; no phase row                                                 | no                                                                                    | R2                                                        | report guard: attempt `FOR UPDATE`, unresolved, cash session match                                                           | `resolved_report_seq` names a report with the matching outcome                                                                                                          | report after resolution (same or later transaction); after completion; direct DML                                    |
| 8.14 phase                                                                                                       | the finalisation marker               | parent `executed` (finalize) or `authorized` + zero legs + same operation (immediate); no existing row | opens it                                                                              | F3                                                        | §8.14 insert guard                                                                                                           | at commit no `open` row exists; `sealed` ⇔ parent `completed` ⇔ completion row                                                                                          | second phase (PK); reopen (guard); phase for an `authorized` parent with legs, or `cancelled` / `completed`          |
| `sale_amendments` (kind `refund`), `sale_amendment_lines`, `sale_amendment_tenders` [EXISTING tables]            | the refund amendment and its children | `refund_phase_open`, with `phase.amendment_id` = the amendment                                         | yes                                                                                   | F4a                                                       | 13.0B header/child guards extended: kind `refund` ⇒ open phase, matching amendment and operation (correction kind unchanged) | `assert_amendment_event` refund branch (explicit at F5, deferred at commit)                                                                                             | refund amendment without phase; child after seal; correction-kind writer creating a `refund` kind                    |
| 8.8 completions                                                                                                  | one per authorisation                 | open phase                                                                                             | yes                                                                                   | F4b                                                       | completion guard + PK                                                                                                        | exactly one iff `completed`                                                                                                                                             | duplicate (PK); after seal; without phase                                                                            |
| 8.9 payouts                                                                                                      | one per leg                           | open phase; attempt EXECUTED (FK outcome)                                                              | yes                                                                                   | F4c                                                       | payout guard + FKs §8.9                                                                                                      | one payout per leg; amounts equal legs                                                                                                                                  | after seal; second payout (unique); mismatched provenance (FKs)                                                      |
| 8.10 reimbursements                                                                                              | one per positive reimbursement        | open phase                                                                                             | yes                                                                                   | F4d                                                       | reimbursement guard + FKs                                                                                                    | iff reimbursement > 0; card provenance cap; P ≤ R                                                                                                                       | after seal; wrong obligation (FK)                                                                                    |
| `credit_obligation_reductions` [EXISTING 13.2A]                                                                  | the refund's reduction                | open phase; amendment kind `refund`; operation = phase operation                                       | yes                                                                                   | F4e                                                       | 13.2A guard narrowed: existing token **and** open phase **and** amount = `planned_reduction_cents` **and** headroom          | 13.2A settlement conservation (unchanged) + refund conservation `O − E = X + P`                                                                                         | after seal; correction-kind reduction; amount ≠ plan                                                                 |
| `cash_movements` `cash_refund` [EXISTING]                                                                        | one per cash payout                   | open phase; payout of this transaction                                                                 | yes                                                                                   | F4f                                                       | cash guard: existing `avyl.cash_write` token **and** open phase                                                              | cash payout ⇔ exactly one movement                                                                                                                                      | extra movement (partial unique); after seal; for a card payout (method column)                                       |
| `inventory_movements` `refund_restore`, `sale_amendment_inventory_overlap_claims` (refund amendments) [EXISTING] | restores / claims per sellable line   | open phase                                                                                             | yes                                                                                   | F4g                                                       | inventory and claim guards: existing token **and** open phase; disposition must be `returned_sellable`                       | line inventory state ⇔ exactly one restore or claim or none (deferred / not_restored)                                                                                   | after seal; restore for damaged/expired/not_returned                                                                 |

### 8.16 Statement order

**Authorise (plan phase).**
P1 locks (§17) and post-lock validation → P2 insert parent (`authorized`, `state_seq = 0`), then credit binding,
legs, lines → P3 explicit `perform private.assert_refund_plan(...)` → P4 plan seal: transition `none → authorized`
(`state_seq 0 → 1`). With zero legs the same operation continues at F2 (path `immediate`).

**Attempt start.** A1 locks and validation → A2 insert attempt → A3 transition `authorized → executing` (first
attempt only).

**Attempt report.** R1 locks → R2 insert report → R3 attempt outcome update, then transition
`executing → executed | authorized` when applicable.

**Finalise (path `finalize`; path `immediate` starts at F2).**

| Step   | Action                                                                                                                                                                                                   | Why here                                                                                                                                                                         |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1     | Shared prefix, session, sale-subject, authorisation `FOR UPDATE`; state must be `executed`                                                                                                               | lock and validate the open refund                                                                                                                                                |
| F2     | Attempts `FOR SHARE`; every leg has exactly one EXECUTED attempt; customer lock, obligations, products, count lines; rederive every planned value                                                        | external execution confirmed; capacity post-lock                                                                                                                                 |
| F3     | Insert the phase row (`open`, pre-assigned amendment id)                                                                                                                                                 | children need a canonical marker that already exists                                                                                                                             |
| F4     | a amendment header → amendment lines → amendment tenders; b completion; c payouts; d reimbursements; e reduction; f `cash_refund` movements; g restores / claims                                         | FK order: completion references the amendment; payouts reference completion, attempts and legs; reimbursements reference payouts; movements reference payouts or amendment lines |
| F5     | Explicit immediate calls of `private.assert_sale_refund_integrity(..., 'pre_seal')` and `private.assert_amendment_event(...)`                                                                            | deferred constraint triggers fire at commit, after F6, so they cannot be relied on here                                                                                          |
| F6     | `private.sale_refund_transition(... → completed)`: insert transition row → seal phase → UPDATE parent to `completed` (**last lifecycle mutation**)                                                       | terminal state is last; every child guard now fails                                                                                                                              |
| F7     | `finish_operation(accepted)` (operation row, not lifecycle)                                                                                                                                              | existing contract                                                                                                                                                                |
| Commit | Deferred constraint triggers: refund integrity (`'commit'` mode: phase sealed ⇔ `completed` ⇔ completion; cardinalities), refund conservation, 13.0B amendment assertions, 13.2A settlement conservation | PostgreSQL fires them at commit in its own order; each check is self-contained and does not depend on firing order                                                               |

After F6, any further insert in the same transaction — by the RPC, by another trusted definer function, or with every
token re-set — fails its immediate guard (`refund_phase_closed` or `refund_state_invalid`), because the guards read
the sealed phase row and the `completed` parent, not the tokens.

**Statement versus transaction rollback.** Business rejections are decided before F3 and recorded with
`finish_operation('rejected')`, so no lifecycle or financial row exists. F3–F6 have **no** exception handler: an error
there aborts the RPC and the whole transaction rolls back, including the operation row (existing exception rule).
If an implementation maps such an error to a `rejected` result (as `correct_sale` does for selected unique
violations), the handler must enclose F3–F6 as one block, so its subtransaction rollback removes the phase row and
every F4 row before the outer function records `rejected`; a handler around a single F4 statement is forbidden.
A caught error inside a savepoint undoes only that savepoint's writes; the surrounding transaction continues.

## 9. Credit waterfall (proofs)

During pending states no amendment, reduction or payout exists, so E, X and P are unchanged and `O − E = X + P` holds.

**Reservation lemma.** Authorisation fixes `D_plan = min(C, U_auth)` after locks. Until completion U decreases only
through allocations (limited to `remaining − reserved`) or reductions (exclusive to this sale), so
`D_plan ≤ U_fin ≤ U_auth`. If `C ≤ U_auth` then `D_fin = C = D_plan`; otherwise `U_fin = U_auth` and
`D_fin = U_auth = D_plan`. So `P_new = C − D_plan` = planned reimbursement = Σ payout reimbursement portions.

**Why it is required.** O = 15,000, R = 10,000, U = 5,000, full refund C = 15,000, D = 5,000, reimbursement 10,000.
Without the reservation a pending-time 1,000 repayment gives U = 4,000, D = 4,000, P_new = 11,000 but only 10,000 paid:
15,000 ≠ 4,000 + 10,000. With it, the repayment is rejected `credit_refund_pending`.

Successive refunds are serial (exclusivity), so cumulative P ≤ R and U ≤ E. Delayed confirmation writes nothing
financial; cancellation releases the reservation; uncertainty holds it indefinitely; revocation (§6) changes no
amount. Card provenance `card_cap(o)` is recomputed after the customer lock inside the completing transaction.
All planned values are rederived after locks and must equal the authorisation; a mismatch rejects
`refund_finalization_invalid` with no state change. `credit_obligation_ledger_invalid` rolls the whole transaction
back; attempts stay EXECUTED and finalisation can be retried.

## 10. Mixed-tender allocation

After locks: `V` = Σ cumulative-rounded reversed line values [EXISTING 13.0C rule]; `D_required = min(V, U_auth)`;
require `credit_reversal ≥ D_required`, each tender reversal ≤ its effective tender, `reimb_card ≤ card_cap(o)`,
`reimb_cash + reimb_card = credit − D_required`. Stored amounts are server-derived; only the Owner (authorize) supplies
the instruction.

Example R30 cash / R20 card / R50 credit, R15 repaid, R35 outstanding, refund R60: `D_required = 3,500`.

| Allocation                                               | Legs                     | At completion                   |
| -------------------------------------------------------- | ------------------------ | ------------------------------- |
| (a) credit 3,500 + cash 2,500                            | cash 2,500               | X 3,500, P 0                    |
| (b) credit 3,500 + card 2,000 + cash 500                 | card 2,000 then cash 500 | X 3,500, P 0                    |
| (c) credit 5,000 (1,500 reimbursed in cash) + cash 1,000 | cash 2,500               | X 3,500, P 1,500                |
| cash 3,000 + card 2,000 + credit 1,000                   | —                        | rejected `debt_first_violation` |

For (b), with the card leg EXECUTED and the cash leg pending, no financial fact exists; the authorisation is EXECUTING,
not cancellable, and recoverable by any active operator even if the authoriser is revoked (§6 case 3).

## 11. Cash custody

A cash attempt requires an active Owner or Worker, the shop's `active` session locked `FOR UPDATE`, and the card leg
EXECUTED if one exists; it binds `execution_session_id`. Its report must be submitted in that session.

**Session protection [PROPOSED patch]:** `transition_shop_session` refuses `active → closing`, and the close functions
(`close_shop_session_v2`, the exception close) and the deferred close-integrity assertion refuse completion, while the
session has a cash attempt that is UNRESOLVED or EXECUTED-but-not-completed (`refund_cash_payout_unresolved`).
The exception close cannot acknowledge it.

Finalisation of a refund with a cash leg occurs in the execution session (structural CHECK in 8.9); the
`cash_refund` movement is in that session for exactly the payout amount (8.11).

| Case                            | Behaviour                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Cash handed over, network fails | Attempt UNRESOLVED; no second cash attempt; session cannot begin closing; any active operator reports `executed` and finalises |
| Late success report             | Allowed while the session is active, which it must be                                                                          |
| Failure report                  | NOT_EXECUTED; leg reopens; no facts                                                                                            |
| Outcome stays uncertain         | Blocks close until an active operator counts the till and reports                                                              |
| Owner tries to cancel           | `refund_execution_in_progress`                                                                                                 |
| Starter or authoriser revoked   | Any other active Owner/Worker reports and finalises (§6)                                                                       |
| No active operator              | Session cannot close; no automatic resolution (§6)                                                                             |
| Physical reversal               | Never assumed; a mistaken handover is a cash variance plus follow-up                                                           |

## 12. Card execution

- Every operation needs an active session [EXISTING envelope rule]; a card attempt is not custody-bound.
- Terminal succeeds then RCSS disconnects: attempt UNRESOLVED and durable. Same-ID start replay returns the original
  result and attempt ID; a different-ID start → `refund_attempt_active`; a new authorisation → `refund_authorization_open`.
- Recovery: any active Owner or Worker checks terminal history or the slip and reports `executed` / `not_executed`.
- Revocation: §6 table.
- **Client protocol (both roles):** before prompting the terminal or till, the client persists a local
  "executing attempt X" marker; after a crash, restart or device change, the client and the shared
  `refund_execution_tasks` reader offer **"report outcome of X"**, never "execute". The reader is available to Owners
  and Workers of the shop.
- RCSS sanctions at most one execution per accepted attempt; it cannot stop a person pressing the terminal twice (§23).

## 13. Session and business date

| Timestamp                                                    | Meaning                          |
| ------------------------------------------------------------ | -------------------------------- |
| `authorized_at`                                              | authorisation stored (session A) |
| attempt `started_at`, `execution_session_id`                 | leg claimed                      |
| report `recorded_at`                                         | outcome attested                 |
| amendment / reduction / payout / cash movement `recorded_at` | completion (clock after locks)   |

The amendment's event session is the completing operation's session (frozen §18: the amendment event happens at
completion). With a cash leg it equals the cash execution session (CHECK + close block). A card-only refund
authorised in A and confirmed in B reports in B and keeps A's timestamps. Business date is the completion session's.
Nothing is backdated. If A closes with a card leg pending, completion waits for an active session.
No conflict with frozen requirements was found.

## 14. Inventory restoration and the shared stock-overlap correction (H2)

### 14.1 Defect [EXISTING 13.0C]

`private.sale_correction_stock_overlap` (13.0C migration :346–487) evaluates each closed canonical count between the
source sale movement and the correction. For a count line with `difference > 0` it looks for an approved decision line
with an accepted `stock.reconciliation_decide` operation and a matching `count_adjustment`. The branch

```
if decision.id is null or count_line.difference<=0 then
  saw_not_absorbed:=true; not_absorbed_count_id:=candidate.id; continue;
end if;
```

classifies a positive line whose decision is **still pending** as `not_absorbed`. `correct_sale` then posts
`correction_restore` (+q). The Owner can later approve that line: `stock_reconciliation_decide`
(11.4b review corrections :113) inserts a `count_adjustment` of the full `difference`, without regard to restores.
The same physical units enter the ledger twice.

### 14.2 Verified count lifecycle

- One terminal decision per count line (`stock_reconciliation_decision_count_line_uidx`); decision lines are
  immutable; `approve` ⇒ `approved_delta = difference ≠ 0` plus one `count_adjustment` in the same transaction;
  `reject` ⇒ no movement.
- A line cannot be decided once **superseded** by a newer valid, non-reopened count holding a line or an
  `inactive_zero_expected` exclusion for the product (`line_superseded`). It also cannot be decided while it has
  unresolved operations (`line_needs_attention`, remains pending).
- `stock_reconciliation_decide` locks: membership `FOR SHARE` → operation → `shops FOR SHARE` → the count's session
  `FOR UPDATE` → products sorted `FOR UPDATE` → inserts.
- `correct_sale` locks: membership → operation → active session (`FOR SHARE`, or `FOR UPDATE` when custody is written)
  → sale-subject advisory → products sorted `FOR UPDATE` → count lines `FOR UPDATE` inside the overlap helper.
- The serialization point between a decision and a restoration is therefore the **product row**.

### 14.3 Correction [PROPOSED, shared by `correct_sale` and refunds]

New helper `private.stock_count_line_decision_state(shop, count, product) returns text`
(`language sql stable`, `search_path=''`, no grants), returning:

| Value                  | Definition                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `approved`             | an `approve` decision line exists for the count line                                                     |
| `rejected`             | a `reject` decision line exists                                                                          |
| `superseded_undecided` | no decision line, and the line is superseded by exactly the predicate `stock_reconciliation_decide` uses |
| `pending`              | no decision line and not superseded (includes `line_needs_attention`)                                    |

In `sale_correction_stock_overlap` only the quoted branch changes:

```
if count_line.difference<=0 then
  saw_not_absorbed:=true; not_absorbed_count_id:=candidate.id; continue;
end if;
if decision.id is null then
  if private.stock_count_line_decision_state(target_shop,candidate.id,source_product)='pending' then
    saw_unknown:=true;
  else
    saw_not_absorbed:=true; not_absorbed_count_id:=candidate.id;
  end if;
  continue;
end if;
```

The signature, every other branch, the newest-first fold and the precedence `absorbed` > `unknown` >
`capacity_exceeded` > `not_absorbed` are unchanged. All existing mutation anchors in tests 420/422 remain present
verbatim (`cs.session_ordinal>=source_session.session_ordinal`; the `order by … desc\n  loop` needle;
`available:=decision.approved_delta::numeric-claimed;`; the product-evidence `and (exists(…` needle;
`saw_unknown:=saw_unknown or has_possible_count;`; `source_movement.ledger_seq_basis<>'recorded' or …`;
the `'unknown'::text` literals; the same-session early return).

### 14.4 Classification truth table (candidate count is canonical, closed, in window; product line present)

| Source movement vs watermark | `difference` | Decision state                                                                                           | Candidate result                                                         | Change                                                                                                                    |
| ---------------------------- | ------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| after watermark              | any          | any                                                                                                      | `not_absorbed`                                                           | none                                                                                                                      |
| ≤ watermark                  | ≤ 0          | any (including pending)                                                                                  | `not_absorbed`                                                           | none — no surplus to attribute; a later negative approval is an independent loss                                          |
| ≤ watermark                  | > 0          | approved, evidence complete                                                                              | capacity check → `absorbed` or `capacity_exceeded`                       | none                                                                                                                      |
| ≤ watermark                  | > 0          | approved, evidence incomplete (operation not accepted or movement missing; only reachable by direct DML) | `not_absorbed`                                                           | none (keeps 422:807); see §23 item 8                                                                                      |
| ≤ watermark                  | > 0          | rejected                                                                                                 | `not_absorbed`                                                           | none — terminal, no adjustment can ever follow                                                                            |
| ≤ watermark                  | > 0          | superseded_undecided                                                                                     | `not_absorbed`                                                           | none in effect — the line can never be approved; the superseding count is itself a later candidate and is evaluated first |
| ≤ watermark                  | > 0          | **pending**                                                                                              | **`unknown`**                                                            | **changed from `not_absorbed`**                                                                                           |
| Count line absent            | —            | —                                                                                                        | exclusion `inactive_zero_expected` → `not_absorbed`; otherwise `unknown` | none                                                                                                                      |

"Absent decision" for a decidable unsuperseded line is the same as `pending`. Existing canonical evidence that proves
non-overlap (later watermark, non-positive difference, explicit exclusion, rejection, supersession) still yields
`not_absorbed`.

### 14.5 Command behaviour

- **`correct_sale`** [EXISTING handling, new input]: `unknown` → Worker, or Owner without `stockEffectAck='defer_to_count'`
  → `rejected / reconciliation_overlap_unknown` with no residue; Owner with the acknowledgement → line state
  `deferred_to_count`, no movement. Economics (values, tenders, cash) are unchanged.
- **Refund completion**: identical helper after product and count-line locks. An authorisation with any leg and any
  `returned_sellable` physical line must carry `stockEffectAck='defer_to_count'` (Owner, at authorisation), so
  `unknown` and `capacity_exceeded` become `deferred_to_count` and never block completion after money moved.
  Zero-leg (immediate) completion follows the 13.0C rule: `unknown` rejects unless acknowledged.

| Disposition                                              | Physical                                                                                                                                                         | Non-stock        |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `returned_sellable`                                      | `not_absorbed` → `refund_restore` +q (`restore_posted`); `absorbed` → overlap claim (`absorbed_by_count`); `unknown` / `capacity_exceeded` → `deferred_to_count` | `not_applicable` |
| `returned_damaged` / `returned_expired` / `not_returned` | `not_restored`; no movement, no claim                                                                                                                            | `not_applicable` |

### 14.6 Ledger sequencing and later approval

Restores and count adjustments both receive `ledger_seq` from the 13.0A trigger after the product lock; no watermark
changes. Permissible orders for one positive pending line `d` and a returned quantity `q`:

| Order                                      | Result                                                      | Physical units entered |
| ------------------------------------------ | ----------------------------------------------------------- | ---------------------- |
| Decision `approve` first, then restoration | restoration sees `approved` → `absorbed` (claim ≤ capacity) | `d` once               |
| Decision `reject` first, then restoration  | `not_absorbed` → restore `q`                                | `q` once               |
| Restoration first (Owner ack / refund)     | `deferred_to_count`; later approve posts `d`                | `d` once               |
| Restoration first (no ack)                 | rejected; no effect                                         | none until retried     |
| Old helper (mutation)                      | restore `q`, then approve `d`                               | `q + d` — **double**   |

### 14.7 Capability and fingerprint consequences

Re-pin, deliberately and in place, the overlap fingerprint in the 13.0C manifest (`STOCK_OVERLAP`, :1677) and test
421:14; add the new helper to the 13.0C inventory capability with its own fingerprint, `search_path`, owner and empty
ACL; keep the 130_credit_hardening function list entries valid (signature unchanged). No existing assertion in 420/421/422
is removed or weakened; only the two fingerprint literals change. Implementation must run 420/421/422 and show every
other pre-existing assertion passes unchanged (static inspection found none that depends on the pending case).
This correction ships before, or in the same migration as, any refund writer (§19, §25).

## 15. Reporting and consumers

Implementation extends the 13.2A catalog discovery (direct, helper, view and transitive dependencies) into a
`refund_consumer_registry`; a capability check fails on any unclassified consumer, proven by a test that adds a
temporary unclassified consumer (444 pattern).

| Consumer                                                                      | Required change                                                                                                                 |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `owner_sales_summary`                                                         | add reversed-line value by event session to gross; tender totals already amendment-aware                                        |
| `owner_cash_summary`                                                          | `cashRefundsNetCents`; count of open refund lifecycle items                                                                     |
| Cash basis, expected cash, `read_cash_position_view`                          | auto (Σ `delta_cents`); register                                                                                                |
| Close blockers, `transition_shop_session`, close functions                    | cash-attempt block (§11)                                                                                                        |
| `owner_operation_effect_risk`                                                 | card `attempt_start` → `POSSIBLE_EXTERNAL_PAYMENT`; cash `attempt_start` → `POSSIBLE_CASH_CUSTODY`; others `NO_EXTERNAL_EFFECT` |
| `owner_attention_page`, `owner_home_summary`                                  | unresolved attempts, executed-not-completed, authority-revoked untouched authorisations, near expiry                            |
| `owner_activity_page`                                                         | lifecycle events with actor and role                                                                                            |
| `refund_execution_tasks` (new)                                                | Owner and Worker reader: legs awaiting start, attempts awaiting report                                                          |
| Effective sale/tender helpers, `sale_tender_view`, `sale_effective_line_rows` | auto; register                                                                                                                  |
| `worker_sync_snapshot`                                                        | `cash_refund` in the cash base                                                                                                  |
| Inventory balance and count snapshots                                         | auto (Σ `quantity_delta`); register                                                                                             |
| Credit ledger, decrement events, delinquency                                  | auto via reductions; register the completion writer, reservation helper and patched `record_credit_repayment`                   |
| `list_customer_credit_obligations`                                            | fully reduced obligation shown as paid (LOW display issue)                                                                      |

Refund value is counted once; payouts are custody facts; pending rows are invisible to financial readers.

## 16. Operations and idempotency

No new operation state; no existing state changes meaning (`accepted`, `rejected`, `needs_attention`,
`awaiting_dependencies` as in architecture §10). All new types are v1, online-only, `dependencies='require_empty'`,
`membershipProvenance='required'`, `missingSession='terminal_needs_attention'`.

| Operation                    | Roles         | Payload (exact keys)                                                                                       | Accepted means                           |
| ---------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `sale.refund.authorize`      | owner         | `saleId, expectedRevision, lines, tenderInstruction, reimbursementInstruction, stockEffectAck, reasonCode` | AUTHORIZED (or COMPLETED when zero legs) |
| `sale.refund.attempt_start`  | owner, worker | `authorizationId, method, expectedAmountCents`                                                             | attempt UNRESOLVED                       |
| `sale.refund.attempt_report` | owner, worker | `attemptId, outcome, externalReference`                                                                    | report stored (+ transition)             |
| `sale.refund.finalize`       | owner, worker | `authorizationId`                                                                                          | COMPLETED with all facts                 |
| `sale.refund.cancel`         | owner         | `authorizationId, reasonCode`                                                                              | CANCELLED                                |

| Case                                     | Behaviour                                                                                           |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Exact replay                             | stored result (`replayed:true`); same attempt ID                                                    |
| Payload conflict                         | `operation_conflicts` row + conflict; no lifecycle or financial effect                              |
| New operation against a reserved sale    | `refund_authorization_open`, `sale_refund_pending` or `refund_attempt_active`                       |
| Rejection                                | persisted `rejected`; no lifecycle or financial residue (deferred integrity checks)                 |
| Exception                                | full rollback including the operation row; same-ID retry safe                                       |
| Confirmed success, then completion fails | the `executed` report is committed separately; finalise retries with a new ID                       |
| `needs_attention`                        | never used for lifecycle outcomes                                                                   |
| Recovery authority                       | report: Owner/Worker; finalise: Owner/Worker; start remaining leg: Owner/Worker (§6); cancel: Owner |

Database idempotency prevents duplicate _sanctioned_ execution (same-ID replay, different-ID partial unique index);
it cannot prevent a person repeating a terminal action (§23).

## 17. Lock order and concurrency

Every operation begins with the existing prefix: membership `FOR SHARE` → operation advisory lock → operation row
`FOR UPDATE` (`begin_operation`). Every refund operation then takes **`shops FOR SHARE` → the shop's active session
`FOR UPDATE`**, the same prefix as [EXISTING] `record_credit_repayment`.

| Operation      | Order after the shared prefix                                                                                                                                                                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| authorize      | sale-subject advisory (`lock_sale_amendment_subject`) → `customer_credit_lock(shop,customer)` → customer's obligations `FOR UPDATE` in `(ledger_seq,id)` → (zero-leg only: products sorted `FOR UPDATE` → count lines `FOR UPDATE`)                                                                            |
| attempt_start  | sale-subject → authorisation `FOR UPDATE` → (no effect in progress: authoriser membership `FOR SHARE`)                                                                                                                                                                                                         |
| attempt_report | sale-subject → authorisation `FOR UPDATE` → attempt `FOR UPDATE`                                                                                                                                                                                                                                               |
| finalize       | sale-subject → authorisation `FOR UPDATE` → attempts `FOR SHARE` sorted by id → `customer_credit_lock` → obligations `FOR UPDATE` `(ledger_seq,id)` → products sorted `FOR UPDATE` → count lines `FOR UPDATE` → phase insert → financial inserts → terminal transition (§8.16; guards re-take held locks only) |
| cancel         | sale-subject → authorisation `FOR UPDATE`                                                                                                                                                                                                                                                                      |

Compatibility: `record_credit_repayment` = shop SHARE → session UPDATE → membership SHARE → customer lock →
obligations; `correct_sale` = session (SHARE/UPDATE) → subject → products → count lines (no shop lock, so no
shop-after-session inversion); closing = shop `FOR NO KEY UPDATE` → session `FOR UPDATE`; `stock_reconciliation_decide`
= shop SHARE → count session (closing/closed, never the active one) → products; membership revocation = single-row
UPDATE. Products are always locked before count lines, so the decision's FK check on a count line cannot invert with
completion. No cycle exists among these orders. Barrier-controlled proofs are in §21.2.

## 18. Security and RLS

- RPCs `public.sale_refund_*(p_envelope jsonb)`: `SECURITY DEFINER`, `search_path=''`, `REVOKE ALL` from `public`,
  `anon`, `service_role`; `GRANT EXECUTE` to `authenticated` only; role allowlist after claim.
- Private helpers (`sale_refund_transition`, `sale_refund_complete`, `stock_count_line_decision_state`, guards):
  no grants; definer helpers assert the matching operation is claimed and executing, so a direct call cannot write.
- Shop isolation: lookups by `(shop_id, id)`; all FKs lead with `shop_id` (§8.12).
- Private tables: forced RLS, no grants; reads only through `owner_refund_authorizations` and
  `refund_execution_tasks` definer readers, which check active membership and role.
- Trusted writes: context-bound tokens (§8) plus `creation_xid`; a forged token string fails the identity comparison.
  Tokens are defence in depth only: lifecycle permission comes from canonical rows (parent state, plan phase
  `state_seq = 0`, the §8.14 phase row, the in-progress operation row), which no client can write and which are
  monotonic within a transaction (§8.15).
- Residual trust: the database owner or a superuser can disable triggers (`session_replication_role = replica`);
  that role is outside the threat model, as for every existing Sprint 13 guard.
- Deferred assertions: `assert_sale_refund_integrity` (per operation) and refund conservation (`O − E = X + P` for the
  sale; tenders equal plan; one payout per leg; cash payout ⇔ one movement).
- The 13.2A deferred settlement guard is unchanged.

## 19. Migration dependency map

Migration 90 `…_sprint_13_2b_refund_lifecycle.sql` depends on the closed 13.2A migration (`6d0bc1b9…`). Order:

1. Shared stock-overlap correction (§14.3) and its 13.0C capability re-pin (§14.7).
2. Operation types and execution policy.
3. Lifecycle tables 8.1–8.7 and guards.
4. Phase table 8.14 and `refund_phase_open`; completion, payout and reimbursement tables 8.8–8.10; plan-phase and
   open-phase guards on every table in §8.15.
5. `cash_movements` / `inventory_movements` constraints and FKs; `sale_amendments` unique key; amendment line column.
6. `assert_amendment_event` split by kind.
7. Narrowed reduction and overlap-claim guards; effect-movement and inventory guard mappings.
8. `record_credit_repayment` reservation; `correct_sale` pending check.
9. Session-close blockers.
10. Five operation RPCs, completion helper, readers.
11. Consumer and refund registries; capability patches; `assert_sprint13_2b_capabilities`.

## 20. Capability and fingerprint changes

| Area                                      | Change (deliberate, in place, no assertion weakened)                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13.0B `assert_amendment_ledger_semantics` | fingerprint of the kind-split `assert_amendment_event`                                                                                                                                                                                                                                                                                                                                                                                      |
| 13.0C `assert_sprint13c_capabilities`     | `STOCK_OVERLAP` re-pin + new decision-state helper (§14.7); `correct_sale`, `guard_inventory_movement`, `guard_sale_amendment_effect_movement`; cash and inventory CHECKs                                                                                                                                                                                                                                                                   |
| 13.2A `assert_sprint13_2a_capabilities`   | replace the `sale.refund` absence check (:1235) with presence of the five types; reduction-token setter: exactly `private.sale_refund_complete` plus the guard (:1298–1303 counts become setter = 1, references = 2); re-pin the guard (`1dddd1b0…`, :1313) and `record_credit_repayment`; extend the registry literal; update test 444's count of 41 and test 442's M16 anchors                                                            |
| 11.5 / Sprint 12 closing manifests        | re-pin patched `transition_shop_session` and close functions where pinned (verify pins first)                                                                                                                                                                                                                                                                                                                                               |
| New `assert_sprint13_2b_capabilities`     | tables, forced RLS, ACLs, every unique/partial index and FK in §8, legal-edge CHECK, role CHECKs (`owner`/`worker` for start and report; `owner` for authorisation), token scopes, guard fingerprints, registry coverage; every §8.15 guard (including the extended 13.0B amendment, 13.2A reduction, cash and inventory guards) calls `refund_phase_open` or the plan-phase predicate, proven by fingerprint and by the IMM mutation tests |

## 21. Test and mutation matrix

**Rules.** Concurrency uses the existing gate pattern (`scripts/credit-reduction-concurrency.test.mjs`): a gate
connection holds the serialization lock; each contender is proven blocked by
`pg_stat_activity.wait_event_type='Lock' AND <gate or winner pid> = ANY(pg_blocking_pids(pid))` before the next step;
condition polling only, never a sleep as proof. If the expected wait chain is not observed, the test fails as
"barrier precondition not met". Each test builds its own shop, session, customer, sale and products with run-unique
UUIDs and asserts only inside that shop; nothing relies on accumulated shared fixtures. External execution is simulated
in the Node harness: a "terminal" and a "till" ledger record physical acts only after an accepted start, and are
compared with RCSS facts. **For every rejected or losing operation** the test compares before/after counts of:
authorisations, credit bindings, legs, lines, transitions, attempts, reports, completions, amendments, amendment lines,
amendment tenders, payouts, reimbursements, reductions, repayments, allocations, cash movements, inventory movements,
overlap claims, decision lines. These tests are specified, not executed.

### 21.1 Lifecycle cases (A–T, revised)

| #   | Positive fixture                                 | Negative fixture                                                          | Expected                                                                         | Mutation rejected                       |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------- |
| A   | Card executed → report → finalise                | Terminal executes, client drops; same-ID start replay; different-ID start | 1 external refund; 1 UNRESOLVED attempt; `refund_attempt_active`; later 1 payout | partial unique index removed            |
| B   | Cash handed → report → finalise                  | Handover then drop; same-ID, different-ID, begin-closing                  | 1 handover, 1 payout, 1 `cash_refund`; closing `refund_cash_payout_unresolved`   | close blocker removed / acknowledgeable |
| C   | —                                                | Same-ID start replay while UNRESOLVED                                     | same attempt ID; counts unchanged                                                | replay re-executes                      |
| D   | —                                                | Different-ID authorisation on same sale                                   | `refund_authorization_open`                                                      | exclusivity index dropped               |
| E   | —                                                | Same ID, changed amount                                                   | conflict; no lifecycle row                                                       | hash excludes payload                   |
| F   | Cancel while AUTHORIZED                          | —                                                                         | CANCELLED; repayment now allocates                                               | reservation not released                |
| G   | —                                                | Cancel after start or execution                                           | `refund_execution_in_progress`                                                   | cancel ignores attempts                 |
| H   | Card pending across close; completed in B        | Cash pending at close                                                     | amendment in B; close blocked                                                    | event session from authorisation        |
| I   | Starter revoked; another Owner or Worker reports | Revoked starter reports                                                   | report accepted from active operator; revoked rejected                           | membership check skipped                |
| J   | Repayment within unreserved older debt           | Repayment reaching reserved debt                                          | `credit_refund_pending`; identity holds                                          | reservation ignored                     |
| K   | Approved count absorbs returned goods            | Pending decision (OVL)                                                    | claim / `deferred_to_count`                                                      | overlap skipped                         |
| L   | —                                                | Shop B operator reports shop A attempt                                    | `refund_attempt_not_found`                                                       | lookup without `shop_id`                |
| M   | —                                                | Second `executed` report, new ID                                          | `refund_attempt_already_resolved`; 1 report                                      | resolved attempt reopened               |
| N   | Card executed, cash pending                      | Early finalise                                                            | `refund_execution_incomplete`                                                    | finalise checks one leg                 |
| O   | —                                                | Invalid ledger at completion                                              | rollback; attempts EXECUTED                                                      | `ledger_valid` ignored                  |
| P   | 15,000 / 10,000 full refund                      | —                                                                         | X 5,000, P 10,000, U 0, E 0                                                      | superseded identity                     |
| Q   | —                                                | Worker authorise                                                          | `not_authorized`                                                                 | authorize role check removed            |
| R   | Owner starts and reports (see AUTH-B)            | —                                                                         | accepted; role `owner` stored                                                    | start/report role narrowed to `worker`  |
| S   | Card reimbursement ≤ card allocations            | Funded by another obligation's card repayment                             | `card_reimbursement_exceeds_provenance`                                          | customer-wide cap                       |
| T   | Cash payout = movement                           | Payout without movement / two movements                                   | deferred check fails; partial unique                                             | count check removed                     |

### 21.2 Authority tests (H1)

| #      | Fixture                                                                                                                                              | Expected persisted state                                                                                                 | Mutation rejected                                                    |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| AUTH-A | Owner authorises; **Worker** starts card leg, executes, reports `executed`; Worker finalises                                                         | attempt `started_role=worker`; report `reporter_role=worker`; 1 completion, 1 payout                                     | role allowlist excludes worker                                       |
| AUTH-B | Owner O1 authorises; **Owner O2** starts, reports, finalises                                                                                         | `started_role=owner`; `reporter_role=owner`; completion actor O2; `authorized_by` O1                                     | role allowlist excludes owner; role CHECK `='worker'`                |
| AUTH-C | **O1** authorises, then O1 separately starts and reports                                                                                             | 3 distinct operation IDs and types; `report.operation_id ≠ authorization.operation_id`; transitions attribute each to O1 | authorize payload accepting an outcome; report op-type check removed |
| AUTH-D | Authorise with a card leg, then immediately finalise (no attempt)                                                                                    | `refund_execution_incomplete`; 0 amendments, 0 payouts; state AUTHORIZED                                                 | completion allowed from AUTHORIZED; authorize completes with legs    |
| AUTH-E | Worker submits authorize; Worker cancel; Worker start with `expectedAmountCents` ≠ leg; Worker start with extra keys (`amountCents`, `obligationId`) | `not_authorized`; `not_authorized`; `refund_leg_mismatch`; `invalid_payload`; all counts unchanged                       | attempt amount taken from payload; extra keys ignored                |
| AUTH-F | Revoked Owner and revoked Worker each submit start and report                                                                                        | `not_authorized` at `begin_operation`; no lifecycle rows                                                                 | membership predicate `revoked_at is null` removed                    |

### 21.3 Revocation recovery tests (H3)

| #                                | Fixture                                                                                                                                              | Expected                                                                                                                                                                                                                            | Mutation rejected                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| REV-1                            | Authoriser revoked before any attempt; Worker starts                                                                                                 | `refund_authority_revoked`; state AUTHORIZED; any active Owner cancels → CANCELLED, reservation released                                                                                                                            | currency rule removed (money moves on revoked authority)                     |
| REV-2                            | Card attempt UNRESOLVED; authoriser revoked; Worker reports `executed`                                                                               | report accepted; state EXECUTING → (cash pending)                                                                                                                                                                                   | report requires authoriser active                                            |
| **REV-3 (mixed-leg regression)** | Refund (b): card leg EXECUTED; authoriser O1 revoked; **O2 or a Worker** starts cash leg (`expectedAmountCents=500`), hands over, reports, finalises | 1 completion; card payout 2,000 ×1; cash payout 500 ×1; 1 `cash_refund` of 500; no new card attempt; X 3,500, P 0; authorisation amounts byte-identical before/after; `authority_basis='execution_in_progress'`; `authorized_by`=O1 | guard "authoriser must be active" left on start; card leg allowed to restart |
| REV-4                            | All legs EXECUTED; authoriser revoked; Worker finalises                                                                                              | COMPLETED once                                                                                                                                                                                                                      | finalise requires authoriser active                                          |
| REV-5                            | Same as REV-3, but every Owner and Worker of the shop revoked                                                                                        | every start/report/finalise `not_authorized`; state EXECUTING unchanged; no report, payout, movement; cash session close refused; no row appears after any wait                                                                     | automatic resolution or fabricated report                                    |
| REV-6                            | Untouched authorisation after revocation passes `expires_at`                                                                                         | next sale-subject operation materialises CANCELLED; repayment treats it as unreserved                                                                                                                                               | expiry ignores revocation / attempts                                         |

### 21.4 Stock-overlap regression (H2) — command level

Fixture: physical product P; sale of 1 in S1 (watermark-sequenced); S1 closes with a canonical count whose P line has
`difference = +1` (unit physically present); the decision is **left pending**; S2 active.

| #     | Sequence                                                                                | Expected                                                                                                         | Mutation rejected                                                                                                                                             |
| ----- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OVL-1 | Worker `correct_sale` reversing 1 unit of P                                             | `reconciliation_overlap_unknown`; no amendment, movement or claim                                                | branch reverted to `decision.id is null → not_absorbed`                                                                                                       |
| OVL-2 | Owner correction with `defer_to_count`, then Owner approves the count line              | correction `deferred_to_count`, 0 restore; approval +1 `count_adjustment`; Σ P movements after S1 watermark = +1 | same                                                                                                                                                          |
| OVL-3 | Owner approves first, then Worker corrects                                              | correction `absorbed` with claim 1; 0 restore; Σ = +1                                                            | claim capacity ignored (`available` without `-claimed`)                                                                                                       |
| OVL-4 | Owner rejects first, then Worker corrects                                               | `not_absorbed`; restore +1; Σ = +1                                                                               | `rejected` classified `unknown` (over-deferral) — asserts exact value                                                                                         |
| OVL-5 | Line superseded by a later valid count (S2 closed, S3 active), undecided; correct in S3 | old line `not_absorbed`; result determined by the newer count                                                    | superseded treated as pending; decision-state predicate diverging from `stock_reconciliation_decide` (parity test against `list_stock_reconciliation` states) |
| OVL-6 | Refund with sellable line, card leg, pending decision; complete; then approve           | completion `deferred_to_count`; approval +1; Σ = +1                                                              | refund path using a private overlap copy                                                                                                                      |
| OVL-7 | Existing 420/421/422 suites                                                             | all pre-existing assertions pass; only the two fingerprint literals changed                                      | any weakened assertion                                                                                                                                        |

### 21.5 Schema and provenance negatives (M1)

Each is attempted as `authenticated` and, where noted, as a definer-context fault script with direct DML under
`session_replication_role=origin`; each expects the named error and unchanged counts.

| #      | Attempt                                                                             | Expected                            |
| ------ | ----------------------------------------------------------------------------------- | ----------------------------------- |
| SCH-1  | Direct INSERT/UPDATE/DELETE/TRUNCATE on each §8 table as `authenticated`            | permission denied (no grants)       |
| SCH-2  | Same as table owner without token                                                   | guard `42501`                       |
| SCH-3  | Forged token string (other operation / sale / xid)                                  | guard `42501`                       |
| SCH-4  | Correct token, `creation_xid` of an earlier transaction                             | guard / FK violation                |
| SCH-5  | Payout with another shop's attempt, completion or leg                               | FK violation                        |
| SCH-6  | Payout for sale S2 referencing sale S1's authorisation                              | FK violation                        |
| SCH-7  | Reimbursement child naming another obligation (same customer)                       | FK to 8.2 violation                 |
| SCH-8  | Payout naming another authorisation's attempt                                       | FK violation                        |
| SCH-9  | Payout amount ≠ attempt/leg amount; split ≠ leg                                     | FK / CHECK violation                |
| SCH-10 | Payout for an UNRESOLVED or NOT_EXECUTED attempt                                    | FK (outcome column) violation       |
| SCH-11 | Attempt, report, transition, leg or payout inserted after COMPLETED or CANCELLED    | guard / `creation_xid` FK violation |
| SCH-12 | Credit binding with `credit_reversal_cents=0`, or parent credit > 0 without binding | FK / deferred violation             |
| SCH-13 | Line with both or neither discriminator; amendment source not `replacement`         | CHECK / guard violation             |
| SCH-14 | Illegal transition edge (e.g. cancelled→authorized)                                 | CHECK violation                     |
| SCH-15 | `cash_refund` movement for a card payout; second movement for one payout            | CHECK / unique violation            |
| SCH-16 | UPDATE of an immutable column (amounts, obligation, `authorized_by`)                | guard violation                     |

### 21.6 Barrier-controlled races (M2)

Shared prefix for every RPC: membership `FOR SHARE` → operation lock. "Session" = the shop's active session row.

| Race | Tx A                                              | Tx B                                            | Lock order (after prefix)                                                                      | Gate / barrier                                                                                  | Observed wait                               | Winner / loser                                                                                                                               | Persisted state                                            | No-side-effect checks                                  | Mutation rejected                                                |
| ---- | ------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------- |
| 1    | authorize sale X                                  | authorize sale X (other op)                     | shop SHARE → session UPDATE → subject                                                          | gate holds session `FOR UPDATE`; start A, then B                                                | A then B blocked by gate                    | A AUTHORIZED; B `refund_authorization_open`                                                                                                  | 1 authorisation                                            | B: no lines/legs/credit/transition                     | open check + partial index removed                               |
| 2    | attempt_start card leg                            | attempt_start same leg (other device, other op) | session → subject → authorisation                                                              | gate holds session                                                                              | A, B blocked by gate                        | A UNRESOLVED; B `refund_attempt_active`                                                                                                      | 1 attempt; external ledger 1 sanctioned act                | B: no attempt, no transition                           | partial unique index + state check removed                       |
| 3    | authorize with debt                               | `record_credit_repayment` same customer         | both: shop SHARE → session UPDATE; then customer lock                                          | gate holds session; order A,B then B,A                                                          | both blocked by gate                        | A first: repayment allocates only unreserved FIFO debt or `credit_refund_pending`; B first: `D_plan = min(C, U after repayment)`             | identity at both commits                                   | rejected repayment: no allocation, no cash movement    | authorize reading U before locks; repayment ignoring reservation |
| 4    | finalize                                          | `record_credit_repayment`                       | session → (A: subject → auth → customer; B: membership → customer)                             | gate holds session; both orders                                                                 | blocked by gate                             | A first: reduction = `D_plan`, reservation released, repayment then FIFO; B first: B respects reservation; A completes with `D_fin = D_plan` | `O−E=X+P`, U ≥ 0                                           | loser-side counts                                      | reservation ignored (fixture O 15,000 / R 10,000 / 1,000)        |
| 5    | authorize                                         | `correct_sale` same sale                        | A: shop SHARE → session UPDATE → subject; B: session SHARE/UPDATE → subject                    | gate holds session `FOR UPDATE`; both orders                                                    | blocked by gate                             | A first: B `sale_refund_pending`; B first: A `revision_stale`                                                                                | 1 authorisation or 1 correction, not both                  | loser: no amendment / no authorisation                 | pending check + header backstop removed                          |
| 6    | cash attempt_start                                | begin closing (`transition_shop_session`)       | A: shop SHARE → session UPDATE; B: shop NO KEY UPDATE → session UPDATE                         | gate holds session; order A,B: B blocks on A's shop SHARE; order B,A: A blocks on B's shop lock | `pg_blocking_pids` shows gate then A (or B) | A first: attempt UNRESOLVED, closing `refund_cash_payout_unresolved`; B first: session `closing`, start `session_not_active`                 | session state; attempt count                               | no closing history row (A first); no attempt (B first) | close blocker removed                                            |
| 7    | —                                                 | —                                               | —                                                                                              | replaced by two deterministic scenarios, §21.6.1                                                | —                                           | —                                                                                                                                            | —                                                          | —                                                      | —                                                                |
| 8    | finalize (op 1)                                   | finalize (op 2)                                 | session → subject → auth `FOR UPDATE`                                                          | gate holds session                                                                              | A, B blocked                                | A COMPLETED; B `refund_already_completed` (rejected)                                                                                         | 1 completion, 1 amendment, payouts = legs, 1 `cash_refund` | B: no second anything                                  | state check and completion PK removed (expect duplicate payouts) |
| 9    | `stock_reconciliation_decide` approve line P (+1) | `correct_sale` reversing P (or refund finalize) | A: shop SHARE → count session UPDATE → products; B: session → subject → products → count lines | gate holds product P `FOR UPDATE`; both orders                                                  | blocked by gate                             | A first: B `absorbed` (claim); B first: B `unknown` → rejected or `deferred_to_count`; A then +1                                             | Σ P movements after watermark = +1                         | no restore movement in either order                    | old pending→`not_absorbed` branch (Σ = +2)                       |

#### 21.6.1 RACE 7 — deterministic membership revocation versus attempt start (M4)

Neither case depends on PostgreSQL granting queued row-lock waiters in any order: each case has exactly **one**
waiter, and the barrier is a transaction the harness holds open. Fixture per run: shop, authorising Owner O1,
Worker W (the target), second active operator X (Owner O2 or Worker W2), an AUTHORIZED refund with a card leg and a
cash leg. Revocation is the existing mechanism, a direct `UPDATE public.shop_memberships SET revoked_at` (no RPC
exists), executed by the harness's privileged connection. [EXISTING] `begin_operation` reads the actor's membership
with `revoked_at is null FOR SHARE` before any other lock; for an online-only type a missing row takes the revoked
path, which raises `not_authorized` (42501) and leaves no operation row.

**CASE A — revocation wins.**

| Step | Connection                | Action                                                                                                                                             | Proof                                   |
| ---- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| A1   | T_rev (privileged)        | `BEGIN`; `SELECT … FROM shop_memberships WHERE id = W FOR UPDATE`; `UPDATE … SET revoked_at = clock_timestamp() WHERE id = W`; keep open (barrier) | row lock held by T_rev                  |
| A2   | T_op (authenticated as W) | `BEGIN`; `SELECT public.sale_refund_attempt_start(env)`                                                                                            | —                                       |
| A3   | harness                   | poll until `pg_stat_activity` shows T_op with `wait_event_type = 'Lock'` and `T_rev.pid = ANY(pg_blocking_pids(T_op.pid))`                         | single wait chain T_op → T_rev observed |
| A4   | T_rev                     | `COMMIT`                                                                                                                                           | —                                       |
| A5   | T_op                      | re-evaluates the locked row; predicate `revoked_at is null` fails → `not_authorized` (42501); `ROLLBACK`                                           | error code asserted                     |

Expected persisted state: W revoked; 0 operations with T_op's id; 0 attempts, transitions, reports, phases, payouts,
cash and inventory movements for the refund (before/after counts); authorisation still AUTHORIZED. External ledger: no
sanctioned act. Mutation rejected: the membership read taken without `FOR SHARE`, or without the `revoked_at` predicate
re-checked under the lock (T_op would not wait, or would accept).

**CASE B — operation wins.**

| Step | Connection                | Action                                                                                                                                                                                               | Proof                                          |
| ---- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| B1   | T_op (authenticated as W) | `BEGIN`; `SELECT public.sale_refund_attempt_start(env)` → returns accepted; **keep open** (barrier before commit). `begin_operation` holds W's membership `FOR SHARE` in the normal production order | result `accepted`, attempt visible inside T_op |
| B2   | T_rev (privileged)        | `BEGIN`; `UPDATE shop_memberships SET revoked_at = … WHERE id = W`                                                                                                                                   | —                                              |
| B3   | harness                   | poll until T_rev shows `wait_event_type = 'Lock'` and `T_op.pid = ANY(pg_blocking_pids(T_rev.pid))`                                                                                                  | single wait chain T_rev → T_op observed        |
| B4   | T_op                      | `COMMIT`                                                                                                                                                                                             | attempt durable                                |
| B5   | T_rev                     | UPDATE completes; `COMMIT`                                                                                                                                                                           | W revoked                                      |
| B6   | harness                   | external simulator records the card refund sanctioned by the committed attempt                                                                                                                       | 1 external act                                 |
| B7   | W (revoked)               | new `attempt_start` and `attempt_report`                                                                                                                                                             | each `not_authorized` (42501), no rows         |
| B8   | X (active)                | reports `executed` for W's attempt; starts and reports the cash leg; finalises                                                                                                                       | accepted; recovery possible                    |

Expected persisted state: exactly 1 card attempt (`started_by` W, EXECUTED), 1 cash attempt (`started_by` X),
1 completion, 1 card payout, 1 cash payout, 1 `cash_refund`; authorisation amounts unchanged; no operation by W after B5.
Mutation rejected: attempt rows deleted or invalidated on revocation (durability), or recovery restricted to the
starter or the authoriser (B8 fails), or revoked-user checks skipped (B7 accepted).

Both cases fail with "barrier precondition not met" if the single wait chain is not observed. No sleep is used as
proof; polling only waits for the observable condition.

### 21.7 Security and negative tests

| #      | Test                                                                                                              | Expected (and before/after counts unchanged unless stated)                              |
| ------ | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| SEC-1  | Cross-shop: shop B member authorises, starts, reports or finalises shop A objects                                 | `refund_*_not_found` / `not_authorized`                                                 |
| SEC-2  | Cross-sale: report attempt of sale S1 under an authorisation of S2; finalise S2 naming S1's attempt               | not found / FK violation                                                                |
| SEC-3  | Direct call of `private.sale_refund_complete`, `sale_refund_transition`, decision-state helper as `authenticated` | permission denied                                                                       |
| SEC-4  | Definer helper invoked with no claimed operation                                                                  | `42501`                                                                                 |
| SEC-5  | Forged transaction-local token (SCH-3)                                                                            | `42501`                                                                                 |
| SEC-6  | Revoked membership (AUTH-F, REV-5)                                                                                | `not_authorized`                                                                        |
| SEC-7  | Owner vs Worker authority (AUTH-A..E, Q)                                                                          | as specified                                                                            |
| SEC-8  | Immutable child insert after closure (SCH-11)                                                                     | violation                                                                               |
| SEC-9  | Mismatched payout provenance (SCH-5..10)                                                                          | violation                                                                               |
| SEC-10 | Duplicate payout per attempt or leg                                                                               | unique violation                                                                        |
| SEC-11 | Duplicate cash movement (SCH-15)                                                                                  | unique violation                                                                        |
| SEC-12 | Late report: attempt already EXECUTED / NOT_EXECUTED; cash report from another session                            | `refund_attempt_already_resolved` / `refund_report_session_mismatch`                    |
| SEC-13 | Invalid state transition via RPC (start on CANCELLED, finalize on AUTHORIZED, cancel on EXECUTED)                 | `refund_state_invalid` / `refund_execution_incomplete` / `refund_execution_in_progress` |
| SEC-14 | Repeated terminal operation: same-ID replay of finalize and report                                                | stored result; counts unchanged                                                         |
| SEC-15 | Conflicting payload under the same operation ID for each of the five types                                        | conflict row; no lifecycle effect                                                       |
| SEC-16 | Readers: Worker of shop B reads shop A tasks; anon reads anything                                                 | empty / denied                                                                          |

### 21.8 Same-transaction immutability tests (M3)

**Trusted-writer context.** Each test runs inside one explicit transaction that first calls the real RPC, so every
transaction-local token the RPC set is still present. A test-only `SECURITY DEFINER` function, created inside the test
transaction with the same owner as the production writers (the 420/422 in-transaction mutation pattern) and therefore
removed by the test's final rollback, re-sets every token for the target identity and performs the forbidden insert.
This models a buggy or compromised trusted writer, not a client.

**Rollback semantics.** Variant **S** wraps the forbidden statement in a savepoint (pgTAP `throws_ok`, or
`SAVEPOINT` / `ROLLBACK TO` in the Node harness): only that statement's effects are undone, the transaction continues,
and the test asserts the legitimate refund facts are still intact and then `COMMIT`s them. Variant **T** has no
savepoint: the error aborts the transaction, the harness issues `ROLLBACK`, and a fresh transaction asserts that
**nothing** from the transaction (legitimate refund included) was committed. No test assumes a failed statement rolls
back the whole transaction when a savepoint or handler caught it.

| #                         | Setup                                                               | Transaction boundary                                                                                                                                                                                                                                                                    | Expected guard                                                                                                                    | Expected failure                                                                          | Persisted no-side-effect assertions                                                                                                                                                                                                                                        | Mutation detected                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| IMM-1 (required negative) | Refund with card and cash legs, both EXECUTED                       | One transaction: `finalize` (→ COMPLETED, phase sealed); then the trusted-writer function inserts, one per sub-case: payout, reimbursement, reduction, `cash_refund`, `refund_restore`, overlap claim, amendment line, amendment tender, completion, phase, transition, attempt, report | open-phase guard (financial children); PK + phase guard (completion, phase); legal-edge CHECK (transition); attempt/report guards | `refund_phase_closed` / `refund_state_invalid` / unique / CHECK, each sub-case separately | S: after `COMMIT`, counts equal exactly one legitimate finalisation (1 completion, 2 payouts, 1 `cash_refund`, 1 reduction, planned restores), and 0 forbidden rows. T: after `ROLLBACK`, every count equals the pre-test snapshot and the authorisation is still EXECUTED | each guard's open-phase check removed (one mutant per table); seal step removed from the transition helper; phase reopen allowed                                                                                               |
| IMM-2                     | Same refund                                                         | One transaction: `finalize`; `COMMIT`                                                                                                                                                                                                                                                   | all guards pass in the §8.16 order                                                                                                | none                                                                                      | phase `sealed`; parent `completed`; transition seq +1; cardinalities per §8.15; `O − E = X + P`                                                                                                                                                                            | terminal transition moved before F4 (finalisation fails: proves the order is required); F5 explicit assertion removed with an injected cardinality bug (caught only at commit — asserts the commit-time trigger still rejects) |
| IMM-3                     | Completed refund (committed)                                        | New transaction: trusted-writer function sets tokens for the completed operation with the current xid and inserts a payout / `cash_refund` / reduction                                                                                                                                  | `creation_xid` FK (to the completion's transaction) and open-phase guard (no open phase in this transaction)                      | FK / `refund_phase_closed`                                                                | counts unchanged after `ROLLBACK`                                                                                                                                                                                                                                          | `creation_xid` removed from the FK and phase check removed (mutant must accept: proves the test discriminates)                                                                                                                 |
| IMM-4                     | AUTHORIZED refund                                                   | One transaction: `cancel` (→ CANCELLED); trusted-writer inserts line, leg, credit binding, attempt, phase, payout. Repeat in a later transaction                                                                                                                                        | plan-phase guard (`state_seq ≠ 0`), attempt guard (state), phase guard (parent not `executed`), open-phase guard                  | `refund_state_invalid` / `refund_phase_closed`                                            | S and T variants as IMM-1; parent stays CANCELLED; reservation released                                                                                                                                                                                                    | plan guard reduced to `creation_xid` only; attempt guard ignoring `cancelled`                                                                                                                                                  |
| IMM-5                     | EXECUTED refund                                                     | (a) one transaction: `finalize`, then a second completion insert; (b) two `finalize` operations (RACE 8); (c) same-ID replay                                                                                                                                                            | completion PK + phase guard; authorisation state check; replay path                                                               | unique / `refund_phase_closed`; `refund_already_completed`; stored result                 | 1 completion, 1 amendment, 1 phase, payouts = legs                                                                                                                                                                                                                         | completion PK dropped and state check removed (duplicate amendment detected)                                                                                                                                                   |
| IMM-6                     | EXECUTED refund                                                     | One transaction, during F4 (mutant writer issues the payout insert twice) and after F6                                                                                                                                                                                                  | `(shop_id,attempt_id)` and `(shop_id,authorization_id,method)` unique; open-phase guard                                           | unique / `refund_phase_closed`                                                            | T: nothing committed; S: one payout per leg                                                                                                                                                                                                                                | unique keys dropped (detected by the deferred cardinality check at commit)                                                                                                                                                     |
| IMM-7                     | EXECUTED refund with a cash leg                                     | One transaction: extra `cash_refund` for the same payout during F4 and after F6                                                                                                                                                                                                         | partial unique `(shop_id,sale_refund_payout_id)`; open-phase guard; deferred cash cardinality                                     | unique / `refund_phase_closed`                                                            | one `cash_refund`; cash basis changes by exactly the payout                                                                                                                                                                                                                | partial unique dropped (deferred check must still fail at commit)                                                                                                                                                              |
| IMM-8                     | EXECUTED refund                                                     | One transaction, mutant `sale_refund_complete` that (a) omits the cash payout, (b) skips the seal, (c) omits the reimbursement row; F5 removed in the mutant so only commit-time checks remain                                                                                          | deferred `assert_sale_refund_integrity('commit')` and refund conservation                                                         | commit fails (`23514`); the whole transaction rolls back                                  | fresh transaction: counts equal pre-test; authorisation EXECUTED; no phase row                                                                                                                                                                                             | deferred assertion body weakened to `pre_seal` checks only; conservation trigger dropped                                                                                                                                       |
| IMM-9                     | COMPLETED and CANCELLED refunds                                     | One transaction each: transition helper asked for `completed → executing`, `cancelled → authorized`, `executed → cancelled`; direct UPDATE of `current_state` with tokens set                                                                                                           | legal-edge CHECK; transition guard; parent UPDATE guard (requires matching transition row and sealed phase)                       | CHECK / guard violation                                                                   | state and `state_seq` unchanged; no transition row                                                                                                                                                                                                                         | edge list extended; UPDATE guard not requiring the transition row                                                                                                                                                              |
| IMM-10                    | Authorisation plan sealed (`state_seq = 1`) in the same transaction | Same transaction as `authorize`: trusted-writer inserts an extra line / leg / credit binding                                                                                                                                                                                            | plan-phase guard                                                                                                                  | `refund_plan_sealed`                                                                      | 0 extra plan rows; `assert_refund_plan` passes for the committed plan (S) or nothing committed (T)                                                                                                                                                                         | plan guard reduced to `creation_xid` only                                                                                                                                                                                      |
| IMM-11                    | EXECUTED refund                                                     | One transaction: after F3 (phase open), trusted-writer inserts an attempt or report                                                                                                                                                                                                     | attempt/report guards (phase row exists)                                                                                          | `refund_state_invalid`                                                                    | no attempt/report; S: finalisation then completes normally                                                                                                                                                                                                                 | attempt guard ignoring the phase row                                                                                                                                                                                           |

These tests are specified, not executed.

## 22. Finding closure matrices

Every finding is **corrected in design only**; none is closed until re-reviewed and its regression tests pass.

### 22.1 First review (F-1 to F-4)

| Finding                 | Root cause                                    | Correction                                                                                              | Sections             | Invariant                          | Regression tests                 | Residual risk                              |
| ----------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------- | ---------------------------------- | -------------------------------- | ------------------------------------------ |
| F-1 Card confirmation   | One-phase command cannot span terminal and DB | Authorise → attempt → attributable report (Owner or Worker) → finalise; unique live attempt; no timeout | §4–§6, §12           | D3; no duplicate sanctioned refund | A, C, D, M, N, AUTH-A..D, RACE 2 | Human repetition; unverifiable attestation |
| F-2 Cash custody        | No confirmation or recovery path              | Session-bound cash attempt; close blocked; payout ⇔ one movement; any active operator recovers          | §6, §11, §8.9, §8.11 | One movement per handover          | B, H, T, REV-3, RACE 6           | Attestation error bounded by leg amount    |
| F-3 Operation lifecycle | Terminal op states overloaded                 | Separate lifecycle tables; ordinary terminal ops                                                        | §16                  | Idempotency unchanged              | C, E, O, SEC-14, SEC-15          | Client marker protocol                     |
| F-4 Design evidence     | Design existed only as policy text            | This document in `docs/decisions/`                                                                      | All                  | All                                | Re-review                        | Requires senior assessment                 |

### 22.2 Second review (H1–H3, M1–M2)

| Finding | Original defect                                                                                               | Exact correction                                                                                                                                                                                                                       | Revised sections                                            | Regression tests       | Remaining limitation                                                                           |
| ------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------- |
| H1      | Additive Owner/Worker amendment contradicted Worker-only workflow, CHECKs, policies, recovery and tests       | Single authority model: authorize/cancel Owner; start/report Owner or Worker; finalise Owner or Worker; role CHECKs `IN ('owner','worker')`; policies and payloads per type; Worker-only text and Owner-only-shop limitation withdrawn | Header, §3, §4, §6, §8.6–§8.7, §11, §12, §16, §21, §22, §23 | AUTH-A..F, Q, R, SEC-7 | Presence unverifiable for either role                                                          |
| H2      | 13.0C overlap returns `not_absorbed` for a positive line with a pending decision; later approval double-posts | Shared decision-state helper; pending → `unknown`; all other branches unchanged; refunds use the same helper                                                                                                                           | §14                                                         | OVL-1..7, K, RACE 9    | Worker corrections of affected products wait for the Owner's decision or Owner acknowledgement |
| H3      | Start guard required the authorising Owner active, stranding mixed refunds                                    | Authority-currency rule: authoriser required only before any external effect; afterwards any active Owner/Worker continues with immutable plan                                                                                         | §5, §6, §10, §11, §17                                       | REV-1..6, RACE 7       | No active operator ⇒ refund (and cash session) waits for membership restoration                |
| M1      | Schema sketches omitted columns and used nullable-identity composite FKs                                      | Full per-table contract; credit and reimbursement bindings as all-NOT-NULL children; discriminator-only nullability; `creation_xid` same-transaction FKs; outcome-bound attempt FK                                                     | §8                                                          | SCH-1..16, SEC-8..11   | Converse existence relies on deferred checks                                                   |
| M2      | Concurrency/security plan not discriminating                                                                  | Nine gate-controlled races with lock order, wait proof, outcomes, residue checks, mutations; 16 security negatives                                                                                                                     | §17, §21.6, §21.7                                           | RACE 1–9, SEC-1..16    | RACE 7 superseded by the deterministic design in §22.3 (M4)                                    |

### 22.3 Focused review (M3–M4)

H1, H2 and H3 were closed by the focused independent review and are not reopened.

| Finding | Original defect                                                                                                                                                           | Exact correction                                                                                                                                                                                                                                                                                                              | Revised sections                                             | Regression tests      | Remaining limitation                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------- | -------------------------------------------------------------------------- |
| M3      | `creation_xid` blocked late children only in later transactions; a trusted writer holding the token could insert after the parent became terminal in the same transaction | Canonical, monotonic phase guards checked immediately by every child guard: plan phase (`state_seq = 0`), finalisation phase row (§8.14, one per authorisation, `open → sealed` only), terminal transition last (§8.16); tokens demoted to defence in depth; explicit pre-seal assertion plus commit-time deferred assertions | §5, §8 (intro, 8.1, 8.5, 8.8, 8.12–8.16), §17, §18, §19, §20 | IMM-1..11             | Database owner / superuser can disable triggers (outside the threat model) |
| M4      | RACE 7(ii) relied on PostgreSQL granting queued row-lock waiters in a particular order                                                                                    | Two scenarios, each with exactly one waiter and a harness-held open transaction as the barrier: revocation-wins and operation-wins, with recovery by another operator                                                                                                                                                         | §21.6, §21.6.1                                               | RACE 7 CASE A, CASE B | None beyond the existing gate-pattern dependency on `pg_blocking_pids`     |

## 23. Remaining limitations

1. **Attestation:** an Owner's or Worker's report cannot be cryptographically checked against the terminal or till.
2. **Repeated terminal action:** RCSS cannot stop a person pressing the terminal refund twice; mitigated by the client
   marker protocol and the shared task reader.
3. **Indefinite uncertainty:** an UNRESOLVED attempt holds the sale (no refunds, corrections, reserved repayments)
   without a time limit; a cash one also blocks session close.
4. **No active operator:** recovery waits for membership restoration outside RCSS refund RPCs; nothing is
   auto-resolved.
5. **Repayments during a refund:** a repayment that would reach reserved debt is rejected (spec §4.7 needs a note).
6. **Expiry period:** 24 h is an engineering parameter.
7. **Overlap correction scope:** while a positive count decision is pending, Worker corrections of that product's
   earlier sales are rejected; the Owner may decide the count or acknowledge deferral.
8. **Corrupt-evidence case retained:** an `approve` decision line whose operation is not accepted or whose movement is
   missing (reachable only by direct DML; asserted `not_absorbed` by 422:807) is unchanged; fail-closing it is a
   separate 13.0C decision for the senior engineer.
9. **Completion failure blocks close:** a cash-leg refund whose completion keeps failing (e.g. invalid ledger) blocks
   that session's close until an engineering fix; this protects the till basis.
10. **No correction after a refund:** 13.0C's total check blocks later corrections.
11. **Earlier documents not reconciled:** spec/architecture conflicts recorded in decisions §29.9 remain. The authority
    interpretation and the overlap correction are now recorded in decisions §30.
12. **Privileged bypass:** the database owner or a superuser can disable triggers; every Sprint 13 guard shares this
    boundary.
13. **Guard surface:** the M3 correction adds an open-phase check to inherited 13.0B, 13.2A, cash and inventory guards;
    each is a deliberate re-pin (§20) and must keep every inherited check unchanged.

## 24. Sprint 13.2A status and dependencies

Sprint 13.2A is **CLOSED, VERIFIED and UNCOMMITTED** (instruction of 2026-10-20). Its acceptance is not reopened here.
Its migration hash `6d0bc1b9…` is unchanged since this design's investigation, so the anchors used in §20
(:1235, :1298–1303, :1313, tests 442/444) are current. 13.2B must apply those patches in place in migration 90 and
cite 13.2A's closure, now recorded in the decisions record header and §28 status (2026-10-20).

## 25. Implementation sequence (not authorised)

1. Senior engineer assessment and independent re-review of this revision.
2. ~~Record the approved authority rule and the overlap correction in the decisions record~~ — done (§30, 2026-10-20).
3. Migration 90 part 1: shared stock-overlap correction + 13.0C re-pin; run 420/421/422 and OVL-1..7.
4. Schema and guards with no writer; SCH-1..16.
5. Authorise and cancel (including zero-leg completion); AUTH-D/E/F, REV-1, REV-6.
6. Attempt start and report; AUTH-A..C, REV-2..5.
7. Completion (credit and inventory); A–T.
8. Repayment reservation, correction block, close blockers; RACE 1–9 (RACE 7 CASE A and CASE B).
9. Consumers, registries, capabilities; SEC-1..16; IMM-1..11.
10. Client protocol (marker, shared task reader).
11. Final adversarial review.
