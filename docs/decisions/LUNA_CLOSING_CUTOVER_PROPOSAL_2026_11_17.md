# LUNA closing-regime cutover, begin-closing safeguard and deployment readiness — proposal

> **Update (17 Nov 2026, later):** D1, D2, D3, D6 (security review: v1 is granted to `authenticated` and a Worker can call it directly, so it is now guarded) and I7 were
> approved and implemented **only in the disposable database** as migrations `20261117120000` (cutover), `20261117130000` (v1 + v2 gate guard), `20261117140000`
> (deployment readiness) and `20261117150000` (refund-registry classification), with pgTAP suites 546 to 548. Nothing is applied to the CEO preview, hosted
> development or production, and nothing is committed. Where this proposal and those files differ (selector ordering, boundary and tie guards; `legacy_regime_1`
> label), the migrations are authoritative.

Status: **PROPOSAL for CEO and independent review. Nothing in this document is applied to the CEO preview, hosted development or
production, and nothing is committed.** Every SQL block below was executed only inside rolled-back transactions on the
onboarding disposable database (`luna-onboarding-disposable-20261112`, database `postgres`), which was restored to its prior
state afterwards.

Date: 17 November 2026. Branch `feature/luna-first-run-onboarding-worker-admin` at `a9f6eb3` (origin/main is `60286ba`).

## 0. Decisions needed before implementation

| #   | Decision                                                                                                                                                                                                                                                                                                                    | Recommendation                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | May a **legacy (`count_regime = 1`) verified count** anchor the opening cash basis of the new regime?                                                                                                                                                                                                                       | **Yes, with explicit provenance** (`evidence_class='legacy_regime_1'`), only at the cutover and only the single latest verified count. Section 2. |
| D2  | Authorise re-pinning two platform guards that hash `private.cash_session_basis`.                                                                                                                                                                                                                                            | Yes, in the same migration, with a pgTAP assertion that the pin equals the digest of the live function. Section 2.6.                              |
| D3  | Refuse `begin_shop_closing_v2` for an unactivated shop **only once the deployment gate is enabled** (gate-conditional).                                                                                                                                                                                                     | Yes. The unconditional version cannot be made compatible with six existing suites (section 3).                                                    |
| D4  | Expose a **deployment-readiness reader** and run it at installer approval. The gate itself stays recorded inside the first-shop creation transaction, after the Owner membership exists (`enabled_by` must be an existing Owner).                                                                                           | Yes. Section 4.                                                                                                                                   |
| D6  | The legacy RPC `begin_shop_closing` (v1) can still enter CLOSING in a gate-enabled, unactivated shop. It is unreachable from the shipped app (only v2 is used) but suite 280 deliberately builds a dormant-shop CLOSING with it. Guard v1 too and move that fixture before the gate, or accept it as a documented residual? | Guard v1 as a follow-up after review; it changes an existing suite scenario, so it needs your decision.                                           |
| D5  | Treat opening floats as **never fabricated**: shops without an authoritative basis keep an explicit unknown expected cash.                                                                                                                                                                                                  | Yes (already the contract).                                                                                                                       |

## 1. Source-grounded findings: how cash basis works today

- `private.cash_session_basis(shop, session)` (live definition, migration lineage `20261028036000` → `20261102030000`) first
  checks `closing_regime_activations`. Unactivated shops use `private.cash_session_basis_legacy`; activated shops use the regime rules.
- **Legacy rules** (`cash_session_basis_legacy`): the basis of a session is the opening float for the float session; otherwise the
  prior session's final-attempt, non-superseded count (`prior_count`), otherwise the latest earlier closed session's count plus
  the net of cash movements in sessions between them (`carried_uncounted`), otherwise float plus net movements.
- **Regime rules**: only a count with `count_regime = 2` **or** a count that is `attempt_regime_grandfathered` (the single closing
  attempt that was in progress when the shop was activated) may be an anchor. Earlier legacy (`count_regime = 1`) counts are
  **not eligible anchors**. With no eligible anchor the basis falls back to `opening float + all movements since the float`
  (`carried_uncounted`), or to `none` when session order is unknown.
- `private.cash_count` (regime path) stores `expected_cents = basis + movements in the session` and `variance = counted - expected`;
  when the basis is `none` it stores NULL expected and NULL variance and still records the count (this is the explicit unknown state).
- **Inference, not established by source:** the code excludes `count_regime = 1` counts as anchors but states no reason. What the source does show is that regime-2 counts carry blind-context evidence (`blind_context_id`, `visibility_generation`) while regime-1 counts do not. Whether the legacy Worker could see the expected amount before counting is **not proven** here, so the proposal uses the neutral evidence class `legacy_regime_1` and treats D1 as a financial-contract decision.

### 1.1 Measured effect of activating a legacy shop today (disposable database, rolled back)

History built through the real RPCs: session 1 opening float R100.00, legacy count R90.00, closed; session 2 legacy count R95.00,
closed; session 3 open.

| Moment                            | Basis for session 3 | Source                                                       |
| --------------------------------- | ------------------- | ------------------------------------------------------------ |
| Before activation (legacy engine) | **R95.00**          | `prior_count`                                                |
| After operator activation, today  | **R100.00**         | `carried_uncounted` (float only; both legacy counts ignored) |
| Eligible regime anchors           | 0                   |                                                              |

So activation silently moves the carried-forward cash by the sum of historical variances (R5.00 here). The first regime-2 count
would then show a **spurious variance of the same size**. This corrects my earlier statement that the basis could simply become
unknown: for shops with an opening float it becomes a _different number_, which is worse because nothing flags it.

## 2. Proposed cutover: record a pointer to existing evidence, never a computed balance

### 2.1 Design

1. At activation, select the one legacy count the **legacy engine itself would have used** as the next session's basis: the latest
   closed session's final-attempt, non-superseded `count_regime = 1` count. Refuse to choose (record nothing) if any closed
   session has unknown order.
2. Store an **immutable pointer** `(shop_id, anchor_count_id, anchor_session_id, anchor_counted_cents)` in a new table
   `public.cash_regime_cutover_anchors`. The amount is an audit copy verified against `cash_counts` by a trigger; no balance is stored.
3. Extend the anchor-eligibility predicate in `cash_session_basis` (two occurrences) with
   `or exists(select 1 from cash_regime_cutover_anchors z where z.anchor_count_id = c.id)`. All other logic (ordering by session
   ordinal, movements between anchor and session, superseding, range checks) is unchanged, so a later regime-2 count automatically wins.
4. Hook the recorder into `public.activate_stock_count_regime` (and therefore every activation path) in the same transaction.
5. Shops with **no** legacy count record nothing and keep today's behaviour (float chain, or `none`). No float is ever created.

### 2.2 Result measured with the prototype (same scenario, rolled back)

| Step                                                          | Result                                                                      |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Basis for session 3 after activation                          | **R95.00 `prior_count`** (identical to the legacy engine)                   |
| Worker closes session 3 under the regime (blind count R94.00) | expected R95.00, counted R94.00, variance −R1.00, normal close, Worker only |
| Basis for session 4                                           | R94.00 `prior_count` (regime-2 anchor now wins)                             |
| Legacy counts afterwards                                      | unchanged (R90.00, R95.00)                                                  |
| Anchor row                                                    | present, `evidence_class=legacy_regime_1`, update and delete refused        |

### 2.3 Financial invariants (to be asserted by tests)

- I1 Continuity: for the first post-activation session with no regime-2 anchor, `new basis == legacy basis` (value and source).
- I2 No history rewritten: `cash_counts`, `cash_movements`, `cash_opening_floats`, `shop_sessions` are byte-identical before and after activation.
- I3 No invention: the anchor row's amount equals the referenced count; no row exists unless a legacy count exists.
- I4 Immutability and single anchor per shop; activation replay writes nothing.
- I5 Regime precedence: once a regime-2 (or grandfathered) count exists in a later session, it is chosen over the cutover anchor.
- I6 Unknown stays unknown: unknown session order ⇒ no anchor ⇒ `none` ⇒ NULL expected/variance, closing still allowed.
- I7 Evidence class is always visible: Owner readers must label a basis that comes from the cutover anchor ("from the last pre-activation count").

### 2.4 Rollback limitations

Activation, the gate and the anchor are intentionally immutable. A _code_ rollback (restoring the previous `cash_session_basis`
and pins) leaves the anchor table and rows in place and unused; it does not restore the pre-cutover value because activation
itself already changed the rules. The data-level undo is a restore from the pre-activation backup, which loses every later
write. Therefore the cutover must be rehearsed on a restored copy of the target database and applied per shop.

### 2.5 Compatibility

- No existing function signature changes. `cash_session_basis` keeps its return shape.
- Legacy shops that are not activated are untouched; the legacy function and its pin are unchanged.
- Readers that label `basis_source` need one extra label for cutover-anchored bases (UI copy only).

### 2.6 Platform guards that must be re-pinned (found by experiment)

Rewriting `cash_session_basis` is refused by the capability checks until they are re-pinned:
`private.assert_closing_regime_capabilities_sprint13pre` (detail `cash_session_basis_semantics_invalid`) and
`private.assert_sprint13c_capabilities` (`CASH_SESSION_BASIS`), both of which pin a SHA-256 of the function. The migration reads
the **current** pin from the live guard, requires exactly one occurrence, and replaces it with the digest of the rewritten
function. A pgTAP test must assert `pin == digest(live function)` for both guards so a future edit cannot drift.

### 2.7 Exact SQL (prototype, executed in a rolled-back transaction)

```sql
-- PROPOSAL (not a migration, not applied anywhere except inside a rolled-back disposable transaction).
-- Legacy cash carry-forward at closing-regime cutover.

-- 1. Immutable record of WHICH existing verified count anchors the cutover. It stores a pointer and an audit
--    copy of the counted amount; it never stores a computed balance, so nothing can be invented.
create table public.cash_regime_cutover_anchors (
  shop_id uuid primary key references public.shops(id) on delete restrict,
  anchor_count_id uuid not null,
  anchor_session_id uuid not null,
  anchor_counted_cents bigint not null check (anchor_counted_cents >= 0),
  evidence_class text not null default 'legacy_regime_1' check (evidence_class = 'legacy_regime_1'),
  selected_by uuid not null references auth.users(id) on delete restrict,
  selected_at timestamptz not null default clock_timestamp(),
  foreign key (shop_id, anchor_count_id) references public.cash_counts(shop_id, id) on delete restrict,
  foreign key (anchor_session_id, shop_id) references public.shop_sessions(id, shop_id) on delete restrict
);
alter table public.cash_regime_cutover_anchors enable row level security;
alter table public.cash_regime_cutover_anchors force row level security;
revoke all on public.cash_regime_cutover_anchors from public, anon, authenticated, service_role;

create function private.guard_cash_cutover_anchor() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.cash_cutover_write', true) is distinct from 'trusted' then
    raise exception 'cash cutover anchors are immutable and written only at activation' using errcode = '42501';
  end if;
  if not exists(select 1 from public.cash_counts c where c.id = new.anchor_count_id and c.shop_id = new.shop_id
      and c.shop_session_id = new.anchor_session_id and c.count_regime = 1 and c.counted_cents = new.anchor_counted_cents) then
    raise exception 'cash cutover anchor must match an existing legacy count' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger cash_cutover_anchor_guard before insert or update or delete on public.cash_regime_cutover_anchors
  for each row execute function private.guard_cash_cutover_anchor();
create trigger cash_cutover_anchor_no_truncate before truncate on public.cash_regime_cutover_anchors
  for each statement execute function private.reject_closing_regime_mutation();

-- 2. Selector: exactly the count the LEGACY engine would use as the next session's basis (the latest closed session's
--    final-attempt, non-superseded count). Refuses to choose when any closed session has unknown order.
create function private.select_legacy_cash_anchor_v1(p_shop_id uuid)
returns table(anchor_count_id uuid, anchor_session_id uuid, counted_cents bigint)
language sql stable security definer set search_path = '' as $$
  select c.id, c.shop_session_id, c.counted_cents
  from public.cash_counts c
  join public.shop_sessions s on s.shop_id = c.shop_id and s.id = c.shop_session_id
  where c.shop_id = p_shop_id and c.count_regime = 1 and s.state = 'closed'
    and private.closing_attempt_status(c.shop_id, c.shop_session_id, c.closing_attempt_seq) = 'closed'
    and c.closing_attempt_seq = (select max(h.seq) from public.shop_session_state_history h
        where h.shop_id = c.shop_id and h.session_id = c.shop_session_id and h.to_state = 'closing')
    and not exists(select 1 from public.cash_counts n where n.shop_id = c.shop_id and n.supersedes_count_id = c.id)
    and not exists(select 1 from public.shop_sessions u where u.shop_id = p_shop_id and u.state = 'closed' and u.session_ordinal is null)
  order by s.session_ordinal desc, s.opened_at desc, s.id desc, c.recorded_at desc, c.id desc
  limit 1
$$;
revoke all on function private.select_legacy_cash_anchor_v1(uuid) from public, anon, authenticated, service_role;

-- 3. Recorder, called from the activation transaction. Idempotent; writes nothing when no legacy count exists.
create function private.record_cash_cutover_anchor_v1(p_shop_id uuid, p_activated_by uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  if exists(select 1 from public.cash_regime_cutover_anchors z where z.shop_id = p_shop_id) then
    return jsonb_build_object('anchored', true, 'replayed', true);
  end if;
  select * into a from private.select_legacy_cash_anchor_v1(p_shop_id);
  if not found then return jsonb_build_object('anchored', false, 'reason', 'no_legacy_count'); end if;
  perform set_config('avyl.cash_cutover_write', 'trusted', true);
  insert into public.cash_regime_cutover_anchors(shop_id, anchor_count_id, anchor_session_id, anchor_counted_cents, selected_by)
  values (p_shop_id, a.anchor_count_id, a.anchor_session_id, a.counted_cents, p_activated_by);
  perform set_config('avyl.cash_cutover_write', '', true);
  return jsonb_build_object('anchored', true, 'replayed', false, 'anchorCountId', a.anchor_count_id);
end $$;
revoke all on function private.record_cash_cutover_anchor_v1(uuid, uuid) from public, anon, authenticated, service_role;

-- 4. Anchored rewrites of the two existing functions (same technique as the shipped costing/closing migrations).
do $rewrite$
declare s text; r text; elig text; ext text; marker text; n integer;
begin
  s := pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure);
  elig := '(c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq))';
  ext  := '(c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq)'
       || ' or exists(select 1 from public.cash_regime_cutover_anchors z where z.shop_id=c.shop_id and z.anchor_count_id=c.id))';
  n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, elig, ''))) / pg_catalog.length(elig);
  if n <> 2 then raise exception 'cash_session_basis eligibility anchors: expected 2, found %', n using errcode = 'P0001'; end if;
  r := pg_catalog.replace(s, elig, ext);
  execute r;

  s := pg_catalog.pg_get_functiondef('public.activate_stock_count_regime(uuid,uuid)'::regprocedure);
  marker := E'  perform set_config(''avyl.closing_regime_activation'','''',true);\n';
  n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, marker, ''))) / pg_catalog.length(marker);
  if n <> 1 then raise exception 'activate_stock_count_regime anchor: expected 1, found %', n using errcode = 'P0001'; end if;
  r := pg_catalog.replace(s, marker, marker || E'  perform private.record_cash_cutover_anchor_v1(p_shop_id, p_activated_by);\n');
  execute r;
end $rewrite$;

-- 5. The platform capability guard pins a SHA-256 of private.cash_session_basis. A reviewed change to that financial
--    function must re-pin the guard in the same migration (this is how the guard is designed to work).
do $pin$
declare d text; src text; old_pin text;
begin
  d := encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure), 'sha256'), 'hex');
  src := pg_catalog.pg_get_functiondef('private.assert_closing_regime_capabilities_sprint13pre()'::regprocedure);
  -- Read the CURRENT pin from the live guard (a later migration re-pinned it), and require exactly one occurrence.
  old_pin := (regexp_match(src, '''([0-9a-f]{64})'' then raise exception ''closing_regime_capabilities_incomplete'' using errcode=''P0001'',detail=''cash_session_basis_semantics_invalid'''))[1];
  if old_pin is null or (pg_catalog.length(src) - pg_catalog.length(pg_catalog.replace(src, old_pin, ''))) <> 64 then
    raise exception 'cash_session_basis pin anchor missing or not unique' using errcode = 'P0001';
  end if;
  execute pg_catalog.replace(src, old_pin, d);
end $pin$;

-- 6. The sale-correction capability guard pins the same function under the label CASH_SESSION_BASIS.
do $pin13c$
declare d text; src text; old_pin text;
begin
  d := encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure), 'sha256'), 'hex');
  src := pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  old_pin := (regexp_match(src, '''CASH_SESSION_BASIS'',''([0-9a-f]{64})'''))[1];
  if old_pin is null or (pg_catalog.length(src) - pg_catalog.length(pg_catalog.replace(src, old_pin, ''))) <> 64 then
    raise exception 'CASH_SESSION_BASIS pin anchor missing or not unique' using errcode = 'P0001';
  end if;
  execute pg_catalog.replace(src, old_pin, d);
end $pin13c$;
```

### 2.8 Test matrix (new pgTAP suite, disposable database)

| Case                                                                                                                                                                                                                                                                                        | Expectation                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Legacy shop, two counts, activate while ACTIVE                                                                                                                                                                                                                                              | basis = last legacy count, `prior_count`; equals legacy basis (I1)                  |
| Same shop, first regime-2 close                                                                                                                                                                                                                                                             | expected = anchor; next session anchors on the regime-2 count (I5)                  |
| Legacy shop with float only (no counts)                                                                                                                                                                                                                                                     | no anchor row; basis unchanged from today (float chain)                             |
| Legacy shop, a later count supersedes an earlier one                                                                                                                                                                                                                                        | the non-superseded count is chosen                                                  |
| Closed session with unknown order                                                                                                                                                                                                                                                           | no anchor; basis `none`; count recorded with NULL expected/variance (I6)            |
| Activation replay                                                                                                                                                                                                                                                                           | no second anchor; zero writes (I4)                                                  |
| Update/delete/truncate anchor                                                                                                                                                                                                                                                               | refused; forged anchor (wrong amount/regime) refused (I3, I4)                       |
| Hash-pin assertions                                                                                                                                                                                                                                                                         | both pins equal the digest of the live `cash_session_basis`                         |
| Activated while CLOSING (grandfathered attempt)                                                                                                                                                                                                                                             | grandfathered count remains eligible; cutover anchor is the previous closed session |
| Pinned digests: suite **410** (two assertions: `cash_session_basis` and legacy) and suite **421** (`cash_session_basis` digest)                                                                                                                                                             | **must be updated** to the new digest and assert it equals the live function        |
| Manifests: suite **130** (SECURITY DEFINER signature manifest: add the new functions), suite **457** and its fixtures (`.json`, `.inc`) must classify `cash_regime_cutover_anchors` as an immutable private table; suites **300/310/320/340** must be checked for closing-table enumeration | **must be updated** and re-run                                                      |
| Existing suites 70, 260, 270, 280, 290, 420, 422, 472, 474, 476, 480, 492 and `scripts/cash-basis-migration-86.test.mjs`                                                                                                                                                                    | unchanged results (the API scripts need the disposable stack; run them in CI)       |

## 3. The begin-closing safeguard

### 3.1 Why the unconditional version failed (six suites, individually)

The preflight refused `begin_shop_closing_v2` for any shop without a `closing_regime_activations` row. These suites legitimately
enter CLOSING that way:

| Suite                            | What it tests                                         | Why it enters CLOSING unactivated                                                                                                                                                    |
| -------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 240 `stock_count_submit`         | Stock-count blind window and submission (Sprint 11.4) | Shops have neither regime; the blind window exists before any activation (the _dormant_ regime); then closes with the legacy `close_shop_session`.                                   |
| 250 `stock_reconciliation`       | Reconciliation after counts                           | Starts blind attempts in a dormant shop, and a fixture "enters CLOSING **before** regime activation" to prove the boundary attempt is grandfathered when activation happens later.   |
| 280 `close_exception_integrity`  | Normal and exception close evidence                   | Begins the closing attempt first, **then** runs `enable_closing_regime_activation` and `activate_stock_count_regime` to prove the active attempt becomes the grandfathered boundary. |
| 472 `transactional_cost_capture` | Cost capture and costing activation                   | Needs a closed session before costing activation; uses v2 for the blind count and the legacy close in a dormant shop.                                                                |
| 474 `owner_costing`              | Owner costing activation checkpoint                   | Same pattern: v2 blind count, legacy close, in a dormant shop.                                                                                                                       |
| 476 `profitability`              | Profit readers after activation                       | Same fixture as 472.                                                                                                                                                                 |

Two **valid** scenarios therefore exist and must keep working: (a) a dormant deployment where neither regime was ever enabled,
and (b) a closing attempt that began before activation and is grandfathered by a later activation (recovery/boundary).

### 3.2 Proposed version: gate-conditional

Refuse only when **the deployment gate is enabled and the shop is not activated** (the state the rollout view already calls
`activate_shop`). The gate is what says "this deployment runs the closing regime"; before it, the dormant behaviours remain.
Authorization is checked first, so a stranger learns nothing. Resume (`resume_shop_trading`), exception close, and the legacy
`begin_shop_closing` are untouched.

```sql
-- PROPOSAL: refuse to enter CLOSING only when the deployment gate is enabled AND the shop is not activated.
do $guard$
declare s text; r text; marker text; added text; n integer;
begin
  s := pg_catalog.pg_get_functiondef('public.begin_shop_closing_v2(uuid,integer)'::regprocedure);
  marker := E'  perform set_config(''avyl.blind_contract'',''3'',true);\n';
  added  := E'  if exists(select 1 from public.closing_regime_activation_gate g where g.id)\n'
         || E'     and not exists(select 1 from public.closing_regime_activations a where a.shop_id=shop_key) then\n'
         || E'    raise exception ''closing_not_activated'' using errcode=''P0001'';\n  end if;\n';
  if pg_catalog.strpos(s, 'closing_not_activated') > 0 then return; end if;
  n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, marker, ''))) / pg_catalog.length(marker);
  if n <> 1 then raise exception 'begin_shop_closing_v2 anchor: expected 1, found %', n using errcode = 'P0001'; end if;
  execute pg_catalog.replace(s, marker, added || marker);
end $guard$;
```

Measured on the disposable database with this guard applied: suites 240, 250, 280, 472, 474, 476, 130 and 544 pass unchanged;
a draft guard test (below) passes 18/18; suite 545 changes in exactly four places that encode the old dead end (the legacy shop
can no longer enter CLOSING once the gate is on, so the "activated mid-CLOSING" control must be built through the legacy
`begin_shop_closing` instead).

Draft test (not in the repository):

```sql
begin;
select no_plan();
-- PROPOSED test for the gate-conditional begin_shop_closing_v2 guard (disposable database only).
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54700000-0000-4000-8000-000000000001','authenticated','authenticated','g-owner@example.test','',now(),'{}','{}'),
 ('54700000-0000-4000-8000-000000000002','authenticated','authenticated','g-worker@example.test','',now(),'{}','{}'),
 ('54700000-0000-4000-8000-000000000003','authenticated','authenticated','g-other@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54700000-0000-4000-8000-0000000000a1','Guard shop A'),('54700000-0000-4000-8000-0000000000a2','Guard shop B');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54700000-0000-4000-8000-0000000000a1','54700000-0000-4000-8000-000000000001','owner'),
 ('54700000-0000-4000-8000-0000000000a1','54700000-0000-4000-8000-000000000002','worker'),
 ('54700000-0000-4000-8000-0000000000a2','54700000-0000-4000-8000-000000000003','owner');
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
revoke all on function pg_temp.act(uuid) from public; grant execute on function pg_temp.act(uuid) to authenticated;
select ok(not exists(select 1 from public.closing_regime_activation_gate),'precondition: the deployment gate is not enabled');
set local role authenticated;
select pg_temp.act('54700000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('54720000-0000-4000-8000-0000000000a1','54700000-0000-4000-8000-0000000000a1')$$,'A opens a session');
select lives_ok($$select public.activate_shop_session('54720000-0000-4000-8000-0000000000a1')$$,'A activates it');
select pg_temp.act('54700000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('54720000-0000-4000-8000-0000000000a2','54700000-0000-4000-8000-0000000000a2')$$,'B opens a session');
select lives_ok($$select public.activate_shop_session('54720000-0000-4000-8000-0000000000a2')$$,'B activates it');
-- 1. gate absent: legacy and dormant-regime flows are unchanged
select pg_temp.act('54700000-0000-4000-8000-000000000002');
select lives_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'GATE ABSENT: an unactivated shop can still enter CLOSING (dormant-regime and legacy fixtures)');
reset role;
select set_config('g.attempt',(select max(h.seq)::text from public.shop_session_state_history h where h.session_id='54720000-0000-4000-8000-0000000000a1' and h.to_state='closing'),true);
set local role authenticated;
select pg_temp.act('54700000-0000-4000-8000-000000000001');
select lives_ok($$select public.resume_shop_trading('54720000-0000-4000-8000-0000000000a1',current_setting('g.attempt')::integer)$$,'RECOVERY resume_shop_trading is unaffected');
reset role;
-- 2. gate enabled, shop A not activated: refused before any change
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select lives_ok($$select public.enable_closing_regime_activation('guard-test-v1','54700000-0000-4000-8000-000000000001')$$,'the operator enables the gate');
reset role;
select set_config('g.hist',(select count(*)::text from public.shop_session_state_history where shop_id='54700000-0000-4000-8000-0000000000a1'),true);
select set_config('g.ctx',(select count(*)::text from public.closing_attempt_contexts where shop_id='54700000-0000-4000-8000-0000000000a1'),true);
set local role authenticated;
select pg_temp.act('54700000-0000-4000-8000-000000000002');
select throws_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'P0001','closing_not_activated','GATE ENABLED: an unactivated shop cannot enter CLOSING (stable code closing_not_activated)');
select pg_temp.act('54700000-0000-4000-8000-000000000001');
select throws_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'P0001','closing_not_activated','and neither can its Owner');
reset role;
select is((select state::text from public.shop_sessions where id='54720000-0000-4000-8000-0000000000a1'),'active','NO PARTIAL TRANSITION: the session is still ACTIVE');
select is((select count(*)::text from public.shop_session_state_history where shop_id='54700000-0000-4000-8000-0000000000a1'),current_setting('g.hist'),'NO PARTIAL TRANSITION: no state-history row');
select is((select count(*)::text from public.closing_attempt_contexts where shop_id='54700000-0000-4000-8000-0000000000a1'),current_setting('g.ctx'),'NO PARTIAL TRANSITION: no closing-attempt context');
-- 3. authorization first: a stranger learns nothing about activation
set local role authenticated;
select pg_temp.act('54700000-0000-4000-8000-000000000003');
select throws_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'42501','not_authorized','AUTHORIZATION FIRST: a member of another shop gets not_authorized, not closing_not_activated');
reset role;
-- 4. activated shop (operator path) is unaffected
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select lives_ok($$select public.activate_stock_count_regime('54700000-0000-4000-8000-0000000000a1','54700000-0000-4000-8000-000000000001')$$,'the operator activates shop A');
reset role;
set local role authenticated;
select pg_temp.act('54700000-0000-4000-8000-000000000002');
select lives_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a1',3)$$,'ACTIVATED: the Worker enters CLOSING normally');
select ok((public.get_cash_count_context('54700000-0000-4000-8000-0000000000a1','54720000-0000-4000-8000-0000000000a1')->>'contextId') is not null,'ACTIVATED: the blind-count context loads');
reset role;
-- 5. the old contract check is unchanged
set local role authenticated;
select pg_temp.act('54700000-0000-4000-8000-000000000003');
select throws_ok($$select public.begin_shop_closing_v2('54720000-0000-4000-8000-0000000000a2',2)$$,'P0001','stock_count_client_required','the blind-count contract is still required (check precedes the guard)');
reset role;
select * from finish();
rollback;
```

### 3.3 Residual gaps

- **Legacy `begin_shop_closing` (v1)** is not guarded (decision D6). Verified: `apps/web` calls only `begin_shop_closing_v2`.
- **Active, unactivated shop with the gate enabled:** it cannot enter CLOSING, so there is nothing for an exception close to act on. The supported route is the operator activation while the session is ACTIVE (section 2 boundary), then the normal Worker path. This route must be documented in the support runbook and covered by a test.
- In a deployment where the gate has never been enabled the Worker app can still reach the dead end for shops that predate the regime. The first new shop (or the operator) records the gate; the readiness reader reports `gateEnabled` so installers see it.

## 4. Gate and 8-second timeout: do they add unnecessary dependencies to onboarding?

What `assert_closing_regime_capabilities()` requires (read from the live definitions):

- closing-regime function semantics (hash-pinned `cash_session_basis`, legacy basis, check semantics);
- Sprint 13.3 boundaries: no direct API table access, effective privilege graph, writer privilege graph, RLS table boundary,
  schema boundary, membership graph, refund-writer registry, zero-effect financial boundary;
- **finite role timeouts**: `statement_timeout <= 8s` for `authenticator`, `authenticated`, `service_role`, and
  `lock_timeout <= 8s` for `authenticator`.

These are **legitimate safety requirements**; the dependency problem is _where they fail_. Today a miss surfaces as
`sprint13_3_capabilities_incomplete` inside **the first Owner's "create shop"** (the shop creation transaction fails closed),
long after install. Provisioning is not in the repository (no committed `roles.sql`; the Sprint 13.3 handover lists the service-role
timeout as "required before activation").

Improvements that preserve the requirement:

1. **Deployment-readiness reader** `public.luna_deployment_readiness_v1()` (service_role only) that reports each check without
   raising and names the remedy. Prototype executed: ready state returns all three groups `ok`; with `authenticator` at 60s it
   returns `finite_role_timeouts: authenticator.statement_timeout=unbounded_or_over_8s` (rolled back).
2. Call it from the installer approval step (`luna_authorize_first_owner_v1`) and return its result, so a mis-provisioned deployment is found **before** the Owner registers. The reader checks each assertion **separately** (closing semantics, sale-correction pins, Sprint 13.3 boundaries, timeouts) so one failure cannot mask another; with an un-pinned `cash_session_basis` rewrite it reports both `cash_session_basis_semantics_invalid` and the `CASH_SESSION_BASIS` 13C pin (rolled-back experiment).
3. Keep recording the gate **inside the first-shop creation transaction**, after the Owner membership insert and before the activation insert (the order in migration `20261117110000`), because `enabled_by` must be an existing Owner. The installer approval step only **reports** readiness; it cannot supply an Owner yet.
4. Commit the canonical role provisioning (`supabase/roles.sql` equivalent) so hosted and local installs share it.
5. Map `sprint13_3_capabilities_incomplete` in the first-run UI to "Setup is not ready yet. Contact support" with the support
   token, never a raw database error.

```sql
-- PROPOSAL: a reader that reports every platform requirement the closing regime depends on, without raising,
-- so an installer sees the exact failing item BEFORE the first Owner registers (not at "create shop").
create function private.luna_closing_readiness_v1() returns jsonb
language plpgsql stable security definer set search_path = '' as $function$
declare checks jsonb := '[]'::jsonb; detail text;
begin
  begin perform private.assert_closing_regime_capabilities_pre_sprint133();
        checks := checks || jsonb_build_object('check','closing_regime_semantics','ok',true);
  exception when others then get stacked diagnostics detail = pg_exception_detail;
        checks := checks || jsonb_build_object('check','closing_regime_semantics','ok',false,'detail',coalesce(detail,sqlerrm)); end;
  begin perform private.assert_sprint13c_capabilities();
        checks := checks || jsonb_build_object('check','sale_correction_pins','ok',true);
  exception when others then get stacked diagnostics detail = pg_exception_detail;
        checks := checks || jsonb_build_object('check','sale_correction_pins','ok',false,'detail',coalesce(detail,sqlerrm)); end;
  begin perform private.assert_sprint13_3_capabilities();
        checks := checks || jsonb_build_object('check','privilege_and_rls_boundaries','ok',true);
  exception when others then get stacked diagnostics detail = pg_exception_detail;
        checks := checks || jsonb_build_object('check','privilege_and_rls_boundaries','ok',false,'detail',coalesce(detail,sqlerrm)); end;
  begin perform private.assert_sprint13_3_1_finite_timeout_contract();
        checks := checks || jsonb_build_object('check','finite_role_timeouts','ok',true);
  exception when others then get stacked diagnostics detail = pg_exception_detail;
        checks := checks || jsonb_build_object('check','finite_role_timeouts','ok',false,'detail',coalesce(detail,sqlerrm),
          'remedy','ALTER ROLE <role> SET statement_timeout = ''8s'' (authenticator, authenticated, service_role) and lock_timeout <= 8s for authenticator'); end;
  return jsonb_build_object('ready', not exists(select 1 from jsonb_array_elements(checks) c where not (c->>'ok')::boolean),
    'gateEnabled', exists(select 1 from public.closing_regime_activation_gate g where g.id), 'checks', checks);
end $function$;
revoke all on function private.luna_closing_readiness_v1() from public, anon, authenticated, service_role;
create function public.luna_deployment_readiness_v1() returns jsonb
language sql stable security definer set search_path = '' as $$ select private.luna_closing_readiness_v1() $$;
revoke all on function public.luna_deployment_readiness_v1() from public, anon, authenticated;
grant execute on function public.luna_deployment_readiness_v1() to service_role;
```

## 5. Preview and repository alignment

### 5.1 Applied to the CEO preview but uncommitted

| Item                                                                         | State                                                                  | SHA-256 (first 16)                                         |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| `supabase/migrations/20261117100000_luna_costing_automatic_shop_release.sql` | applied; row recorded manually                                         | `336769689e0b2746`                                         |
| `supabase/migrations/20261117110000_luna_closing_regime_new_shop.sql`        | applied; row recorded manually                                         | `395f2bbef8b633df`                                         |
| `supabase/tests/543…`, `544…`, `545…`                                        | not applicable to the database                                         | `d8368a6c20492da0`, `511f5d03d36f5ec1`, `da94df90c95db7cf` |
| Edits to `130`, `472`, `476` pgTAP                                           | manifest entry; two assertions re-expressed for the new costing policy |                                                            |

Verified: the four functions those migrations rewrite have **identical definitions** on the preview and on the disposable database
(`inventory_costing_status_v1 68fb24f8…`, `luna_create_first_owner_shop_v1 899afa11…`, `activate_closing_regime_for_new_shop_v1
ca1917b8…`, `cost_activate_shop 590aded1…`).

**Effective timeout values on the preview (all four requirements of the timeout guard):** `authenticator.statement_timeout=8s`, `authenticator.lock_timeout=8s`, `authenticated.statement_timeout=8s`, `service_role.statement_timeout=8s`. The disposable database has `authenticator.lock_timeout=3s`.

**Not in any migration (configuration and data drift on the preview):** `ALTER ROLE authenticator SET statement_timeout='8s'`;
the permanent global costing approval row; the global closing gate row (`ceo-approved-universal-closing-20261117`); four
closing and four stock-count activations; synthetic cost declarations on Design Review Shop; Cash Review session resumed;
`schema_migrations` rows inserted by hand (216 entries).

### 5.2 Findings that affect alignment

- `20261117100000` is **not repeatable**: a second apply fails with `costing activation authorization anchor missing` (verified). It fails safe and changes nothing. Because the preview already applied this exact file, it must be committed **byte-identical**; do not add a repeatability guard to it. Standard tooling applies a migration once, so this only matters for manual re-runs. `20261117110000` is repeatable (verified).
- The preview version rows were inserted by hand with these exact names. Committed files must keep **byte-identical** names and
  semantics; any review change to a migration must be a **new** migration, not an edit.
- The feature branch is one commit behind `origin/main` (`60286ba`, docs only).

### 5.3 Recommended path

1. Freeze the two migration files exactly as applied (hashes in 5.1) and commit them **unchanged**. Any change after review ships as a **new** migration.
2. Fast-forward the feature branch to `origin/main`, then commit in small commits: (a) migrations + pgTAP 543/544/545 + suite 130/472/476
   edits, (b) the Activate-costing card and Details cost form, (c) the Worker cash-count error fix.
3. Push the branch and let CI run pgTAP on a **fresh** database that applies both migrations from scratch; require green before merge.
4. Add a committed provisioning script for the authenticator timeout and the readiness reader (section 4).
5. After merge, record in an operations note that the preview carries the same two versions, the manual role setting, and the
   manual data rows listed above; run the readiness reader on the preview as the acceptance check.
6. Any later migration (cutover, guard, readiness) is applied to the preview only after its own review and approval.

## 6. Unresolved financial-contract decisions

D1 (legacy `count_regime = 1` counts as the single cutover anchor; provenance label), D2 (re-pinning two guards), D3 (gate-conditional refusal), D6 (legacy v1 entry point), and whether
the Owner readers must show the cutover provenance (I7). Until D1 and D2 are decided the cutover must not be implemented.

## 7. Implementation risks

- Rewriting a hash-pinned financial function is the highest-risk change; the pins make any text drift fail activation.
- The cutover selector must match the legacy selector exactly; the continuity invariant (I1) is the primary test.
- Anchored text rewrites depend on the live function text; each rewrite asserts exactly one match and fails closed.
- The gate-conditional guard changes behaviour for gate-enabled deployments with unactivated shops by design (Worker is refused
  with `closing_not_activated`); existing shops in such deployments need the operator activation path first.
- All measurements were taken on a disposable database whose `authenticator` lock timeout is 3s (preview: 8s).

## 8. Evidence index (scratchpad, not committed)

`cutover-experiment.sql`, `legacy-cash-cutover.proto.sql`, `gate-conditional-guard.sql`, `546_begin_closing_guard.proposed.test.sql`,
`deployment-readiness.proto.sql`, `gcond.txt` (suite results with the guard), `baseline-orig.txt`, `after-B-only.txt`.
